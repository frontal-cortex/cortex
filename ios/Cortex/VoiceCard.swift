import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

// Capture on the phone: the desktop's voice card (src/components/Shell/VoicePanel.tsx)
// in native controls, with a photograph, a file or typed words where a phone
// has them to give. On one column it is a sheet that comes up over the lower
// half of the screen and is swiped away; beside the list, the page becomes it.
// Either way it is one centred column: what is happening, what it is about,
// what goes with it, and the actions.

/// The sheet a closed phone shows. Swiping it down is Cancel.
struct VoiceSheet: View {
    @Environment(Voice.self) private var voice
    @Environment(\.cortex) private var theme

    /// How tall what is on the sheet is, at the reader's text size.
    @State private var needed: CGFloat = 0

    private var asking: Bool { if case .asking = voice.phase { true } else { false } }
    private var reading: Bool {
        if case .result(let outcome) = voice.phase { return outcome.stays }
        return asking
    }
    /// About half the screen, and more when what it shows is taller than that:
    /// large text, a second line, a row of attachments.
    private var fit: PresentationDetent {
        .height(max(needed, Self.screen * 0.5))
    }
    /// How tall the screen in use is.
    static var screen: CGFloat {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.screen.bounds.height }.first ?? 680
    }

    var body: some View {
        VoiceStage(sheet: true)
            // Typing is done over a keyboard, which needs the whole screen;
            // a row of attachments needs a little more than half.
            .presentationDetents(voice.fixing != nil || voice.phase == .writing ? [.large]
                                 // An answer can be long: the sheet can be pulled up to read it.
                                 : reading ? [fit, .large] : [fit])
            .onPreferenceChange(Fit.self) { needed = $0 }
            .presentationDragIndicator(.visible)
            .presentationBackground(theme.panel)
    }
}

/// The height a sheet needs to show the whole of what is on it.
private struct Fit: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

struct VoiceStage: View {
    /// A sheet keeps its actions at the foot, under the thumb; a pane centres everything.
    let sheet: Bool
    @Environment(Voice.self) private var voice
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    @FocusState private var typing: Bool
    @State private var camera = false
    @State private var photos = false
    @State private var files = false
    @State private var chosen: [PhotosPickerItem] = []
    /// Something chosen that could not be attached.
    @State private var trouble: String?
    /// How tall the words and the actions are, for a sheet to fit itself to.
    @State private var upper: CGFloat = 0
    @State private var lower: CGFloat = 0
    /// The sheet has been pulled, or has grown, up to where the clock and the island are.
    @State private var high = false
    private static let top: CGFloat = 26, foot: CGFloat = 4, between: CGFloat = 14, side: CGFloat = 24

    var body: some View {
        GeometryReader { area in
            // Half a screen, or the lower half of a phone folded flat, takes the smaller drawing.
            let roomy = !sheet && area.size.height >= 460
            Group {
                switch voice.phase {
                case .idle: EmptyView()
                case .opening, .listening, .paused: listening(roomy).transition(.opacity)
                case .writing: writing(roomy).transition(.opacity)
                case .working(let title, let heard): working(title, heard, roomy).transition(.opacity)
                case .asking(let heard, let steps): asking(heard, steps, roomy).transition(.opacity)
                case .result(let outcome): result(outcome, roomy).transition(.opacity)
                }
            }
            .padding(.top, sheet ? Self.top : 20).padding(.bottom, sheet ? Self.foot : 20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: step)
        }
        .overlay(alignment: .topTrailing) { close }
        .preference(key: Fit.self, value: sheet && upper > 0 ? Self.top + upper + Self.between + lower + Self.foot : 0)
        // A half sheet lies over the toolbar, so the room kept for it at the side is
        // the sheet's to use. The clock and the island are in the top third of that
        // side: a sheet that reaches them keeps clear, as does one typed into.
        .onGeometryChange(for: Bool.self) { $0.frame(in: .global).minY < VoiceSheet.screen / 3 } action: { high = $0 }
        .ignoresSafeArea(.container, edges: sheet && !high && voice.fixing == nil && voice.phase != .writing ? .horizontal : [])
        .photosPicker(isPresented: $photos, selection: $chosen,
                      maxSelectionCount: max(1, Voice.mostAttachments - voice.attachments.count), matching: .images)
        .fileImporter(isPresented: $files, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { attach(urls) }
        }
        .fullScreenCover(isPresented: $camera) {
            Camera { image in
                if let data = image.flatMap(Picture.shrunk) { voice.add(Attachment(name: "Photo.jpg", data: data)) }
            }
            .ignoresSafeArea()
        }
        .onChange(of: chosen) { _, items in
            guard !items.isEmpty else { return }
            chosen = []
            Task { await attach(items) }
        }
        // Asked for from the capture button, before this was on screen.
        .task(id: voice.wants) {
            guard let want = voice.wants else { return }
            // A sheet that is still coming up cannot put a picker over itself yet.
            if sheet { try? await Task.sleep(for: .milliseconds(550)) }
            guard !Task.isCancelled, voice.wants == want else { return }
            voice.wants = nil
            switch want {
            case .camera: camera = true
            case .photos: photos = true
            case .file: files = true
            }
        }
        // The microphone is put down while something is chosen, and picked up after.
        .onChange(of: camera || photos || files) { _, choosing in
            if choosing {
                trouble = nil
                voice.pause()
            } else { Task { await voice.resume() } }
        }
        .foregroundStyle(theme.ink)
        .background(theme.panel)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Voice")
        .onChange(of: voiceOver, initial: true) { _, on in voice.closesByItself = !on }
        .onChange(of: announcement) { _, text in
            if !text.isEmpty { AccessibilityNotification.Announcement(text).post() }
        }
    }

    /// Which of the three drawings is up: one fades into the next.
    private var step: Int {
        switch voice.phase {
        case .idle: 0
        case .opening, .listening, .paused: 1
        case .working: 2
        case .result: 3
        case .writing: 4
        case .asking: 5
        }
    }

    /// What a screen reader is told when the stage changes.
    private var announcement: String {
        switch voice.phase {
        case .idle, .opening, .paused: ""
        case .listening: "Listening"
        case .writing: voice.notice ?? ""
        case .working(let title, _): title
        // Each new thing it does is said, the latest only.
        case .asking(_, let steps): steps.last ?? "Asking Claude"
        case .result(let outcome): [outcome.title, outcome.detail].compactMap { $0 }.joined(separator: ". ")
        }
    }

    // ── Listening ───────────────────────────────────────────────────────────

    private func listening(_ roomy: Bool) -> some View {
        let open = voice.phase == .listening
        let paused = voice.phase == .paused
        let meter = voice.meter
        return column(.listening(open ? meter.level : 0), paused ? "Paused" : "Listening",
                      paused ? "Listening goes on when you are back." : !open ? "Opening the microphone."
                        : meter.unheard ? "I can’t hear anything yet. Check the microphone."
                        : voice.detached ? "Your computer can’t be reached. What you say is kept on this phone and sent when it can be."
                        : voice.answering ? "Say your answer."
                        : voice.following != nil ? "Say what comes next. It goes on from “\(voice.following?.line ?? "")”."
                        : voice.assisted ? "Say a thought, a question or something to do. Claude takes it from there."
                        : "Say a thought. It goes to \(voice.place).", roomy) {
            VStack(spacing: roomy ? 10 : 6) {
                Wave(meter: meter, frozen: paused, height: roomy ? 84 : 52)
                Text(clock(meter.seconds)).font(roomy ? .title3 : .callout).monospacedDigit().foregroundStyle(theme.muted)
                    .accessibilityLabel("\(Int(meter.seconds)) seconds")
            }
            extras(roomy) {
                Tool("Type instead", "keyboard") { voice.write() }
            }
        } actions: {
            Button("Cancel") { voice.cancel() }
                .buttonStyle(CardButton(.secondary)).keyboardShortcut(.cancelAction)
            if paused {
                Button("Go on") { Task { await voice.resume() } }.buttonStyle(CardButton(.primary, wide: true))
            } else {
                Button("Finish") { Task { await voice.finish() } }
                    .buttonStyle(CardButton(.primary, wide: true)).disabled(!open)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityHint(voice.detached ? "Stops listening and keeps what you said on this phone"
                                       : voice.assisted ? "Stops listening and hands what you said to Claude" : "Stops listening and saves what you said")
            }
        }
    }

    // ── Writing ─────────────────────────────────────────────────────────────

    private func writing(_ roomy: Bool) -> some View {
        @Bindable var voice = voice
        let sub = voice.detached ? "Your computer can’t be reached. This is kept on this phone and sent when it can be."
            : voice.answering ? "Your answer goes to Claude."
            : voice.following != nil ? "Claude goes on from “\(voice.following?.line ?? "")”."
            : voice.assisted ? "Claude takes it from there. Start with “note” to only save the words." : "It goes to \(voice.place)."
        let title = voice.answering ? "Type your answer" : voice.following != nil ? "Continue with Claude" : "Write it down"
        return column(nil, title, voice.notice ?? sub, roomy, latest: true) {
            TextField(voice.following != nil ? "What comes next" : voice.assisted ? "A thought, a question, something to do" : "A thought, a reminder, a caption", text: $voice.draft, axis: .vertical)
                .lineLimit(2...6).focused($typing)
                .padding(.horizontal, 12).padding(.vertical, 11)
                .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).stroke(theme.accent, lineWidth: 1.5) }
                .onAppear { typing = true }
            extras(roomy) {
                // Speaking starts the words again, so it is offered before any are typed.
                if voice.draft.trimmed.isEmpty, voice.notice == nil {
                    Tool("Speak instead", "mic") { Task { await voice.start() } }
                }
            }
        } actions: {
            Button("Cancel") { voice.cancel() }
                .buttonStyle(CardButton(.secondary)).keyboardShortcut(.cancelAction)
            Button(voice.detached ? "Keep" : voice.assisted && !Capture.noted(voice.draft) || voice.directed ? "Send" : "Save") { Task { await voice.saveTyped() } }
                .buttonStyle(CardButton(.primary, wide: true))
                .disabled(voice.draft.trimmed.isEmpty && voice.attachments.isEmpty)
        }
    }

    // ── What goes with it ───────────────────────────────────────────────────

    /// What is attached, and the ways to attach more or to change how the words are given.
    @ViewBuilder private func extras<Other: View>(_ roomy: Bool, @ViewBuilder other: () -> Other) -> some View {
        if !voice.attachments.isEmpty {
            let row = HStack(spacing: 12) {
                ForEach(voice.attachments) { item in
                    Thumb(item: item) { voice.remove(item.id) }
                }
            }
            .padding(.top, 8).padding(.horizontal, 8)
            // In the middle while they fit, and a row to scroll when they do not.
            ViewThatFits(in: .horizontal) {
                row
                ScrollView(.horizontal) { row }.scrollIndicators(.hidden)
            }
            .padding(.top, roomy ? 18 : 10)
        }
        if let trouble {
            Text(trouble).font(.footnote).foregroundStyle(theme.late).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true).padding(.top, 8)
        }
        HStack(spacing: roomy ? 16 : 12) {
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Tool("Take a photo", "camera") { camera = true }.disabled(voice.full)
            }
            Tool("Choose a photo", "photo.on.rectangle") { photos = true }.disabled(voice.full)
            Tool("Attach a file", "paperclip") { files = true }.disabled(voice.full)
            other()
        }
        .padding(.top, roomy ? 20 : 12)
    }

    private func attach(_ items: [PhotosPickerItem]) async {
        for item in items {
            guard let data = try? await item.loadTransferable(type: Data.self),
                  let small = UIImage(data: data).flatMap(Picture.shrunk) else {
                trouble = "A photo couldn’t be read."
                continue
            }
            voice.add(Attachment(name: "Photo.jpg", data: small))
        }
    }

    private func attach(_ urls: [URL]) {
        for url in urls {
            let allowed = url.startAccessingSecurityScopedResource()
            defer { if allowed { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
                trouble = "“\(url.lastPathComponent)” couldn’t be read."
                continue
            }
            // A picture in a form only a phone reads is sent as one any note shows.
            if ["heic", "heif"].contains(url.pathExtension.lowercased()), let small = UIImage(data: data).flatMap(Picture.shrunk) {
                voice.add(Attachment(name: url.deletingPathExtension().lastPathComponent + ".jpg", data: small))
            } else if data.count > Attachment.largest {
                trouble = "“\(url.lastPathComponent)” is over 25 MB, which is more than a capture takes."
            } else {
                voice.add(Attachment(name: url.lastPathComponent, data: data))
            }
        }
    }

    // ── Working ─────────────────────────────────────────────────────────────

    private func working(_ title: String, _ heard: String?, _ roomy: Bool) -> some View {
        column(.busy, title, heard == nil ? "Turning what you said into words." : nil, roomy) {
            if let heard {
                if !heard.isEmpty { quote(heard, roomy) }
            } else {
                // What was said stays drawn, greyed, while it is turned into words.
                Wave(meter: voice.meter, frozen: true, height: roomy ? 84 : 52)
            }
        } actions: {
            if heard == nil {
                // The words are not written yet: this throws them away.
                Button("Discard") { voice.cancel() }
                    .buttonStyle(CardButton(.secondary, wide: true)).keyboardShortcut(.cancelAction)
            }
        }
    }

    // ── The assistant at work ───────────────────────────────────────────────

    private func asking(_ heard: String, _ steps: [String], _ roomy: Bool) -> some View {
        // The computer names the model it is running on as its first step.
        let named = steps.first { $0.hasPrefix("Asking ") }
        let doing = steps.filter { $0 != named }
        // A reply whose computer has stopped answering is not shown as work going on.
        let lost = voice.lost
        return column(.busy, lost ? "Your computer can’t be reached" : named ?? "Asking Claude",
                      lost ? "Claude may still be working on this. What it comes to is in the conversation when your computer is back."
                        : doing.isEmpty ? "This can take a minute. It carries on if you put this away or leave the app." : nil, roomy, latest: true) {
            VStack(spacing: roomy ? 14 : 10) {
                if !heard.isEmpty { quote(heard, roomy) }
                if !doing.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(Array(doing.enumerated()), id: \.offset) { index, step in
                            let latest = index == doing.count - 1
                            Label(step, systemImage: latest ? "circle.dotted" : "checkmark")
                                .font(.footnote).foregroundStyle(latest ? theme.ink : theme.muted).lineLimit(1)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 10))
                }
            }
        } actions: {
            // What it has written by then is kept, and shown with its Undo.
            Button(lost ? "Stop waiting" : "Stop") { if lost { voice.stopWaiting() } else { voice.stop() } }
                .buttonStyle(CardButton(.secondary, wide: !sheet)).keyboardShortcut(.cancelAction)
                .disabled(steps == ["Stopping"])
            // It goes on out of sight, and the answer comes back here.
            Button("Run in background") { voice.close() }
                .buttonStyle(CardButton(.primary, wide: true))
                .accessibilityHint("Claude carries on, and the answer comes back when it is ready")
        }
    }

    // ── Result ──────────────────────────────────────────────────────────────

    @ViewBuilder private func result(_ outcome: Voice.Outcome, _ roomy: Bool) -> some View {
        let mark: Orb.Mark = outcome.tone == .done ? .done : outcome.tone == .problem ? .problem : outcome.tone == .kept ? .kept : .info
        if let draft = voice.fixing, let capture = outcome.capture {
            column(nil, "Fix what was heard", "The line in \(voice.place) is replaced.", roomy, latest: true) {
                TextField("What you said", text: Binding(get: { draft }, set: { voice.fixing = $0 }), axis: .vertical)
                    .lineLimit(1...4).focused($typing).submitLabel(.done)
                    .padding(.horizontal, 12).padding(.vertical, 11)
                    .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).stroke(theme.accent, lineWidth: 1.5) }
                    .onSubmit { Task { await voice.fix(capture, to: draft) } }
                    .onAppear { typing = true }
            } actions: {
                Button("Cancel") { voice.fixing = nil }.buttonStyle(CardButton(.secondary))
                Button("Redo with this") { Task { await voice.fix(capture, to: draft) } }
                    .buttonStyle(CardButton(.primary, wide: true))
                    .disabled(draft.trimmed.isEmpty || draft.trimmed == capture.text)
            }
        } else {
            column(mark, outcome.title, outcome.detail, roomy, long: outcome.stays) {
                if let heard = outcome.heard, !heard.isEmpty {
                    // The words can be read again, and pressed to correct them.
                    Button { if outcome.capture != nil { voice.fixing = heard } } label: {
                        VStack(spacing: 6) {
                            quote(heard, roomy)
                            if outcome.capture != nil {
                                Label("Fix a word", systemImage: "pencil").font(.footnote.weight(.medium)).foregroundStyle(theme.link)
                            }
                        }
                        .frame(maxWidth: .infinity).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(outcome.capture == nil)
                    .accessibilityLabel("Heard: \(heard)")
                    .accessibilityHint(outcome.capture == nil ? "" : "Corrects a word that was heard wrong")
                }
                if let talk = outcome.talk {
                    // Everything asked and answered before this, with a place to type what comes next.
                    Button {
                        voice.handOver()
                        book.showTalk(talk)
                    } label: {
                        Label("Open the conversation", systemImage: "text.bubble").font(.subheadline.weight(.semibold)).foregroundStyle(theme.link)
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Shows everything asked and answered in it, and lets you go on by typing")
                }
            } actions: {
                if outcome.typeable {
                    Button("Type instead") { voice.write() }.buttonStyle(CardButton(.secondary, wide: true))
                }
                if let capture = outcome.capture {
                    Button("Undo") { Task { await voice.undo(capture) } }.buttonStyle(CardButton(.secondary, wide: true))
                        .accessibilityHint("Takes the line back out of \(voice.place)")
                }
                if outcome.request != nil {
                    Button("Undo") { Task { await voice.revert(outcome) } }.buttonStyle(CardButton(.secondary, wide: true))
                        .accessibilityHint("Takes back everything this request changed")
                }
                if let note = outcome.note {
                    Button("Open the note") {
                        voice.cancel()
                        Task { await book.run { try await book.open(note) } }
                    }
                    .buttonStyle(CardButton(.primary, wide: true)).keyboardShortcut(.defaultAction)
                } else if let action = outcome.action {
                    Button { perform(action) } label: {
                        if case .speak = action { Label(action.label, systemImage: "mic") } else { Text(action.label) }
                    }
                    .buttonStyle(CardButton(outcome.capture != nil ? .secondary : .primary, wide: true))
                    .keyboardShortcut(outcome.capture != nil ? nil : .defaultAction)
                }
            }
        }
    }

    private func perform(_ action: Voice.Action) {
        switch action {
        case .connect:
            voice.cancel()
            book.panel = .connection
        case .settings:
            voice.cancel()
            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        default: Task { await voice.perform(action) }
        }
    }

    // ── Parts ───────────────────────────────────────────────────────────────

    /// The one shape every state has: a mark, what it says, what it is about, the actions.
    private func column<Middle: View, Actions: View>(
        _ mark: Orb.Mark?, _ title: String, _ sub: String?, _ roomy: Bool, long: Bool = false, latest: Bool = false,
        @ViewBuilder middle: () -> Middle, @ViewBuilder actions: () -> Actions
    ) -> some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            // What it says is as tall as it is while there is room for it. With
            // less room than that (a long answer, large text, a keyboard) it
            // scrolls, and the actions under it stay where they are.
            Reading(latest: latest) {
                VStack(spacing: 0) {
                    if let mark { Orb(mark: mark, size: roomy ? 64 : 40).padding(.bottom, roomy ? 18 : 10) }
                    VStack(spacing: 4) {
                        // An answer is a sentence, not a label: it is set smaller and read in full.
                        Text(title).font(theme.font(long ? (roomy ? 24 : 20) : (roomy ? 30 : 23), .title2, bold: true)).foregroundStyle(theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        if let sub {
                            Text(sub).font(roomy || long ? .body : .subheadline).foregroundStyle(long ? theme.prose : theme.muted)
                                .lineLimit(long ? nil : 4)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .multilineTextAlignment(.center)
                    .accessibilityElement(children: .combine)
                    middle().padding(.top, roomy ? 26 : 14)
                }
                .padding(.horizontal, Self.side)
                .frame(maxWidth: 440)
                .frame(maxWidth: .infinity)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { upper = $0 }
            }
            .frame(maxHeight: upper > 0 ? upper.rounded(.up) : nil)
            // It has the room before the gaps around it do.
            .layoutPriority(1)
            // A sheet's actions stay at its foot however little is above them.
            if sheet { Spacer(minLength: Self.between) } else { Color.clear.frame(height: roomy ? 30 : 16) }
            VStack(spacing: 0) {
                HStack(spacing: 10) { actions() }
                fuse.frame(height: 2).padding(.top, 10)
            }
            .padding(.horizontal, Self.side)
            .frame(maxWidth: 440)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { lower = $0 }
            if !sheet { Spacer(minLength: 0) }
        }
        .frame(maxWidth: .infinity)
    }

    private func quote(_ heard: String, _ roomy: Bool) -> some View {
        Text("“\(heard)”").font(roomy ? .title3 : .body).foregroundStyle(theme.prose)
            .multilineTextAlignment(.center).lineLimit(4).fixedSize(horizontal: false, vertical: true)
    }

    /// A result is closed here, by swiping a sheet down, or by itself.
    @ViewBuilder private var close: some View {
        if case .result = voice.phase, voice.fixing == nil {
            Button { voice.cancel() } label: {
                Image(systemName: "xmark").font(.footnote.weight(.bold)).foregroundStyle(theme.muted)
                    .frame(width: 30, height: 30).background(theme.ink.opacity(0.08), in: Circle())
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Close").keyboardShortcut(.cancelAction)
            .padding(.top, sheet ? 6 : 8).padding(.trailing, 8)
        }
    }

    /// A thin line under the actions that runs out as a result closes. Its
    /// place is kept when there is none, so nothing moves when it starts.
    @ViewBuilder private var fuse: some View {
        if let closing = voice.closing { Fuse(seconds: closing.seconds).id(closing.id) } else { Color.clear }
    }

    private func clock(_ seconds: Double) -> String {
        String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
    }
}

// ── Holding the capture button ──────────────────────────────────────────────

/// A hold on the capture button. Holding it talks; letting go saves. While it
/// is held the other ways to capture come out beside it, nearest first, and
/// the finger slides onto one to take it.
///
/// The button is the system's own (a toolbar gives no gesture to SwiftUI), so
/// the hold is a recogniser that takes a touch landing on the control the
/// system drew for it, known by the picture it shows. A tap is still the button's. If the
/// control is ever not found, the button works as a button and only the hold
/// is missing.
@MainActor @Observable
final class Reach: NSObject, UIGestureRecognizerDelegate {
    static let capturing = "Capture"
    static let finishing = "Finish speaking"
    /// The button while Claude works out of sight. A press shows it; it is not held.
    static let working = "Claude is working"
    /// The button while what Claude came to waits to be read. A press shows it.
    static let answered = "Claude has answered"

    enum Choice: Equatable {
        case camera, photos, keyboard, file

        var symbol: String {
            switch self {
            case .camera: "camera.fill"
            case .photos: "photo.on.rectangle"
            case .keyboard: "keyboard"
            case .file: "paperclip"
            }
        }
        var name: String {
            switch self {
            case .camera: "Camera"
            case .photos: "Photo"
            case .keyboard: "Type"
            case .file: "File"
            }
        }
        var release: String {
            switch self {
            case .camera: "Release to take a photo"
            case .photos: "Release to choose a photo"
            case .keyboard: "Release to type"
            case .file: "Release to attach a file"
            }
        }
    }

    /// Nearest the button first: the camera, or the photo library where there is none.
    static let offered: [Choice] = [UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photos, .keyboard, .file]

    @ObservationIgnored weak var voice: Voice?
    private static let holding = "cortex.capture.hold"
    /// The button under the press in hand.
    @ObservationIgnored private weak var button: UIView?

    /// The button, on the screen.
    var anchor = CGRect.zero
    /// The button stands in a bar along the foot, with other buttons beside
    /// it: the choices come out above them.
    var raised = false
    var finger = CGPoint.zero
    var pressing = false
    /// Held long enough, or slid far enough, for the choices to be out.
    var active = false
    var choice: Choice?

    var home: CGPoint { CGPoint(x: anchor.midX, y: anchor.midY) }
    var onButton: Bool { hypot(finger.x - home.x, finger.y - home.y) < 46 }

    func spot(_ index: Int) -> CGPoint {
        CGPoint(x: anchor.midX - (raised ? 0 : 72) - CGFloat(index) * 70, y: anchor.midY - (raised ? 78 : 0))
    }

    /// The choice under the finger, if it is on one.
    func pick() -> Choice? {
        Self.offered.indices.first { hypot(finger.x - spot($0).x, finger.y - spot($0).y) < 38 }.map { Self.offered[$0] }
    }

    /// Listens for the capture button being held. The system draws that
    /// button again whenever the toolbar changes, so the hold is put on the
    /// window, which stays, and takes only a touch that lands on the button.
    func attach() {
        for window in UIApplication.shared.connectedScenes.flatMap({ ($0 as? UIWindowScene)?.windows ?? [] })
        where window.gestureRecognizers?.contains(where: { $0.name == Self.holding }) != true {
            let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
            hold.name = Self.holding
            hold.minimumPressDuration = 0.22
            // The finger travels to a choice: that is not the hold failing.
            hold.allowableMovement = 10_000
            hold.delegate = self
            window.addGestureRecognizer(hold)
        }
    }

    nonisolated func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        MainActor.assumeIsolated {
            let pictures = capturePictures(in: recognizer.view as? UIWindow)
            var view = touch.view
            while let at = view {
                if at is UIControl, isCapture(at, pictures) {
                    button = at
                    return true
                }
                view = at.superview
            }
            return false
        }
    }

    /// The pictures on the toolbar's capture item, as it stands now. The
    /// system gives the control it draws no name unless a screen reader is
    /// running, but it draws it with the item's own picture.
    private func capturePictures(in window: UIWindow?) -> [UIImage] {
        var found: [UIImage] = []
        func look(_ controller: UIViewController?) {
            guard let controller else { return }
            if let stack = controller as? UINavigationController {
                for item in (stack.topViewController?.toolbarItems ?? []) + (stack.toolbar.items ?? [])
                where item.title == Self.capturing || item.title == Self.finishing {
                    if let picture = item.image { found.append(picture) }
                }
            }
            controller.children.forEach(look)
            look(controller.presentedViewController)
        }
        look(window?.rootViewController)
        return found
    }

    private func isCapture(_ control: UIView, _ pictures: [UIImage]) -> Bool {
        if let name = control.accessibilityLabel, name == Self.capturing || name == Self.finishing { return true }
        guard !pictures.isEmpty else { return false }
        func shows(_ view: UIView, _ depth: Int) -> Bool {
            if let picture = (view as? UIImageView)?.image, pictures.contains(where: { $0 === picture || $0.isEqual(picture) }) { return true }
            return depth < 4 && view.subviews.contains { shows($0, depth + 1) }
        }
        return shows(control, 0)
    }

    nonisolated func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }

    @objc private func held(_ hold: UILongPressGestureRecognizer) {
        guard let voice, let window = hold.view else { return }
        // In the window, which is turned with the phone, as everything drawn is.
        finger = hold.location(in: window)
        switch hold.state {
        case .began:
            guard let button else { return }
            anchor = button.convert(button.bounds, to: window)
            choice = nil
            pressing = true
            // A capture already under way is only ever finished from here.
            guard voice.phase == .idle || { if case .result = voice.phase { true } else { false } }() else { return }
            voice.held = true
            active = true
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            Task {
                voice.afresh()
                await voice.start()
            }
        case .changed:
            guard active else { return }
            let under = pick()
            if under != choice {
                choice = under
                UISelectionFeedbackGenerator().selectionChanged()
            }
        case .ended, .cancelled, .failed:
            guard pressing else { return }
            let chosen = choice, home = onButton, out = active
            pressing = false
            active = false
            choice = nil
            guard out else {
                if home, hold.state == .ended { Task { await voice.press() } }
                return
            }
            voice.held = false
            // A computer that cannot hear turned this into typing while it was held.
            // What is typed takes a photo or a file as well, so one let go on is still opened.
            let typed = voice.phase == .writing
            // Something else came up while it was held (no computer, no microphone): that is shown.
            guard voice.phase == .listening || voice.phase == .opening || typed else { return }
            switch chosen {
            case .keyboard: if !typed { voice.write() }
            case .camera: ask(.camera, of: voice)
            case .photos: ask(.photos, of: voice)
            case .file: ask(.file, of: voice)
            // Let go on the button: said and done. Anywhere else, it keeps listening.
            case nil: if home, hold.state == .ended, !typed { Task { await voice.finish() } }
            }
        default: break
        }
    }

    private func ask(_ want: Voice.Want, of voice: Voice) {
        // What was said while it was held is kept, and gone on from afterwards.
        voice.pause()
        voice.wants = want
    }
}

/// The choices beside a held capture button. Nothing here takes a touch: the
/// finger that is down still belongs to the button.
struct ReachChoices: View {
    @Environment(Reach.self) private var reach
    @Environment(Voice.self) private var voice
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let first = reach.spot(0), last = reach.spot(Reach.offered.count - 1)
        ZStack {
            Color.black.opacity(0.36)
            // The tray the choices sit in, coming out from the button.
            RoundedRectangle(cornerRadius: 30)
                .fill(theme.panel)
                .overlay { RoundedRectangle(cornerRadius: 30).stroke(theme.border.mix(with: theme.ink, by: 0.12)) }
                .shadow(color: .black.opacity(0.3), radius: 14, y: 6)
                .frame(width: first.x - last.x + 84, height: 100)
                .position(x: (first.x + last.x) / 2, y: first.y + 8)
            // The button itself, lit, with a halo that follows the voice.
            Circle().fill(theme.accent.opacity(0.22)).frame(width: 64, height: 64)
                .scaleEffect(1 + CGFloat(voice.meter.level) * 0.5)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.26), value: voice.meter.level)
                .position(reach.home)
            Circle().fill(reach.choice == nil && reach.onButton ? theme.accent : theme.sidebar).frame(width: 54, height: 54)
                .overlay {
                    Image(systemName: "mic.fill").font(.system(size: 21, weight: .semibold))
                        .foregroundStyle(reach.choice == nil && reach.onButton ? theme.onAccent : theme.muted)
                }
                .position(reach.home)
            ForEach(Reach.offered.indices, id: \.self) { index in
                let choice = Reach.offered[index]
                let chosen = reach.choice == choice
                VStack(spacing: 5) {
                    Image(systemName: choice.symbol).font(.system(size: 21, weight: .medium))
                        .foregroundStyle(chosen ? theme.onAccent : theme.ink)
                        .frame(width: 56, height: 56)
                        .background(chosen ? theme.accent : theme.ink.opacity(0.09), in: Circle())
                        .scaleEffect(chosen ? 1.14 : 1)
                    Text(choice.name).font(.caption2.weight(.semibold)).foregroundStyle(chosen ? theme.ink : theme.muted)
                }
                // The circle, not the label under it, sits on the spot.
                .offset(y: 10)
                .position(reach.spot(index))
                .animation(reduceMotion ? nil : .spring(duration: 0.2), value: chosen)
            }
            // What letting go does now, over the row.
            HStack(spacing: 8) {
                if reach.choice == nil && reach.onButton {
                    Text(clock).monospacedDigit().foregroundStyle(theme.muted)
                }
                Text(reach.choice?.release ?? (reach.onButton ? (voice.detached ? "Release to keep on this phone" : voice.assisted ? "Release to send" : "Release to save")
                                              : "Release to keep listening"))
            }
            .font(.footnote.weight(.semibold)).foregroundStyle(theme.ink)
            .padding(.horizontal, 14).frame(height: 36)
            .background(theme.panel, in: Capsule())
            .overlay { Capsule().stroke(theme.border.mix(with: theme.ink, by: 0.12)) }
            .fixedSize()
            .position(x: (first.x + last.x) / 2, y: first.y - 70)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var clock: String {
        let seconds = Int(voice.meter.seconds)
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }
}

/// What a stage says, in a room that may be shorter than it is. Then it
/// scrolls, and fades out at an edge it runs on past, so it is seen to go on.
private struct Reading<Content: View>: View {
    /// The end of it is the part to see: the latest thing Claude is doing, the words being typed.
    let latest: Bool
    @ViewBuilder let content: Content
    @State private var above = false
    @State private var below = false
    @State private var place = ScrollPosition()

    var body: some View {
        ScrollView { content }
            .scrollPosition($place)
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicatorsFlash(onAppear: true)
            .defaultScrollAnchor(latest ? .bottom : nil)
            .onScrollGeometryChange(for: [Bool].self) { at in
                [at.contentOffset.y > 1, at.contentOffset.y + at.containerSize.height < at.contentSize.height - 1]
            } action: { _, hidden in
                above = hidden[0]
                below = hidden[1]
            }
            // A keyboard coming or going, or one more line, leaves the end where it was: in sight.
            .onScrollGeometryChange(for: [CGFloat].self) { [$0.containerSize.height, $0.contentSize.height] } action: { _, _ in
                if latest { place.scrollTo(edge: .bottom) }
            }
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(colors: [.black.opacity(above ? 0 : 1), .black], startPoint: .top, endPoint: .bottom).frame(height: 18)
                    Color.black
                    LinearGradient(colors: [.black, .black.opacity(below ? 0 : 1)], startPoint: .top, endPoint: .bottom).frame(height: 18)
                }
            }
    }
}

/// A round button for a way to add to the capture.
private struct Tool: View {
    let title: String
    let symbol: String
    let action: () -> Void
    @Environment(\.cortex) private var theme
    @Environment(\.isEnabled) private var enabled

    init(_ title: String, _ symbol: String, action: @escaping () -> Void) {
        self.title = title
        self.symbol = symbol
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 18, weight: .medium))
                .foregroundStyle(enabled ? theme.ink : theme.muted.opacity(0.5))
                .frame(width: 46, height: 46).background(theme.ink.opacity(0.09), in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
}

/// One thing attached: the picture, or the file's name, with a way to drop it.
private struct Thumb: View {
    let item: Attachment
    let remove: () -> Void
    @Environment(\.cortex) private var theme
    @State private var picture: UIImage?

    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFill()
            } else {
                VStack(spacing: 3) {
                    Image(systemName: item.image ? "photo" : "doc").font(.system(size: 17)).foregroundStyle(theme.muted)
                    Text((item.name as NSString).pathExtension.uppercased()).font(.caption2.weight(.semibold))
                        .foregroundStyle(theme.muted).lineLimit(1)
                }
            }
        }
        .frame(width: 56, height: 56)
        .background(theme.ink.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay { RoundedRectangle(cornerRadius: 10).stroke(theme.border) }
        .overlay(alignment: .topTrailing) {
            Button(action: remove) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(theme.panel)
                    .frame(width: 20, height: 20).background(theme.ink, in: Circle())
                    .frame(width: 34, height: 34).contentShape(Rectangle())
            }
            .buttonStyle(.plain).offset(x: 13, y: -13)
            .accessibilityLabel("Remove \(item.name)")
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(item.name)
        .task {
            guard item.image, picture == nil else { return }
            let data = item.data
            picture = await Task.detached { UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 168, height: 168)) }.value
        }
    }
}

enum Picture {
    /// A photograph as any note can show it and a phone's network can send
    /// it: a JPEG no longer than 2,560 points on its long side.
    static func shrunk(_ image: UIImage) -> Data? {
        let long = max(image.size.width, image.size.height)
        guard long > 0 else { return nil }
        let scale = min(1, 2560 / long)
        let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }.jpegData(compressionQuality: 0.85)
    }
}

/// The phone's camera, for one photograph.
private struct Camera: UIViewControllerRepresentable {
    let taken: (UIImage?) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let owner: Camera
        init(_ owner: Camera) { self.owner = owner }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            owner.taken(info[.originalImage] as? UIImage)
            owner.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            owner.dismiss()
        }
    }
}

private struct Fuse: View {
    let seconds: Double
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var left: CGFloat = 1

    var body: some View {
        Capsule().fill(theme.border).frame(height: 2)
            .overlay(alignment: .leading) {
                Capsule().fill(theme.muted).frame(height: 2).scaleEffect(x: left, anchor: .leading)
            }
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.linear(duration: seconds)) { left = 0 }
            }
            .accessibilityHidden(true)
    }
}

/// The mark at the head of the stage. The one solid disc is the open microphone.
private struct Orb: View {
    enum Mark: Equatable { case listening(Float), busy, done, info, problem, kept }
    let mark: Mark
    var size: CGFloat = 40
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        let glyph = size * 0.44
        ZStack {
            switch mark {
            case .listening(let level):
                // A halo that swells with the speaker's voice, eased so it
                // breathes instead of flickering with every block of sound.
                Circle().fill(theme.accent.opacity(0.24))
                    .scaleEffect(1.12 + CGFloat(level) * 0.55)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.26), value: level)
                Circle().fill(theme.accent)
                Image(systemName: "mic.fill").font(.system(size: glyph, weight: .semibold)).foregroundStyle(theme.onAccent)
            case .busy:
                Circle().stroke(theme.active, lineWidth: 2.5)
                Circle().trim(from: 0, to: 0.25).stroke(theme.accent, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(turning ? 360 : 0))
                    .animation(reduceMotion ? nil : .linear(duration: 0.8).repeatForever(autoreverses: false), value: turning)
                    .onAppear { turning = true }
            case .done:
                Circle().fill(Color.green.opacity(0.18))
                Image(systemName: "checkmark").font(.system(size: glyph, weight: .bold)).foregroundStyle(Color.green.mix(with: theme.ink, by: 0.3))
            case .problem:
                Circle().fill(Color.orange.opacity(0.2))
                Image(systemName: "exclamationmark").font(.system(size: glyph, weight: .bold)).foregroundStyle(Color.orange.mix(with: theme.ink, by: 0.38))
            case .info:
                Circle().fill(theme.active)
                Image(systemName: "text.bubble").font(.system(size: glyph, weight: .medium)).foregroundStyle(theme.muted)
            case .kept:
                // Safe on the phone, and not yet where it is going.
                Circle().fill(theme.accent.opacity(0.16))
                Image(systemName: "tray.and.arrow.down").font(.system(size: glyph, weight: .medium)).foregroundStyle(theme.accent)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Each bar is a quarter second and keeps its height: a new one comes in on
/// the right and the row moves along by one, so the sound is seen to travel.
private struct Wave: View {
    let meter: Meter
    let frozen: Bool
    var height: CGFloat = 52
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var stepped = Date.distantPast

    var body: some View {
        TimelineView(.animation(paused: frozen || reduceMotion)) { time in
            Canvas { context, size in
                let row = meter.row
                let pitch = size.width / CGFloat(row.count)
                let width = min(7, max(2, pitch - 4))
                // The row slides one bar's width in the time a bar lasts.
                let moved = frozen || reduceMotion ? 1 : min(1, time.date.timeIntervalSince(stepped) / 0.24)
                let slide = pitch * CGFloat(1 - moved)
                for (index, level) in row.enumerated() {
                    let tall = CGFloat(Meter.height(level))
                    let height = 4 + tall * (size.height - 6)
                    let x = CGFloat(index) * pitch + (pitch - width) / 2 + slide
                    let bar = CGRect(x: x, y: (size.height - height) / 2, width: width, height: height)
                    let quiet = frozen || meter.unheard
                    context.fill(Path(roundedRect: bar, cornerRadius: width / 2),
                                 with: .color((quiet ? theme.muted : theme.accent).opacity(frozen ? 0.35 + tall * 0.4 : 0.6 + tall * 0.4)))
                }
            }
        }
        .frame(height: height)
        .clipped()
        .onChange(of: meter.step) { stepped = .now }
        .accessibilityHidden(true)
    }
}

/// The stage's buttons: one filled main action and soft tonal blocks for the
/// others. Each is a full tap target.
struct CardButton: ButtonStyle {
    enum Kind { case primary, secondary }
    let kind: Kind
    var wide = false
    @Environment(\.cortex) private var theme
    @Environment(\.isEnabled) private var enabled

    init(_ kind: Kind, wide: Bool = false) {
        self.kind = kind
        self.wide = wide
    }

    func makeBody(configuration: Configuration) -> some View {
        let fill: Color = !enabled ? theme.ink.opacity(0.05) : kind == .primary ? theme.accent : theme.ink.opacity(0.09)
        let ink: Color = !enabled ? theme.muted.opacity(0.7) : kind == .primary ? theme.onAccent : theme.ink
        configuration.label
            .font(.body.weight(.semibold)).foregroundStyle(ink).lineLimit(1)
            .padding(.horizontal, 20)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 50)
            .background(fill.opacity(configuration.isPressed ? 0.8 : 1), in: RoundedRectangle(cornerRadius: 14))
            .contentShape(RoundedRectangle(cornerRadius: 14))
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

// ── The microphone ──────────────────────────────────────────────────────────

/// Records the phone's microphone while the card is open. Nothing is written
/// to disk: the samples live in memory until they are sent or dropped.
final class Microphone: Ear {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var samples: [Float] = []
    private var rate = 48_000.0
    private var watchers: [NSObjectProtocol] = []
    /// The audio session is this microphone's to give back.
    private var live = false
    /// The input is being listened to. It is not touched otherwise: asking the
    /// engine for its input sets the phone's audio up for recording.
    private var tapped = false

    func open(level: @escaping @MainActor (Float, Double) -> Void, lost: @escaping @MainActor () -> Void) async throws {
        guard await AVAudioApplication.requestRecordPermission() else { throw MicrophoneRefused() }
        stop()
        let session = AVAudioSession.sharedInstance()
        do {
            // Sound stays where it is while this listens: on the speaker, or on
            // headphones. A session that only records has nowhere for sound to
            // go, so the phone moved it to the earpiece as listening began and
            // back to the speaker as it ended, and said so each time.
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP])
            try session.setActive(true)
            live = true
        } catch { throw Problem("Another app is using the microphone.") }
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            stop()
            throw Problem("No microphone found.")
        }
        let rate = format.sampleRate
        self.rate = rate
        lock.withLock { samples = [] }
        // Five minutes is the longest recording the computer will take.
        let limit = Int(rate * 300)
        tapped = true
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            guard let self, let channel = buffer.floatChannelData?[0] else { return }
            let block = UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength))
            let loud = Audio.rms(block)
            let total = self.lock.withLock {
                // Up to the limit and not a sample past it.
                self.samples.append(contentsOf: block.prefix(max(0, limit - self.samples.count)))
                return self.samples.count
            }
            Task { @MainActor in level(loud, Double(total) / rate) }
        }
        engine.prepare()
        do { try engine.start() } catch {
            stop()
            throw Problem("The microphone could not be started.")
        }
        // A call coming in, or the microphone being unplugged, ends the
        // recording: half a sentence is reported, never used.
        let center = NotificationCenter.default
        watchers = [
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { note in
                let began = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue
                if began { Task { @MainActor in lost() } }
            },
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { _ in
                Task { @MainActor in lost() }
            }
        ]
    }

    func close() -> [Float] {
        stop()
        let recorded = lock.withLock {
            defer { samples = [] }
            return samples
        }
        return Audio.resample(recorded, rate: rate)
    }

    func drop() {
        stop()
        lock.withLock { samples = [] }
    }

    private func stop() {
        watchers.forEach(NotificationCenter.default.removeObserver)
        watchers = []
        if tapped {
            engine.inputNode.removeTap(onBus: 0)
            tapped = false
        }
        if engine.isRunning { engine.stop() }
        // Given back whenever it was taken, also when the engine never started
        // or the phone stopped it, so nothing is left holding the audio.
        if live {
            live = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// The phone's microphone, or in a debug build a recording played in its
    /// place (launch argument `-CortexVoiceFixture <file>`: 16 kHz 16-bit mono
    /// samples), so the whole path can be exercised in a simulator without
    /// anyone speaking.
    static func make() -> Ear {
        #if DEBUG
        if let path = UserDefaults.standard.string(forKey: "CortexVoiceFixture"),
           let data = FileManager.default.contents(atPath: path) {
            return Played(data)
        }
        #endif
        return Microphone()
    }
}

#if DEBUG
private final class Played: Ear {
    private let samples: [Float]
    private var playing: Task<Void, Never>?
    private var at = 0

    init(_ data: Data) {
        samples = data.withUnsafeBytes { raw in
            raw.bindMemory(to: Int16.self).map { Float(Int16(littleEndian: $0)) / 32768 }
        }
    }

    func open(level: @escaping @MainActor (Float, Double) -> Void, lost: @escaping @MainActor () -> Void) async throws {
        playing?.cancel()
        at = 0
        let block = Int(Audio.rate * 0.08)
        playing = Task { @MainActor [weak self] in
            while let self, !Task.isCancelled {
                let end = min(self.at + block, self.samples.count)
                let loud = self.samples[self.at..<end].withUnsafeBufferPointer(Audio.rms)
                self.at = end
                level(loud, Double(end) / Audio.rate)
                try? await Task.sleep(for: .milliseconds(80))
            }
        }
    }

    func close() -> [Float] {
        playing?.cancel()
        return Array(samples[..<at])
    }

    func drop() { playing?.cancel() }
}
#endif
