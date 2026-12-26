import Foundation
import Observation

// Voice on the phone is capture: say a thought and it is added to today's
// note on the computer that holds the vault. The phone records, the computer
// turns the recording into words with the model chosen there, and the line is
// written through the same append the desktop uses, so it can be taken back.
// No audio is stored, and none leaves the user's own devices.

enum Audio {
    static let rate = 16_000.0

    /// Mono samples at the device's rate → 16 kHz, the way the desktop and the
    /// browser do it (src/lib/voiceAudio.ts), so a phone is heard the same way.
    static func resample(_ input: [Float], rate: Double) -> [Float] {
        guard rate != Self.rate, !input.isEmpty, rate > 0 else { return input }
        let step = rate / Self.rate
        var out = [Float](repeating: 0, count: Int(Double(input.count) / step))
        for i in out.indices {
            let from = Double(i) * step
            if step <= 1 {
                let at = Int(from)
                let next = min(at + 1, input.count - 1)
                let t = Float(from - Double(at))
                out[i] = input[at] * (1 - t) + input[next] * t
            } else {
                let a = Int(from)
                let b = min(max(Int(Double(i + 1) * step), a + 1), input.count)
                var sum: Float = 0
                for j in a..<b { sum += input[j] }
                out[i] = sum / Float(b - a)
            }
        }
        return out
    }

    /// Little-endian 16-bit samples, base64: what `voice_transcribe` takes.
    static func encode(_ samples: [Float]) -> String {
        let words = samples.map { sample -> Int16 in
            let s = max(-1, min(1, sample))
            return Int16((s < 0 ? s * 32768 : s * 32767).rounded()).littleEndian
        }
        return words.withUnsafeBufferPointer { Data(buffer: $0) }.base64EncodedString()
    }

    static func rms(_ block: UnsafeBufferPointer<Float>) -> Float {
        guard !block.isEmpty else { return 0 }
        var sum: Float = 0
        for sample in block { sum += sample * sample }
        return (sum / Float(block.count)).squareRoot()
    }
}

/// The last seconds of the microphone's level, as bars: proof that it hears
/// you. One bar is a quarter of a second and shows the loudest moment in it,
/// so the row is the last eight seconds and moves at a pace that can be
/// watched (the desktop card's meter, VoicePanel.tsx).
struct Meter: Equatable {
    static let bars = 32
    static let barSeconds = 0.25
    /// A meter that has stayed under this for this long has heard nothing.
    static let unheardBelow: Float = 0.1
    static let unheardAfter = 4.0

    private(set) var levels: [Float] = []
    /// How many bars have begun: the row moves along by one each time.
    private(set) var step = 0
    private(set) var level: Float = 0
    private(set) var seconds = 0.0
    private(set) var heard = false
    private var bar = -1

    var unheard: Bool { !heard && seconds >= Self.unheardAfter }

    /// Speech sits around 0.02–0.2 RMS: a meter reads better on a curve.
    static func curve(_ raw: Float) -> Float { max(0, min(1, (max(0, raw) * 6).squareRoot())) }
    /// How tall a bar is drawn, from nothing to full.
    static func height(_ level: Float) -> Float { min(1, level.squareRoot() * 1.15) }

    mutating func report(_ raw: Float, at seconds: Double) {
        level = Self.curve(raw)
        self.seconds = seconds
        if level > Self.unheardBelow { heard = true }
        let now = Int(seconds / Self.barSeconds)
        if now != bar || levels.isEmpty {
            bar = now
            step += 1
            levels.append(level)
            if levels.count > Self.bars { levels.removeFirst(levels.count - Self.bars) }
        } else {
            levels[levels.count - 1] = max(levels[levels.count - 1], level)
        }
    }

    /// The row as drawn: always `bars` wide, silence on the left until it fills.
    var row: [Float] { Array(repeating: 0, count: Self.bars - levels.count) + levels }
}

/// One spoken line for today's note. The id makes a retry after a lost answer
/// safe (the computer writes a capture once) and names the line to take back.
struct Capture: Equatable {
    let id: String
    let date: String
    let time: String
    let text: String

    init(_ text: String, now: Date = .now) {
        id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        date = Journal.day(now)
        let parts = Calendar.current.dateComponents([.hour, .minute], from: now)
        time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        self.text = text.trimmed
    }

    /// The words to keep from a spoken sentence: what was said, without the
    /// words that asked for it to be kept ("note that …", "make a note of …"),
    /// as the desktop saves it (NOTE in src/lib/voiceIntent/grammar.ts).
    static func words(of sentence: String) -> String {
        let said = sentence.trimmed
        let asking = #"^(?:(?:take|make)\s+(?:a\s+)?note(?:\s+(?:of|about))?|note\s+to\s+self|note(?!\s+tak)|write\s+down|jot\s+down)\s*[:,.]?\s+(?:that\s+)?(?=\S)"#
        guard let lead = said.range(of: asking, options: [.regularExpression, .caseInsensitive]) else { return said }
        let kept = said[lead.upperBound...]
        // "Note that." asked for nothing: there is no sentence under the words.
        if ["that", "this", "it"].contains(kept.lowercased().trimmingCharacters(in: .punctuationCharacters)) { return said }
        return kept.prefix(1).uppercased() + kept.dropFirst()
    }
}

struct VoiceStatus: Decodable, Equatable {
    /// The computer's build has a speech engine at all.
    let available: Bool
    /// A model is installed and chosen there: voice can be used now.
    let ready: Bool
    var maxSeconds: Int? = 300
}

struct Transcript: Decodable, Equatable {
    let text: String
    let speech: Bool
}

/// The computer that holds the vault, as voice needs it.
protocol VoiceHost {
    func status() async throws -> VoiceStatus
    func transcribe(_ samples: [Float]) async throws -> Transcript
    func append(_ capture: Capture) async throws
    func retract(_ capture: Capture) async throws
    /// Where a spoken line ends up, as the card says it.
    var place: String { get }
}

extension VoiceHost {
    var place: String { "today’s note" }
}

struct ServerVoice: VoiceHost {
    let server: Server
    /// The journal's folder for this person, as the desktop names it.
    let user: String
    /// Daily notes are rows of a collection here. The computer adds a spoken
    /// line to the journal folder all the same (its own voice does too), so
    /// the card must not say it went to today's note.
    var collection = false

    var place: String { collection ? "your journal folder" : "today’s note" }

    func status() async throws -> VoiceStatus { try await server.call("voice_status") }

    func transcribe(_ samples: [Float]) async throws -> Transcript {
        // A long recording takes the computer a while, and says nothing meanwhile.
        try await server.call("voice_transcribe", ["audio": Audio.encode(samples)], timeout: 60)
    }

    private func body(_ capture: Capture) async throws -> [String: Any] {
        struct Vault: Decodable { let path: String }
        let vault: Vault? = try await server.call("get_vault_info")
        guard let vault else { throw Problem("Open a vault on the desktop first.") }
        return ["vault": vault.path, "id": capture.id, "user": user, "date": capture.date,
                "time": capture.time, "text": capture.text, "folder": false]
    }

    func append(_ capture: Capture) async throws {
        try await server.send("append_capture", try await body(capture))
    }

    func retract(_ capture: Capture) async throws {
        try await server.send("retract_capture", try await body(capture))
    }
}

/// The microphone. `level` is called with each block's loudness and the
/// seconds recorded so far; `lost` when the microphone is taken away.
protocol Ear: AnyObject {
    func open(level: @escaping @MainActor (Float, Double) -> Void, lost: @escaping @MainActor () -> Void) async throws
    /// Stops and hands over what was recorded, at 16 kHz.
    func close() -> [Float]
    /// Stops and throws the recording away.
    func drop()
}

/// The person has not let Cortex use the microphone.
struct MicrophoneRefused: Error {}

@MainActor @Observable
final class Voice {
    enum Tone { case done, info, problem }
    /// The one thing a result offers besides closing.
    enum Action: Equatable {
        case speak(String), save(Capture), takeBack(Capture), connect, settings
        /// Writes the second line in place of the first.
        case correct(Capture, with: Capture)
        var label: String {
            switch self {
            case .speak(let label): label
            case .save, .takeBack, .correct: "Try again"
            case .connect: "Connect to desktop"
            case .settings: "Open Settings"
            }
        }
    }
    struct Outcome: Equatable {
        var tone: Tone
        var title: String
        var detail: String?
        /// What was heard, shown so a wrong word can be seen.
        var heard: String?
        /// The line this result wrote: it can be taken back or corrected.
        var capture: Capture?
        var action: Action?
    }
    enum Phase: Equatable {
        case idle
        /// The microphone is being opened: the card is up, nothing is recorded yet.
        case opening
        case listening
        /// The recording is being turned into words (`heard` nil), or the
        /// words are being written or taken back.
        case working(title: String, heard: String?)
        case result(Outcome)
    }
    /// A result that closes by itself, and how long it has.
    struct Closing: Equatable {
        let id: Int
        let seconds: Double
    }

    private(set) var phase = Phase.idle
    private(set) var meter = Meter()
    private(set) var closing: Closing?
    /// The correction being typed, while Fix is open.
    var fixing: String? {
        didSet {
            guard (fixing == nil) != (oldValue == nil) else { return }
            // Nothing closes under someone who is typing; giving the
            // correction up starts the count again in full.
            if fixing != nil { closing = nil } else if case .result(let outcome) = phase { linger(outcome) }
        }
    }
    /// Off while a screen reader is on: a card must not close before it is read.
    @ObservationIgnored var closesByItself = true {
        // A screen reader turned on while a result counts down: it stays.
        didSet { if !closesByItself { closing = nil } }
    }

    @ObservationIgnored private let ear: Ear
    /// The computer serving the vault now, or nil in the sample vault.
    @ObservationIgnored var host: () -> VoiceHost? = { nil }
    /// The computer this recording was begun on. What was said to it is
    /// written to it, taken back from it and corrected on it, even if the
    /// phone has been pointed at another one since.
    @ObservationIgnored private var desk: VoiceHost?
    private var bound: VoiceHost? { desk ?? host() }
    /// Where a spoken line goes, in the card's words.
    var place: String { (phase == .idle ? host() : bound)?.place ?? "today’s note" }
    /// A line was written or taken back: what is on screen may be out of date.
    @ObservationIgnored var changed: () async -> Void = {}
    @ObservationIgnored var wait: (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
    /// Every start, cancel and close moves on a turn; an answer that comes
    /// back for an earlier turn is dropped, never shown or acted on.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var counter = 0
    @ObservationIgnored private var limit = 300.0
    /// How long a microphone may take to open (a permission prompt left unanswered).
    @ObservationIgnored var patience = 30.0

    init(ear: Ear) { self.ear = ear }

    var open: Bool { phase != .idle }

    /// The microphone button: opens the microphone, or ends the recording.
    func press() async {
        if phase == .listening { await finish() } else if phase == .opening { cancel() } else { await start() }
    }

    func start() async {
        ear.drop()
        turn += 1
        let mine = turn
        // In this order: giving a correction up starts the old result's count again.
        fixing = nil
        closing = nil
        desk = host()
        guard let host = desk else {
            return show(Outcome(tone: .problem, title: "Voice needs your computer",
                                detail: "The sample vault stays on this phone. Connect to a desktop vault to capture by voice.",
                                action: .connect))
        }
        meter = Meter()
        phase = .opening
        // Asked while the microphone opens, so a computer without voice is
        // said at once and not after a sentence has been spoken to it.
        async let status = Result { try await host.status() }
        // A microphone that never opens is given up with a message; closing
        // the card gives it up at once.
        Task { [weak self, patience] in
            try? await Task.sleep(for: .seconds(patience))
            guard let self, mine == self.turn, self.phase == .opening else { return }
            self.turn += 1
            self.show(Outcome(tone: .problem, title: "The microphone did not open",
                              detail: "Nothing was recorded.", action: .speak("Try again")))
        }
        do {
            try await ear.open(level: { [weak self] raw, seconds in self?.heard(raw, seconds, turn: mine) },
                               lost: { [weak self] in self?.lost(turn: mine) })
        } catch {
            _ = await status
            guard mine == turn else { return }
            if error is MicrophoneRefused {
                return show(Outcome(tone: .problem, title: "Microphone access is off",
                                    detail: "Allow the microphone for Cortex in Settings to capture by voice.", action: .settings))
            }
            return show(Outcome(tone: .problem, title: "The microphone could not be opened",
                                detail: error.localizedDescription, action: .speak("Try again")))
        }
        guard mine == turn else { return ear.drop() }
        phase = .listening
        let answer = await status
        guard mine == turn else { return }
        let unusable: Outcome?
        switch answer {
        case .failure(let error):
            unusable = Outcome(tone: .problem, title: "Your computer can’t be reached",
                               detail: error.localizedDescription, action: .speak("Try again"))
        case .success(let status) where !status.available:
            unusable = Outcome(tone: .problem, title: "Voice isn’t available on that computer",
                               detail: "The Cortex serving this vault was built without a speech engine. The Linux desktop app has one.")
        case .success(let status) where !status.ready:
            unusable = Outcome(tone: .problem, title: "Voice needs a speech model",
                               detail: "Download one in Settings → Voice on the computer, then speak again.", action: .speak("Try again"))
        case .success(let status):
            limit = Double(status.maxSeconds ?? 300)
            unusable = nil
        }
        if let unusable, phase == .listening || phase == .opening {
            ear.drop()
            show(unusable)
        }
    }

    private func heard(_ raw: Float, _ seconds: Double, turn mine: Int) {
        guard mine == turn, phase == .listening || phase == .opening else { return }
        meter.report(raw, at: seconds)
        // A recording has a length the computer will take: at the limit it is
        // handed in, not thrown away.
        if seconds >= limit, phase == .listening { Task { await finish() } }
    }

    /// Half a sentence is never transcribed or saved.
    private func lost(turn mine: Int) {
        guard mine == turn, phase == .listening || phase == .opening else { return }
        ear.drop()
        show(Outcome(tone: .problem, title: "The microphone stopped",
                     detail: "Nothing was done with what it caught. Say it again.", action: .speak("Speak again")))
    }

    /// Ends the recording and saves what was said.
    func finish() async {
        guard phase == .listening, let host = bound else { return }
        let mine = turn
        // Never longer than the computer takes: a last block over the limit
        // would have the whole recording turned away.
        let samples = Array(ear.close().prefix(Int(limit * Audio.rate)))
        let nothing = Outcome(tone: .info, title: "I didn’t catch that", detail: "Nothing was saved.", action: .speak("Try again"))
        // Too short to hold a word: not worth the computer's time.
        guard Double(samples.count) >= Audio.rate / 5 else { return show(nothing) }
        phase = .working(title: "Transcribing", heard: nil)
        let transcript: Transcript
        do { transcript = try await host.transcribe(samples) } catch {
            guard mine == turn else { return }
            return show(Outcome(tone: .problem, title: "That couldn’t be turned into words",
                                detail: error.localizedDescription + " Nothing was saved.", action: .speak("Speak again")))
        }
        guard mine == turn else { return }
        guard transcript.speech, !transcript.text.trimmed.isEmpty else { return show(nothing) }
        await save(Capture(Capture.words(of: transcript.text)))
    }

    /// Writes the line. A failure keeps the words on screen to try again: what
    /// was said is never lost to a dropped connection.
    func save(_ capture: Capture) async {
        guard let host = bound else { return }
        turn += 1
        let mine = turn
        closing = nil
        phase = .working(title: "Saving", heard: capture.text)
        do { try await host.append(capture) } catch {
            guard mine == turn else { return }
            return show(Outcome(tone: .problem, title: "That wasn’t saved", detail: error.localizedDescription,
                                heard: capture.text, action: .save(capture)))
        }
        // Written whether or not anyone is still looking: say so if they are.
        await changed()
        guard mine == turn else { return }
        show(Outcome(tone: .done, title: "Saved to \(host.place)", heard: capture.text, capture: capture,
                     action: .speak("Speak again")))
    }

    /// Takes the line back, exactly as it was written and only while it still is.
    func undo(_ capture: Capture) async {
        guard let host = bound else { return }
        turn += 1
        let mine = turn
        fixing = nil
        closing = nil
        phase = .working(title: "Taking it back", heard: capture.text)
        do { try await host.retract(capture) } catch {
            guard mine == turn else { return }
            return show(cannotRetract(error, capture, title: "That couldn’t be taken back"))
        }
        await changed()
        guard mine == turn else { return }
        show(Outcome(tone: .info, title: "Taken back", detail: "“\(capture.text)” was removed from \(host.place)."))
    }

    /// A misheard word: the corrected line is written, then the first is taken back.
    func fix(_ capture: Capture, to text: String) async {
        let corrected = text.trimmed
        fixing = nil
        guard !corrected.isEmpty, corrected != capture.text else { return }
        await replace(capture, with: Capture(corrected))
    }

    /// Written first and taken back second, so that a dropped connection or a
    /// closed card leaves both lines at worst and never neither: the corrected
    /// words exist nowhere but here until they are written.
    private func replace(_ capture: Capture, with corrected: Capture) async {
        guard let host = bound else { return }
        turn += 1
        let mine = turn
        closing = nil
        phase = .working(title: "Saving", heard: corrected.text)
        do { try await host.append(corrected) } catch {
            guard mine == turn else { return }
            // Tried again as the same line: one that did land is not written twice.
            return show(Outcome(tone: .problem, title: "That couldn’t be corrected", detail: error.localizedDescription,
                                heard: corrected.text, action: .correct(capture, with: corrected)))
        }
        // The second half is carried out whether or not anyone is still looking.
        do { try await host.retract(capture) } catch {
            await changed()
            guard mine == turn else { return }
            // Not known to be there: the answer may have been lost after it was removed.
            var outcome = cannotRetract(error, capture, title: "The first line may still be there")
            outcome.detail = "The corrected line was saved. " + (outcome.detail ?? "")
            return show(outcome)
        }
        await changed()
        guard mine == turn else { return }
        show(Outcome(tone: .done, title: "Saved to \(host.place)", heard: corrected.text, capture: corrected,
                     action: .speak("Speak again")))
    }

    /// A line that was edited, moved or already taken back can never be taken
    /// back from here; anything else (a dropped connection) can be tried again.
    private func cannotRetract(_ error: Error, _ capture: Capture, title: String) -> Outcome {
        let why = error.localizedDescription
        let final = ["changed since", "already", "not there any more", "not saved from this device"]
            .contains { why.localizedCaseInsensitiveContains($0) }
        return Outcome(tone: .problem, title: title, detail: why, heard: capture.text,
                       action: final ? nil : .takeBack(capture))
    }

    func perform(_ action: Action) async {
        switch action {
        case .speak: await start()
        case .save(let capture): await save(capture)
        case .takeBack(let capture): await undo(capture)
        case .correct(let capture, let corrected): await replace(capture, with: corrected)
        case .connect, .settings: cancel() // The card's owner opens them.
        }
    }

    /// Closes the card and gives up whatever was under way.
    func cancel() {
        turn += 1
        ear.drop()
        fixing = nil
        closing = nil
        phase = .idle
    }

    private func show(_ outcome: Outcome) {
        phase = .result(outcome)
        linger(outcome)
    }

    /// A result that needs nothing more closes by itself: nine seconds when it
    /// can be undone, five when it only says something. Anything that went
    /// wrong, or still has something to try, stays until it is closed.
    private func linger(_ outcome: Outcome) {
        closing = nil
        guard closesByItself, fixing == nil, outcome.tone != .problem else { return }
        if outcome.tone == .info, outcome.action != nil { return }
        counter += 1
        let mine = Closing(id: counter, seconds: outcome.capture != nil ? 9 : 5)
        closing = mine
        Task { [weak self] in
            await self?.wait(mine.seconds)
            // Only ever the result it was started for: never a card that has moved on.
            guard let self, self.closing == mine, case .result = self.phase else { return }
            self.closing = nil
            self.phase = .idle
        }
    }
}
