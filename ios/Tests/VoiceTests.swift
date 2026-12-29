import XCTest
@testable import Cortex

private final class Mic: Ear {
    var samples = [Float](repeating: 0.2, count: 16_000)
    var refuse = false
    var level: (@MainActor (Float, Double) -> Void)?
    var lost: (@MainActor () -> Void)?
    private(set) var recording = false
    private(set) var dropped = 0

    var stuck = false
    var unstick: CheckedContinuation<Void, Never>?

    func open(level: @escaping @MainActor (Float, Double) -> Void, lost: @escaping @MainActor () -> Void) async throws {
        if refuse { throw MicrophoneRefused() }
        if stuck { await withCheckedContinuation { unstick = $0 } }
        self.level = level
        self.lost = lost
        recording = true
    }
    func close() -> [Float] { recording = false; return samples }
    func drop() { if recording { dropped += 1 }; recording = false }
}

private final class Computer: VoiceHost {
    var state = VoiceStatus(available: true, ready: true)
    var says = Transcript(text: " Water the garden ", speech: true)
    var lines: [Capture] = []
    var failing: String?
    /// Fails taking a line back only, or holds it until released.
    var keeping: String?
    /// Takes the line back, then loses the answer on the way to the phone.
    var losing: String?
    private var taken = Set<String>()
    var holdRetract = false
    var retracting: CheckedContinuation<Void, Never>?
    var holding: CheckedContinuation<Void, Never>?
    var hold = false
    var heard: [Int] = []
    var place = "today’s note"
    var files: [String] = []
    var refusing: String?
    /// The assistant is on this computer.
    var able = false
    var asked: [Assistant.Request] = []
    /// What the assistant reports, one batch for each time it is asked.
    var script: [[Assistant.Event]] = []
    var turnedAway: String?
    var dropping = 0
    var stopped: [String] = []
    var reverted: [String] = []
    var stuckUndo: String?

    func helper() async throws -> Bool { able }
    func ask(_ request: Assistant.Request) async throws -> String {
        if let turnedAway { throw Problem(turnedAway) }
        asked.append(request)
        return "a\(asked.count)"
    }
    func follow(_ id: String, after: Int) async throws -> Assistant.Progress {
        if dropping > 0 {
            dropping -= 1
            throw Problem("The request timed out.")
        }
        if script.isEmpty {
            // Nothing new, until it is stopped.
            guard stopped.contains(id) else { return Assistant.Progress(events: [], next: after) }
            return Assistant.Progress(events: [Assistant.Event(kind: "done", error: false, say: "Stopped.", changed: ["notes/research/flights.md"], undo: true, cancelled: true)], next: after + 1)
        }
        let batch = script.removeFirst()
        return Assistant.Progress(events: batch, next: after + batch.count)
    }
    func stop(_ id: String) async throws { stopped.append(id) }
    func revert(_ id: String) async throws {
        if let stuckUndo { throw Problem(stuckUndo) }
        reverted.append(id)
    }

    func status() async throws -> VoiceStatus { state }
    func transcribe(_ samples: [Float]) async throws -> Transcript {
        heard.append(samples.count)
        if hold { await withCheckedContinuation { holding = $0 } }
        if let failing { throw Problem(failing) }
        return says
    }
    func append(_ capture: Capture) async throws {
        if let failing { throw Problem(failing) }
        if !lines.contains(capture) { lines.append(capture) }
    }
    func attach(name: String, data: Data) async throws -> String {
        if let refusing { throw Problem(refusing) }
        files.append(name)
        return "assets/\(files.count)-\(name)"
    }
    func retract(_ capture: Capture) async throws {
        if holdRetract { await withCheckedContinuation { retracting = $0 } }
        if let failing = failing ?? keeping { throw Problem(failing) }
        // Taking the same line back twice is answered as done, as the computer does.
        if taken.contains(capture.id) { return }
        guard lines.contains(capture) else { throw Problem("That capture was not saved from this device.") }
        lines.removeAll { $0 == capture }
        taken.insert(capture.id)
        if let losing { throw Problem(losing) }
    }
}

@MainActor
final class VoiceTests: XCTestCase {
    private func rig() -> (Voice, Mic, Computer) {
        let mic = Mic(), computer = Computer()
        let voice = Voice(ear: mic)
        voice.host = { computer }
        // A result that closes by itself would end a test early.
        voice.closesByItself = false
        // Whatever this machine has switched on is not what is tested.
        voice.assistant = { nil }
        voice.between = { await Task.yield() }
        return (voice, mic, computer)
    }

    /// A phone with the assistant on, and a computer that has it.
    private func assisted() -> (Voice, Mic, Computer) {
        let (voice, mic, computer) = rig()
        voice.assistant = { "opus" }
        computer.able = true
        return (voice, mic, computer)
    }

    private func done(_ say: String, question: String? = nil, note: String? = nil, changed: [String] = [], undo: Bool = false) -> Assistant.Event {
        Assistant.Event(kind: "done", error: false, say: say, question: question, note: note, changed: changed, undo: undo)
    }

    private func outcome(_ voice: Voice, file: StaticString = #filePath, line: UInt = #line) -> Voice.Outcome {
        guard case .result(let outcome) = voice.phase else {
            XCTFail("No result on the card: \(voice.phase)", file: file, line: line)
            return Voice.Outcome(tone: .problem, title: "")
        }
        return outcome
    }

    func testMeterDrawsOneBarForEachQuarterSecond() {
        var meter = Meter()
        for report in 0..<25 { meter.report(report == 4 ? 0.1 : 0.001, at: Double(report) * 0.08) }
        // Two seconds of reports are eight bars, not twenty-five.
        XCTAssertEqual(meter.step, 8)
        XCTAssertEqual(meter.row.count, Meter.bars)
        // The loud report stays visible for its whole bar, not for one report.
        XCTAssertEqual(meter.levels[1], Meter.curve(0.1))
        XCTAssertTrue(meter.heard)
        for report in 0..<400 { meter.report(0.001, at: 2 + Double(report) * 0.08) }
        XCTAssertEqual(meter.levels.count, Meter.bars)
    }

    func testMeterSaysWhenNothingIsHeard() {
        var meter = Meter()
        meter.report(0.0005, at: 3.9)
        XCTAssertFalse(meter.unheard)
        meter.report(0.0005, at: 4.1)
        XCTAssertTrue(meter.unheard)
        meter.report(0.05, at: 4.2)
        XCTAssertFalse(meter.unheard)
    }

    func testAudioIsSentAsTheComputerReadsIt() {
        // Little-endian 16-bit samples: 0, full scale up, full scale down.
        XCTAssertEqual(Data(base64Encoded: Audio.encode([0, 1, -1, 2])), Data([0, 0, 0xff, 0x7f, 0, 0x80, 0xff, 0x7f]))
        let halved = Audio.resample([1, 3, 5, 7, 9, 11], rate: 32_000)
        XCTAssertEqual(halved, [2, 6, 10])
        XCTAssertEqual(Audio.resample([1, 2, 3], rate: 16_000), [1, 2, 3])
        XCTAssertEqual(Audio.resample(Array(repeating: 0.5, count: 48_000), rate: 48_000).count, 16_000)
    }

    func testCaptureNamesItsLine() {
        let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 26, hour: 7, minute: 5))!
        let capture = Capture("  Call Sam  ", now: now)
        XCTAssertEqual(capture.text, "Call Sam")
        XCTAssertEqual(capture.date, "2026-12-26")
        XCTAssertEqual(capture.time, "07:05")
        XCTAssertEqual(capture.id.count, 32)
        XCTAssertTrue(capture.id.allSatisfy(\.isHexDigit))
        XCTAssertNotEqual(capture.id, Capture("Call Sam", now: now).id)
    }

    func testTheWordsThatAskedAreNotSaved() {
        XCTAssertEqual(Capture.words(of: "Note that the garden needs water."), "The garden needs water.")
        XCTAssertEqual(Capture.words(of: "make a note of the door code, 4417"), "The door code, 4417")
        XCTAssertEqual(Capture.words(of: "Note to self: call the bank"), "Call the bank")
        // Not a request to keep something: kept whole.
        XCTAssertEqual(Capture.words(of: "Notes from the meeting were good"), "Notes from the meeting were good")
        XCTAssertEqual(Capture.words(of: "Note taking is going well"), "Note taking is going well")
        XCTAssertEqual(Capture.words(of: "Note that"), "Note that")
    }

    func testASentenceIsSavedAndTakenBack() async {
        let (voice, mic, computer) = rig()
        var refreshed = 0
        voice.changed = { refreshed += 1 }
        await voice.press()
        XCTAssertEqual(voice.phase, .listening)
        mic.level?(0.1, 0.5)
        XCTAssertEqual(voice.meter.step, 1)
        await voice.press()
        let saved = outcome(voice)
        XCTAssertEqual(saved.title, "Saved to today’s note")
        XCTAssertEqual(saved.heard, "Water the garden")
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garden"])
        XCTAssertEqual(refreshed, 1)
        await voice.undo(saved.capture!)
        XCTAssertEqual(outcome(voice).title, "Taken back")
        XCTAssertTrue(computer.lines.isEmpty)
        XCTAssertEqual(refreshed, 2)
    }

    func testAMisheardWordIsCorrected() async {
        let (voice, _, computer) = rig()
        await voice.start()
        await voice.finish()
        let first = outcome(voice).capture!
        voice.fixing = first.text
        await voice.fix(first, to: " Water the garlic ")
        XCTAssertNil(voice.fixing)
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garlic"])
        XCTAssertEqual(outcome(voice).heard, "Water the garlic")
        // The same words again change nothing.
        let second = outcome(voice).capture!
        await voice.fix(second, to: "Water the garlic")
        XCTAssertEqual(computer.lines, [second])
    }

    func testACorrectionIsNeverLost() async {
        let (voice, _, computer) = rig()
        await voice.start()
        await voice.finish()
        let first = outcome(voice).capture!
        // The connection drops before the corrected line is written: the
        // first line stands and the correction can be tried again.
        computer.failing = "The request timed out."
        await voice.fix(first, to: "Water the garlic")
        let failed = outcome(voice)
        XCTAssertEqual(failed.title, "That couldn’t be corrected")
        XCTAssertEqual(failed.heard, "Water the garlic")
        XCTAssertEqual(computer.lines, [first])
        // The first line cannot be removed: both are there, and that is said.
        computer.failing = nil
        computer.keeping = "The request timed out."
        await voice.perform(failed.action!)
        let half = outcome(voice)
        XCTAssertEqual(half.title, "The first line may still be there")
        XCTAssertEqual(half.action, .takeBack(first))
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garden", "Water the garlic"])
        computer.keeping = nil
        await voice.perform(half.action!)
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garlic"])
    }

    func testALostAnswerDoesNotClaimTheFirstLineIsThere() async {
        let (voice, _, computer) = rig()
        await voice.start()
        await voice.finish()
        let first = outcome(voice).capture!
        // The first line is removed, but the phone never hears that it was.
        computer.losing = "The request timed out."
        await voice.fix(first, to: "Water the garlic")
        let unsure = outcome(voice)
        XCTAssertEqual(unsure.title, "The first line may still be there")
        XCTAssertEqual(unsure.action, .takeBack(first))
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garlic"])
        // Trying again finds it already gone, and leaves the corrected line alone.
        computer.losing = nil
        await voice.perform(unsure.action!)
        XCTAssertEqual(outcome(voice).title, "Taken back")
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garlic"])
    }

    func testACorrectionIsFinishedBehindAClosedCard() async {
        let (voice, _, computer) = rig()
        await voice.start()
        await voice.finish()
        let first = outcome(voice).capture!
        computer.holdRetract = true
        async let fixing: Void = voice.fix(first, to: "Water the garlic")
        while computer.retracting == nil { await Task.yield() }
        // The card is closed half way through: the note still ends up corrected.
        voice.cancel()
        computer.holdRetract = false
        computer.retracting?.resume()
        await fixing
        XCTAssertEqual(voice.phase, .idle)
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garlic"])
    }

    func testALineStaysWithTheComputerItWasSaidTo() async {
        let (voice, _, first) = rig()
        let second = Computer()
        await voice.start()
        first.hold = true
        async let finishing: Void = voice.finish()
        while first.holding == nil { await Task.yield() }
        // The phone is pointed at another computer while the first transcribes.
        voice.host = { second }
        first.hold = false
        first.holding?.resume()
        await finishing
        XCTAssertEqual(first.lines.map(\.text), ["Water the garden"])
        XCTAssertTrue(second.lines.isEmpty)
        await voice.undo(outcome(voice).capture!)
        XCTAssertTrue(first.lines.isEmpty)
    }

    func testARecordingIsNeverLongerThanTheComputerTakes() async {
        let (voice, mic, computer) = rig()
        computer.state = VoiceStatus(available: true, ready: true, maxSeconds: 2)
        mic.samples = [Float](repeating: 0.2, count: 32_512)
        await voice.start()
        await voice.finish()
        XCTAssertEqual(computer.heard, [32_000])
    }

    func testTheCardSaysWhereTheLineWent() async {
        let (voice, _, computer) = rig()
        computer.place = "your journal folder"
        XCTAssertEqual(voice.place, "your journal folder")
        await voice.start()
        await voice.finish()
        XCTAssertEqual(outcome(voice).title, "Saved to your journal folder")
    }

    func testSilenceSavesNothing() async {
        let (voice, mic, computer) = rig()
        computer.says = Transcript(text: "", speech: false)
        await voice.start()
        await voice.finish()
        XCTAssertEqual(outcome(voice).title, "I didn’t catch that")
        // A recording too short to hold a word is not sent at all.
        computer.failing = "must not be asked"
        mic.samples = [0.2]
        await voice.start()
        await voice.finish()
        XCTAssertEqual(outcome(voice).title, "I didn’t catch that")
        XCTAssertTrue(computer.lines.isEmpty)
    }

    func testWordsSurviveAFailedSave() async {
        let (voice, _, computer) = rig()
        await voice.start()
        computer.hold = true
        async let finishing: Void = voice.finish()
        while computer.holding == nil { await Task.yield() }
        // The computer hears the sentence, then the connection drops before it is written.
        computer.hold = false
        computer.holding?.resume()
        await finishing
        let saved = outcome(voice).capture!
        await voice.undo(saved)
        computer.failing = "The request timed out."
        await voice.save(saved)
        let failed = outcome(voice)
        XCTAssertEqual(failed.title, "That wasn’t saved")
        XCTAssertEqual(failed.heard, "Water the garden")
        XCTAssertEqual(failed.action, .save(saved))
        computer.failing = nil
        await voice.perform(failed.action!)
        XCTAssertEqual(computer.lines, [saved])
    }

    func testADiscardedRecordingIsNeverSaved() async {
        let (voice, _, computer) = rig()
        await voice.start()
        computer.hold = true
        async let finishing: Void = voice.finish()
        while computer.holding == nil { await Task.yield() }
        XCTAssertEqual(voice.phase, .working(title: "Transcribing", heard: nil))
        voice.cancel()
        computer.holding?.resume()
        await finishing
        XCTAssertEqual(voice.phase, .idle)
        XCTAssertTrue(computer.lines.isEmpty)
    }

    func testALostMicrophoneUsesNothingItCaught() async {
        let (voice, mic, computer) = rig()
        await voice.start()
        mic.level?(0.2, 1)
        mic.lost?()
        XCTAssertEqual(outcome(voice).title, "The microphone stopped")
        XCTAssertEqual(mic.dropped, 1)
        await voice.finish()
        XCTAssertTrue(computer.lines.isEmpty)
    }

    func testAMicrophoneThatNeverOpensIsGivenUp() async {
        let (voice, mic, computer) = rig()
        mic.stuck = true
        voice.patience = 0.01
        async let starting: Void = voice.start()
        while voice.phase == .idle || voice.phase == .opening { await Task.yield() }
        XCTAssertEqual(outcome(voice).title, "The microphone did not open")
        // It opens after all, too late: nothing is recorded behind the message.
        mic.unstick?.resume()
        await starting
        XCTAssertEqual(outcome(voice).title, "The microphone did not open")
        XCTAssertFalse(mic.recording)
        XCTAssertTrue(computer.lines.isEmpty)
    }

    func testWhatStandsInTheWayIsSaid() async {
        let (voice, mic, computer) = rig()
        voice.host = { nil }
        await voice.start()
        XCTAssertEqual(outcome(voice).action, .connect)
        voice.host = { computer }
        computer.state = VoiceStatus(available: false, ready: false)
        await voice.start()
        // A computer that cannot hear still takes what is typed.
        XCTAssertEqual(voice.phase, .writing)
        XCTAssertEqual(voice.notice?.contains("no speech engine"), true)
        XCTAssertEqual(mic.dropped, 1)
        computer.state = VoiceStatus(available: true, ready: false)
        await voice.start()
        XCTAssertEqual(voice.phase, .writing)
        XCTAssertEqual(voice.notice?.contains("no speech model"), true)
        mic.refuse = true
        await voice.start()
        XCTAssertEqual(outcome(voice).action, .settings)
        // A microphone that is refused leaves typing.
        XCTAssertTrue(outcome(voice).typeable)
        voice.write()
        XCTAssertEqual(voice.phase, .writing)
    }

    func testAPhotoAndAFileGoWithWhatWasSaid() async {
        let (voice, _, computer) = rig()
        await voice.start()
        voice.add(Attachment(name: "IMG 2041 (1).JPG", data: Data([1, 2, 3])))
        voice.add(Attachment(name: "Q3 plan.pdf", data: Data([4])))
        XCTAssertEqual(voice.attachments.map(\.name), ["IMG-2041--1.jpg", "Q3-plan.pdf"])
        await voice.finish()
        XCTAssertEqual(computer.files, ["IMG-2041--1.jpg", "Q3-plan.pdf"])
        let saved = outcome(voice)
        XCTAssertEqual(saved.detail, "With 2 attachments.")
        // One line: the words, the picture as a picture and the file as a link.
        XCTAssertEqual(saved.capture?.line,
                       "Water the garden ![IMG-2041--1.jpg](assets/1-IMG-2041--1.jpg) [Q3-plan.pdf](assets/2-Q3-plan.pdf)")
        XCTAssertFalse(saved.capture!.line.contains("\n"))
        XCTAssertTrue(voice.attachments.isEmpty)
        // A correction keeps what came with the words, and sends nothing twice.
        await voice.fix(saved.capture!, to: "Water the roses")
        XCTAssertEqual(outcome(voice).capture?.line,
                       "Water the roses ![IMG-2041--1.jpg](assets/1-IMG-2041--1.jpg) [Q3-plan.pdf](assets/2-Q3-plan.pdf)")
        XCTAssertEqual(computer.files.count, 2)
        XCTAssertEqual(computer.lines.count, 1)
    }

    func testAPhotoNeedsNoWords() async {
        let (voice, _, computer) = rig()
        computer.says = Transcript(text: "", speech: false)
        await voice.start()
        voice.add(Attachment(name: "Photo.jpg", data: Data([1])))
        await voice.finish()
        let saved = outcome(voice)
        XCTAssertEqual(saved.title, "Saved to today’s note")
        XCTAssertEqual(saved.detail, "With a photo.")
        XCTAssertNil(saved.heard)
        XCTAssertEqual(saved.capture?.line, "![Photo.jpg](assets/1-Photo.jpg)")
        // With nothing said and nothing attached there is nothing to save.
        await voice.start()
        await voice.finish()
        XCTAssertEqual(outcome(voice).title, "I didn’t catch that")
        XCTAssertEqual(computer.lines.count, 1)
    }

    func testAFileThatDidNotArriveIsTriedAgainAlone() async {
        let (voice, _, computer) = rig()
        await voice.start()
        voice.add(Attachment(name: "one.png", data: Data([1])))
        await voice.finish()
        XCTAssertEqual(computer.files, ["one.png"])
        // The second capture loses its second file on the way.
        await voice.start()
        voice.add(Attachment(name: "two.png", data: Data([2])))
        computer.refusing = "The connection was lost."
        await voice.finish()
        let failed = outcome(voice)
        XCTAssertEqual(failed.title, "That wasn’t saved")
        XCTAssertEqual(failed.action, .keep("Water the garden"))
        XCTAssertEqual(voice.attachments.count, 1)
        XCTAssertEqual(computer.lines.count, 1)
        computer.refusing = nil
        await voice.perform(failed.action!)
        XCTAssertEqual(computer.files, ["one.png", "two.png"])
        XCTAssertEqual(outcome(voice).capture?.attached.map(\.path), ["assets/2-two.png"])
        XCTAssertEqual(computer.lines.count, 2)
    }

    func testChoosingAPhotoKeepsWhatWasSaidSoFar() async {
        let (voice, mic, computer) = rig()
        await voice.start()
        mic.level?(0.2, 1)
        voice.pause()
        XCTAssertEqual(voice.phase, .paused)
        XCTAssertFalse(mic.recording)
        // Nothing is thrown away, and a second press does not start over.
        XCTAssertEqual(mic.dropped, 0)
        await voice.press()
        XCTAssertEqual(voice.phase, .paused)
        voice.add(Attachment(name: "Photo.jpg", data: Data([1])))
        await voice.resume()
        XCTAssertEqual(voice.phase, .listening)
        // The clock goes on from the second already spoken.
        mic.level?(0.2, 0.5)
        XCTAssertEqual(voice.meter.seconds, 1.5, accuracy: 0.001)
        await voice.finish()
        // Both halves are turned into words together.
        XCTAssertEqual(computer.heard, [32_000])
        XCTAssertEqual(outcome(voice).capture?.attached.count, 1)
    }

    func testWhatIsTypedIsSavedAsOneLine() async {
        let (voice, mic, computer) = rig()
        await voice.start()
        voice.write()
        XCTAssertEqual(voice.phase, .writing)
        XCTAssertFalse(mic.recording)
        // Nothing typed and nothing attached: nothing happens.
        await voice.saveTyped()
        XCTAssertEqual(voice.phase, .writing)
        voice.draft = "Door code is 4417\nask Sam for the key "
        await voice.saveTyped()
        XCTAssertTrue(computer.heard.isEmpty)
        let saved = outcome(voice)
        XCTAssertEqual(saved.capture?.line, "Door code is 4417 ask Sam for the key")
        XCTAssertEqual(voice.draft, "")
        await voice.undo(saved.capture!)
        XCTAssertTrue(computer.lines.isEmpty)
    }

    func testGivingUpDropsWhatWasAttached() async {
        let (voice, _, _) = rig()
        await voice.start()
        voice.add(Attachment(name: "Photo.jpg", data: Data([1])))
        for _ in 0..<10 { voice.add(Attachment(name: "more.jpg", data: Data([1]))) }
        XCTAssertEqual(voice.attachments.count, Voice.mostAttachments)
        voice.remove(voice.attachments[0].id)
        XCTAssertEqual(voice.attachments.count, Voice.mostAttachments - 1)
        voice.cancel()
        XCTAssertTrue(voice.attachments.isEmpty)
        // Nothing is attached to a capture that is not open.
        voice.add(Attachment(name: "Photo.jpg", data: Data([1])))
        XCTAssertTrue(voice.attachments.isEmpty)
    }

    func testAResultClosesByItselfButNotUnderACorrection() async {
        let (voice, _, _) = rig()
        voice.closesByItself = true
        var waits: [CheckedContinuation<Void, Never>] = []
        var asked: [Double] = []
        voice.wait = { seconds in
            asked.append(seconds)
            await withCheckedContinuation { waits.append($0) }
        }
        await voice.start()
        await voice.finish()
        XCTAssertEqual(voice.closing?.seconds, 9)
        // Fix stops the count; giving it up starts it again in full.
        voice.fixing = "Water the garden"
        XCTAssertNil(voice.closing)
        while waits.count < 1 { await Task.yield() }
        waits[0].resume()
        for _ in 0..<5 { await Task.yield() }
        XCTAssertTrue(voice.open)
        voice.fixing = nil
        XCTAssertEqual(voice.closing?.seconds, 9)
        while waits.count < 2 { await Task.yield() }
        waits[1].resume()
        while voice.open { await Task.yield() }
        XCTAssertEqual(asked, [9, 9])
    }

    func testAnOldCountNeverClosesANewRecording() async {
        let (voice, _, _) = rig()
        voice.closesByItself = true
        var waits: [CheckedContinuation<Void, Never>] = []
        voice.wait = { _ in await withCheckedContinuation { waits.append($0) } }
        await voice.start()
        await voice.finish()
        // Speaking again with Fix open: the old result's count is not started again.
        voice.fixing = "Water the garden"
        await voice.start()
        XCTAssertNil(voice.closing)
        XCTAssertEqual(voice.phase, .listening)
        for wait in waits { wait.resume() }
        for _ in 0..<5 { await Task.yield() }
        XCTAssertEqual(voice.phase, .listening)
    }

    func testAScreenReaderTurnedOnStopsTheCount() async {
        let (voice, _, _) = rig()
        voice.closesByItself = true
        var waits: [CheckedContinuation<Void, Never>] = []
        voice.wait = { _ in await withCheckedContinuation { waits.append($0) } }
        await voice.start()
        await voice.finish()
        XCTAssertNotNil(voice.closing)
        voice.closesByItself = false
        XCTAssertNil(voice.closing)
        while waits.isEmpty { await Task.yield() }
        waits[0].resume()
        for _ in 0..<5 { await Task.yield() }
        XCTAssertTrue(voice.open)
    }

    // ── The assistant ───────────────────────────────────────────────────────

    func testWhatIsSaidGoesToTheAssistant() async {
        let (voice, _, computer) = assisted()
        var refreshed = 0
        voice.changed = { refreshed += 1 }
        computer.says = Transcript(text: " Find the cheapest flights to Houston ", speech: true)
        computer.script = [
            [Assistant.Event(kind: "session", id: "s-1"), Assistant.Event(kind: "step", text: "Asking Claude Opus 5.6")],
            [Assistant.Event(kind: "step", text: "Searching the web: flights to Houston")],
            [done("The cheapest is 412 euros with one stop. I wrote up three options.", note: "notes/research/flights.md", changed: ["notes/research/flights.md"], undo: true)],
        ]
        await voice.start()
        // The computer is asked as the microphone opens: the card says so a moment later.
        while !voice.assisted { await Task.yield() }
        await voice.finish()
        XCTAssertEqual(computer.asked.map(\.text), ["Find the cheapest flights to Houston"])
        XCTAssertEqual(computer.asked[0].model, "opus")
        XCTAssertNil(computer.asked[0].session)
        // Nothing is written by the phone: what to do with it is the assistant's.
        XCTAssertTrue(computer.lines.isEmpty)
        let answer = outcome(voice)
        XCTAssertEqual(answer.tone, .done)
        XCTAssertEqual(answer.title, "The cheapest is 412 euros with one stop.")
        XCTAssertEqual(answer.detail, "I wrote up three options.")
        XCTAssertEqual(answer.heard, "Find the cheapest flights to Houston")
        XCTAssertEqual(answer.note, "notes/research/flights.md")
        XCTAssertEqual(answer.request, "a1")
        XCTAssertNil(answer.capture)
        // An answer is read: it does not close under the reader.
        XCTAssertTrue(answer.stays)
        XCTAssertEqual(refreshed, 1)
    }

    func testAnAnswerDoesNotCloseByItself() async {
        let (voice, _, computer) = assisted()
        voice.closesByItself = true
        computer.script = [[done("It is Sunday.")]]
        await voice.start()
        await voice.finish()
        XCTAssertNil(voice.closing)
        XCTAssertEqual(outcome(voice).title, "It is Sunday.")
    }

    func testWhatItIsDoingIsShown() async {
        let (voice, _, computer) = assisted()
        computer.script = [[Assistant.Event(kind: "step", text: "Asking Claude Opus 5.6"), Assistant.Event(kind: "step", text: "Looking through your notes")]]
        await voice.start()
        let asking = Task { await voice.finish() }
        while computer.script.count == 1 || voice.phase == .listening { await Task.yield() }
        for _ in 0..<5 { await Task.yield() }
        XCTAssertEqual(voice.phase, .asking(heard: "Water the garden", steps: ["Asking Claude Opus 5.6", "Looking through your notes"]))
        XCTAssertTrue(voice.busy)
        // A second press does not throw the request away.
        await voice.press()
        XCTAssertTrue(computer.stopped.isEmpty)
        // Stop ends it, and what it had written is reported with its Undo.
        voice.stop()
        await asking.value
        XCTAssertEqual(computer.stopped, ["a1"])
        let stopped = outcome(voice)
        XCTAssertEqual(stopped.title, "Stopped")
        XCTAssertEqual(stopped.detail, "What it had already written was kept.")
        XCTAssertEqual(stopped.request, "a1")
    }

    func testANoteSaidOnPurposeIsOnlySaved() async {
        let (voice, _, computer) = assisted()
        computer.says = Transcript(text: "Note that the garden needs water", speech: true)
        await voice.start()
        await voice.finish()
        XCTAssertTrue(computer.asked.isEmpty)
        XCTAssertEqual(computer.lines.map(\.text), ["The garden needs water"])
        XCTAssertEqual(outcome(voice).title, "Saved to today’s note")
        // Typed the same way, it is saved as typed.
        voice.write()
        voice.draft = "note: door code 4417"
        await voice.saveTyped()
        XCTAssertTrue(computer.asked.isEmpty)
        XCTAssertEqual(computer.lines.count, 2)
        // Anything else typed is a request.
        computer.script = [[done("Done.")]]
        voice.write()
        voice.draft = "What is due this week?"
        await voice.saveTyped()
        XCTAssertEqual(computer.asked.map(\.text), ["What is due this week?"])
        XCTAssertEqual(computer.lines.count, 2)
    }

    func testSwitchedOffHereEverythingIsSaved() async {
        let (voice, _, computer) = assisted()
        voice.assistant = { nil }
        await voice.start()
        XCTAssertFalse(voice.assisted)
        await voice.finish()
        XCTAssertTrue(computer.asked.isEmpty)
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garden"])
    }

    func testAComputerWithoutTheAssistantSaves() async {
        let (voice, _, computer) = assisted()
        computer.able = false
        await voice.start()
        await voice.finish()
        XCTAssertFalse(voice.assisted)
        XCTAssertTrue(computer.asked.isEmpty)
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garden"])
    }

    func testAPhoneThatIsNotSignedInSaves() async {
        let (voice, _, computer) = assisted()
        computer.turnedAway = "Sign in on this device to use the assistant."
        await voice.start()
        await voice.finish()
        XCTAssertEqual(computer.lines.map(\.text), ["Water the garden"])
        XCTAssertEqual(outcome(voice).title, "Saved to today’s note")
        XCTAssertFalse(voice.assisted)
    }

    func testWhatTheAssistantCouldNotDoCanStillBeKept() async {
        let (voice, _, computer) = assisted()
        computer.script = [[Assistant.Event(kind: "done", error: true, say: "The assistant could not finish. Check that Claude Code is signed in and within its usage limits.")]]
        await voice.start()
        voice.add(Attachment(name: "Photo.jpg", data: Data([1])))
        await voice.finish()
        let failed = outcome(voice)
        XCTAssertEqual(failed.tone, .problem)
        XCTAssertEqual(failed.title, "The assistant could not do that")
        XCTAssertEqual(failed.action?.label, "Save as a note")
        XCTAssertTrue(computer.lines.isEmpty)
        await voice.perform(failed.action!)
        XCTAssertEqual(computer.lines.map(\.line), ["Water the garden ![Photo.jpg](assets/1-Photo.jpg)"])
        // The photo was sent once.
        XCTAssertEqual(computer.files, ["Photo.jpg"])
    }

    func testAPhotoGoesWithTheRequest() async {
        let (voice, _, computer) = assisted()
        computer.says = Transcript(text: "", speech: false)
        computer.script = [[done("That looks like about 600 calories.")]]
        await voice.start()
        voice.add(Attachment(name: "Photo.jpg", data: Data([1])))
        await voice.finish()
        XCTAssertEqual(computer.asked.map(\.attached), [["assets/1-Photo.jpg"]])
        XCTAssertEqual(computer.asked[0].text, "")
        XCTAssertTrue(voice.attachments.isEmpty)
        XCTAssertNil(outcome(voice).heard)
    }

    func testWhatIsSaidAfterAQuestionIsTheAnswer() async {
        let (voice, _, computer) = assisted()
        var clock = Date(timeIntervalSince1970: 1_800_000_000)
        voice.now = { clock }
        computer.script = [[Assistant.Event(kind: "session", id: "s-1")], [done("I can log that.", question: "How much did the rice weigh?")]]
        await voice.start()
        await voice.finish()
        let question = outcome(voice)
        XCTAssertEqual(question.tone, .info)
        XCTAssertEqual(question.title, "How much did the rice weigh?")
        XCTAssertEqual(question.detail, "I can log that.")
        XCTAssertEqual(question.action, .speak("Answer"))
        XCTAssertTrue(question.typeable)
        XCTAssertTrue(voice.answering)
        // Even words that would otherwise only be saved.
        computer.says = Transcript(text: "Note that it was 200 grams", speech: true)
        computer.script = [[done("Logged, 260 calories.")]]
        await voice.perform(question.action!)
        await voice.finish()
        XCTAssertEqual(computer.asked.map(\.text), ["Water the garden", "Note that it was 200 grams"])
        XCTAssertEqual(computer.asked[1].session, "s-1")
        XCTAssertFalse(voice.answering)
        XCTAssertTrue(computer.lines.isEmpty)
        // A while later it is a new conversation.
        clock += Assistant.sameTalk + 1
        computer.says = Transcript(text: "And tomorrow?", speech: true)
        computer.script = [[done("Nothing yet.")]]
        await voice.start()
        await voice.finish()
        XCTAssertNil(computer.asked[2].session)
    }

    func testARequestFromTheRecordIsGoneOnWith() async {
        let (voice, _, computer) = assisted()
        // Something else was talked about a moment ago.
        computer.script = [[Assistant.Event(kind: "session", id: "s-1")], [done("It is Sunday.")]]
        await voice.start()
        await voice.finish()
        // Continue, pressed on a request from days ago: the keyboard opens, and the card says what is gone on with.
        voice.goOn(with: "r7", asked: "Find the cheapest flights\nfrom Barcelona to Houston and write up the three best options")
        XCTAssertEqual(voice.phase, .writing)
        XCTAssertEqual(voice.following?.entry, "r7")
        XCTAssertEqual(voice.following?.line, "Find the cheapest flights from Barcelona to Houston and wr…")
        XCTAssertTrue(voice.directed)
        while !voice.assisted { await Task.yield() }
        // Even words that would otherwise only be saved go to Claude.
        voice.draft = "Note that I would rather leave from Madrid"
        computer.script = [[Assistant.Event(kind: "session", id: "s-7")], [done("From Madrid the cheapest is 380.")]]
        await voice.saveTyped()
        XCTAssertEqual(computer.asked.count, 2)
        XCTAssertEqual(computer.asked[1].text, "Note that I would rather leave from Madrid")
        // The computer is told which request, and not the conversation last in hand.
        XCTAssertEqual(computer.asked[1].follows, "r7")
        XCTAssertNil(computer.asked[1].session)
        XCTAssertTrue(computer.lines.isEmpty)
        XCTAssertEqual(outcome(voice).title, "From Madrid the cheapest is 380.")
        // Handed on, it is over: the next thing said goes on with the conversation it became.
        XCTAssertNil(voice.following)
        computer.says = Transcript(text: "And in March?", speech: true)
        computer.script = [[done("In March, 350.")]]
        await voice.start()
        await voice.finish()
        XCTAssertNil(computer.asked[2].follows)
        XCTAssertEqual(computer.asked[2].session, "s-7")
    }

    func testGoingOnIsGivenUpWithTheCardAndSpokenAsWellAsTyped() async {
        let (voice, _, computer) = assisted()
        voice.goOn(with: "r7", asked: "Find flights")
        // Closed without a word: the next capture is a new one.
        voice.cancel()
        XCTAssertNil(voice.following)
        XCTAssertEqual(voice.phase, .idle)
        computer.script = [[done("Done.")]]
        await voice.start()
        await voice.finish()
        XCTAssertNil(computer.asked[0].follows)
        // Speak instead, from the card: what is said goes on with it too.
        voice.goOn(with: "r7", asked: "Find flights")
        computer.says = Transcript(text: "Note the prices in dollars", speech: true)
        computer.script = [[done("In dollars now.")]]
        await voice.start()
        XCTAssertEqual(voice.following?.entry, "r7")
        await voice.finish()
        XCTAssertEqual(computer.asked[1].follows, "r7")
        XCTAssertEqual(computer.asked[1].text, "Note the prices in dollars")
        XCTAssertNil(voice.following)
    }

    func testGoingOnWaitsForARequestThatIsStillBeingWorkedOnAndNeedsClaude() async {
        // While Claude works out of sight, Continue brings that back and starts nothing.
        let (voice, _, computer) = assisted()
        voice.adopt("a1", words: "Find flights", line: Capture("Find flights"), session: nil, on: computer) { _ in }
        voice.goOn(with: "r7", asked: "Something else")
        XCTAssertNil(voice.following)
        guard case .asking = voice.phase else { return XCTFail("\(voice.phase)") }
        XCTAssertTrue(voice.busy)
        voice.cancel()
        // With the assistant switched off here, what is typed is not written into the journal as a line.
        let (plain, _, desk) = rig()
        plain.goOn(with: "r7", asked: "Find flights")
        plain.draft = "And from Madrid?"
        await plain.saveTyped()
        XCTAssertTrue(desk.lines.isEmpty && desk.asked.isEmpty)
        XCTAssertEqual(outcome(plain).tone, .problem)
        XCTAssertEqual(outcome(plain).action, .keep("And from Madrid?", plain: false))
        XCTAssertEqual(plain.following?.entry, "r7")
    }

    func testAClosedQuestionIsNotWaitingForItsAnswer() async {
        let (voice, _, computer) = assisted()
        computer.script = [[done("I can log that.", question: "How much did the rice weigh?")]]
        await voice.start()
        await voice.finish()
        voice.cancel()
        XCTAssertFalse(voice.answering)
        computer.says = Transcript(text: "Note that the garden needs water", speech: true)
        await voice.start()
        await voice.finish()
        XCTAssertEqual(computer.asked.count, 1)
        XCTAssertEqual(computer.lines.map(\.text), ["The garden needs water"])
    }

    func testCallingItByNameIsNotPartOfTheRequest() async {
        let (voice, _, computer) = assisted()
        computer.says = Transcript(text: "Hey Claude, why is the sky blue?", speech: true)
        computer.script = [[done("Because air scatters blue light most.")]]
        await voice.start()
        await voice.finish()
        XCTAssertEqual(computer.asked.map(\.text), ["Why is the sky blue?"])
        XCTAssertEqual(Capture.asked("Claude"), "Claude")
        XCTAssertEqual(Capture.asked("Clauden needs a call"), "Clauden needs a call")
    }

    func testADroppedConnectionDoesNotEndTheRequest() async {
        let (voice, _, computer) = assisted()
        computer.dropping = 3
        computer.script = [[done("It is Sunday.")]]
        await voice.start()
        await voice.finish()
        XCTAssertEqual(outcome(voice).title, "It is Sunday.")
        // One the computer has forgotten is given up, and the words can be kept.
        computer.script = []
        computer.says = Transcript(text: "And tomorrow?", speech: true)
        await voice.start()
        let asking = Task { await voice.finish() }
        while computer.asked.count < 2 { await Task.yield() }
        computer.dropping = 40
        await asking.value
        XCTAssertEqual(outcome(voice).title, "The assistant could not do that")
        XCTAssertEqual(outcome(voice).action?.label, "Save as a note")
    }

    func testClosingTheCardStopsTheAssistant() async {
        let (voice, _, computer) = assisted()
        await voice.start()
        let asking = Task { await voice.finish() }
        while computer.asked.isEmpty { await Task.yield() }
        for _ in 0..<3 { await Task.yield() }
        voice.cancel()
        await asking.value
        for _ in 0..<5 { await Task.yield() }
        XCTAssertEqual(computer.stopped, ["a1"])
        XCTAssertEqual(voice.phase, .idle)
    }

    func testARequestPutAwayCarriesOnAndComesBackWithItsAnswer() async {
        let (voice, _, computer) = assisted()
        await voice.start()
        let asking = Task { await voice.finish() }
        while computer.asked.isEmpty { await Task.yield() }
        for _ in 0..<3 { await Task.yield() }
        // Swiped away, or another page opened: it is out of sight, not stopped.
        voice.close()
        XCTAssertFalse(voice.open)
        XCTAssertTrue(voice.away)
        // The rest of the app is free meanwhile.
        XCTAssertFalse(voice.busy)
        XCTAssertTrue(computer.stopped.isEmpty)
        // The capture button brings it back, and puts nothing new under way.
        await voice.press()
        XCTAssertTrue(voice.open)
        XCTAssertEqual(voice.phase, .asking(heard: "Water the garden", steps: []))
        XCTAssertEqual(computer.asked.count, 1)
        voice.close()
        // The answer comes back into sight by itself.
        computer.script = [[done("It is Sunday.")]]
        await asking.value
        XCTAssertTrue(voice.open)
        XCTAssertFalse(voice.away)
        XCTAssertEqual(outcome(voice).title, "It is Sunday.")
        XCTAssertTrue(computer.stopped.isEmpty)
    }

    func testARequestIsToldOutsideTheAppAsItGoes() async {
        let (voice, _, computer) = assisted()
        XCTAssertNil(voice.phase.errand)
        await voice.start()
        // Nothing is told of a recording: only of what the assistant has.
        XCTAssertNil(voice.phase.errand)
        let asking = Task { await voice.finish() }
        while computer.asked.isEmpty { await Task.yield() }
        for _ in 0..<3 { await Task.yield() }
        XCTAssertEqual(voice.phase.errand, Errand(title: "Claude is working", detail: "Water the garden"))
        computer.script = [[Assistant.Event(kind: "step", text: "Asking Claude Opus 5.6")],
                           [Assistant.Event(kind: "step", text: "Reading   the garden\nnotes")]]
        while voice.phase.errand?.detail != "Reading the garden notes" { await Task.yield() }
        XCTAssertEqual(voice.phase.errand?.running, true)
        computer.script = [[done("The beds were watered on Friday. They are due again.")]]
        await asking.value
        XCTAssertEqual(voice.phase.errand,
                       Errand(title: "Claude is done", detail: "The beds were watered on Friday.", running: false, done: true))
    }

    func testHowARequestEndedIsToldOutsideTheApp() async {
        let (voice, _, computer) = assisted()
        computer.script = [[done("I can log that.", question: "How much did the rice weigh?")]]
        await voice.start()
        await voice.finish()
        XCTAssertEqual(voice.phase.errand,
                       Errand(title: "Claude has a question", detail: "How much did the rice weigh?", running: false, done: true))
        voice.cancel()
        computer.script = [[Assistant.Event(kind: "done", error: true, say: "The vault could not be read.")]]
        await voice.start()
        await voice.finish()
        XCTAssertEqual(voice.phase.errand,
                       Errand(title: "Claude could not do that", detail: "The vault could not be read.", running: false))
        voice.cancel()
        computer.script = [[Assistant.Event(kind: "done", error: false, say: "", cancelled: true)]]
        await voice.start()
        await voice.finish()
        XCTAssertEqual(voice.phase.errand?.title, "Claude was stopped")
        XCTAssertEqual(voice.phase.errand?.done, false)
        let long = String(repeating: "word ", count: 40)
        XCTAssertEqual(Errand.line(long).count, 90)
        XCTAssertTrue(Errand.line(long).hasSuffix("…"))
    }

    func testPuttingAwayARecordingGivesItUp() async {
        let (voice, mic, computer) = assisted()
        await voice.start()
        voice.close()
        XCTAssertEqual(voice.phase, .idle)
        XCTAssertFalse(voice.away)
        XCTAssertEqual(mic.dropped, 1)
        XCTAssertTrue(computer.asked.isEmpty)
        // A finished answer is simply closed.
        computer.script = [[done("It is Sunday.")]]
        await voice.start()
        await voice.finish()
        voice.close()
        XCTAssertEqual(voice.phase, .idle)
    }

    func testARequestIsTakenBackAsOneStep() async {
        let (voice, _, computer) = assisted()
        var refreshed = 0
        voice.changed = { refreshed += 1 }
        computer.script = [[done("Logged.", changed: ["notes/log/2026-12-27.md"], undo: true)]]
        await voice.start()
        await voice.finish()
        let answer = outcome(voice)
        computer.stuckUndo = "Those notes changed since, so this can no longer be undone as one step."
        await voice.revert(answer)
        XCTAssertEqual(outcome(voice).title, "That couldn’t be taken back")
        XCTAssertEqual(outcome(voice).detail, computer.stuckUndo)
        computer.stuckUndo = nil
        await voice.revert(answer)
        XCTAssertEqual(computer.reverted, ["a1"])
        XCTAssertEqual(outcome(voice).title, "Taken back")
        XCTAssertEqual(refreshed, 2)
    }

    func testTheAssistantIsOnUnlessSwitchedOff() {
        let store = UserDefaults(suiteName: "cortex.tests.assistant")!
        store.removePersistentDomain(forName: "cortex.tests.assistant")
        XCTAssertEqual(Assistant.model(store), "opus")
        store.set("haiku", forKey: Assistant.chosen)
        XCTAssertEqual(Assistant.model(store), "haiku")
        store.set("gpt", forKey: Assistant.chosen)
        XCTAssertEqual(Assistant.model(store), "opus")
        store.set(false, forKey: Assistant.switched)
        XCTAssertNil(Assistant.model(store))
        store.removePersistentDomain(forName: "cortex.tests.assistant")
    }

    func testSentencesAreToldApart() {
        XCTAssertEqual(Voice.sentences("It costs 4.50 euros. Shall I book it? Yes"), ["It costs 4.50 euros.", "Shall I book it?", "Yes"])
        XCTAssertEqual(Voice.sentences(""), [])
        XCTAssertTrue(Capture.noted("Remember to call Sam"))
        XCTAssertTrue(Capture.noted("make a note of the door code"))
        XCTAssertFalse(Capture.noted("Notebooks are on sale, find me one"))
        XCTAssertFalse(Capture.noted("What did I note yesterday?"))
    }
}
