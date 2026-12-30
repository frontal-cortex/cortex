import SwiftUI
import WidgetKit

// What the app shows of the two things it keeps on the phone for when the
// computer is away: the captures waiting to be sent (Outbox.swift) and the
// copy of the vault that is read meanwhile (Offline.swift). Neither puts
// anything up over what is on screen.

/// Sends what is waiting whenever the computer may be in reach: when the app
/// comes forward, after anything the computer answers, when the vault is read
/// again, and every half minute while the app is open and something waits.
struct Carrying: ViewModifier {
    let outbox: Outbox
    @Environment(Workspace.self) private var book
    @Environment(Voice.self) private var voice
    @Environment(\.scenePhase) private var phase
    @State private var pace = Pace()

    /// When the vault was last read again because something could not be sent.
    private final class Pace { var asked = Date.distantPast }

    func body(content: Content) -> some View {
        content
            .environment(outbox)
            .task { wire() }
            .onChange(of: phase) { _, next in
                guard next == .active else { return }
                // Anything an earlier build kept that could not be moved across at launch.
                Outbox.gather(from: Outbox.former, into: outbox.directory)
                // Something else may have added to it while the app was away: the share sheet does.
                outbox.scan()
                send()
            }
            // The share sheet and a capture made from the Lock Screen are told which vault is connected.
            .onChange(of: [book.place ?? "", book.name, book.server == nil ? "" : "paired"], initial: true) { leaveWord() }
            // A widget shows how many are waiting.
            .onChange(of: outbox.count) { WidgetCenter.shared.reloadAllTimelines() }
            .onReceive(NotificationCenter.default.publisher(for: .cortexAnswered).receive(on: RunLoop.main)) { _ in send() }
            // Kept, discarded or asked for again: whatever can go, goes.
            .onChange(of: outbox.items) { send() }
            .onChange(of: book.offline) { _, offline in if !offline { send() } }
            .onChange(of: book.place) { send() }
            // A note being written is saved whole: nothing is added to the vault under it.
            .onChange(of: book.draft == nil) { _, closed in if closed { send() } }
            // The assistant is free again for the next request that waits.
            .onChange(of: voice.phase == .idle) { _, idle in if idle { send() } }
            .task(id: phase == .active) {
                guard phase == .active else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(30))
                    guard !Task.isCancelled else { return }
                    // Asked quietly: a computer that is still away is nothing new.
                    if book.offline, book.panel == nil { await book.sync(quietly: true) }
                    send()
                }
            }
    }

    private func wire() {
        voice.later = { held in
            try outbox.add(held, place: book.place, vault: book.name)
            // The list is asked for too, so that the rest of the app knows the computer is away.
            Task { await book.sync(quietly: true) }
        }
        voice.apart = { book.offline }
        outbox.free = { voice.phase == .idle }
        // A line landed in the vault: the note on show is read again, unless one is being written.
        outbox.landed = { if book.panel == nil { try? await book.refresh() } }
        outbox.taken = { taken in
            voice.adopt(taken.request, words: taken.words, line: taken.line, session: taken.item.session, follows: taken.item.follows, on: taken.host) { done in
                outbox.settle(taken.item.id, done: done)
            }
        }
        send()
    }

    /// Leaves the vault's place and name where the share sheet and a shortcut
    /// find them. Nothing else of the vault, and nothing of the connection.
    private func leaveWord() {
        if let place = book.place { Destination(place: place, vault: book.name).leave() }
        // The sample vault is on show: no computer is connected.
        else if book.server == nil, !book.name.isEmpty { Destination.forget() }
    }

    private func send() {
        guard !outbox.sending, !book.offline, book.draft == nil, let place = book.place, let host = book.voiceHost,
              !outbox.ready(for: place).isEmpty else { return }
        Task {
            await outbox.flush(to: host, place: place)
            // Something could not go: the computer went away, or was started again.
            // The vault is read again to find out which, and not more than now and then.
            guard !outbox.ready(for: place).isEmpty, !book.offline, book.panel == nil,
                  Date.now.timeIntervalSince(pace.asked) > 20 else { return }
            pace.asked = .now
            await book.sync(quietly: true)
        }
    }
}

/// Under More: what is kept on this phone until the computer can be reached.
/// Each capture says how it stands and can be thrown away. It is not there
/// when nothing waits.
struct WaitingMenu: View {
    @Environment(Outbox.self) private var outbox

    var body: some View {
        if outbox.count > 0 {
            Menu("\(outbox.count) waiting to send", systemImage: "tray.and.arrow.up") {
                Section("Kept on this phone until your computer can be reached") {
                    ForEach(outbox.items) { item in
                        Menu {
                            Section(OfflineCopy.when(item.made) + (item.vault.map { ", for " + $0 } ?? "") + ". " + item.standing) {
                                if item.held {
                                    Button("Send again", systemImage: "arrow.clockwise") { outbox.retry(item.id) }
                                }
                                if !item.taken {
                                    Button("Discard", systemImage: "trash", role: .destructive) { outbox.discard(item.id) }
                                }
                            }
                        } label: {
                            Label {
                                Text(item.title)
                            } icon: {
                                Image(systemName: item.held ? "exclamationmark.circle" : item.audio != nil ? "waveform"
                                      : item.files?.isEmpty == false ? "paperclip" : "text.alignleft")
                            }
                        }
                    }
                }
            }
        }
    }

}

/// One quiet line where a pane begins, while what it shows is the copy kept
/// on this phone: that it is a copy, and from when.
struct CopyLine: View {
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme

    var body: some View {
        if let taken = book.copied, !book.checking {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "icloud.slash").accessibilityHidden(true)
                Text(book.missed.map { "“\($0)” was not read on this phone before, so it is not in this copy. It opens when your computer can be reached." }
                     ?? "A copy from \(OfflineCopy.when(taken)). Your computer can’t be reached.")
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(.footnote).foregroundStyle(book.missed == nil ? theme.muted : theme.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }
}
