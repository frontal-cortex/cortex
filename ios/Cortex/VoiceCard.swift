import AVFoundation
import SwiftUI

// The voice card: the desktop's card (src/components/Shell/VoicePanel.tsx) in
// native controls. One column and the same three parts in every state: a head
// (the mark, what it says, the way out), what it is about, and the actions.

struct VoiceCard: View {
    @Environment(Voice.self) private var voice
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.openURL) private var openURL
    @FocusState private var typing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch voice.phase {
            case .idle: EmptyView()
            case .opening, .listening: listening
            case .working(let title, let heard): working(title, heard)
            case .result(let outcome): result(outcome)
            }
        }
        .padding(16)
        .frame(maxWidth: 460, alignment: .leading)
        .background(theme.panel, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).stroke(theme.border.mix(with: theme.ink, by: 0.12)) }
        .overlay(alignment: .bottom) { fuse }
        .shadow(color: .black.opacity(0.28), radius: 18, y: 8)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Voice")
        .onChange(of: voiceOver, initial: true) { _, on in voice.closesByItself = !on }
        .onChange(of: announcement) { _, text in
            if !text.isEmpty { AccessibilityNotification.Announcement(text).post() }
        }
    }

    /// What a screen reader is told when the card changes.
    private var announcement: String {
        switch voice.phase {
        case .idle, .opening: ""
        case .listening: "Listening"
        case .working(let title, _): title
        case .result(let outcome): [outcome.title, outcome.detail].compactMap { $0 }.joined(separator: ". ")
        }
    }

    // ── Listening ───────────────────────────────────────────────────────────

    @ViewBuilder private var listening: some View {
        let open = voice.phase == .listening
        let meter = voice.meter
        head(.listening(open ? meter.level : 0), "Listening",
             !open ? "Opening the microphone." : meter.unheard ? "I can’t hear anything yet. Check the microphone."
                : "Say a thought. It goes to \(voice.place).") {
            Text(clock(meter.seconds)).font(.footnote).monospacedDigit().foregroundStyle(theme.muted)
                .accessibilityLabel("\(Int(meter.seconds)) seconds")
        }
        Wave(meter: meter, frozen: false)
        HStack(spacing: 8) {
            Button("Finish") { Task { await voice.finish() } }
                .buttonStyle(CardButton(.primary, wide: true)).disabled(!open)
                .keyboardShortcut(.defaultAction)
                .accessibilityHint("Stops listening and saves what you said")
            Button("Cancel") { voice.cancel() }
                .buttonStyle(CardButton(.ghost)).keyboardShortcut(.cancelAction)
        }
    }

    // ── Working ─────────────────────────────────────────────────────────────

    @ViewBuilder private func working(_ title: String, _ heard: String?) -> some View {
        head(.busy, title, heard.map { "“\($0)”" } ?? "Turning what you said into words.") { EmptyView() }
        if heard == nil {
            // What was said stays drawn, greyed, while it is turned into words.
            Wave(meter: voice.meter, frozen: true)
            HStack {
                Spacer()
                // The words are not written yet: this throws them away.
                Button("Discard") { voice.cancel() }.buttonStyle(CardButton(.ghost)).keyboardShortcut(.cancelAction)
            }
        }
    }

    // ── Result ──────────────────────────────────────────────────────────────

    @ViewBuilder private func result(_ outcome: Voice.Outcome) -> some View {
        @Bindable var voice = voice
        head(outcome.tone == .done ? .done : outcome.tone == .problem ? .problem : .info, outcome.title, outcome.detail) {
            Button { voice.cancel() } label: {
                Image(systemName: "xmark").font(.footnote.weight(.semibold)).foregroundStyle(theme.muted)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Close").keyboardShortcut(.cancelAction)
            .padding(.vertical, -6).padding(.trailing, -12)
        }
        if let draft = voice.fixing, let capture = outcome.capture {
            VStack(alignment: .leading, spacing: 6) {
                Text("Heard").font(.footnote).foregroundStyle(theme.muted)
                TextField("What you said", text: Binding(get: { draft }, set: { voice.fixing = $0 }), axis: .vertical)
                    .lineLimit(1...4).focused($typing).submitLabel(.done)
                    .padding(.horizontal, 10).padding(.vertical, 9)
                    .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 8))
                    .overlay { RoundedRectangle(cornerRadius: 8).stroke(theme.accent, lineWidth: 1.5) }
                    .onSubmit { Task { await voice.fix(capture, to: draft) } }
                    .onAppear { typing = true }
            }
            .padding(.leading, 44)
            HStack(spacing: 8) {
                Button("Redo with this") { Task { await voice.fix(capture, to: draft) } }
                    .buttonStyle(CardButton(.primary, wide: true))
                    .disabled(draft.trimmed.isEmpty || draft.trimmed == capture.text)
                Button("Cancel") { voice.fixing = nil }.buttonStyle(CardButton(.ghost))
            }
        } else {
            if let heard = outcome.heard {
                // The words can be read again, and pressed to correct them.
                Button { if outcome.capture != nil { voice.fixing = heard } } label: {
                    let fix = outcome.capture == nil ? Text("")
                        : Text("  \(Image(systemName: "pencil")) \(Text("Fix").underline())").foregroundStyle(theme.link)
                    Text("\(Text("Heard ").foregroundStyle(theme.muted))\(Text("“\(heard)”").foregroundStyle(theme.prose))\(fix)")
                        .font(.footnote).multilineTextAlignment(.leading).lineLimit(4)
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(outcome.capture == nil)
                .accessibilityLabel("Heard: \(heard)")
                .accessibilityHint(outcome.capture == nil ? "" : "Corrects a word that was heard wrong")
                .padding(.leading, 44)
            }
            if outcome.capture != nil || outcome.action != nil {
                HStack(spacing: 8) {
                    if let capture = outcome.capture {
                        Button("Undo") { Task { await voice.undo(capture) } }.buttonStyle(CardButton(.secondary))
                            .accessibilityHint("Takes the line back out of \(voice.place)")
                    }
                    if let action = outcome.action {
                        if outcome.capture != nil { Spacer(minLength: 0) }
                        Button { perform(action) } label: {
                            if case .speak = action { Label(action.label, systemImage: "mic") } else { Text(action.label) }
                        }
                        .buttonStyle(CardButton(outcome.capture != nil ? .ghost : .primary))
                        .keyboardShortcut(outcome.capture != nil ? nil : .defaultAction)
                    }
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

    private func head<Meta: View>(_ mark: Orb.Mark, _ title: String, _ sub: String?, @ViewBuilder meta: () -> Meta) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Orb(mark: mark).padding(.top, 1)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(.semibold)).foregroundStyle(theme.ink)
                if let sub {
                    Text(sub).font(.subheadline).foregroundStyle(theme.muted).lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            meta()
        }
    }

    /// A thin line along the foot of the card that runs out as a result closes.
    @ViewBuilder private var fuse: some View {
        if let closing = voice.closing {
            Fuse(seconds: closing.seconds).id(closing.id).padding(.horizontal, 16).padding(.bottom, 6)
        }
    }

    private func clock(_ seconds: Double) -> String {
        String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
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

/// The mark at the head of the card. The one solid disc is the open microphone.
private struct Orb: View {
    enum Mark: Equatable { case listening(Float), busy, done, info, problem }
    let mark: Mark
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        ZStack {
            switch mark {
            case .listening(let level):
                // A halo that swells with the speaker's voice, eased so it
                // breathes instead of flickering with every block of sound.
                Circle().fill(theme.accent.opacity(0.24))
                    .scaleEffect(1.12 + CGFloat(level) * 0.55)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.26), value: level)
                Circle().fill(theme.accent)
                Image(systemName: "mic.fill").font(.system(size: 14, weight: .semibold)).foregroundStyle(theme.onAccent)
            case .busy:
                Circle().stroke(theme.active, lineWidth: 2)
                Circle().trim(from: 0, to: 0.25).stroke(theme.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(turning ? 360 : 0))
                    .animation(reduceMotion ? nil : .linear(duration: 0.8).repeatForever(autoreverses: false), value: turning)
                    .onAppear { turning = true }
            case .done:
                Circle().fill(Color.green.opacity(0.18))
                Image(systemName: "checkmark").font(.system(size: 14, weight: .bold)).foregroundStyle(Color.green.mix(with: theme.ink, by: 0.3))
            case .problem:
                Circle().fill(Color.orange.opacity(0.2))
                Image(systemName: "exclamationmark").font(.system(size: 15, weight: .bold)).foregroundStyle(Color.orange.mix(with: theme.ink, by: 0.38))
            case .info:
                Circle().fill(theme.active)
                Image(systemName: "text.bubble").font(.system(size: 14, weight: .medium)).foregroundStyle(theme.muted)
            }
        }
        .frame(width: 32, height: 32)
        .accessibilityHidden(true)
    }
}

/// Each bar is a quarter second and keeps its height: a new one comes in on
/// the right and the row moves along by one, so the sound is seen to travel.
private struct Wave: View {
    let meter: Meter
    let frozen: Bool
    @Environment(\.cortex) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var stepped = Date.distantPast

    var body: some View {
        TimelineView(.animation(paused: frozen || reduceMotion)) { time in
            Canvas { context, size in
                let row = meter.row
                let pitch = size.width / CGFloat(row.count)
                let width = min(6, max(2, pitch - 3))
                // The row slides one bar's width in the time a bar lasts.
                let moved = frozen || reduceMotion ? 1 : min(1, time.date.timeIntervalSince(stepped) / 0.24)
                let slide = pitch * CGFloat(1 - moved)
                for (index, level) in row.enumerated() {
                    let tall = CGFloat(Meter.height(level))
                    let height = 3 + tall * 22
                    let x = CGFloat(index) * pitch + (pitch - width) / 2 + slide
                    let bar = CGRect(x: x, y: (size.height - height) / 2, width: width, height: height)
                    let quiet = frozen || meter.unheard
                    context.fill(Path(roundedRect: bar, cornerRadius: width / 2),
                                 with: .color((quiet ? theme.muted : theme.accent).opacity(frozen ? 0.35 + tall * 0.4 : 0.6 + tall * 0.4)))
                }
            }
        }
        .frame(height: 28)
        .clipped()
        .onChange(of: meter.step) { stepped = .now }
        .accessibilityHidden(true)
    }
}

/// The card's buttons: one filled main action, soft tonal blocks for the
/// others, and words alone for the way out. Each is a full tap target.
struct CardButton: ButtonStyle {
    enum Kind { case primary, secondary, ghost }
    let kind: Kind
    var wide = false
    @Environment(\.cortex) private var theme
    @Environment(\.isEnabled) private var enabled

    init(_ kind: Kind, wide: Bool = false) {
        self.kind = kind
        self.wide = wide
    }

    func makeBody(configuration: Configuration) -> some View {
        let fill: Color = !enabled ? theme.ink.opacity(kind == .ghost ? 0 : 0.05)
            : kind == .primary ? theme.accent : kind == .secondary ? theme.ink.opacity(0.09) : .clear
        let ink: Color = !enabled ? theme.muted.opacity(0.7)
            : kind == .primary ? theme.onAccent : kind == .secondary ? theme.ink : theme.muted
        configuration.label
            .font(.body.weight(.medium)).foregroundStyle(ink).lineLimit(1)
            .padding(.horizontal, kind == .ghost ? 10 : 16)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: 44)
            .background(fill.opacity(configuration.isPressed ? 0.8 : 1), in: RoundedRectangle(cornerRadius: 10))
            .contentShape(RoundedRectangle(cornerRadius: 10))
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

    func open(level: @escaping @MainActor (Float, Double) -> Void, lost: @escaping @MainActor () -> Void) async throws {
        guard await AVAudioApplication.requestRecordPermission() else { throw MicrophoneRefused() }
        stop()
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
        } catch { throw Problem("Another app is using the microphone.") }
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw Problem("No microphone found.") }
        let rate = format.sampleRate
        self.rate = rate
        lock.withLock { samples = [] }
        // Five minutes is the longest recording the computer will take.
        let limit = Int(rate * 300)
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
        engine.inputNode.removeTap(onBus: 0)
        if engine.isRunning {
            engine.stop()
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
