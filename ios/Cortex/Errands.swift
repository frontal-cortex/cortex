import BackgroundTasks
import OSLog
import UIKit

/// Carries a request the assistant is on past the moment the app is left.
///
/// iOS stops an app about half a minute after it goes out of sight, and with
/// it the asking after an answer. A request handed over here is one iOS knows
/// about: it shows it in the Dynamic Island and on the Lock Screen, with what
/// Claude is doing and a way to stop it, and lets the app go on following the
/// request until the answer is in.
@MainActor
final class Errands {
    /// It was stopped from the island or the Lock Screen.
    var stopped: () -> Void = {}

    /// The request in hand, whether or not iOS took it on.
    private var errand: Errand?
    /// The name iOS knows it by. A name is used once: registering one twice ends the app.
    private var name: String?
    private var task: BGContinuedProcessingTask?
    private var began = Date.now
    private var clock: Task<Void, Never>?
    private let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "Cortex", category: "errands")

    private static let whole: Int64 = 1000

    /// The card has moved on from one step to the next.
    func follow(_ phase: Voice.Phase) {
        if case .asking = phase, let next = phase.errand {
            if errand == nil { begin(next) } else { tell(next) }
        } else if errand != nil {
            end(phase.errand)
        }
    }

    private func begin(_ errand: Errand) {
        self.errand = errand
        began = .now
        // The family is allowed in Info.plist; iOS wants each request under a name of its own.
        let name = "\(Bundle.main.bundleIdentifier ?? "com.cortex.duo").assistant.\(UUID().uuidString)"
        let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: name, using: .main) { [weak self] task in
            MainActor.assumeIsolated {
                guard let self else { return task.setTaskCompleted(success: false) }
                self.took(task, name)
            }
        }
        guard registered else { return log.error("iOS does not allow \(name, privacy: .public)") }
        self.name = name
        let request = BGContinuedProcessingTaskRequest(identifier: name, title: errand.title, subtitle: errand.detail)
        // It is only worth having at once: the request itself runs on the computer either way.
        request.strategy = .fail
        Task {
            do {
                if #available(iOS 27.0, *) {
                    try await BGTaskScheduler.shared.submitTaskRequest(request)
                } else {
                    try BGTaskScheduler.shared.submit(request)
                }
            } catch {
                // The Simulator has none of this, and iOS may be too busy. The
                // request goes on as before: followed while the app is in sight.
                log.info("Not carried into the background: \(error.localizedDescription, privacy: .public)")
                if self.name == name, self.task == nil { self.name = nil }
            }
        }
    }

    /// iOS has taken it on.
    private func took(_ task: BGTask, _ name: String) {
        guard let task = task as? BGContinuedProcessingTask, name == self.name, let errand, errand.running else {
            return task.setTaskCompleted(success: false)
        }
        self.task = task
        task.progress.totalUnitCount = Self.whole
        task.expirationHandler = { [weak self] in
            Task { @MainActor in self?.expired(name) }
        }
        tell(errand)
        clock = Task { [weak self] in
            while !Task.isCancelled {
                self?.advance()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    /// Nobody knows how long Claude will take, so the bar is a guess that
    /// keeps moving and never arrives by itself: half way after a minute and a
    /// half, three quarters after three. iOS takes a bar that stands still for
    /// a task that is stuck, and ends it.
    private func advance() {
        guard let task else { return }
        let part = 0.95 * (1 - exp(-Date.now.timeIntervalSince(began) / 120))
        task.progress.completedUnitCount = max(task.progress.completedUnitCount, Int64(part * Double(Self.whole)))
    }

    private func tell(_ next: Errand) {
        let said = errand
        errand = next
        guard let task, said != next || task.subtitle != next.detail else { return }
        task.updateTitle(next.title, subtitle: next.detail)
    }

    /// The request is over: `last` is what it came to, nil when it was given up.
    private func end(_ last: Errand?) {
        clock?.cancel()
        clock = nil
        if let task {
            if let last {
                task.updateTitle(last.title, subtitle: last.detail)
                if last.done { task.progress.completedUnitCount = Self.whole }
            }
            task.setTaskCompleted(success: last?.done == true)
        } else if let name {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: name)
        }
        task = nil
        name = nil
        errand = nil
    }

    /// Stopped from the island or the Lock Screen, which is the only way iOS
    /// says it ends one. The assistant is stopped too: what it wrote is kept.
    private func expired(_ name: String) {
        guard name == self.name, let task else { return }
        clock?.cancel()
        clock = nil
        task.setTaskCompleted(success: false)
        self.task = nil
        self.name = nil
        stopped()
    }
}
