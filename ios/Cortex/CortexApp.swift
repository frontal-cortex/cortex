import SwiftUI
@main
struct CortexApp: App {
    @State private var book = Workspace()
    @State private var voice = Voice(ear: Microphone.make())
    /// What was captured while the computer was away, or from outside the app, until it is sent.
    @State private var outbox = Outbox.shared
    @Environment(\.scenePhase) private var phase
    @AppStorage("appearance") private var appearance = Appearance.vault

    init() {
        for name in ["Ysabeau-VF", "Ysabeau-Italic-VF"] {
            if let url = Bundle.main.url(forResource: name, withExtension: "ttf") {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
        // A press on a reminder may be what opened the app.
        Notices.shared.listen()
    }

    private var scheme: ColorScheme? {
        let settings = book.preferences
        switch appearance {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        case .vault:
            switch settings.palette?.mode ?? settings.theme {
            case "dark": return .dark
            case "light": return .light
            default: return nil
            }
        }
    }

    var body: some Scene {
        WindowGroup {
            Desk(appearance: appearance)
                .modifier(Reminding())
                .modifier(Carrying(outbox: outbox))
                .environment(book)
                .environment(voice)
                .preferredColorScheme(scheme)
                .task {
                    voice.host = { book.voiceHost }
                    // A line was written or taken back on the computer: show the note as it is now.
                    voice.changed = { try? await book.refresh() }
                    await book.start()
                    #if DEBUG
                    // A request made with no hand on the phone (launch argument
                    // `-CortexAsk <words>`), to see it through while the app is left.
                    if let words = UserDefaults.standard.string(forKey: "CortexAsk") {
                        voice.write()
                        await voice.keep(words)
                    }
                    #endif
                }
                .onChange(of: phase) { _, next in
                    // A recording does not go on behind the lock screen or another app.
                    if next != .active, voice.phase == .listening || voice.phase == .opening { voice.cancel() }
                    // A computer that is away is not waited on: what is on show stays, as a copy.
                    if next == .active, book.server != nil || !book.name.isEmpty, book.panel == nil {
                        Task { await book.sync() }
                    }
                }
        }
        // iOS lets the reminders be planned again now and then with the app out of sight.
        .backgroundTask(.appRefresh(Notices.refreshing)) { await Notices.shared.catchUp() }
    }
}

struct Desk: View {
    let appearance: Appearance
    @Environment(Workspace.self) var book
    @Environment(Voice.self) private var voice
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var type
    @State private var removing: Note?
    @State private var reach = Reach()
    /// The sheet has gone down and what that meant is not known yet.
    @State private var lowered = false
    @State private var panes = Panes()
    /// What the assistant is on is kept in sight, and followed, after the app is left.
    @State private var errands = Errands()
    /// The computer has taken long enough over something to say so.
    @State private var slow = false
    /// A widget, a control or a shortcut opened the app to capture something.
    @State private var door = Door.shared

    /// How the panes stand now, for something that asks later than this view was drawn.
    private final class Panes { var wide = false }

    private var animation: Animation? {
        reduceMotion || book.preferences.animations == false ? nil : .easeInOut(duration: 0.2)
    }

    var body: some View {
        @Bindable var book = book
        let theme = Theme(book.preferences, appearance: appearance, scheme: scheme)
        NavigationStack {
            GeometryReader { area in
                let split = sizeClass == .regular && area.size.width >= 610 && !type.isAccessibilitySize
                let fold = division(area)
                let stacked = fold?.horizontal == true && area.size.height - (fold?.trailing ?? 0) > 200
                // A live division always takes precedence over a single-column preference.
                let wide = stacked || fold?.horizontal == false || (split && fold == nil)
                let typing = book.draft?.bodyFocused == true || book.draft?.titleFocused == true
                let showList = wide ? fold != nil || (!book.hideSidebar && !typing) : !book.reading && book.draft == nil
                let showPage = wide || book.reading || book.draft != nil
                let layout = stacked ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
                // The band the system keeps clear at the top is deeper than a header
                // needs. Each pane that starts there begins a little way into it.
                let lift = min(8, area.safeAreaInsets.top / 3)
                // With room for the list and a page, the page becomes voice; one column gets a sheet.
                let voicing = voice.open && wide && book.draft == nil
                layout {
                    if showList {
                        Library(wide: wide, lift: lift)
                            .disabled(book.draft != nil || (voicing && voice.busy))
                            .opacity(book.draft != nil || (voicing && voice.busy) ? 0.64 : 1)
                            // Going anywhere else puts a finished result away.
                            .simultaneousGesture(TapGesture().onEnded { if voicing { voice.close() } })
                            .frame(width: wide && !stacked ? fold?.leading ?? min(320, max(246, area.size.width * 0.30)) : nil,
                                   height: stacked ? fold?.leading : nil)
                            .transition(.move(edge: .leading))
                    }
                    if showList && showPage {
                        if let fold {
                            theme.sidebar.ignoresSafeArea().frame(width: stacked ? nil : fold.gap, height: stacked ? fold.gap : nil)
                        } else { theme.border.ignoresSafeArea().frame(width: 1) }
                    }
                    if showPage {
                        if let draft = book.draft {
                            Editor(draft: draft, wide: wide)
                        } else if voicing {
                            VoiceStage(sheet: false).transition(.opacity)
                        } else if book.atTalk, let thread = book.ledger.thread {
                            Conversation(thread: thread, wide: wide, lift: stacked ? 0 : lift).id(thread)
                        } else if book.atHistory {
                            History(wide: wide, lift: stacked ? 0 : lift)
                        } else if book.atCalendar {
                            VaultCalendar(wide: wide, lift: stacked ? 0 : lift)
                        } else if book.atHome {
                            Home(wide: wide, lift: stacked ? 0 : lift)
                        } else if let note = book.selected {
                            Reader(note: note, wide: wide, lift: stacked ? 0 : lift).id(note.path)
                        } else {
                            ContentUnavailableView("No note open", systemImage: "doc.text",
                                description: Text("Choose a note or start a new one."))
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: fold?.horizontal == true && !stacked ? fold?.leading : .infinity)
                .frame(maxHeight: .infinity, alignment: .top)
                .animation(animation, value: showList)
                .animation(animation, value: voicing)
                // Swiping the sheet down puts the capture away: a recording is given up, and a
                // request Claude is working on carries on out of sight.
                // It waits for a held button to be let go: nothing comes up under the finger.
                .sheet(isPresented: sheetUp(wide)) {
                    VoiceSheet()
                }
                .onChange(of: area.safeAreaInsets.trailing > 40, initial: true) { _, rail in reach.raised = !rail }
                .onChange(of: wide, initial: true) { _, wide in panes.wide = wide }
                // The system draws the toolbar again when the phone is opened or closed
                // and when a note is being written: the hold is put back on the button.
                .task(id: [area.size.width, area.size.height, wide ? 1 : 0, book.draft == nil ? 1 : 0, voice.open ? 1 : 0]) {
                    reach.voice = voice
                    reach.attach()
                    try? await Task.sleep(for: .milliseconds(700))
                    reach.attach()
                }
                // A note being written is saved whole: voice does not add to the vault under it.
                .onChange(of: book.draft == nil) { _, closed in if !closed { voice.close() } }
                .toolbar {
                    bars(wide: wide, folded: fold != nil, showList: showList, showPage: showPage, voicing: voicing)
                    rail(wide)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .background(theme.panel.ignoresSafeArea())
        }
        // Nothing else is started while the computer answers, and nothing shows it.
        // Disabling the stack here greyed the list, the page and every toolbar button
        // for the length of each answer: a flash across all three when a note opens.
        // The toolbar is not reached by this, so its buttons wait in `atRest`.
        .allowsHitTesting(!book.busy)
        .foregroundStyle(theme.ink)
        .overlay(alignment: .top) {
            if slow { ProgressView().padding(6).background(.regularMaterial, in: Capsule()) }
        }
        // Only a wait long enough to wonder about is shown.
        .task(id: book.busy) {
            slow = false
            guard book.busy else { return }
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { slow = book.busy }
        }
        .overlay {
            if reach.active { ReachChoices().transition(.opacity) }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: reach.active)
        .environment(reach)
        // Left while Claude is working, the request shows in the Dynamic Island
        // and on the Lock Screen, and the app goes on following it.
        .onChange(of: voice.phase) { _, phase in errands.follow(phase) }
        // What is said to go on with the conversation on screen is shown in it.
        .onChange(of: book.atTalk ? book.ledger.thread : nil, initial: true) { _, thread in voice.reading = thread }
        .task { errands.stopped = { voice.stop() } }
        // Opened from a widget, a control or a shortcut, straight into a capture.
        .onOpenURL { door.open($0) }
        .onChange(of: door.wanted, initial: true) { _, mode in
            guard let mode else { return }
            door.wanted = nil
            Task { await enter(mode) }
        }
        .sheet(isPresented: $book.connecting) { Connect() }
        .alert("Cortex", isPresented: Binding(get: { book.error != nil && book.panel == nil },
                                             set: { if !$0 { book.error = nil } })) {
            Button("OK") { book.error = nil }
        } message: { Text(book.error ?? "") }
        .confirmationDialog("Remove “\(removing?.title ?? "")”?", isPresented: Binding(
            get: { removing != nil }, set: { if !$0 { removing = nil } }
        ), titleVisibility: .visible, presenting: removing) { note in
            Button(book.server == nil ? "Delete from sample vault" : "Move to desktop Trash", role: .destructive) {
                Task { await book.run { try await book.trash(note) } }
            }
        }
        .environment(\.cortex, theme)
        .tint(theme.accent)
    }

    @ToolbarContentBuilder
    private func bars(wide: Bool, folded: Bool, showList: Bool, showPage: Bool, voicing: Bool) -> some ToolbarContent {
        ToolbarItemGroup(placement: .topBarLeading) {
            let back = book.draft == nil && showPage && book.canGoBack
            // Back takes the list button's place when there is somewhere to go back
            // to (Search shows the list too). With both and a note's own buttons, the
            // rail runs out of room on either display, and the system puts Capture
            // and New note away under a More of its own.
            if book.draft == nil && (!wide || !folded) && !back {
                Button(showList ? (wide ? "Hide notes" : "Show note") : "Show notes", systemImage: showList && !wide ? "chevron.right" : "sidebar.left") {
                    if wide { book.hideSidebar.toggle() }
                    else { book.reading.toggle() }
                }.disabled(showList && book.selected == nil && !book.atHome && !book.atCalendar && !book.atHistory)
            }
            if back {
                Button("Back", systemImage: "chevron.left") {
                    Task { await book.run { try await book.back() } }
                }.disabled(voicing)
            }
        }
        // Everything that changes how the app behaves is on this side, under
        // one button that is always there; a note adds what can be done to it.
        ToolbarItemGroup(placement: .topBarTrailing) {
            if book.draft == nil {
                // A note has no Edit button: it is written by tapping it twice (Reader).
                let note = showPage && !book.atHome && !book.atCalendar && !book.atHistory ? book.selected : nil
                options(note).disabled(voicing && voice.busy)
            }
        }
    }

    @ToolbarContentBuilder private func rail(_ wide: Bool) -> some ToolbarContent {
        // The same five stay put whether the list, the page or both are showing,
        // so nothing changes place when the phone is opened or closed.
        if book.draft == nil {
            ToolbarItemGroup(placement: .bottomBar) {
                Button("Home", systemImage: "house") {
                    atRest {
                        voice.close()
                        book.showHome()
                    }
                }.disabled(voice.busy)
                Spacer()
                // The calendar, on today. Today's note leads the day there.
                Button("Today", systemImage: "calendar") {
                    atRest {
                        voice.close()
                        book.showCalendar()
                    }
                }.disabled(voice.busy)
                .accessibilityHint("Shows the calendar on today")
                Spacer()
                Button("Search", systemImage: "magnifyingglass") {
                    atRest {
                        voice.close()
                        book.hideSidebar = false
                        if !wide { book.reading = false }
                        book.searchRequested = true
                    }
                }.disabled(voice.busy)
                Spacer()
                VoiceButton()
                Spacer()
                Button("New note", systemImage: "square.and.pencil") { atRest { book.edit(nil) } }.disabled(voice.busy || book.offline)
            }
        }
    }

    /// Goes straight to a capture asked for from outside: the microphone, as the
    /// capture button opens it, or the text field. The vault is opened first,
    /// since a capture is for the computer the phone is paired with; one that
    /// answers at once is waited for, so that what is captured goes straight to
    /// it, and one that does not is not: the capture is then kept on the phone.
    private func enter(_ mode: Door.Mode) async {
        let asked = Date.now
        while (book.server == nil && book.name.isEmpty) || (book.checking && Date.now.timeIntervalSince(asked) < 2) {
            try? await Task.sleep(for: .milliseconds(50))
            if Date.now.timeIntervalSince(asked) > 10 { return }
        }
        // Not under a note being written, which is saved whole, nor over the connection sheet.
        guard book.panel == nil else { return }
        // The camera, or the photo library on a phone with none, as the capture button offers.
        let picture: Voice.Want = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photos
        switch (mode, voice.phase) {
        // Already listening: the microphone is not closed by asking for it again.
        case (_, .listening), (_, .opening), (.type, .paused), (.type, .writing), (.type, .working): return
        case (.photo, .paused), (.photo, .working): return
        case (.type, .idle): voice.afresh(); voice.compose()
        case (.type, .result) where !voice.away: voice.afresh(); voice.compose()
        // A photo goes with what is typed: the text field opens, and the camera over it.
        case (.photo, .writing): voice.wants = picture
        case (.photo, .idle): voice.afresh(); compose(with: picture)
        case (.photo, .result) where !voice.away: voice.afresh(); compose(with: picture)
        // Claude is working, or has answered: that is shown, as the button would show it.
        default: await voice.press()
        }
    }

    /// Opens the text field with the camera or a picker over it. With no
    /// computer connected the app says so, and nothing is opened over that.
    private func compose(with want: Voice.Want) {
        voice.compose()
        if voice.phase == .writing { voice.wants = want }
    }

    /// Does it unless the computer is still answering, as the list and the page do.
    /// A toolbar button waits for that without being greyed.
    private func atRest(_ action: () -> Void) { if !book.busy { action() } }

    /// Whether the capture sheet is up: one column, nothing held, no note being written.
    private func sheetUp(_ wide: Bool) -> Binding<Bool> {
        Binding(get: { voice.open && !wide && !voice.held && book.draft == nil && !lowered },
                set: { if !$0 { sheetWentDown() } })
    }

    /// The sheet went down. Swiped down, that puts the capture away. But opening
    /// the phone takes the sheet down as well, a moment before the panes are laid
    /// out side by side, and then the page takes the capture over: nothing is
    /// given up. Which it was shows once the layout has settled.
    private func sheetWentDown() {
        let mine = voice.moment
        lowered = true
        Task { @MainActor in
            for _ in 0..<8 where !panes.wide { try? await Task.sleep(for: .milliseconds(100)) }
            // Only what was on the sheet: never a capture begun since.
            if !panes.wide, voice.moment == mine { voice.close() }
            lowered = false
        }
    }

    private struct Division {
        let horizontal: Bool
        let leading, gap: CGFloat
        var trailing: CGFloat { leading + gap }
    }

    private func division(_ area: GeometryProxy) -> Division? {
        if #available(iOS 27.1, *), let region = area.reservedRegions(kind: .division).first(where: \.isActive) {
            let frame = region.frame
            if frame.height > frame.width {
                return Division(horizontal: false, leading: max(0, frame.minX - region.margins.leading),
                                gap: frame.width + region.margins.leading + region.margins.trailing)
            }
            return Division(horizontal: true, leading: max(0, frame.minY - region.margins.top),
                            gap: frame.height + region.margins.top + region.margins.bottom)
        }
        return nil
    }

    private func options(_ note: Note?) -> some View {
        Menu {
            if let note {
                Section {
                    ShareLink(item: note.title + "\n\n" + note.body)
                    Button("Copy Markdown", systemImage: "doc.on.doc") { UIPasteboard.general.string = note.body }
                }
            }
            Section {
                Button("Refresh", systemImage: "arrow.clockwise") { Task { await book.sync() } }
                AppearanceMenu()
                AssistantMenu()
                // The record of what the assistant did, where it can be taken back.
                Button("What Claude did", systemImage: "clock.arrow.circlepath") {
                    atRest {
                        voice.close()
                        book.showHistory()
                    }
                }.disabled(voice.busy)
                RemindersMenu()
                WaitingMenu()
                Button(book.server == nil ? "Connect to desktop" : "Server", systemImage: "desktopcomputer") { atRest { book.panel = .connection } }
            }
            if let note, !book.offline {
                Section {
                    Button(book.server == nil ? "Delete sample note" : "Move to Trash", systemImage: "trash", role: .destructive) {
                        atRest { removing = note }
                    }
                }
            }
        } label: { Label("More options", systemImage: "ellipsis") }
    }
}

/// The capture button. A tap starts a capture with the microphone open, or
/// ends the recording that is under way. Held down, it listens for as long as
/// it is held and saves when it is let go, and the other ways to capture come
/// out beside it to slide onto (`Reach`, which reads the hold).
struct VoiceButton: View {
    @Environment(Voice.self) private var voice
    @Environment(Outbox.self) private var outbox
    @Environment(\.cortex) private var theme

    var body: some View {
        let live = voice.phase == .listening || voice.phase == .opening
        // Claude is working out of sight: the button says so, and brings it back.
        // What it came to, for something sent from the outbox, waits here to be read.
        let unread = voice.away && { if case .result = voice.phase { true } else { false } }()
        let working = voice.away && !unread
        Button(unread ? Reach.answered : working ? Reach.working : live ? Reach.finishing : Reach.capturing,
               systemImage: unread ? "text.bubble.fill" : working ? "ellipsis.bubble.fill" : live ? "mic.fill" : "mic.badge.plus") {
            Task { await voice.press() }
        }
        .foregroundStyle(live || working || unread ? theme.accent : theme.ink)
        // How many captures are kept on this phone, waiting for the computer. The
        // system draws a count once for a button and leaves it standing when the
        // number changes, so each number is given a button of its own.
        .badge(outbox.count)
        .id(outbox.count)
        .accessibilityHint(unread ? "Shows what Claude answered" : working ? "Shows what Claude is doing"
                           : live ? (voice.assisted ? "Hands what you said to Claude" : "Saves what you said to \(voice.place)")
                           : "Says, types or photographs a thought. Hold to talk and let go to finish.")
        .accessibilityValue(outbox.count == 0 ? "" : "\(outbox.count) waiting to be sent")
    }
}

enum Build {
    /// The version and build number, as the system and `devicectl` report them.
    static var label: String {
        let info = Bundle.main.infoDictionary
        return "Cortex \(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
    }
}

/// Whether captures go to Claude, and the model it runs on. Kept on this phone.
struct AssistantMenu: View {
    @AppStorage(Assistant.switched) private var on = true
    @AppStorage(Assistant.chosen) private var model = Assistant.standard
    var body: some View {
        Menu("Assistant", systemImage: "sparkles") {
            Section("What you capture, what you attach and the notes Claude reads are sent to Anthropic.") {
                Toggle("Hand captures to Claude", isOn: $on)
                if on {
                    Picker("Model", selection: $model) {
                        ForEach(Assistant.models, id: \.0) { Text($0.1).tag($0.0) }
                    }
                }
            }
        }
    }
}

struct AppearanceMenu: View {
    @AppStorage("appearance") private var appearance = Appearance.vault
    var body: some View {
        Menu("Appearance", systemImage: "circle.lefthalf.filled") {
            Picker("Appearance", selection: $appearance) {
                ForEach(Appearance.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
        }
    }
}
