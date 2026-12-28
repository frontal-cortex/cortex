import BackgroundTasks
import OSLog
import SwiftUI
import UserNotifications

/// Reminders as iOS keeps them. Which reminders there are is decided in
/// Reminders.swift; this hands them to iOS, takes back the ones that no
/// longer hold, and says what a pressed one asks to see.
///
/// Nothing here leaves the phone: these are local notifications, planned
/// from the tasks the phone last read, and there is no server that pushes.
@MainActor @Observable
final class Notices: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notices()
    /// The name iOS knows the background reading by. It is allowed in Info.plist.
    static let refreshing = (Bundle.main.bundleIdentifier ?? "com.cortex.duo") + ".reminders"

    private(set) var settings = ReminderSettings.saved()
    /// What iOS allows. Not known until it has been asked, at launch.
    private(set) var permission: UNAuthorizationStatus?
    /// What a pressed reminder asks to see: a note's path, or nothing at all for Home.
    var pressed: String?
    /// The vault that is open, for a reading made while the app is out of sight.
    @ObservationIgnored weak var book: Workspace?
    /// One plan is handed over at a time, in the order they were made.
    @ObservationIgnored private var handing: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "Cortex", category: "reminders")

    /// Notifications were turned off for the app in iOS Settings, or refused when iOS asked.
    var refused: Bool { permission == .denied }
    private var allowed: Bool { permission == .authorized || permission == .provisional || permission == .ephemeral }
    /// The switch as it is shown: wanted here, and iOS has been asked and has not refused.
    var on: Bool { settings.on && allowed }
    /// Wanted here and refused by iOS: nothing can arrive, which the menu says.
    var blocked: Bool { settings.on && refused }

    /// Called as the app starts, so that a press on a reminder that opened the app is heard.
    func listen() {
        UNUserNotificationCenter.current().delegate = self
        Task { await look() }
    }

    /// Reads what iOS allows. It may have been changed in Settings since.
    func look() async {
        permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    /// The switch. Turning it on is the one moment iOS may ask for permission;
    /// asked before, it answers as it did then, without asking again.
    func turn(_ on: Bool) async {
        settings.on = on
        settings.remember()
        if on { _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) }
        await look()
    }

    func move(to hour: Int) {
        settings.hour = hour
        settings.remember()
    }

    func openSettings() {
        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
    }

    // MARK: Planning

    /// Plans the reminders again from the open tasks. With no tasks read
    /// yet (the app has just started, or the computer cannot be reached) what
    /// was planned before stays as it is.
    func plan(_ tasks: [Commitment]?, hidden: [String: String]) {
        // Until iOS has said what it allows, nothing is known that would justify taking a reminder back.
        guard permission != nil else { return }
        let (settings, live, now, earlier) = (settings, on, Reminders.Moment(), handing)
        handing = Task {
            await earlier?.value
            await self.hand(tasks, hidden: hidden, settings: settings, live: live, now: now)
        }
    }

    private func hand(_ tasks: [Commitment]?, hidden: [String: String], settings: ReminderSettings, live: Bool, now: Reminders.Moment) async {
        let center = UNUserNotificationCenter.current()
        let waiting = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(Reminders.mark) }
        guard live else { return center.removePendingNotificationRequests(withIdentifiers: waiting) }
        guard let tasks else { return }
        let plan = Reminders.plan(tasks, hidden: hidden, at: now, settings: settings)
        // A reminder of the same name takes the old one's place; the rest of
        // what was waiting is of tasks since done or moved, and is taken back.
        let names = Set(plan.map(\.id))
        center.removePendingNotificationRequests(withIdentifiers: waiting.filter { !names.contains($0) })
        for reminder in plan {
            do { try await center.add(request(reminder)) }
            catch { log.error("A reminder was not taken by iOS: \(error.localizedDescription, privacy: .public)") }
        }
        let come = await center.deliveredNotifications().map(\.request.identifier)
        center.removeDeliveredNotifications(withIdentifiers: Reminders.spent(come, tasks: tasks, hidden: hidden, today: now.day))
        log.info("\(plan.count, privacy: .public) reminders planned")
    }

    private func request(_ reminder: Reminder) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = reminder.title
        content.body = reminder.body
        content.sound = .default
        // A day's reminders are one stack on the Lock Screen.
        content.threadIdentifier = Reminders.mark + reminder.day
        content.userInfo = ["path": reminder.path ?? ""]
        let parts = reminder.day.split(separator: "-").compactMap { Int($0) }
        var at = DateComponents()
        at.calendar = Day.calendar
        (at.year, at.month, at.day) = (parts.first, parts.dropFirst().first, parts.dropFirst(2).first)
        (at.hour, at.minute) = (reminder.hour, 0)
        return UNNotificationRequest(identifier: reminder.id, content: content,
                                     trigger: UNCalendarNotificationTrigger(dateMatching: at, repeats: false))
    }

    #if DEBUG
    /// One made-up reminder twelve seconds off, to see it arrive and what a
    /// press on it opens (launch argument `-CortexRemind <path>`, or `home`
    /// for the morning line's). Nothing is read from the vault for it, and no
    /// plan takes it back: its name is not a reminder's.
    func rehearse(_ path: String) async {
        await look()
        guard on else { return log.info("No rehearsal: reminders are off") }
        let home = path == "home"
        let made = Reminder(id: "rehearsal", kind: home ? .morning : .task, day: Journal.day(), hour: 0,
                            title: home ? Reminders.line(["A task", "Another"]).title : "A task due today",
                            body: home ? Reminders.line(["A task", "Another"]).body : "Due today", path: home ? nil : path)
        let request = UNNotificationRequest(identifier: made.id, content: request(made).content,
                                            trigger: UNTimeIntervalNotificationTrigger(timeInterval: 12, repeats: false))
        try? await UNUserNotificationCenter.current().add(request)
    }
    #endif

    // MARK: Out of sight

    /// Asks iOS for a moment later on, with the app out of sight, to read the
    /// tasks again. iOS chooses when, and whether. The Simulator has none.
    func askForLater() {
        guard on else { return }
        let request = BGAppRefreshTaskRequest(identifier: Self.refreshing)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 4 * 3600)
        do { try BGTaskScheduler.shared.submit(request) }
        catch { log.info("No reading out of sight: \(error.localizedDescription, privacy: .public)") }
    }

    /// iOS has given the app that moment. The tasks are read from the
    /// computer and the reminders planned again; if the computer cannot be
    /// reached, or the phone is locked and the saved connection with it, what
    /// was planned stays. Nothing the app is showing is changed.
    func catchUp() async {
        await look()
        askForLater()
        guard on, let connection = book?.server?.connection ?? (try? Connection.saved()) else { return }
        do {
            let (host, _) = try await Server(connection: connection).activeVault()
            let vault = try await host.vaultPath()
            let today = Journal.day()
            let brief: Brief = try await host.call("read_brief", ["vault": vault, "at": today], timeout: 20)
            plan(Agenda(brief).dated, hidden: HomeChoices.saved(for: vault, today: today).hidden)
            await handing?.value
        } catch {
            log.info("Tasks not read out of sight: \(error.localizedDescription, privacy: .public)")
        }
    }

    // MARK: What iOS tells the app

    /// A reminder was pressed.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler done: @escaping () -> Void) {
        let request = response.notification.request
        if request.content.threadIdentifier.hasPrefix(Reminders.mark), response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            let path = request.content.userInfo["path"] as? String ?? ""
            Task { @MainActor in self.pressed = path }
        }
        done()
    }

    /// A reminder that comes while the app is open is shown as it is anywhere else.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }
}

/// Keeps the reminders in step with the tasks: plans them whenever the tasks
/// are read or the settings change, reads the tasks when Home is not there
/// to, and shows what a pressed reminder asks for.
struct Reminding: ViewModifier {
    @Environment(Workspace.self) private var book
    @Environment(Voice.self) private var voice
    @Environment(\.scenePhase) private var phase
    private let notices = Notices.shared

    /// Everything a plan is made from.
    private struct Basis: Equatable {
        var agenda: Agenda?
        var hidden: [String: String]
        var settings: ReminderSettings
        var on: Bool
        var known: Bool
    }

    private struct Reading: Equatable {
        var revision: Int
        var vault: String
        var on: Bool
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: Basis(agenda: book.agenda, hidden: book.choices.hidden, settings: notices.settings,
                                on: notices.on, known: notices.permission != nil), initial: true) { _, basis in
                notices.plan(basis.agenda?.dated, hidden: basis.hidden)
            }
            // The notes were read again. Home reads the tasks when it is showing;
            // when it is not, they are read here, a moment later.
            .task(id: Reading(revision: book.revision, vault: book.name, on: notices.on)) {
                guard notices.on, !book.name.isEmpty else { return }
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled || book.agendaAsOf == book.revision { return }
                await book.loadAgenda()
            }
            .onChange(of: phase) { _, next in
                // Notifications may have been allowed or refused in Settings meanwhile.
                if next == .active { Task { await notices.look() } }
                if next == .background { notices.askForLater() }
            }
            .task(id: notices.pressed) {
                guard let path = notices.pressed else { return }
                // A press waits for the vault to be open and for anything under way to end:
                // the reading of the notes that coming back to the app starts, a note being
                // written, a capture. It is asked afresh each time, since any of them may
                // start between one look and the next. Not for ever: after a while the
                // press is forgotten.
                var waited = 0
                while book.name.isEmpty || book.busy || book.panel != nil || voice.busy {
                    try? await Task.sleep(for: .milliseconds(150))
                    waited += 1
                    if Task.isCancelled { return }
                    if waited > 200 { return notices.pressed = nil }
                }
                voice.close()
                // A task whose note has gone since opens Home, as the morning line does.
                if path.isEmpty { book.showHome() }
                else if await book.attempt({ try await book.open(path, fromHome: true) }) != nil, !Task.isCancelled { book.showHome() }
                // Forgotten only now: forgetting it is what ends this task, and the note is open by then.
                if notices.pressed == path { notices.pressed = nil }
            }
            .task {
                notices.book = book
                #if DEBUG
                if let path = UserDefaults.standard.string(forKey: "CortexRemind") { await notices.rehearse(path) }
                #endif
            }
    }
}

/// Whether the phone reminds of tasks due, and when its morning line comes.
/// Kept on this phone.
struct RemindersMenu: View {
    private let notices = Notices.shared

    var body: some View {
        let hour = Reminders.clock(Reminders.taskHour)
        Menu {
            Section(notices.refused
                    ? "Notifications are turned off for Cortex in iOS Settings, so no reminder can arrive. Turn them on there."
                    : "A line each morning with what is due that day, then each task still open at \(hour). Task titles show on the Lock Screen.") {
                Toggle("Remind me of tasks due", isOn: Binding(get: { notices.on }, set: { on in Task { await notices.turn(on) } }))
                    .disabled(notices.refused)
                if notices.refused {
                    Button("Open iOS Settings", systemImage: "gear") { notices.openSettings() }
                } else if notices.on {
                    // The hour is on the line itself, and its choices one press further in.
                    Menu {
                        Picker("Morning line", selection: Binding(get: { notices.settings.hour }, set: { notices.move(to: $0) })) {
                            ForEach(ReminderSettings.hours, id: \.self) { Text(Reminders.clock($0)).tag($0) }
                        }
                    } label: {
                        Text("Morning line")
                        Text(Reminders.clock(notices.settings.hour))
                    }
                }
            }
        } label: {
            Label("Reminders", systemImage: notices.blocked ? "bell.slash" : "bell")
            if notices.blocked { Text("Turned off in iOS Settings") }
        }
    }
}
