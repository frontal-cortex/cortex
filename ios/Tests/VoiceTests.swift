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
        return (voice, mic, computer)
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
        XCTAssertEqual(outcome(voice).title, "Voice isn’t available on that computer")
        XCTAssertEqual(mic.dropped, 1)
        computer.state = VoiceStatus(available: true, ready: false)
        await voice.start()
        XCTAssertEqual(outcome(voice).title, "Voice needs a speech model")
        mic.refuse = true
        await voice.start()
        XCTAssertEqual(outcome(voice).action, .settings)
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
}
