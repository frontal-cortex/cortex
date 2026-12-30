import Foundation
import Observation

// Voice on the phone is capture: say a thought and it is added to today's
// note on the computer that holds the vault. The phone records, the computer
// turns the recording into words with the model chosen there, and the line is
// written through the same append the desktop uses, so it can be taken back.
// No audio leaves the user's own devices, and none is stored unless the
// computer cannot be reached: then the capture is kept on the phone, recording
// and all, and sent when it can be (Outbox.swift).
//
// With the assistant on (it is, unless it is switched off here), the words are
// handed to Claude on that computer instead, which answers, looks things up or
// files them (crates/cortex-app/src/assistant.rs). Those words, what is
// attached and the notes it reads are then sent to Anthropic. A line that
// starts with "note" is only ever saved.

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
    /// What was sent with the words.
    let attached: [Attached]

    init(_ text: String, attached: [Attached] = [], now: Date = .now) {
        id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        date = Journal.day(now)
        let parts = Calendar.current.dateComponents([.hour, .minute], from: now)
        time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        // One line of the note, so that it can be found again and taken back.
        self.text = text.split(whereSeparator: \.isNewline).map { String($0).trimmed }.filter { !$0.isEmpty }.joined(separator: " ")
        self.attached = attached
    }

    /// The words and what came with them, as the one line the note gets.
    var line: String { ([text] + attached.map(\.reference)).filter { !$0.isEmpty }.joined(separator: " ") }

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

    /// Said to be kept as it is: never a request for the assistant
    /// (EXPLICIT_NOTE in src/lib/voiceTalk.ts).
    static func noted(_ sentence: String) -> Bool {
        let said = sentence.trimmed
        if words(of: said) != said { return true }
        return said.range(of: #"^(?:note|remember\s+(?:that|to)|write\s+down|jot\s+down|anota|apunta)\b"#,
                          options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The request under a sentence that calls the assistant by name
    /// ("Claude, why is the sky blue"), as the desktop takes it.
    static func asked(_ sentence: String) -> String {
        let said = sentence.trimmed
        guard let lead = said.range(of: #"^(?:(?:hey|ok(?:ay)?|ask)\s+)?(?:claude|assistant)\b[\s,.:]*"#,
                                    options: [.regularExpression, .caseInsensitive]) else { return said }
        let rest = String(said[lead.upperBound...]).trimmed
        return rest.isEmpty ? said : rest.prefix(1).uppercased() + rest.dropFirst()
    }
}

/// The assistant on this phone: on unless it is switched off here, and the
/// model it runs on. Kept on the phone, as the desktop keeps its own.
enum Assistant {
    static let switched = "assistant"
    static let chosen = "assistantModel"
    /// Claude Code's names for the latest of each (MODELS in assistant.rs).
    static let models = [("opus", "Claude Opus"), ("fable", "Claude Fable"), ("sonnet", "Claude Sonnet"), ("haiku", "Claude Haiku")]
    static let standard = "opus"

    /// The model to ask, or nil when the assistant is switched off here.
    static func model(_ store: UserDefaults = .standard) -> String? {
        guard store.object(forKey: switched) as? Bool ?? true else { return nil }
        let asked = store.string(forKey: chosen) ?? standard
        return models.contains { $0.0 == asked } ? asked : standard
    }

    /// A follow-up within this long goes on with the same conversation.
    static let sameTalk = 600.0

    struct Request: Equatable {
        var text: String
        /// Where the computer put what was attached.
        var attached: [String] = []
        var session: String?
        /// A request in the computer's record that this one goes on with,
        /// however long ago it was: the computer takes its conversation up.
        var follows: String?
        var today: String
        var model: String
    }

    /// What the computer has to say about a request since last asked.
    struct Progress: Decodable, Equatable {
        var events: [Event]
        var next: Int
    }

    struct Event: Decodable, Equatable {
        var kind: String
        var id: String?
        var text: String?
        var error: Bool?
        var say: String?
        var question: String?
        var note: String?
        var changed: [String]?
        var undo: Bool?
        var cancelled: Bool?
        /// The conversation the request is part of in the computer's record.
        /// Nil from a computer that keeps none.
        var thread: String?
        /// The request's entry in that record.
        var entry: String?
    }
}

/// A photograph or a file to go with a capture, held in memory until the
/// capture is saved.
struct Attachment: Identifiable, Equatable {
    /// The largest file a capture takes.
    static let largest = 25 * 1024 * 1024
    let id = UUID()
    let name: String
    let data: Data
    /// Where the computer put it, once it has been sent.
    var path: String?

    init(name: String, data: Data) {
        self.name = Self.tidy(name)
        self.data = data
    }

    var image: Bool { Attached.pictures.contains((name as NSString).pathExtension) }

    /// A name the computer keeps as it is given: letters, digits, - and _,
    /// with a plain extension, so the line that refers to it stays readable.
    static func tidy(_ name: String) -> String { Shared.tidy(name) }
}

/// A file the computer holds for a capture, as the note refers to it.
struct Attached: Equatable {
    /// What a note shows as a picture (IMAGE_EXT in src/lib/assets.ts).
    static let pictures: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "tif", "tiff"]
    let path: String
    let name: String

    var image: Bool { Self.pictures.contains((path as NSString).pathExtension.lowercased()) }
    /// As the desktop writes them: a picture is shown, anything else is a link.
    var reference: String { (image ? "!" : "") + "[\(name)](\(path))" }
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
    /// Keeps a file for a capture and says where it put it.
    func attach(name: String, data: Data) async throws -> String
    /// Whether the assistant can be asked there, by this phone.
    func helper() async throws -> Bool
    /// Starts a request and names it.
    func ask(_ request: Assistant.Request) async throws -> String
    func follow(_ id: String, after: Int) async throws -> Assistant.Progress
    func stop(_ id: String) async throws
    /// Takes back everything a request changed.
    func revert(_ id: String) async throws
    /// Where a spoken line ends up, as the card says it.
    var place: String { get }
}

extension VoiceHost {
    var place: String { "today’s note" }
    func helper() async throws -> Bool { false }
    func ask(_ request: Assistant.Request) async throws -> String { throw Problem("The assistant is not on that computer.") }
    func follow(_ id: String, after: Int) async throws -> Assistant.Progress { throw Problem("That request is no longer known.") }
    func stop(_ id: String) async throws {}
    func revert(_ id: String) async throws { throw Problem("There is nothing saved from that request to take back.") }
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
        return ["vault": try await server.vaultPath(), "id": capture.id, "user": user, "date": capture.date,
                "time": capture.time, "text": capture.line, "folder": false]
    }

    func append(_ capture: Capture) async throws {
        try await server.send("append_capture", try await body(capture))
    }

    func retract(_ capture: Capture) async throws {
        try await server.send("retract_capture", try await body(capture))
    }

    func attach(name: String, data: Data) async throws -> String {
        // A photograph is a few megabytes over whatever network the phone has.
        try await server.call("save_asset", ["name": name, "dataBase64": data.base64EncodedString()], timeout: 120)
    }

    func helper() async throws -> Bool {
        struct Status: Decodable { let available: Bool }
        // A phone that was only paired captures to the journal: the computer
        // carries out requests for a person it can name.
        guard server.person else { return false }
        // It answers at once: a computer that has gone quiet is not waited on for long before the words are kept.
        let status: Status = try await server.call("assistant_status", timeout: 6)
        return status.available
    }

    func ask(_ request: Assistant.Request) async throws -> String {
        struct Started: Decodable { let id: String }
        var body: [String: Any] = ["text": request.text, "images": request.attached, "today": request.today, "model": request.model]
        if let session = request.session { body["session"] = session }
        if let follows = request.follows { body["follows"] = follows }
        let started: Started = try await server.call("assistant_start", body)
        return started.id
    }

    func follow(_ id: String, after: Int) async throws -> Assistant.Progress {
        // It answers at once: a computer that has gone quiet is known to have within seconds.
        try await server.call("assistant_poll", ["id": id, "after": after], timeout: 6)
    }

    func stop(_ id: String) async throws { try await server.send("assistant_cancel", ["id": id]) }

    func revert(_ id: String) async throws { try await server.send("assistant_undo", ["id": id]) }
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
    /// `kept`: not sent, but safe on the phone until it can be.
    enum Tone { case done, info, problem, kept }
    /// The one thing a result offers besides closing.
    enum Action: Equatable {
        case speak(String), save(Capture), takeBack(Capture), connect, settings
        /// Writes the second line in place of the first.
        case correct(Capture, with: Capture)
        /// Sends what did not arrive, then writes the line or asks the assistant.
        case keep(String, plain: Bool = false)
        /// Keeps what the assistant could not deal with as a line of the note.
        case note(Capture)
        var label: String {
            switch self {
            case .speak(let label): label
            case .save, .takeBack, .correct, .keep: "Try again"
            case .note: "Save as a note"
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
        /// The microphone let it down: the same thing can be typed.
        var typeable = false
        /// A note the assistant wrote, to open.
        var note: String?
        /// The assistant's request behind this, while it can be taken back.
        var request: String?
        /// An answer to read: it stays until it is closed.
        var stays = false
        /// The conversation this answer is part of, to open whole, and its
        /// own entry in the record.
        var talk: String?
        var entry: String?
        /// What Claude said and what it asked back, as it gave them: the title
        /// and the detail above are the same words set for a card.
        var said: String?
        var asked: String?
    }
    enum Phase: Equatable {
        case idle
        /// The microphone is being opened: the card is up, nothing is recorded yet.
        case opening
        case listening
        /// The camera or a picker is up: the microphone is put down, and what
        /// was said so far is kept.
        case paused
        /// The capture is being typed.
        case writing
        /// The recording is being turned into words (`heard` nil), or the
        /// words are being written or taken back.
        case working(title: String, heard: String?)
        /// The assistant has the request: what it is doing, most recent last.
        case asking(heard: String, steps: [String])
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
    /// What goes with the capture in hand: kept through a problem, gone once
    /// it is saved or given up.
    private(set) var attachments: [Attachment] = []
    static let mostAttachments = 6
    /// The words being typed, when a capture is written and not spoken.
    var draft = ""
    /// Why typing was offered, when voice could not be used.
    private(set) var notice: String?
    /// The capture button is being held down: whatever shows the capture
    /// waits until it is let go, so nothing comes up under the finger.
    var held = false
    /// A way to attach something, asked for before the capture is on screen.
    enum Want: Equatable { case camera, photos, file }
    var wants: Want?
    /// What was said before the microphone was put down for a picker.
    @ObservationIgnored private var banked: [Float] = []
    /// The model the assistant runs on, or nil when it is switched off here.
    @ObservationIgnored var assistant: () -> String? = { Assistant.model() }
    /// Whether the computer in hand has the assistant, asked once per capture.
    /// Nil when it could not be asked.
    @ObservationIgnored private var helper: Task<Bool?, Never>?
    /// Keeps a capture to send later, when the computer cannot be reached.
    @ObservationIgnored var later: ((Held) throws -> Void)?
    /// The computer is already known to be out of reach: nothing is tried first.
    @ObservationIgnored var apart: () -> Bool = { false }
    /// This capture is being made without the computer. It is kept on the phone.
    private(set) var detached = false
    /// Whether the computer answered when this capture was begun.
    @ObservationIgnored private var probe: Task<Result<VoiceStatus, Error>, Never>?
    /// The request in hand came from the outbox, which is told how it ended.
    @ObservationIgnored private var queued: ((Bool) -> Void)?
    @ObservationIgnored private var bindings = 0
    /// What is said now goes to the assistant: the card says so.
    private(set) var assisted = false
    /// The request the assistant is working on.
    private var request: String?
    /// The conversation with the assistant: gone on with by a follow-up for a
    /// while, and at once when it asked something.
    @ObservationIgnored private var chat: (session: String?, at: Date, asking: Bool)?
    /// The assistant asked something: what is said next is the answer.
    var answering: Bool { chat?.asking == true }
    /// A request from the record that the next thing said or typed goes on with.
    struct Following: Equatable {
        /// Its entry in the computer's record.
        let entry: String
        /// What was asked then, to say what is being gone on with.
        let asked: String
        /// The conversation it is part of, as the record names it.
        var thread: String
        /// The words in a line's length.
        var line: String {
            let words = asked.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return words.count > 60 ? words.prefix(58).trimmingCharacters(in: .whitespaces) + "…" : words
        }
    }
    /// Set by `goOn`, and over once the request is handed on or the card is closed.
    private(set) var following: Following?
    /// What is said next is Claude's whatever its first word is: an answer, or more of an earlier request.
    var directed: Bool { answering || following != nil }
    /// The conversation whose page is on screen. What goes on with it is shown
    /// there, as its next turn, and not on a card over it.
    @ObservationIgnored var reading: String?
    /// A request that goes on with a conversation and is shown on that
    /// conversation's page, not on a card: one sent or said under the page, or
    /// one kept on the phone and sent since. It is over when the page has read
    /// what came of it, when a card takes it over, or when anything new is begun.
    struct Reply: Equatable {
        /// The conversation, when it is known: one sent later only knows the request it follows.
        var thread: String?
        /// The request in the record it goes on with.
        var follows: String?
        let words: String
    }
    private(set) var reply: Reply?
    /// A reply Claude never had, kept for the page it was typed on with why,
    /// so the words are still there to send again. It waits until that page
    /// takes it, however long that is.
    struct Returned: Equatable {
        let words: String
        let why: String?
        /// Claude never had them. False when the computer lost track of a
        /// request it had taken, and may or may not have answered it.
        var unsent = true
    }
    private(set) var returned: [String: Returned] = [:]
    /// The page has put the words back in its box.
    func restored(in thread: String) { returned[thread] = nil }
    /// The computer has stopped answering while Claude had a reply. It may still be working.
    private(set) var lost = false
    /// The reply as its conversation's page shows it.
    struct Live: Equatable {
        var words: String
        /// What Claude is doing with it, most recent last.
        var steps: [String] = []
        /// The computer has it, so it can be stopped.
        var stoppable = false
        /// The computer cannot be reached to ask how it is going.
        var lost = false
        var ended = false
        /// Its entry in the record once it has ended, and what it came to,
        /// for the page to show until it has read that entry.
        var entry: String?
        var said: String?
        var question: String?
        var failed = false
    }
    /// The reply in hand for the conversation `thread`, whose requests in the
    /// record are `turns`. Nil when there is none.
    func turn(in thread: String, of turns: [String] = []) -> Live? {
        // An answer that waits out of sight is this conversation's when the computer
        // says so, whatever sent it.
        if away, case .result(let outcome) = phase {
            let mine = outcome.talk == thread || reply?.thread == thread || outcome.entry.map(turns.contains) == true
            guard mine else { return nil }
            return Live(words: reply?.words ?? outcome.heard ?? "", ended: true, entry: outcome.entry,
                        said: outcome.said ?? [outcome.title, outcome.detail].compactMap { $0 }.joined(separator: " "),
                        question: outcome.asked, failed: outcome.tone == .problem)
        }
        guard let reply, reply.thread == thread || reply.follows.map(turns.contains) == true else { return nil }
        switch phase {
        case .writing, .working: return Live(words: reply.words)
        case .asking(_, let steps):
            return Live(words: reply.words, steps: steps, stoppable: request != nil && steps != ["Stopping"], lost: lost)
        default: return nil
        }
    }
    /// Nothing is in hand, so something can be sent. A reply whose computer has
    /// stopped answering holds nothing up: it is let go of for what comes next.
    var free: Bool {
        switch phase {
        case .idle, .result: true
        case .asking: lost
        default: false
        }
    }

    /// Claude has a request in hand, so another must wait: said where a reply would be typed.
    var engaged: Bool {
        if case .asking = phase { !lost } else { false }
    }

    /// Lets go of a reply whose computer has stopped answering, so that the
    /// phone is not held up for it. Claude is not stopped: whatever it makes
    /// of it is in the record when the computer is back.
    func stopWaiting() { letGo() }

    private func letGo() {
        guard lost, case .asking = phase else { return }
        turn += 1
        request = nil
        reply = nil
        lost = false
        away = false
        closing = nil
        phase = .idle
    }
    @ObservationIgnored var now: () -> Date = { .now }
    /// Between two looks at what the assistant has done.
    @ObservationIgnored var between: () async -> Void = { try? await Task.sleep(for: .milliseconds(700)) }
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
    /// Which capture, and which step of it, is in hand: for something that
    /// must act later only if nothing has moved on meanwhile.
    var moment: Int { turn }
    @ObservationIgnored private var counter = 0
    @ObservationIgnored private var limit = 300.0
    /// How long a microphone may take to open (a permission prompt left unanswered).
    @ObservationIgnored var patience = 30.0

    init(ear: Ear) {
        self.ear = ear
        #if DEBUG
        // A long answer, a long list of steps or the open microphone to look at, with no
        // request made (launch argument `-CortexStage answer`, `steps` or `listening`).
        let said = "Tell me at length how a sourdough starter is fed, why it is kept warm and what to do when it smells sharp. Take your time."
        switch UserDefaults.standard.string(forKey: "CortexStage") {
        case "answer":
            phase = .result(Outcome(
                tone: .info, title: "A starter is fed by throwing most of it away and stirring equal weights of flour and water into what is left, once a day on the counter.",
                detail: String(repeating: "It is kept warm because the yeast and the bacteria in it work fastest a little above room temperature, and a cold one rises slowly and tastes flat. A sharp smell means it is hungry, so feed it sooner or keep more of it. ", count: 3)
                    + "Would you like this kept as a note?",
                heard: said, action: .speak("Answer"), typeable: true, stays: true))
        case "steps":
            phase = .asking(heard: said, steps: ["Asking Claude Haiku", "Searching the notes for sourdough", "Reading notes/kitchen/Bread.md",
                                                 "Searching the web for feeding ratios", "Writing notes/kitchen/Starter.md"])
        case "listening": phase = .listening
        default: break
        }
        #endif
    }

    /// The assistant is working on a request that has been put out of sight.
    /// It goes on, the rest of the app is free, and the answer brings the card back.
    private(set) var away = false
    /// The card is up.
    var open: Bool { phase != .idle && !away }
    /// Listening or working: nothing else is started under it.
    var busy: Bool {
        switch phase {
        case .idle, .result: false
        case .asking: !away
        case .opening, .listening, .paused, .writing, .working: true
        }
    }

    /// The capture button: opens the microphone, or ends the recording.
    func press() async {
        letGo()
        switch phase {
        case .listening: await finish()
        case .opening: cancel()
        // Something is in hand that a second press must not throw away.
        case .paused, .writing, .working: return
        // Put out of sight, it is brought back; in sight, a press does not throw it away.
        case .asking: away = false
        // An answer to something sent from the outbox waits here to be read.
        case .result where away: reveal()
        case .idle, .result:
            afresh()
            await start()
        }
    }

    /// Before a new capture, from the button, a hold of it or a widget: it begins
    /// something new, whatever was being gone on with. More of a conversation
    /// that Claude never got goes back to its page, and what was attached to it
    /// is not carried into the new capture.
    func afresh() {
        letGo()
        if following != nil, case .result = phase, !away { cancel() }
        following = nil
    }

    /// A new capture, spoken. What was attached to one that failed stays with it.
    func start() async {
        ear.drop()
        turn += 1
        reply = nil
        // In this order: giving a correction up starts the old result's count again.
        fixing = nil
        closing = nil
        banked = []
        draft = ""
        notice = nil
        bind()
        guard desk != nil else { return show(homeless) }
        meter = Meter()
        await listen()
    }

    /// Takes the computer serving now as the one this capture is for, and
    /// asks it whether the assistant is there.
    private func bind() {
        desk = host()
        helper = nil
        probe = nil
        assisted = false
        bindings += 1
        detached = desk != nil && later != nil && apart()
        guard let desk, assistant() != nil, !detached else { return }
        let mine = bindings
        helper = Task { [weak self] in
            do {
                let able = try await desk.helper()
                if let self, mine == self.bindings { self.assisted = able }
                return able
            } catch { return error.away ? nil : false }
        }
    }

    private var homeless: Outcome {
        Outcome(tone: .problem, title: "Capture needs your computer",
                detail: "The sample vault stays on this phone. Connect to a desktop vault to capture by voice, photo or text.",
                action: .connect)
    }

    /// Opens the microphone, for a new capture or to go on with one.
    private func listen() async {
        guard let host = desk else { return }
        turn += 1
        let mine = turn
        phase = .opening
        // Asked while the microphone opens, so a computer without voice is
        // said at once and not after a sentence has been spoken to it. One
        // known to be away is not asked: what is said is kept on the phone.
        let status: Task<Result<VoiceStatus, Error>, Never>? = detached ? nil : Task {
            do { return .success(try await host.status()) } catch { return .failure(error) }
        }
        probe = status
        // A microphone that never opens is given up with a message; closing
        // the card gives it up at once.
        Task { [weak self, patience] in
            try? await Task.sleep(for: .seconds(patience))
            guard let self, mine == self.turn, self.phase == .opening else { return }
            self.turn += 1
            self.show(Outcome(tone: .problem, title: "The microphone did not open",
                              detail: "Nothing was recorded.", action: .speak("Try again"), typeable: true))
        }
        do {
            try await ear.open(level: { [weak self] raw, seconds in self?.heard(raw, seconds, turn: mine) },
                               lost: { [weak self] in self?.lost(turn: mine) })
        } catch {
            _ = await status?.value
            guard mine == turn else { return }
            if error is MicrophoneRefused {
                return show(Outcome(tone: .problem, title: "Microphone access is off",
                                    detail: "Allow the microphone for Cortex in Settings to capture by voice.",
                                    action: .settings, typeable: true))
            }
            return show(Outcome(tone: .problem, title: "The microphone could not be opened",
                                detail: error.localizedDescription, action: .speak("Try again"), typeable: true))
        }
        guard mine == turn else { return ear.drop() }
        phase = .listening
        guard let status else { return }
        let answer = await status.value
        guard mine == turn, phase == .listening || phase == .opening else { return }
        switch answer {
        // Away, not unwilling: listening goes on, and what is said is kept on the phone.
        case .failure(let error) where error.away && later != nil:
            detached = true
        case .failure(let error):
            ear.drop()
            show(Outcome(tone: .problem, title: "Your computer can’t be reached",
                         detail: error.localizedDescription, action: .speak("Try again")))
        // A computer that cannot hear still takes what is typed and attached.
        case .success(let status) where !status.available:
            write(because: "That computer’s Cortex has no speech engine, so this one is typed. The Linux desktop app has one.")
        case .success(let status) where !status.ready:
            write(because: "That computer has no speech model yet, so this one is typed. Download one in Settings → Voice there.")
        case .success(let status):
            limit = Double(status.maxSeconds ?? 300)
        }
    }

    private func heard(_ raw: Float, _ seconds: Double, turn mine: Int) {
        guard mine == turn, phase == .listening || phase == .opening else { return }
        // The clock goes on from what was said before a picker was opened.
        let total = seconds + Double(banked.count) / Audio.rate
        meter.report(raw, at: total)
        // A recording has a length the computer will take: at the limit it is
        // handed in, not thrown away.
        if total >= limit, phase == .listening { Task { await finish() } }
    }

    /// Half a sentence is never transcribed or saved.
    private func lost(turn mine: Int) {
        guard mine == turn, phase == .listening || phase == .opening else { return }
        ear.drop()
        banked = []
        show(Outcome(tone: .problem, title: "The microphone stopped",
                     detail: "Nothing was done with what it caught. Say it again.", action: .speak("Speak again"), typeable: true))
    }

    // ── Attachments ─────────────────────────────────────────────────────────

    var full: Bool { attachments.count >= Self.mostAttachments }

    func add(_ item: Attachment) {
        guard open, !full else { return }
        attachments.append(item)
    }

    func remove(_ id: Attachment.ID) {
        attachments.removeAll { $0.id == id }
    }

    /// The camera or a picker is opening. The microphone is put down for it,
    /// and what was said so far is kept to go on from.
    func pause() {
        switch phase {
        case .listening: banked += ear.close()
        case .opening:
            turn += 1
            ear.drop()
        default: return
        }
        phase = .paused
    }

    /// The picker is gone: listening goes on from where it was.
    func resume() async {
        guard phase == .paused else { return }
        await listen()
    }

    // ── Typing ──────────────────────────────────────────────────────────────

    /// Typing in place of speaking. The microphone is put down and nothing it
    /// caught is used.
    func write(because why: String? = nil) {
        turn += 1
        reply = nil
        ear.drop()
        banked = []
        fixing = nil
        closing = nil
        if desk == nil { bind() }
        guard desk != nil else { return show(homeless) }
        notice = why
        phase = .writing
    }

    /// Goes on with a request from the record: the keyboard opens, and what
    /// is typed or said next goes to Claude in that request's conversation.
    func goOn(with entry: String, asked: String, in thread: String? = nil, draft words: String = "") {
        letGo()
        // One request at a time: the one being worked on is shown instead.
        if case .asking = phase { away = false; return }
        guard !busy else { return }
        away = false
        compose()
        // With no computer there is nothing to go on with, and the card says so.
        guard phase == .writing else { return }
        following = Following(entry: entry, asked: asked, thread: thread ?? entry)
        draft = words
    }

    /// Goes on with a request from the record by voice: the microphone opens,
    /// and what is said goes to Claude in that request's conversation.
    func sayOn(with entry: String, asked: String, in thread: String? = nil) async {
        letGo()
        if case .asking = phase { away = false; return }
        guard !busy else { return }
        away = false
        following = Following(entry: entry, asked: asked, thread: thread ?? entry)
        await start()
        // With no computer there is nothing to go on with, and the card says so.
        if bound == nil { following = nil }
    }

    /// Sends what was typed under a conversation, from its page. No card comes
    /// up over the page: the request is the conversation's next turn there, and
    /// so is what comes of it. What Claude never gets is handed back to the
    /// page (`returned`), and what cannot be sent yet is kept to send later.
    /// False when something else is in hand and nothing was taken.
    @discardableResult func reply(_ words: String, to entry: String, asked: String, in thread: String) async -> Bool {
        guard begin(words, to: entry, asked: asked, in: thread) else { return false }
        await saveTyped()
        return true
    }

    /// The same, for a button: it says at once whether the words were taken.
    func send(_ words: String, to entry: String, asked: String, in thread: String) -> Bool {
        guard begin(words, to: entry, asked: asked, in: thread) else { return false }
        Task { await saveTyped() }
        return true
    }

    private func begin(_ words: String, to entry: String, asked: String, in thread: String) -> Bool {
        guard free, !words.trimmed.isEmpty else { return false }
        letGo()
        // Whatever was last talked about elsewhere, this goes on with the request it names.
        chat = nil
        compose()
        guard phase == .writing else { return false }
        attachments = []
        following = Following(entry: entry, asked: asked, thread: thread)
        reply = Reply(thread: thread, follows: entry, words: Capture(words).text)
        returned[thread] = nil
        away = true
        draft = words
        return true
    }

    /// A reply Claude does not have goes back to the page it came from, with
    /// why: its words wait there to be sent again. True when that page is on
    /// screen and shows it; otherwise a card says so too. One with something
    /// attached is the card's, which can hold what is attached.
    private func handBack(_ why: String?) -> Bool {
        guard let reply, let thread = reply.thread, attachments.isEmpty else { return false }
        returned[thread] = Returned(words: reply.words, why: why)
        guard thread == reading else { return false }
        turn += 1
        self.reply = nil
        following = nil
        request = nil
        draft = ""
        closing = nil
        away = false
        phase = .idle
        return true
    }

    /// The page that showed a reply has what came of it: nothing waits to be read.
    func seen() {
        guard away, case .result = phase else { return }
        turn += 1
        // The page's box is where it is gone on with, or a question on it answered. The
        // capture button begins something new, and is not taken for more of this.
        chat = nil
        reply = nil
        away = false
        closing = nil
        phase = .idle
    }

    /// A new capture, typed from the start: what a widget's keyboard opens.
    /// The computer serving now is taken as the one it is for, as `start` does.
    func compose() {
        ear.drop()
        turn += 1
        reply = nil
        fixing = nil
        closing = nil
        banked = []
        draft = ""
        notice = nil
        bind()
        guard desk != nil else { return show(homeless) }
        phase = .writing
    }

    /// Saves what was typed, and what is attached to it.
    func saveTyped() async {
        guard phase == .writing else { return }
        // Typed or spoken, the words that asked for it to be kept are not part of what is kept.
        let noted = Capture.noted(draft) && !directed
        await keep(noted ? Capture.words(of: draft) : draft, plain: noted)
    }

    // ── Saving ──────────────────────────────────────────────────────────────

    /// Ends the recording and saves what was said.
    func finish() async {
        guard phase == .listening, let host = bound else { return }
        let mine = turn
        // Never longer than the computer takes: a last block over the limit
        // would have the whole recording turned away.
        let samples = Array((banked + ear.close()).prefix(Int(limit * Audio.rate)))
        banked = []
        // Too short to hold a word: not worth the computer's time. A
        // photograph needs no words to be kept.
        guard Double(samples.count) >= Audio.rate / 5 else { return await keep("") }
        phase = .working(title: "Transcribing", heard: nil)
        // Finished before the computer had said anything at all: whether it is
        // there is settled first, which is sooner than a recording would find out.
        if !detached, later != nil, let probe, case .failure(let error) = await probe.value, error.away { detached = true }
        guard mine == turn else { return }
        if detached { return hold(Held(samples: samples), heard: nil) }
        let transcript: Transcript
        do { transcript = try await host.transcribe(samples) } catch {
            guard mine == turn else { return }
            if error.away, later != nil { return hold(Held(samples: samples), heard: nil) }
            return show(Outcome(tone: .problem, title: "That couldn’t be turned into words",
                                detail: error.localizedDescription + " Nothing was saved.", action: .speak("Speak again"), typeable: true))
        }
        guard mine == turn else { return }
        guard transcript.speech else { return await keep("") }
        // "Note that …" is kept as it was said. Anything else may be a request,
        // and after a question, or going on with a request, whatever is said is Claude's.
        let noted = Capture.noted(transcript.text) && !directed
        await keep(noted ? Capture.words(of: transcript.text) : transcript.text, plain: noted)
    }

    /// Sends what is attached, then hands the words to the assistant or, when
    /// they are only to be kept (`plain`) or there is no assistant, writes the
    /// line. A file that did not arrive is tried again without sending the
    /// others twice.
    func keep(_ said: String, plain: Bool = false) async {
        guard let host = bound else { return }
        let words = Capture(said).text
        guard !words.isEmpty || !attachments.isEmpty else {
            if phase == .writing { return }
            return show(Outcome(tone: .info, title: "I didn’t catch that", detail: "Nothing was saved.", action: .speak("Try again")))
        }
        turn += 1
        let mine = turn
        closing = nil
        // Sent from the card: the same words do not also wait for the conversation's page.
        // Said or typed, they are what goes back to it if the card is put away unsent.
        if let following {
            returned[following.thread] = nil
            draft = words
        }
        if detached { return hold(Held(text: words, plain: plain), heard: words) }
        let waiting = attachments.filter { $0.path == nil }
        if !waiting.isEmpty {
            phase = .working(title: waiting.count == 1 ? "Sending the attachment" : "Sending \(waiting.count) attachments", heard: words)
        }
        for item in waiting {
            do {
                let path = try await host.attach(name: item.name, data: item.data)
                guard mine == turn else { return }
                if let at = attachments.firstIndex(where: { $0.id == item.id }) { attachments[at].path = path }
            } catch {
                guard mine == turn else { return }
                if error.away, later != nil { return hold(Held(text: words, plain: plain), heard: words) }
                return show(Outcome(tone: .problem, title: "That wasn’t saved", detail: error.localizedDescription,
                                    heard: words.isEmpty ? nil : words, action: .keep(words, plain: plain)))
            }
        }
        let attached = attachments.compactMap { item in item.path.map { Attached(path: $0, name: item.name) } }
        if !plain, let model = assistant(), let helper {
            if waiting.isEmpty { phase = .working(title: "One moment", heard: words) }
            let able = await helper.value
            guard mine == turn else { return }
            // The computer could not be asked whether the assistant is there: it is asked when this is sent.
            if able == nil, later != nil { return hold(Held(text: words, plain: plain), heard: words) }
            // More of a conversation is said to Claude already: a sentence that begins with its name keeps it.
            if able == true { return await ask(following == nil ? Capture.asked(words) : words, with: attached, model: model, on: host) }
        }
        // More of a conversation is no line for the journal: without Claude it is kept in hand.
        if following != nil {
            let why = assistant() == nil ? "The assistant is switched off on this phone. Turn it on under More options."
                : "The assistant is not on that computer."
            if handBack(why) { return }
            return show(Outcome(tone: .problem, title: "Claude isn’t there to go on",
                                detail: assistant() == nil ? "The assistant is switched off on this phone. Turn it on under More options."
                                    : "The assistant is not on that computer.",
                                heard: words.isEmpty ? nil : words, action: .keep(words, plain: plain)))
        }
        await save(Capture(words, attached: attached))
    }

    // ── The assistant ───────────────────────────────────────────────────────

    /// Hands the words and what is attached to the assistant, shows what it
    /// is doing, and then what came of it.
    private func ask(_ words: String, with attached: [Attached], model: String, on host: VoiceHost) async {
        turn += 1
        let mine = turn
        closing = nil
        // Said under the page of the conversation it goes on with: it is shown there.
        if let following, following.thread == reading {
            reply = Reply(thread: following.thread, follows: following.entry, words: words)
            away = true
        }
        lost = false
        phase = .asking(heard: words, steps: [])
        // A request named from the record is gone on with, whatever was last talked about.
        let talk = following == nil ? chat.flatMap { now().timeIntervalSince($0.at) < Assistant.sameTalk ? $0 : nil } : nil
        // What it could not deal with is still worth a line of the note.
        let line = Capture(words, attached: attached)
        let id: String
        do {
            id = try await host.ask(Assistant.Request(text: words, attached: attached.map(\.path), session: talk?.session,
                                                      follows: following?.entry, today: Journal.day(now()), model: model))
        } catch {
            guard mine == turn else { return }
            // A phone that is not signed in there is never let in: its captures are kept as lines.
            if error.localizedDescription.localizedCaseInsensitiveContains("sign in on this device") {
                bindings += 1
                helper = Task<Bool?, Never> { false }
                assisted = false
                following = nil
                return await save(line)
            }
            // Whether the request arrived is only known when the phone never sent it whole.
            if let lost = error as? Unreached, later != nil {
                return hold(Held(text: words, unsure: !lost.unsent), heard: words)
            }
            if handBack(error.localizedDescription) { return }
            var refused = unanswered(error.localizedDescription, line)
            // More of a conversation is no line for the journal: the card can send it again,
            // with what is attached, and putting the card away gives the words back to the page.
            if following != nil { refused.action = .keep(words) }
            return show(refused)
        }
        // Closed while it was being started: it is not left running.
        guard mine == turn else {
            try? await host.stop(id)
            return
        }
        request = id
        // With the computer now: nothing is left in hand to send again.
        attachments = []
        draft = ""
        following = nil
        await follow(id, words: words, line: line, session: talk?.session, on: host, turn: mine)
    }

    /// Follows a request the assistant took from the outbox. It is worked on
    /// out of sight, and what comes of it waits behind the capture button to
    /// be read: nothing comes up over what the person is doing now.
    /// `settled` is told whether the assistant saw it through.
    func adopt(_ id: String, words: String, line: Capture, session: String?, follows: String? = nil, on host: VoiceHost,
               settled: @escaping (Bool) -> Void) {
        guard phase == .idle else { return }
        turn += 1
        // A reply that waited goes on with a conversation: its page shows it as it would one just sent.
        reply = follows.map { Reply(follows: $0, words: line.text) }
        lost = false
        closing = nil
        desk = host
        detached = false
        // It took this request, so the assistant is there: an answer to its question goes to it too.
        bindings += 1
        helper = Task<Bool?, Never> { true }
        assisted = true
        request = id
        queued = settled
        away = true
        phase = .asking(heard: words, steps: [])
        let mine = turn
        Task { await follow(id, words: words, line: line, session: session, on: host, turn: mine) }
    }

    /// Shows what the assistant is doing with a request until it is done.
    private func follow(_ id: String, words: String, line: Capture, session: String?, on host: VoiceHost, turn mine: Int) async {
        var after = 0, session = session, steps: [String] = [], misses = 0, reached = now()
        while true {
            await between()
            guard mine == turn else { return }
            let got: Assistant.Progress
            do {
                got = try await host.follow(id, after: after)
                misses = 0
                reached = now()
                lost = false
            } catch {
                guard mine == turn else { return }
                misses += 1
                // A dropped connection is tried again; a request the computer has forgotten is not.
                // One that was started again has: it knows none of what it was doing, and
                // says so to this phone as a vault that has switched under it.
                let said = error.localizedDescription
                let forgotten = said.localizedCaseInsensitiveContains("no longer known") || said.localizedCaseInsensitiveContains("switched vaults")
                // Out of reach: said after twenty seconds of silence, or as many refused connections.
                // One miss is not silence: the first look after the app was put aside may well fail.
                let gone = error.away && (misses > 20 || (misses > 1 && now().timeIntervalSince(reached) > 20))
                // One shown on its conversation's page is not called a failure for being out of
                // reach: Claude may well still be working. The page says the computer cannot be
                // reached, and it is looked for again, less often, for as long as the request stands.
                if reply != nil, queued == nil, gone {
                    lost = true
                    await wait(3)
                    guard mine == turn else { return }
                    continue
                }
                guard forgotten || misses > 20 || (queued != nil && gone) else { continue }
                request = nil
                chat = nil
                // The computer went out of reach with the outbox's request: the outbox
                // still has it, and takes it up again when the computer is back.
                if queued != nil, !forgotten {
                    queued = nil
                    reply = nil
                    away = false
                    phase = .idle
                    return
                }
                // What it came to, if anything, is in the record, and is read from there.
                await changed()
                guard mine == turn else { return }
                // More of a conversation is no line for the journal, and no card comes up for
                // it: the words go back to its page, to be sent again if no answer is there.
                if queued == nil, let reply, let thread = reply.thread {
                    let why = forgotten ? "Your computer lost track of this." : said
                    returned[thread] = Returned(words: reply.words, why: why + " If no answer to it is above, send it again.", unsent: false)
                    turn += 1
                    self.reply = nil
                    lost = false
                    away = false
                    phase = .idle
                    return
                }
                return conclude(unanswered(said, line), done: false)
            }
            guard mine == turn else { return }
            after = got.next
            for event in got.events {
                switch event.kind {
                case "session": session = event.id ?? session
                case "step":
                    guard let text = event.text else { break }
                    steps.append(text)
                    phase = .asking(heard: words, steps: Array(steps.suffix(4)))
                case "done":
                    // Whatever it wrote is there whether or not anyone is still looking.
                    await changed()
                    // Still the computer's until here: a Stop pressed meanwhile is a stop of a
                    // request that has ended, and not words to hand back as never sent.
                    if request == id { request = nil }
                    guard mine == turn else { return }
                    if event.error == true {
                        chat = nil
                        var failed = unanswered(event.say ?? "The assistant could not finish.", line)
                        failed.entry = event.entry
                        failed.talk = event.thread
                        return conclude(failed, done: false, recorded: true)
                    }
                    chat = event.cancelled == true ? nil : (session, now(), event.question?.isEmpty == false)
                    return conclude(answered(event, to: words, request: id), done: true, recorded: true)
                default: break
                }
            }
        }
    }

    /// What a request came to. The outbox is told how its own ended, and the
    /// result of one nobody was watching waits out of sight until it is asked for.
    /// One that was begun on a conversation's page and is in the computer's
    /// record (`recorded`) is read on that page. No card comes up for it, over
    /// that page or over wherever the person has gone since: it waits behind
    /// the capture button, as an answer to something sent from the outbox does.
    private func conclude(_ outcome: Outcome, done: Bool, recorded: Bool = false) {
        lost = false
        // Out of sight, or with its conversation's page up, it is the page's to show. A card
        // brought up to watch it over anything else keeps what it was watching.
        if recorded, queued == nil, let reply, away || (reply.thread != nil && reply.thread == reading) {
            show(outcome)
            self.reply = reply
            away = true
            return
        }
        guard let settled = queued else { return show(outcome) }
        queued = nil
        // A reply from the outbox that the computer lost track of: its page shows it
        // waiting, with why and Send again. No result waits behind the capture button
        // for it, which would hold up the outbox it is sent again from.
        if !done, !recorded, reply != nil {
            turn += 1
            reply = nil
            away = false
            closing = nil
            phase = .idle
            return settled(false)
        }
        var outcome = outcome
        if !done {
            // The outbox saves the words: there is nothing left to choose.
            outcome.action = nil
            // More of a conversation is no line for the journal: it waits to be sent again.
            if reply == nil {
                outcome.detail = [outcome.detail, "What you captured is kept as a line of the note."].compactMap { $0 }.joined(separator: " ")
            }
        }
        let unseen = away
        // A reply Claude took and could not finish is in the record, on its conversation's
        // page, as that: the outbox has nothing left of it to send or to show.
        let over = done || (recorded && reply != nil)
        show(outcome)
        away = unseen
        settled(over)
    }

    /// Brings an answer that waited out of sight into it.
    private func reveal() {
        away = false
        // A card has it now, and what is done from the card is the card's.
        reply = nil
        // A question is as fresh as the moment it is read.
        if chat?.asking == true { chat?.at = now() }
    }

    /// Keeps the capture in hand on the phone, to be sent when the computer can be reached.
    private func hold(_ given: Held, heard: String?) {
        var held = given
        held.attachments = attachments
        held.model = held.plain ? nil : assistant()
        held.made = now()
        if !held.plain, let following {
            held.follows = following.entry
        } else if !held.plain, let talk = chat, now().timeIntervalSince(talk.at) < Assistant.sameTalk {
            held.session = talk.session
            held.answer = talk.asking
        }
        do { try later?(held) } catch {
            if handBack(error.localizedDescription) { return }
            return show(Outcome(tone: .problem, title: "That couldn’t be kept", detail: error.localizedDescription,
                                heard: heard, action: held.samples.isEmpty ? .keep(held.text, plain: held.plain) : nil))
        }
        // Sent from a conversation's page: it is shown there, waiting, and no card says so over it.
        if reply != nil, held.samples.isEmpty {
            turn += 1
            reply = nil
            following = nil
            attachments = []
            draft = ""
            chat?.asking = false
            away = false
            phase = .idle
            return
        }
        // On the phone now: nothing is left in hand.
        attachments = []
        draft = ""
        following = nil
        chat?.asking = false
        let spoken = !held.samples.isEmpty
        show(Outcome(tone: .kept, title: "Kept on this phone",
                     detail: held.unsure ? "Your computer stopped answering as this was sent. Look under More to send it again."
                        : spoken ? "Your computer can’t be reached. The recording is sent, and turned into words, when it can be."
                        : "Your computer can’t be reached. This is sent when it can be.",
                     heard: heard?.isEmpty == false ? heard : nil))
    }

    private func unanswered(_ why: String, _ line: Capture) -> Outcome {
        Outcome(tone: .problem, title: "The assistant could not do that", detail: why,
                heard: line.text.isEmpty ? nil : line.text, action: .note(line))
    }

    /// The first sentence is the heading and the rest goes under it, as the desktop shows it.
    private func answered(_ event: Assistant.Event, to words: String, request id: String) -> Outcome {
        let question = event.question.flatMap { $0.trimmed.isEmpty ? nil : $0.trimmed }
        let say = (event.say ?? "").trimmed
        let wrote = event.changed?.isEmpty == false
        var outcome = Outcome(tone: question == nil ? .done : .info, title: "Done", heard: words.isEmpty ? nil : words)
        outcome.stays = true
        outcome.talk = event.thread
        outcome.entry = event.entry
        outcome.said = say.isEmpty ? nil : say
        outcome.asked = question
        outcome.note = event.note
        outcome.request = event.undo == true ? id : nil
        if event.cancelled == true {
            outcome.tone = .info
            outcome.title = "Stopped"
            outcome.detail = wrote ? "What it had already written was kept." : nil
            outcome.action = .speak("Speak again")
            return outcome
        }
        var sentences = Self.sentences(question ?? say)
        outcome.title = sentences.isEmpty ? "Done" : sentences.removeFirst()
        let rest = (sentences + (question == nil ? [] : [say])).filter { !$0.isEmpty }.joined(separator: " ")
        outcome.detail = rest.isEmpty ? nil : rest
        outcome.action = .speak(question == nil ? "Speak again" : "Answer")
        outcome.typeable = question != nil
        return outcome
    }

    static func sentences(_ text: String) -> [String] {
        var out: [String] = [], current = ""
        let words = text.split(whereSeparator: \.isWhitespace)
        for word in words {
            current += (current.isEmpty ? "" : " ") + word
            if let last = word.last, ".!?".contains(last) {
                out.append(current)
                current = ""
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }

    /// Stops the assistant. What it had written stays, and is shown with its Undo.
    func stop() {
        // A reply the computer does not have yet is given up, and its words go back
        // to the page: if it arrives after all, it is stopped there (`ask`).
        if request == nil, let reply, reply.thread == reading, queued == nil, !free, handBack(nil) { return }
        // The computer cannot be told to stop: the phone stops waiting for it.
        if lost {
            if let id = request, let host = bound { Task { try? await host.stop(id) } }
            return letGo()
        }
        guard case .asking(let heard, _) = phase, let id = request, let host = bound else { return }
        // One shown on its conversation's page is stopped there.
        if reply == nil { away = false }
        phase = .asking(heard: heard, steps: ["Stopping"])
        Task { try? await host.stop(id) }
    }

    /// Takes back everything a request changed, as one step.
    func revert(_ outcome: Outcome) async {
        guard let id = outcome.request, let host = bound else { return }
        turn += 1
        let mine = turn
        closing = nil
        phase = .working(title: "Taking it back", heard: outcome.heard ?? "")
        do { try await host.revert(id) } catch {
            guard mine == turn else { return }
            var kept = outcome
            kept.tone = .problem
            kept.title = "That couldn’t be taken back"
            kept.detail = error.localizedDescription
            kept.action = nil
            kept.typeable = false
            return show(kept)
        }
        await changed()
        guard mine == turn else { return }
        show(Outcome(tone: .info, title: "Taken back", detail: "What that request changed is undone."))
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
            if error.away, later != nil {
                // Under the same id: if the line did land and only the answer was lost, it is not written twice.
                if attachments.isEmpty {
                    attachments = capture.attached.map { sent in
                        var item = Attachment(name: sent.name, data: Data())
                        item.path = sent.path
                        return item
                    }
                }
                return hold(Held(id: capture.id, text: capture.text, plain: true), heard: capture.text)
            }
            return show(Outcome(tone: .problem, title: "That wasn’t saved", detail: error.localizedDescription,
                                heard: capture.text.isEmpty ? nil : capture.text, action: .save(capture)))
        }
        // In the note now: nothing is left in hand to send again.
        attachments = []
        draft = ""
        // Written whether or not anyone is still looking: say so if they are.
        await changed()
        guard mine == turn else { return }
        show(saved(capture, to: host))
    }

    private func saved(_ capture: Capture, to host: VoiceHost) -> Outcome {
        let with = capture.attached
        let came = with.isEmpty ? nil : with.count > 1 ? "With \(with.count) attachments."
            : with[0].image ? "With a photo." : "With a file."
        return Outcome(tone: .done, title: "Saved to \(host.place)", detail: came,
                       heard: capture.text.isEmpty ? nil : capture.text, capture: capture, action: .speak("Speak again"))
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
        show(Outcome(tone: .info, title: "Taken back",
                     detail: capture.text.isEmpty ? "It was removed from \(host.place)." : "“\(capture.text)” was removed from \(host.place)."))
    }

    /// A misheard word: the corrected line is written, then the first is taken back.
    func fix(_ capture: Capture, to text: String) async {
        let corrected = text.trimmed
        fixing = nil
        guard !corrected.isEmpty, corrected != capture.text else { return }
        await replace(capture, with: Capture(corrected, attached: capture.attached))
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
        show(saved(corrected, to: host))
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
        case .keep(let words, let plain): await keep(words, plain: plain)
        case .note(let capture): await save(capture)
        case .connect, .settings: cancel() // The card's owner opens them.
        }
    }

    /// Puts the card away. A request the assistant is working on goes on out of
    /// sight; anything else under way is given up.
    func close() {
        // What waits out of sight to be read is not thrown away by going elsewhere.
        if case .asking = phase { away = true } else if !away { cancel() }
    }

    /// The card hands over to the page of the conversation it was part of. From
    /// there its box goes on with it, and the capture button begins something new.
    func handOver() {
        cancel()
        chat = nil
    }

    /// Closes the card and gives up whatever was under way.
    func cancel() {
        // Words to go on with a conversation that Claude never got go back to its page:
        // typed on the card, or refused with something attached.
        if let following, !draft.trimmed.isEmpty, returned[following.thread] == nil {
            returned[following.thread] = Returned(words: draft.trimmed, why: nil)
        }
        turn += 1
        away = false
        lost = false
        ear.drop()
        // A request the assistant is on is stopped: what it had written stays.
        if let id = request, let host = bound { Task { try? await host.stop(id) } }
        // Stopped by hand: the computer had the outbox's request, and it is done with.
        queued?(true)
        queued = nil
        request = nil
        // A question that is closed is not waiting for its answer any more.
        chat?.asking = false
        following = nil
        reply = nil
        banked = []
        attachments = []
        draft = ""
        notice = nil
        wants = nil
        fixing = nil
        closing = nil
        phase = .idle
    }

    private func show(_ outcome: Outcome) {
        // An answer that was worked on out of sight comes back into it.
        away = false
        reply = nil
        phase = .result(outcome)
        linger(outcome)
    }

    /// A result that needs nothing more closes by itself: nine seconds when it
    /// can be undone, five when it only says something. Anything that went
    /// wrong, or still has something to try, stays until it is closed.
    private func linger(_ outcome: Outcome) {
        closing = nil
        guard closesByItself, fixing == nil, outcome.tone != .problem, !outcome.stays else { return }
        if outcome.tone == .info, outcome.action != nil { return }
        counter += 1
        let mine = Closing(id: counter, seconds: outcome.capture != nil ? 9 : outcome.tone == .kept ? 7 : 5)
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

// ── Out of sight ────────────────────────────────────────────────────────────

/// A request the assistant is on, as it is told outside the app: iOS shows it
/// in the Dynamic Island and on the Lock Screen once the app is left.
struct Errand: Equatable {
    var title: String
    var detail: String
    /// Still being worked on.
    var running = true
    /// It did what was asked, or came back with a question about it.
    var done = false

    /// One line, short enough for the island.
    static func line(_ text: String) -> String {
        let flat = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return flat.count > 90 ? flat.prefix(89).trimmingCharacters(in: .whitespaces) + "…" : flat
    }
}

extension Voice.Phase {
    /// This step of a request as it is told outside the app. Nil when the
    /// assistant has nothing in hand; a result only means something here when
    /// it is what a request came to.
    var errand: Errand? {
        switch self {
        case .asking(let heard, let steps):
            return Errand(title: "Claude is working", detail: Errand.line(steps.last ?? heard))
        case .result(let outcome):
            let said = Errand.line(outcome.title)
            if outcome.tone == .kept { return Errand(title: outcome.title, detail: Errand.line(outcome.detail ?? ""), running: false) }
            if outcome.tone == .problem {
                return Errand(title: "Claude could not do that", detail: Errand.line(outcome.detail ?? ""), running: false)
            }
            // It asked something back: the request is waiting for its answer.
            if outcome.typeable { return Errand(title: "Claude has a question", detail: said, running: false, done: true) }
            if outcome.tone == .info { return Errand(title: "Claude was stopped", detail: Errand.line(outcome.detail ?? ""), running: false) }
            return Errand(title: "Claude is done", detail: said, running: false, done: true)
        default:
            return nil
        }
    }
}
