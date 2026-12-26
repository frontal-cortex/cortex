import SwiftUI

@main
struct CortexApp: App {
    @State private var book = Workspace()
    @State private var voice = Voice(ear: Microphone.make())
    @Environment(\.scenePhase) private var phase
    @AppStorage("appearance") private var appearance = Appearance.vault

    init() {
        for name in ["Ysabeau-VF", "Ysabeau-Italic-VF"] {
            if let url = Bundle.main.url(forResource: name, withExtension: "ttf") {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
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
                .environment(book)
                .environment(voice)
                .preferredColorScheme(scheme)
                .task {
                    voice.host = { book.voiceHost }
                    // A line was written or taken back on the computer: show the note as it is now.
                    voice.changed = { try? await book.refresh() }
                    await book.start()
                }
                .onChange(of: phase) { _, next in
                    // A recording does not go on behind the lock screen or another app.
                    if next != .active, voice.phase == .listening || voice.phase == .opening { voice.cancel() }
                    if next == .active, book.server != nil || !book.name.isEmpty, book.panel == nil {
                        Task { await book.run { try await book.refresh() } }
                    }
                }
        }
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
                layout {
                    if showList {
                        Library(wide: wide, lift: lift)
                            .disabled(book.draft != nil)
                            .opacity(book.draft == nil ? 1 : 0.64)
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
                // The voice card sits at the foot of the screen, on one side of
                // an open fold and never across it.
                .overlay(alignment: .bottom) {
                    if voice.open {
                        VoiceCard()
                            .padding(.horizontal, 12).padding(.bottom, 10)
                            .frame(maxWidth: .infinity)
                            // Beside the list, over the page it is about.
                            .padding(.leading, wide && !stacked && showList
                                     ? (fold?.trailing ?? min(320, max(246, area.size.width * 0.30)) + 1) : 0)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(animation, value: voice.phase)
                // A note being written is saved whole: voice does not add to the vault under it.
                .onChange(of: book.draft == nil) { _, closed in if !closed { voice.cancel() } }
                .toolbar {
                    ToolbarItemGroup(placement: .topBarLeading) {
                        if book.draft == nil && (!wide || fold == nil) {
                            Button(showList ? (wide ? "Hide notes" : "Show note") : "Show notes", systemImage: showList && !wide ? "chevron.right" : "sidebar.left") {
                                if wide { book.hideSidebar.toggle() }
                                else { book.reading.toggle() }
                            }.disabled(showList && book.selected == nil)
                        }
                        if book.draft == nil && showPage && book.canGoBack {
                            Button("Back", systemImage: "chevron.left") {
                                Task { await book.run { try await book.back() } }
                            }
                        }
                    }
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if book.draft == nil && showPage, let note = book.selected {
                            Button("Edit note", systemImage: "pencil") { book.edit(note) }
                            options(note)
                        }
                    }
                    if !showList && book.draft == nil {
                        ToolbarItemGroup(placement: .bottomBar) {
                            Button("Today", systemImage: "calendar") {
                                Task { await book.run { try await book.today() } }
                            }
                            Spacer()
                            Button("Search", systemImage: "magnifyingglass") {
                                book.hideSidebar = false
                                if !wide { book.reading = false }
                                book.searchRequested = true
                            }
                            Spacer()
                            VoiceButton()
                            Spacer()
                            Button("New note", systemImage: "square.and.pencil") { book.edit(nil) }
                        }
                    }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .background(theme.panel.ignoresSafeArea())
        }
        .disabled(book.busy)
        .foregroundStyle(theme.ink)
        .overlay(alignment: .top) {
            if book.busy { ProgressView().padding(6).background(.regularMaterial, in: Capsule()) }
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

    private func options(_ note: Note) -> some View {
        Menu {
            ShareLink(item: note.title + "\n\n" + note.body)
            Button("Copy Markdown", systemImage: "doc.on.doc") { UIPasteboard.general.string = note.body }
            Button("Refresh", systemImage: "arrow.clockwise") { Task { await book.run { try await book.refresh() } } }
            AppearanceMenu()
            Button("Server", systemImage: "desktopcomputer") { book.panel = .connection }
            Button(book.server == nil ? "Delete sample note" : "Move to Trash", systemImage: "trash", role: .destructive) {
                removing = note
            }
        } label: { Label("More options", systemImage: "ellipsis") }
    }
}

/// Opens the microphone, or ends the recording that is under way.
struct VoiceButton: View {
    @Environment(Voice.self) private var voice
    @Environment(\.cortex) private var theme

    var body: some View {
        let live = voice.phase == .listening || voice.phase == .opening
        Button(live ? "Finish speaking" : "Speak", systemImage: live ? "mic.fill" : "mic") {
            Task { await voice.press() }
        }
        .foregroundStyle(live ? theme.accent : theme.ink)
        .accessibilityHint(live ? "Saves what you said to \(voice.place)" : "Says a thought into \(voice.place)")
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
