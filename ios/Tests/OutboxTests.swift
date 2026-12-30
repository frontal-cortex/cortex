import Network
import XCTest
@testable import Cortex

/// The computer, as the outbox reaches it: it writes a line once however often
/// it is sent, and can be away, lose an answer or refuse.
private final class Desk: VoiceHost {
    var lines: [Capture] = []
    var appends = 0
    var heard: [Int] = []
    var says = Transcript(text: "Water the garden", speech: true)
    var uploads: [String] = []
    var asked: [Assistant.Request] = []
    var able = true
    /// What the next calls of each kind fail with, in turn. Nil lets one through.
    var failing: [String: [Error?]] = [:]
    /// Does it, then loses the answer on the way back.
    var losing: Set<String> = []
    var script: [[Assistant.Event]] = []
    var forgotten = false

    private func fail(_ what: String) throws {
        guard var waiting = failing[what], !waiting.isEmpty else { return }
        let error = waiting.removeFirst()
        failing[what] = waiting
        if let error { throw error }
    }

    func status() async throws -> VoiceStatus {
        try fail("status")
        return VoiceStatus(available: true, ready: true)
    }
    func transcribe(_ samples: [Float]) async throws -> Transcript {
        try fail("transcribe")
        heard.append(samples.count)
        return says
    }
    func append(_ capture: Capture) async throws {
        try fail("append")
        appends += 1
        if !lines.contains(where: { $0.id == capture.id }) { lines.append(capture) }
        if losing.remove("append") != nil { throw OutboxTests.lost }
    }
    func retract(_ capture: Capture) async throws {}
    func attach(name: String, data: Data) async throws -> String {
        try fail("attach")
        uploads.append(name)
        return "assets/\(uploads.count)-\(name)"
    }
    func helper() async throws -> Bool {
        try fail("helper")
        return able
    }
    func ask(_ request: Assistant.Request) async throws -> String {
        try fail("ask")
        asked.append(request)
        if losing.remove("ask") != nil { throw OutboxTests.lost }
        return "a\(asked.count)"
    }
    func follow(_ id: String, after: Int) async throws -> Assistant.Progress {
        if forgotten { throw Problem("That request is no longer known.", status: 400) }
        try fail("follow")
        guard !script.isEmpty else { return Assistant.Progress(events: [], next: after) }
        let batch = script.removeFirst()
        return Assistant.Progress(events: batch, next: after + batch.count)
    }
}

private final class Silent: Ear {
    var samples = [Float](repeating: 0.2, count: 16_000)
    func open(level: @escaping @MainActor (Float, Double) -> Void, lost: @escaping @MainActor () -> Void) async throws {}
    func close() -> [Float] { samples }
    func drop() {}
}

@MainActor
final class OutboxTests: XCTestCase {
    /// Never left the phone.
    static let away = Unreached(cause: URLError(.cannotConnectToHost), unsent: true)
    /// Sent, and the answer did not come back.
    nonisolated static let lost = Unreached(cause: URLError(.networkConnectionLost), unsent: false)

    private var directory: URL!
    private let noon = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 27, hour: 14, minute: 2))!

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appending(path: "outbox-" + UUID().uuidString, directoryHint: .isDirectory)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func box() -> Outbox {
        let outbox = Outbox(directory: directory)
        // Whatever this machine has switched on is not what is tested.
        outbox.assistant = { nil }
        outbox.now = { self.noon }
        return outbox
    }

    private func names() -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).sorted()
    }

    private func write(_ json: String, as name: String) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try Data(json.utf8).write(to: directory.appending(path: name))
    }

    // ── Keeping and sending a line ──────────────────────────────────────────

    func testATypedLineIsSentUnderTheIdAndTheTimeItWasMadeWith() async throws {
        let outbox = box(), desk = Desk()
        let item = try outbox.add(Held(text: " Buy  oat milk\n", plain: true, made: noon), place: "here", vault: "Fieldnotes")
        XCTAssertEqual(names(), [item.id + ".json"])
        XCTAssertEqual(outbox.count, 1)
        XCTAssertEqual(item.title, "Buy  oat milk")
        // Sent two days later, it is still a line of the day it was said, at the time it was said.
        outbox.now = { self.noon.addingTimeInterval(2 * 86_400) }
        var landed = 0
        outbox.landed = { landed += 1 }
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(desk.lines.map(\.id), [item.id])
        XCTAssertEqual(desk.lines.first?.date, "2026-12-27")
        XCTAssertEqual(desk.lines.first?.time, "14:02")
        XCTAssertEqual(desk.lines.first?.text, "Buy  oat milk")
        XCTAssertEqual(outbox.count, 0)
        XCTAssertEqual(names(), [])
        XCTAssertEqual(landed, 1)
    }

    func testNothingIsRemovedUntilTheComputerHasConfirmedIt() async throws {
        let outbox = box(), desk = Desk()
        let item = try outbox.add(Held(text: "Call Sam", plain: true, made: noon), place: nil, vault: nil)
        desk.failing["append"] = [Self.away]
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(outbox.items.map(\.id), [item.id])
        XCTAssertNil(outbox.items.first?.stuck)
        // The line lands and the answer is lost: it is still here, and sent
        // again under the same id, which the computer writes once.
        desk.losing = ["append"]
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(outbox.count, 1)
        XCTAssertEqual(desk.lines.count, 1)
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(outbox.count, 0)
        XCTAssertEqual(desk.appends, 2)
        XCTAssertEqual(desk.lines.map(\.id), [item.id])
    }

    func testALineThatWasAlreadyTriedKeepsItsId() throws {
        let outbox = box()
        let id = Capture.freshID()
        XCTAssertEqual(try outbox.add(Held(id: id, text: "Once", plain: true), place: nil, vault: nil).id, id)
        // An id the computer would turn away is not used.
        XCTAssertNotEqual(try outbox.add(Held(id: "../../x", text: "Twice", plain: true), place: nil, vault: nil).id, "../../x")
    }

    func testItemsGoInTheOrderTheyWereMadeAndNothingOvertakesOneThatCannotBeSent() async throws {
        let outbox = box(), desk = Desk()
        try outbox.add(Held(text: "Second", plain: true, made: noon.addingTimeInterval(60)), place: nil, vault: nil)
        try outbox.add(Held(text: "First", plain: true, made: noon), place: nil, vault: nil)
        try outbox.add(Held(text: "Third", plain: true, made: noon.addingTimeInterval(120)), place: nil, vault: nil)
        XCTAssertEqual(outbox.items.compactMap(\.text), ["First", "Second", "Third"])
        desk.failing["append"] = [Self.away]
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(desk.lines.count, 0)
        XCTAssertEqual(outbox.count, 3)
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(desk.lines.map(\.text), ["First", "Second", "Third"])
    }

    func testWhatTheComputerRefusesIsSetAsideAndTheRestGoesOn() async throws {
        let outbox = box(), desk = Desk()
        let first = try outbox.add(Held(text: "First", plain: true, made: noon), place: nil, vault: nil)
        try outbox.add(Held(text: "Second", plain: true, made: noon.addingTimeInterval(60)), place: nil, vault: nil)
        desk.failing["append"] = [Problem("Invalid capture or capture over 64 KB", status: 400)]
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(desk.lines.map(\.text), ["Second"])
        XCTAssertEqual(outbox.items.map(\.id), [first.id])
        XCTAssertEqual(outbox.items.first?.standing, "Invalid capture or capture over 64 KB")
        // Not sent again by itself, only when someone says so.
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(desk.appends, 1)
        outbox.retry(first.id)
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(desk.lines.map(\.text), ["Second", "First"])
        XCTAssertEqual(outbox.count, 0)
    }

    func testAnItemForAnotherVaultWaitsForThatVault() async throws {
        let outbox = box(), desk = Desk()
        try outbox.add(Held(text: "For the other one", plain: true, made: noon), place: "https://a|/vault", vault: "Atlas")
        await outbox.flush(to: desk, place: "https://b|/vault")
        XCTAssertEqual(desk.appends, 0)
        XCTAssertEqual(outbox.count, 1)
        XCTAssertTrue(outbox.ready(for: "https://b|/vault").isEmpty)
        await outbox.flush(to: desk, place: "https://a|/vault")
        XCTAssertEqual(desk.lines.count, 1)
    }

    func testDiscardingRemovesTheItemAndWhatCameWithIt() throws {
        let outbox = box()
        let item = try outbox.add(Held(text: "", samples: [0.1, -0.1], attachments: [Attachment(name: "Receipt.pdf", data: Data([1, 2, 3]))], made: noon),
                                  place: nil, vault: nil)
        XCTAssertEqual(names(), [item.id + ".0.pdf", item.id + ".json", item.id + ".pcm"])
        XCTAssertEqual(item.title, "A recording with an attachment")
        outbox.discard(item.id)
        XCTAssertEqual(names(), [])
        XCTAssertEqual(outbox.count, 0)
    }

    // ── A recording and what is attached ────────────────────────────────────

    func testARecordingIsKeptAsItWasSaidAndHeardWhenItIsSent() async throws {
        let outbox = box(), desk = Desk()
        let samples: [Float] = (0..<16_000).map { Float($0 % 100) / 200 }
        let item = try outbox.add(Held(samples: samples, made: noon), place: nil, vault: nil)
        XCTAssertNil(item.text)
        XCTAssertTrue(item.unheard)
        XCTAssertEqual(try Data(contentsOf: directory.appending(path: item.id + ".pcm")), Audio.pcm(samples))
        // Heard, and then the computer goes away before the line is written:
        // the words are kept, and it is not listened to twice.
        desk.says = Transcript(text: " Note that the garden needs water ", speech: true)
        desk.failing["append"] = [Self.away]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.heard, [16_000])
        XCTAssertEqual(outbox.items.first?.text, "The garden needs water")
        XCTAssertEqual(outbox.items.first?.route, "line")
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.heard, [16_000])
        XCTAssertEqual(desk.lines.map(\.text), ["The garden needs water"])
        XCTAssertEqual(names(), [])
    }

    func testARecordingWithNoWordsInItWaitsForThePerson() async throws {
        let outbox = box(), desk = Desk()
        let item = try outbox.add(Held(samples: [0, 0, 0], made: noon), place: nil, vault: nil)
        desk.says = Transcript(text: "", speech: false)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(outbox.items.first?.stuck, "No words were heard in the recording.")
        // The recording is still there, to be listened to again or thrown away.
        XCTAssertTrue(names().contains(item.id + ".pcm"))
        desk.says = Transcript(text: "There it is", speech: true)
        outbox.retry(item.id)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.lines.map(\.text), ["There it is"])
    }

    func testEachAttachmentIsSentOnce() async throws {
        let outbox = box(), desk = Desk()
        let photo = Attachment(name: "Photo.jpg", data: Data([1])), file = Attachment(name: "Receipt.pdf", data: Data([2]))
        try outbox.add(Held(text: "Lunch", attachments: [photo, file], plain: true, made: noon), place: nil, vault: nil)
        // The first arrives and the second does not.
        desk.failing["attach"] = [nil, Self.away]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.uploads, ["Photo.jpg"])
        XCTAssertEqual(outbox.items.first?.files?.map(\.path), ["assets/1-Photo.jpg", nil])
        // Then the second arrives and the line does not.
        desk.failing["append"] = [Self.away]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.uploads, ["Photo.jpg", "Receipt.pdf"])
        XCTAssertEqual(outbox.items.first?.files?.compactMap(\.path), ["assets/1-Photo.jpg", "assets/2-Receipt.pdf"])
        // Where each was put is kept, so neither is sent again with the line.
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.uploads.count, 2)
        XCTAssertEqual(desk.lines.first?.line, "Lunch ![Photo.jpg](assets/1-Photo.jpg) [Receipt.pdf](assets/2-Receipt.pdf)")
    }

    func testAnAttachmentTheComputerAlreadyHasIsNotSentAgain() async throws {
        let outbox = box(), desk = Desk()
        var photo = Attachment(name: "Photo.jpg", data: Data([1]))
        photo.path = "assets/Photo-1.jpg"
        try outbox.add(Held(text: "", attachments: [photo], plain: true, made: noon), place: nil, vault: nil)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.uploads, [])
        XCTAssertEqual(desk.lines.first?.line, "![Photo.jpg](assets/Photo-1.jpg)")
    }

    // ── Another writer ──────────────────────────────────────────────────────

    func testAnItemWrittenBySomethingElseIsPickedUp() async throws {
        let outbox = box(), desk = Desk()
        let id = "0123456789abcdef0123456789abcdef"
        try write("shared", as: id + ".0.txt")
        try write(#"{"version":1,"id":"\#(id)","made":"2026-12-27T09:30:00Z","text":"From the share sheet","files":[{"name":"Link.txt","file":"\#(id).0.txt"}]}"#,
                  as: id + ".json")
        XCTAssertEqual(outbox.count, 0)
        outbox.scan()
        XCTAssertEqual(outbox.items.map(\.id), [id])
        // It says nothing of where it goes: the assistant's switch decides, and it is off here.
        await outbox.flush(to: desk, place: "anywhere")
        XCTAssertEqual(desk.uploads, ["Link.txt"])
        XCTAssertEqual(desk.lines.map(\.text), ["From the share sheet"])
        XCTAssertEqual(desk.asked.count, 0)
        XCTAssertEqual(names(), [])
    }

    func testAnItemThatDoesNotReadIsLeftAlone() throws {
        let outbox = box()
        let half = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", newer = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        let bare = "cccccccccccccccccccccccccccccccc", stray = "dddddddddddddddddddddddddddddddd"
        try write(#"{"version":1,"id":"\#(half)","made":"2026-12-27T09"#, as: half + ".json")
        try write(#"{"version":2,"id":"\#(newer)","made":"2026-12-27T09:30:00Z","text":"Later"}"#, as: newer + ".json")
        // Its recording has not been written yet, and one that names a file that is not its own.
        try write(#"{"version":1,"id":"\#(bare)","made":"2026-12-27T09:30:00Z","audio":"\#(bare).pcm"}"#, as: bare + ".json")
        try write(#"{"version":1,"id":"\#(stray)","made":"2026-12-27T09:30:00Z","audio":"../Sample.json"}"#, as: stray + ".json")
        try write(#"{"version":1,"id":"not-an-id","made":"2026-12-27T09:30:00Z","text":"x"}"#, as: "not-an-id.json")
        let before = names()
        outbox.scan()
        XCTAssertEqual(outbox.count, 0)
        XCTAssertEqual(names(), before)
        // Finished by its writer, it is there the next time anyone looks.
        try write("pcm", as: bare + ".pcm")
        outbox.scan()
        XCTAssertEqual(outbox.items.map(\.id), [bare])
    }

    func testAPayloadWhoseItemNeverCameIsRemovedAfterADay() throws {
        let outbox = box()
        let old = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", new = "ffffffffffffffffffffffffffffffff"
        try write("pcm", as: old + ".pcm")
        try write("pcm", as: new + ".pcm")
        try write("mine", as: "Notes.txt")
        try FileManager.default.setAttributes([.modificationDate: noon.addingTimeInterval(-2 * 86_400)], ofItemAtPath: directory.appending(path: old + ".pcm").path)
        try FileManager.default.setAttributes([.modificationDate: noon.addingTimeInterval(-3600)], ofItemAtPath: directory.appending(path: new + ".pcm").path)
        try FileManager.default.setAttributes([.modificationDate: noon.addingTimeInterval(-9 * 86_400)], ofItemAtPath: directory.appending(path: "Notes.txt").path)
        outbox.scan()
        // Only what is plainly an abandoned payload. Anything else in there is not the outbox's to remove.
        XCTAssertEqual(names(), ["Notes.txt", new + ".pcm"])
    }

    // ── The assistant ───────────────────────────────────────────────────────

    func testARequestIsHandedToTheAssistantAndKeptUntilItIsSeenThrough() async throws {
        let outbox = box(), desk = Desk()
        var taken: [Outbox.Taken] = []
        outbox.taken = { taken.append($0) }
        var photo = Attachment(name: "Photo.jpg", data: Data([1]))
        photo.path = nil
        let item = try outbox.add(Held(text: "Claude, log this meal", attachments: [photo], model: "haiku", made: noon), place: nil, vault: nil)
        XCTAssertEqual(item.route, "assistant")
        outbox.now = { self.noon.addingTimeInterval(60) }
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.map(\.text), ["Log this meal"])
        XCTAssertEqual(desk.asked.first?.attached, ["assets/1-Photo.jpg"])
        XCTAssertEqual(desk.asked.first?.model, "haiku")
        XCTAssertEqual(taken.map(\.request), ["a1"])
        XCTAssertEqual(taken.first?.words, "Log this meal")
        // The computer has it, and it is still here until it is known how it ended.
        XCTAssertEqual(outbox.items.first?.request, "a1")
        XCTAssertEqual(outbox.items.first?.standing, "Claude is working on it")
        outbox.discard(item.id)
        XCTAssertEqual(outbox.count, 1)
        // While it is followed, it is not handed over again.
        outbox.free = { false }
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
        XCTAssertEqual(taken.count, 1)
        outbox.settle(item.id, done: true)
        XCTAssertEqual(names(), [])
        XCTAssertEqual(desk.lines.count, 0)
    }

    func testARequestTakenBeforeTheAppClosedIsTakenUpAgainAndNotAskedAgain() async throws {
        let desk = Desk()
        var first = box()
        let item = try first.add(Held(text: "Find flights", model: "opus", made: noon), place: nil, vault: nil)
        await first.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
        // The app is closed and opened: the outbox is read from the phone again.
        first = box()
        var taken: [Outbox.Taken] = []
        first.taken = { taken.append($0) }
        await first.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
        XCTAssertEqual(taken.map(\.request), ["a1"])
        XCTAssertEqual(taken.first?.line.id, item.id)
    }

    func testALostAnswerFromTheAssistantIsNeverAskedForTwice() async throws {
        let outbox = box(), desk = Desk()
        let item = try outbox.add(Held(text: "Book nothing, find flights", model: "opus", made: noon), place: nil, vault: nil)
        // The computer starts on it and its answer is lost.
        desk.losing = ["ask"]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
        XCTAssertEqual(outbox.items.first?.unsure, true)
        XCTAssertTrue(outbox.ready(for: nil).isEmpty)
        await outbox.flush(to: desk, place: nil)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
        XCTAssertEqual(desk.lines.count, 0)
        // Read from the phone again (the app was closed): still not asked.
        let reopened = box()
        await reopened.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
        // Only when the person says so.
        reopened.retry(item.id)
        await reopened.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 2)
    }

    func testARequestThatNeverLeftThePhoneIsAskedAgainByItself() async throws {
        let outbox = box(), desk = Desk()
        try outbox.add(Held(text: "Find flights", model: "opus", made: noon), place: nil, vault: nil)
        desk.failing["ask"] = [Self.away]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 0)
        XCTAssertEqual(outbox.items.first?.unsure, false)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
    }

    func testAnAppThatDiedWhileAskingDoesNotAskAgain() async throws {
        let id = "0123456789abcdef0123456789abcdef"
        // As the app leaves it just before the request goes out.
        try write(#"{"version":1,"id":"\#(id)","made":"2026-12-27T09:30:00Z","text":"Find flights","route":"assistant","sending":"2026-12-27T09:31:00Z"}"#,
                  as: id + ".json")
        let outbox = box(), desk = Desk()
        XCTAssertEqual(outbox.items.first?.unsure, true)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 0)
        XCTAssertEqual(outbox.count, 1)
    }

    func testWhatTheAssistantWillNotTakeIsKeptAsALine() async throws {
        let outbox = box(), desk = Desk()
        try outbox.add(Held(text: "Why is the sky blue", model: "opus", made: noon), place: nil, vault: nil)
        // No assistant on that computer, or none for a phone it cannot name.
        desk.able = false
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 0)
        XCTAssertEqual(desk.lines.map(\.text), ["Why is the sky blue"])
        XCTAssertEqual(outbox.count, 0)

        desk.able = true
        try outbox.add(Held(text: "And the sea", model: "opus", made: noon), place: nil, vault: nil)
        desk.failing["ask"] = [Problem("Sign in on this device to use the assistant.", status: 400)]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.lines.map(\.text), ["Why is the sky blue", "And the sea"])
    }

    func testABusyAssistantIsWaitedForAndALineGoesMeanwhile() async throws {
        let outbox = box(), desk = Desk()
        try outbox.add(Held(text: "Find flights", model: "opus", made: noon), place: nil, vault: nil)
        try outbox.add(Held(text: "Buy oat milk", plain: true, made: noon.addingTimeInterval(60)), place: nil, vault: nil)
        desk.failing["ask"] = [Problem("The assistant is still working on the last request.", status: 400)]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.lines.map(\.text), ["Buy oat milk"])
        XCTAssertEqual(outbox.items.compactMap(\.text), ["Find flights"])
        XCTAssertNil(outbox.items.first?.stuck)
        XCTAssertEqual(outbox.items.first?.unsure, false)
        // Not asked over and over: it rests a while first.
        XCTAssertTrue(outbox.ready(for: nil).isEmpty)
        outbox.now = { self.noon.addingTimeInterval(30) }
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
    }

    func testARequestTheAssistantDidNotSeeThroughIsKeptAsALine() async throws {
        let outbox = box(), desk = Desk()
        let item = try outbox.add(Held(text: "Find flights", model: "opus", made: noon), place: nil, vault: nil)
        await outbox.flush(to: desk, place: nil)
        outbox.settle(item.id, done: false)
        XCTAssertEqual(outbox.items.first?.route, "line")
        XCTAssertNil(outbox.items.first?.request)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.count, 1)
        XCTAssertEqual(desk.lines.map(\.id), [item.id])
        XCTAssertEqual(outbox.count, 0)
    }

    func testARequestSaidLongAgoSaysWhenItWasSaid() async throws {
        let outbox = box(), desk = Desk()
        try outbox.add(Held(text: "Remind me to call Sam tomorrow", model: "opus", session: "abc-123", made: noon), place: nil, vault: nil)
        outbox.now = { self.noon.addingTimeInterval(2 * 86_400) }
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.first?.text, "(This was said at 14:02 on 2026-12-27, and is only being sent now.) Remind me to call Sam tomorrow")
        // Today is the day it is sent. The conversation it belonged to is gone on with.
        XCTAssertEqual(desk.asked.first?.today, "2026-12-29")
        XCTAssertEqual(desk.asked.first?.session, "abc-123")
    }

    func testWhatWentOnWithARequestStillDoesWhenItIsSentLater() async throws {
        let outbox = box(), desk = Desk()
        // Made with the computer away: the request it goes on with is kept with it, even one that begins with "note".
        try outbox.add(Held(text: "Note that Madrid is fine too", model: "opus", follows: "r1766934000000", made: noon), place: nil, vault: nil)
        XCTAssertEqual(outbox.items.first?.follows, "r1766934000000")
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.first?.follows, "r1766934000000")
        XCTAssertNil(desk.asked.first?.session)
        XCTAssertTrue(desk.lines.isEmpty)
    }

    func testAReplyTheComputerWillNotTakeWaitsToBeSentAgainAndIsNoLineOfTheNote() async throws {
        let outbox = box(), desk = Desk()
        // It begins with the assistant's name, and is said to it already: the name stays.
        let item = try outbox.add(Held(text: "Claude is wrong about the 9th", model: "opus", follows: "r1766934000000", made: noon), place: nil, vault: nil)
        // The computer refuses it: the request it went on with is gone from the record.
        desk.failing["ask"] = [Problem("That request is no longer in the record.", status: 400)]
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(outbox.items.first?.stuck, "That request is no longer in the record.")
        XCTAssertEqual(outbox.items.first?.route, item.route)
        XCTAssertTrue(desk.lines.isEmpty)
        // It waits for the person, and is not asked again by itself.
        await outbox.flush(to: desk, place: nil)
        XCTAssertTrue(desk.asked.isEmpty)
        // Sent again, it goes, and as it was said.
        outbox.retry(item.id)
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(desk.asked.first?.text, "Claude is wrong about the 9th")
        XCTAssertEqual(desk.asked.first?.follows, "r1766934000000")
        // Claude does not see it through: it waits again, with nothing written to the note.
        outbox.settle(item.id, done: false)
        XCTAssertNotNil(outbox.items.first?.stuck)
        XCTAssertNil(outbox.items.first?.request)
        XCTAssertEqual(outbox.items.first?.held, true)
        await outbox.flush(to: desk, place: nil)
        XCTAssertTrue(desk.lines.isEmpty)
        // No assistant on that computer: the same.
        outbox.retry(item.id)
        desk.able = false
        await outbox.flush(to: desk, place: nil)
        XCTAssertEqual(outbox.items.first?.stuck, "The assistant is not on that computer.")
        XCTAssertTrue(desk.lines.isEmpty)
        outbox.discard(item.id)
        XCTAssertTrue(outbox.items.isEmpty)
    }

    func testWhatWaitedIsShownAsItWasSaid() {
        let sent = Outbox.belated(at: "14:02", on: "2026-12-27") + "Yes, the second one"
        XCTAssertEqual(Outbox.unbelated(sent), "Yes, the second one")
        XCTAssertEqual(Outbox.unbelated("(This was said in passing) Yes"), "(This was said in passing) Yes")
    }

    // ── From the capture card ───────────────────────────────────────────────

    private func rig(assistant: String? = nil) -> (Voice, Silent, Desk, () -> [Held]) {
        let mic = Silent(), desk = Desk()
        let voice = Voice(ear: mic)
        voice.host = { desk }
        voice.closesByItself = false
        voice.assistant = { assistant }
        voice.between = { await Task.yield() }
        var held: [Held] = []
        voice.later = { held.append($0) }
        return (voice, mic, desk, { held })
    }

    private func outcome(_ voice: Voice, file: StaticString = #filePath, line: UInt = #line) -> Voice.Outcome {
        guard case .result(let outcome) = voice.phase else {
            XCTFail("No result on the card: \(voice.phase)", file: file, line: line)
            return Voice.Outcome(tone: .problem, title: "")
        }
        return outcome
    }

    func testWhatIsTypedWhileTheComputerIsAwayIsKept() async {
        let (voice, _, desk, held) = rig(assistant: "opus")
        voice.apart = { true }
        voice.write()
        XCTAssertTrue(voice.detached)
        voice.draft = "Find me a flight to Houston"
        voice.add(Attachment(name: "Photo.jpg", data: Data([1])))
        await voice.saveTyped()
        XCTAssertEqual(outcome(voice).tone, .kept)
        XCTAssertEqual(outcome(voice).title, "Kept on this phone")
        XCTAssertEqual(held().map(\.text), ["Find me a flight to Houston"])
        XCTAssertEqual(held().first?.model, "opus")
        XCTAssertEqual(held().first?.plain, false)
        XCTAssertEqual(held().first?.attachments.map(\.name), ["Photo.jpg"])
        // Nothing was tried on a computer known to be away, and nothing is left in hand.
        XCTAssertEqual(desk.uploads, [])
        XCTAssertEqual(voice.attachments, [])
        XCTAssertEqual(voice.draft, "")
    }

    func testANoteTypedWhileTheComputerIsAwayIsOnlyEverALine() async {
        let (voice, _, _, held) = rig(assistant: "opus")
        voice.apart = { true }
        voice.write()
        voice.draft = "note the garden needs water"
        await voice.saveTyped()
        XCTAssertEqual(held().first?.plain, true)
        XCTAssertNil(held().first?.model)
    }

    func testWhatIsSaidToAComputerThatDoesNotAnswerIsKeptAsARecording() async {
        let (voice, mic, desk, held) = rig()
        desk.failing["status"] = [Self.away]
        await voice.start()
        // Listening went on, and the card says where this is going.
        XCTAssertEqual(voice.phase, .listening)
        XCTAssertTrue(voice.detached)
        mic.samples = [Float](repeating: 0.3, count: 24_000)
        await voice.finish()
        XCTAssertEqual(outcome(voice).tone, .kept)
        XCTAssertEqual(held().map(\.samples.count), [24_000])
        XCTAssertEqual(held().first?.text, "")
        XCTAssertEqual(desk.heard, [])
    }

    func testARecordingThatCouldNotBeHeardIsKept() async {
        let (voice, _, desk, held) = rig()
        await voice.start()
        desk.failing["transcribe"] = [Self.lost]
        await voice.finish()
        XCTAssertEqual(outcome(voice).tone, .kept)
        XCTAssertEqual(held().map(\.samples.count), [16_000])
    }

    func testALineWhoseAnswerIsLostIsKeptUnderTheSameId() async {
        let (voice, _, desk, held) = rig()
        voice.write()
        voice.draft = "Buy oat milk"
        desk.losing = ["append"]
        await voice.saveTyped()
        XCTAssertEqual(outcome(voice).tone, .kept)
        // The computer wrote it. Sent again under this id, it is not written twice.
        XCTAssertEqual(held().first?.id, desk.lines.first?.id)
        XCTAssertEqual(held().first?.plain, true)
    }

    func testARequestWhoseAnswerIsLostIsKeptAndMarked() async {
        let (voice, _, desk, held) = rig(assistant: "opus")
        voice.write()
        voice.draft = "Find flights"
        desk.losing = ["ask"]
        await voice.saveTyped()
        XCTAssertEqual(outcome(voice).tone, .kept)
        XCTAssertEqual(held().first?.unsure, true)
        // One that never left the phone is not marked.
        voice.write()
        voice.draft = "Find trains"
        desk.failing["ask"] = [Self.away]
        await voice.saveTyped()
        XCTAssertEqual(held().last?.unsure, false)
    }

    func testAComputerThatRefusesIsStillAProblemAndNothingIsKept() async {
        let (voice, _, desk, held) = rig()
        voice.write()
        voice.draft = "Buy oat milk"
        desk.failing["append"] = [Problem("The desktop switched vaults. Refresh before making changes.", status: 400)]
        await voice.saveTyped()
        XCTAssertEqual(outcome(voice).tone, .problem)
        XCTAssertEqual(held().count, 0)
    }

    func testARequestFromTheOutboxIsFollowedOutOfSightAndItsQuestionWaitsToBeRead() async {
        let (voice, _, desk, _) = rig(assistant: "opus")
        var settled: [Bool] = []
        desk.script = [[Assistant.Event(kind: "session", id: "s-1")],
                       [Assistant.Event(kind: "done", error: false, say: "I need one thing.", question: "How much did the rice weigh?")]]
        voice.adopt("a1", words: "Log this meal", line: Capture("Log this meal"), session: nil, on: desk) { settled.append($0) }
        XCTAssertTrue(voice.away)
        XCTAssertFalse(voice.open)
        for _ in 0..<20 where settled.isEmpty { await Task.yield() }
        XCTAssertEqual(settled, [true])
        // Nothing came up by itself: the question waits behind the capture button.
        XCTAssertEqual(outcome(voice).title, "How much did the rice weigh?")
        XCTAssertFalse(voice.open)
        XCTAssertTrue(voice.away)
        // Going elsewhere in the app does not throw it away.
        voice.close()
        XCTAssertEqual(outcome(voice).title, "How much did the rice weigh?")
        await voice.press()
        XCTAssertTrue(voice.open)
        XCTAssertTrue(voice.answering)
        // What is said next is the answer, in the same conversation.
        voice.write()
        voice.draft = "About 180 grams"
        desk.script = [[Assistant.Event(kind: "done", error: false, say: "Logged.")]]
        await voice.saveTyped()
        XCTAssertEqual(desk.asked.last?.session, "s-1")
        XCTAssertEqual(desk.asked.last?.text, "About 180 grams")
    }

    func testARequestFromTheOutboxThatFailsIsSettledAsNotSeenThrough() async {
        let (voice, _, desk, _) = rig(assistant: "opus")
        var settled: [Bool] = []
        desk.script = [[Assistant.Event(kind: "done", error: true, say: "Claude Code is not signed in.")]]
        voice.adopt("a1", words: "Find flights", line: Capture("Find flights"), session: nil, on: desk) { settled.append($0) }
        for _ in 0..<20 where settled.isEmpty { await Task.yield() }
        XCTAssertEqual(settled, [false])
        // The outbox keeps the words as a line, so there is nothing to choose here.
        XCTAssertNil(outcome(voice).action)
        XCTAssertEqual(outcome(voice).detail, "Claude Code is not signed in. What you captured is kept as a line of the note.")
    }

    func testARequestTheComputerForgotIsSettledAsNotSeenThrough() async {
        let (voice, _, desk, _) = rig(assistant: "opus")
        var settled: [Bool] = []
        desk.forgotten = true
        voice.adopt("a1", words: "Find flights", line: Capture("Find flights"), session: nil, on: desk) { settled.append($0) }
        for _ in 0..<20 where settled.isEmpty { await Task.yield() }
        XCTAssertEqual(settled, [false])
    }

    func testAComputerThatGoesAwayWhileFollowingLeavesTheRequestWithTheOutbox() async {
        let (voice, _, desk, _) = rig(assistant: "opus")
        var settled: [Bool] = []
        desk.failing["follow"] = Array(repeating: Self.away as Error?, count: 30)
        voice.adopt("a1", words: "Find flights", line: Capture("Find flights"), session: nil, on: desk) { settled.append($0) }
        for _ in 0..<200 where voice.phase != .idle { await Task.yield() }
        // Not settled either way: the outbox still has it, and asks after it when the computer is back.
        XCTAssertEqual(settled, [])
        XCTAssertEqual(voice.phase, .idle)
    }

    // ── What reached the computer ───────────────────────────────────────────

    func testAConnectionThatIsRefusedIsKnownNotToHaveSentAnything() async throws {
        // Nothing listens there.
        let server = Server(connection: try Connection(address: "http://127.0.0.1:9", code: ""), vaultID: "v")
        do {
            try await server.send("append_capture", ["text": "x"])
            XCTFail("Nothing answers on that port")
        } catch let error as Unreached {
            XCTAssertTrue(error.unsent)
            XCTAssertTrue(error.away)
        }
    }

    func testARequestThatWasSentAndNotAnsweredIsNotCalledUnsent() async throws {
        // Takes the whole request, then hangs up without a word.
        let listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { _, _, _, _ in
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) { connection.cancel() }
            }
        }
        let ready = expectation(description: "listening")
        listener.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        listener.start(queue: .global())
        await fulfillment(of: [ready], timeout: 5)
        defer { listener.cancel() }
        let port = try XCTUnwrap(listener.port?.rawValue)
        let server = Server(connection: try Connection(address: "http://127.0.0.1:\(port)", code: ""), vaultID: "v")
        do {
            try await server.send("assistant_start", ["text": "x"])
            XCTFail("Nothing is answered there")
        } catch let error as Unreached {
            XCTAssertFalse(error.unsent)
        }
    }

    func testAComputerWithNoVaultReadYetIsAwayAndNothingWasSent() async throws {
        let server = Server(connection: try Connection(address: "http://127.0.0.1:9", code: ""))
        do {
            try await server.send("append_capture", ["text": "x"])
            XCTFail("There is no vault to send it to")
        } catch let error as Unreached {
            XCTAssertTrue(error.unsent)
        }
    }
}
