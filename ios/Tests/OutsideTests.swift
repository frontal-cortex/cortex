import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import Cortex

/// The computer, as a capture made outside the app reaches it.
private final class Desk: VoiceHost {
    var lines: [Capture] = []
    var uploads: [(name: String, bytes: Int)] = []
    var asked: [Assistant.Request] = []
    var able = false
    var refusing: String?

    func status() async throws -> VoiceStatus { VoiceStatus(available: true, ready: true) }
    func transcribe(_ samples: [Float]) async throws -> Transcript { Transcript(text: "", speech: false) }
    func append(_ capture: Capture) async throws {
        if let refusing { throw Problem(refusing) }
        if !lines.contains(where: { $0.id == capture.id }) { lines.append(capture) }
    }
    func retract(_ capture: Capture) async throws {}
    func attach(name: String, data: Data) async throws -> String {
        uploads.append((name, data.count))
        return "assets/\(uploads.count)-\(name)"
    }
    func helper() async throws -> Bool { able }
    func ask(_ request: Assistant.Request) async throws -> String {
        asked.append(request)
        return "a\(asked.count)"
    }
}

private final class Deaf: Ear {
    func open(level: @escaping @MainActor (Float, Double) -> Void, lost: @escaping @MainActor () -> Void) async throws {}
    func close() -> [Float] { [] }
    func drop() {}
}

/// Capture without opening the app: the outbox in the folder the app shares,
/// what the share sheet writes into it, the links the app is opened with, and
/// a capture a shortcut makes.
@MainActor
final class OutsideTests: XCTestCase {
    private var root: URL!
    private var home: URL { root.appending(path: "Group/Outbox", directoryHint: .isDirectory) }
    private var former: URL { root.appending(path: "Application Support/Outbox", directoryHint: .isDirectory) }
    private let noon = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 27, hour: 14, minute: 2))!
    private let fieldnotes = Destination(place: "https://mac.example.ts.net/|/home/me/Fieldnotes", vault: "Fieldnotes")

    override func setUp() {
        root = FileManager.default.temporaryDirectory.appending(path: "outside-" + UUID().uuidString, directoryHint: .isDirectory)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    private func box(_ directory: URL? = nil) -> Outbox {
        let outbox = Outbox(directory: directory ?? home)
        outbox.assistant = { nil }
        outbox.now = { self.noon }
        return outbox
    }

    private func names(_ directory: URL) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []).sorted()
    }

    private func file(_ name: String, _ contents: String) throws -> URL {
        let url = root.appending(path: "Elsewhere/" + name, directoryHint: .notDirectory)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(contents.utf8).write(to: url)
        return url
    }

    /// A photograph as a camera writes one, wider than a capture sends.
    private func photograph(_ name: String, width: Int, height: Int, as kind: UTType = .tiff) throws -> URL {
        let url = root.appending(path: "Elsewhere/" + name, directoryHint: .notDirectory)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let space = CGColorSpaceCreateDeviceRGB()
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                              bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.4, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let out = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, kind.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(out, try XCTUnwrap(context.makeImage()), nil)
        XCTAssertTrue(CGImageDestinationFinalize(out))
        return url
    }

    // ── Moving the outbox into the shared folder ────────────────────────────

    func testWhatAnEarlierBuildKeptIsMovedAcrossWithEverythingThatGoesWithIt() async throws {
        let old = box(former)
        let line = try old.add(Held(text: "Call Sam", plain: true, made: noon), place: "here", vault: "Fieldnotes")
        var spoken = Held(samples: [Float](repeating: 0.2, count: 3200), made: noon.addingTimeInterval(60))
        spoken.attachments = [Attachment(name: "Receipt.pdf", data: Data("pdf".utf8))]
        let recording = try old.add(spoken, place: "here", vault: "Fieldnotes")
        let before = names(former)
        XCTAssertEqual(before.count, 4)

        XCTAssertEqual(Outbox.gather(from: former, into: home), 0)
        XCTAssertEqual(names(home), before)
        XCTAssertFalse(FileManager.default.fileExists(atPath: former.path), "nothing is left where it was")
        let outbox = box()
        XCTAssertEqual(outbox.items.map(\.id), [line.id, recording.id])
        XCTAssertEqual(outbox.items, old.items, "each item is as it was")

        // And it is sent from there as it would have been.
        let desk = Desk()
        await outbox.flush(to: desk, place: "here")
        XCTAssertEqual(desk.lines.map(\.id), [line.id, recording.id])
        XCTAssertEqual(desk.lines.first?.time, "14:02")
        XCTAssertEqual(desk.uploads.map(\.name), ["Receipt.pdf"])
        XCTAssertEqual(outbox.count, 0)
        // A second look finds nothing to do and makes nothing.
        XCTAssertEqual(Outbox.gather(from: former, into: home), 0)
    }

    func testNothingToMoveMakesNothing() {
        XCTAssertEqual(Outbox.gather(from: former, into: home), 0)
        XCTAssertFalse(FileManager.default.fileExists(atPath: home.path))
        // The same place is not moved into itself.
        XCTAssertEqual(Outbox.gather(from: home, into: home), 0)
    }

    func testAFileThatCannotBeMovedStaysWhereItIsAndIsNeverWrittenOver() throws {
        let old = box(former)
        let moved = try old.add(Held(text: "First", plain: true, made: noon), place: nil, vault: nil)
        let blocked = try old.add(Held(text: "Second", plain: true, made: noon.addingTimeInterval(60)), place: nil, vault: nil)
        // Something else is already under the second one's name in the new place.
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: home.appending(path: blocked.id + ".json"))

        XCTAssertEqual(Outbox.gather(from: former, into: home), 1)
        XCTAssertEqual(names(former), [blocked.id + ".json"], "it is still where it was")
        XCTAssertEqual(try Data(contentsOf: home.appending(path: blocked.id + ".json")), Data("{}".utf8))
        XCTAssertEqual(box().items.map(\.id), [moved.id])
        // Out of the way, it goes across the next time.
        try FileManager.default.removeItem(at: home.appending(path: blocked.id + ".json"))
        XCTAssertEqual(Outbox.gather(from: former, into: home), 0)
        XCTAssertEqual(box().items.map(\.id), [moved.id, blocked.id])
        XCTAssertFalse(FileManager.default.fileExists(atPath: former.path))
    }

    func testAMoveStoppedBetweenAnItemAndItsAttachmentLosesNothingHoweverLongItWaits() throws {
        let old = box(former)
        var with = Held(text: "The receipt", plain: true, made: noon)
        with.attachments = [Attachment(name: "Receipt.pdf", data: Data("pdf".utf8))]
        let item = try old.add(with, place: nil, vault: nil)
        let payload = item.id + ".0.pdf"
        // The item is moved first. The app stopped there: its attachment is still where it was.
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: former.appending(path: item.id + ".json"), to: home.appending(path: item.id + ".json"))
        // Without its attachment the item is passed over, and nothing of it is cleared away however long that lasts.
        let outbox = box()
        XCTAssertEqual(outbox.count, 0)
        outbox.now = { .now.addingTimeInterval(3 * 86_400) }
        outbox.scan()
        XCTAssertEqual(names(home), [item.id + ".json"])
        XCTAssertEqual(names(former), [payload])
        // The next time, the attachment follows and the item is whole again, although the file is days old by then.
        XCTAssertEqual(Outbox.gather(from: former, into: home), 0)
        outbox.scan()
        XCTAssertEqual(outbox.items.map(\.id), [item.id])
        XCTAssertEqual(names(home), [payload, item.id + ".json"])
        XCTAssertEqual(try Data(contentsOf: home.appending(path: payload)), Data("pdf".utf8))
        XCTAssertFalse(FileManager.default.fileExists(atPath: former.path))
    }

    func testAMoveThatWasCutShortIsFinished() throws {
        let old = box(former)
        let item = try old.add(Held(text: "Call Sam", plain: true, made: noon), place: nil, vault: nil)
        // Copied across, and the app stopped before the first one was removed.
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: former.appending(path: item.id + ".json"), to: home.appending(path: item.id + ".json"))
        XCTAssertEqual(Outbox.gather(from: former, into: home), 0)
        XCTAssertFalse(FileManager.default.fileExists(atPath: former.path))
        XCTAssertEqual(box().items.map(\.id), [item.id])
    }

    // ── What the share sheet writes ─────────────────────────────────────────

    func testWhatTheShareSheetWritesIsReadBackAndSent() async throws {
        let outbox = box()
        let parcel = try Parcel(directory: home)
        var files = [try parcel.attach(try file("Q4 report (final).pdf", "a report"), as: 0, named: "Q4 report (final).pdf")]
        // Until the item is written, nothing has been added.
        outbox.scan()
        XCTAssertEqual(outbox.count, 0)
        XCTAssertEqual(Shared.waiting(in: home), 0)
        files.append(try parcel.attach(try file("notes.txt", "some notes"), as: 1, named: "notes.txt"))
        try parcel.seal(text: Parcel.line([" Read this\nlater ", "https://example.com/a?b=c"]), files: files, for: fieldnotes, now: noon)

        XCTAssertEqual(names(home), ["\(parcel.id).0.pdf", "\(parcel.id).1.txt", "\(parcel.id).json"])
        XCTAssertEqual(Shared.waiting(in: home), 1)
        outbox.scan()
        let item = try XCTUnwrap(outbox.items.first)
        XCTAssertEqual(outbox.count, 1)
        XCTAssertEqual(item.id, parcel.id)
        XCTAssertEqual(item.text, "Read this later https://example.com/a?b=c")
        XCTAssertEqual(item.made, noon)
        XCTAssertEqual(item.date, "2026-12-27")
        XCTAssertEqual(item.time, "14:02")
        XCTAssertEqual(item.place, fieldnotes.place)
        XCTAssertEqual(item.vault, "Fieldnotes")
        XCTAssertEqual(item.files?.map(\.name), ["Q4-report--final.pdf", "notes.txt"])
        // Where it goes is the app's to say when it is sent.
        XCTAssertNil(item.route)
        XCTAssertNil(item.model)
        XCTAssertEqual(item.standing, "Waiting for your computer")

        // It waits for its own vault, and goes whole when that one is there.
        let desk = Desk()
        await outbox.flush(to: desk, place: "another")
        XCTAssertEqual(outbox.count, 1)
        await outbox.flush(to: desk, place: fieldnotes.place)
        XCTAssertEqual(desk.uploads.map(\.name), ["Q4-report--final.pdf", "notes.txt"])
        XCTAssertEqual(desk.uploads.map(\.bytes), [8, 10])
        XCTAssertEqual(desk.lines.map(\.id), [parcel.id])
        XCTAssertEqual(desk.lines.first?.date, "2026-12-27")
        XCTAssertEqual(desk.lines.first?.line,
                       "Read this later https://example.com/a?b=c [Q4-report--final.pdf](assets/1-Q4-report--final.pdf) [notes.txt](assets/2-notes.txt)")
        XCTAssertEqual(names(home), [])
    }

    func testASharedCaptureIsHandedToClaudeWhenTheAssistantIsOn() async throws {
        let outbox = box()
        outbox.assistant = { "opus" }
        let parcel = try Parcel(directory: home)
        try parcel.seal(text: "https://example.com/article", files: [], for: fieldnotes, now: noon)
        outbox.scan()
        let desk = Desk()
        desk.able = true
        await outbox.flush(to: desk, place: fieldnotes.place)
        XCTAssertEqual(desk.asked.map(\.text), ["https://example.com/article"])
        XCTAssertEqual(desk.lines.count, 0)
        XCTAssertEqual(outbox.items.first?.request, "a1")
    }

    func testAPhotographIsKeptAsAJPEGNoLongerThanACaptureSends() throws {
        let parcel = try Parcel(directory: home)
        let wide = try photograph("IMG_0042.tiff", width: 4000, height: 1000)
        XCTAssertTrue(Parcel.photograph(.tiff))
        XCTAssertTrue(Parcel.photograph(.heic))
        XCTAssertTrue(Parcel.photograph(.jpeg))
        // A picture a note shows as it is stays as it is.
        XCTAssertFalse(Parcel.photograph(.png))
        XCTAssertFalse(Parcel.photograph(.gif))
        XCTAssertFalse(Parcel.photograph(.pdf))

        let kept = try parcel.attach(picture: wide, as: 0, named: "IMG_0042.tiff")
        XCTAssertEqual(kept, Parcel.File(name: "IMG_0042.jpg", file: parcel.id + ".0.jpg"))
        let source = try XCTUnwrap(CGImageSourceCreateWithURL(home.appending(path: kept.file) as CFURL, nil))
        XCTAssertEqual(CGImageSourceGetType(source) as String?, UTType.jpeg.identifier)
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(image.width, 2560)
        XCTAssertEqual(image.height, 640)
        // One that is already small enough is not made larger.
        let small = try parcel.attach(picture: try photograph("small.tiff", width: 300, height: 200), as: 1, named: "small")
        let again = try XCTUnwrap(CGImageSourceCreateWithURL(home.appending(path: small.file) as CFURL, nil))
        XCTAssertEqual(try XCTUnwrap(CGImageSourceCreateImageAtIndex(again, 0, nil)).width, 300)
        XCTAssertEqual(small.name, "small.jpg")
        // Something that is not a picture is said to be unreadable, and leaves nothing.
        XCTAssertThrowsError(try parcel.attach(picture: try file("not.jpg", "words"), as: 2, named: "not.jpg")) { XCTAssertTrue($0 is Parcel.Unreadable) }
        XCTAssertEqual(names(home), [kept.file, small.file])

        try parcel.seal(text: "", files: [kept, small], for: fieldnotes, now: noon)
        let item = try XCTUnwrap(box().items.first)
        XCTAssertNil(item.text)
        XCTAssertEqual(item.title, "2 attachments")
    }

    func testAnOldFileSharedTodayIsNotTakenForOneLeftBehind() throws {
        let outbox = box()
        outbox.now = { .now }
        let parcel = try Parcel(directory: home)
        // Last changed a year ago, and copied in while the sheet is still up.
        let old = try file("lease.pdf", "the lease")
        try FileManager.default.setAttributes([.modificationDate: Date.now.addingTimeInterval(-365 * 86_400)], ofItemAtPath: old.path)
        let kept = try parcel.attach(old, as: 0, named: "lease.pdf")
        // The app looks at the folder before Save is pressed: the file is still there.
        outbox.scan()
        XCTAssertEqual(names(home), [kept.file])
        try parcel.seal(text: "", files: [kept], for: fieldnotes)
        outbox.scan()
        XCTAssertEqual(outbox.items.map(\.id), [parcel.id])
    }

    func testAFileLargerThanACaptureTakesIsTurnedAway() throws {
        XCTAssertEqual(Parcel.largest, Attachment.largest)
        XCTAssertEqual(Parcel.most, Voice.mostAttachments)
        let parcel = try Parcel(directory: home)
        // As long as a file may be, and one byte longer, without writing either out.
        let url = try file("film.mov", "")
        let handle = try FileHandle(forWritingTo: url)
        try handle.truncate(atOffset: UInt64(Parcel.largest) + 1)
        try handle.close()
        XCTAssertThrowsError(try parcel.attach(url, as: 0, named: "film.mov")) { XCTAssertTrue($0 is Parcel.TooLarge) }
        XCTAssertEqual(names(home), [])
        XCTAssertThrowsError(try parcel.attach(root.appending(path: "nowhere.pdf"), as: 0, named: "nowhere.pdf")) { XCTAssertTrue($0 is Parcel.Unreadable) }
    }

    func testACancelledShareLeavesNothingBehind() throws {
        let parcel = try Parcel(directory: home)
        _ = try parcel.attach(try file("a.pdf", "a"), as: 0, named: "a.pdf")
        _ = try parcel.attach(try file("b.pdf", "b"), as: 1, named: "b.pdf")
        // Another capture's files are not this one's to remove.
        let other = try Parcel(directory: home)
        try other.seal(text: "Stays", files: [try other.attach(try file("c.pdf", "c"), as: 0, named: "c.pdf")], for: nil, now: noon)
        parcel.discard()
        XCTAssertEqual(names(home), ["\(other.id).0.pdf", "\(other.id).json"])
        // Nothing at all is not a capture.
        XCTAssertThrowsError(try parcel.seal(text: " \n ", files: [], for: fieldnotes))
        XCTAssertEqual(box().items.map(\.id), [other.id])
        // One that was added is not taken back by a late cancel.
        other.discard()
        XCTAssertEqual(names(home), ["\(other.id).json"])
    }

    func testACaptureIsStampedAsTheAppStampsOne() {
        let stamp = Parcel.stamp(noon)
        let capture = Capture("", now: noon)
        XCTAssertEqual(stamp.date, capture.date)
        XCTAssertEqual(stamp.time, capture.time)
        XCTAssertEqual(Parcel.line(["  Two\n\n lines ", "", "and more"]), Capture("Two\n lines\nand more").text)
        XCTAssertEqual(Attachment.tidy("Q4 report (final).PDF"), Shared.tidy("Q4 report (final).PDF"))
    }

    // ── Word of the vault ───────────────────────────────────────────────────

    func testTheVaultACaptureIsForIsLeftForTheShareSheet() throws {
        let url = root.appending(path: "Group/Destination.json")
        XCTAssertNil(Destination.read(at: url))
        fieldnotes.leave(at: url)
        XCTAssertEqual(Destination.read(at: url), fieldnotes)
        // Only where the vault is and what it is called: nothing of the connection.
        let written = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        XCTAssertEqual(Set(written.keys), ["version", "place", "vault"])
        Destination(place: "https://other.example.ts.net/|/home/me/Work", vault: "Work").leave(at: url)
        XCTAssertEqual(Destination.read(at: url)?.vault, "Work")
        Destination.forget(at: url)
        XCTAssertNil(Destination.read(at: url))
        // Something newer, or something broken, is not taken for a vault.
        try Data(#"{"version":2,"place":"x|y","vault":"Later"}"#.utf8).write(to: url)
        XCTAssertNil(Destination.read(at: url))
    }

    func testAWidgetCountsWhatIsWaitingByNameAlone() throws {
        XCTAssertEqual(Shared.waiting(in: home), 0)
        XCTAssertEqual(Shared.waiting(in: nil), 0)
        let outbox = box()
        try outbox.add(Held(text: "One", plain: true, made: noon), place: nil, vault: nil)
        var with = Held(text: "Two", plain: true, made: noon)
        with.attachments = [Attachment(name: "a.pdf", data: Data("a".utf8))]
        try outbox.add(with, place: nil, vault: nil)
        try Data("x".utf8).write(to: home.appending(path: "notes.json"))
        try Data("x".utf8).write(to: home.appending(path: Shared.freshID() + ".0.pdf"))
        XCTAssertEqual(Shared.waiting(in: home), 2)
    }

    // ── The links the app is opened with ────────────────────────────────────

    func testALinkSaysHowTheCaptureIsGiven() throws {
        XCTAssertEqual(Door.url(.talk).absoluteString, "cortex://capture?mode=talk")
        XCTAssertEqual(Door.url(.type).absoluteString, "cortex://capture?mode=type")
        XCTAssertEqual(Door.url(.photo).absoluteString, "cortex://capture?mode=photo")
        for mode in Door.Mode.allCases { XCTAssertEqual(Door.mode(of: Door.url(mode)), mode) }
        let mode: (String) throws -> Door.Mode? = { Door.mode(of: try XCTUnwrap(URL(string: $0))) }
        // One that does not say how is spoken, as the capture button is.
        XCTAssertEqual(try mode("cortex://capture"), .talk)
        XCTAssertEqual(try mode("cortex://capture/"), .talk)
        XCTAssertEqual(try mode("CORTEX://Capture?mode=TYPE"), .type)
        XCTAssertEqual(try mode("cortex://capture?from=widget&mode=type"), .type)
        // Anything else is not acted on.
        XCTAssertNil(try mode("cortex://capture?mode=sing"))
        XCTAssertNil(try mode("cortex://capture/notes/today.md?mode=talk"))
        XCTAssertNil(try mode("cortex://open?mode=talk"))
        XCTAssertNil(try mode("https://capture?mode=talk"))
        XCTAssertNil(try mode("cortex:capture"))
    }

    func testOpeningALinkAsksForACaptureAndAnythingElseAsksForNothing() throws {
        let door = Door()
        door.open(try XCTUnwrap(URL(string: "https://example.com")))
        XCTAssertNil(door.wanted)
        door.open(Door.url(.type))
        XCTAssertEqual(door.wanted, .type)
        door.open(try XCTUnwrap(URL(string: "cortex://capture?mode=sing")))
        XCTAssertEqual(door.wanted, .type)
        door.open(Door.url(.talk))
        XCTAssertEqual(door.wanted, .talk)
    }

    func testTypingFromOutsideStartsANewCaptureOnTheComputerServingNow() async {
        let voice = Voice(ear: Deaf())
        // The sample vault has no computer: capture says so, as the button does.
        voice.compose()
        guard case .result(let outcome) = voice.phase else { return XCTFail("expected to be told") }
        XCTAssertEqual(outcome.action, .connect)

        let first = Desk(), second = Desk()
        var serving: VoiceHost = first
        voice.host = { serving }
        voice.assistant = { nil }
        voice.compose()
        XCTAssertEqual(voice.phase, .writing)
        voice.draft = "Buy oat milk"
        await voice.saveTyped()
        XCTAssertEqual(first.lines.map(\.text), ["Buy oat milk"])
        voice.cancel()
        // Pointed at another computer since: the next one is for that one, with nothing left of the last.
        serving = second
        voice.compose()
        XCTAssertEqual(voice.phase, .writing)
        XCTAssertEqual(voice.draft, "")
        voice.draft = "Call Sam"
        await voice.saveTyped()
        XCTAssertEqual(second.lines.map(\.text), ["Call Sam"])
        XCTAssertEqual(first.lines.count, 1)
    }

    // ── A capture made by a shortcut ────────────────────────────────────────

    private struct Locked: Error {}

    func testAShortcutsCaptureIsSentWhenTheComputerIsThere() async throws {
        let outbox = box(), desk = Desk()
        let outcome = await Handoff.capture(" Buy oat\nmilk ", into: outbox, for: fieldnotes, paired: true, model: nil, now: noon) {
            (desk, self.fieldnotes.place)
        }
        XCTAssertEqual(outcome, .saved("today’s note"))
        XCTAssertEqual(outcome.sentence, "Saved to today’s note.")
        XCTAssertEqual(desk.lines.map(\.text), ["Buy oat milk"])
        XCTAssertEqual(desk.lines.first?.time, "14:02")
        XCTAssertEqual(outbox.count, 0)
    }

    func testAShortcutsCaptureIsKeptWhenTheComputerIsAway() async throws {
        let outbox = box()
        let outcome = await Handoff.capture("Buy oat milk", into: outbox, for: fieldnotes, paired: true, model: "opus", now: noon) {
            throw OutboxTests.lost
        }
        XCTAssertEqual(outcome, .kept)
        XCTAssertEqual(outcome.sentence, "Kept on this phone until your computer can be reached.")
        let item = try XCTUnwrap(outbox.items.first)
        XCTAssertEqual(item.text, "Buy oat milk")
        XCTAssertEqual(item.place, fieldnotes.place)
        XCTAssertEqual(item.vault, "Fieldnotes")
        XCTAssertEqual(item.route, "assistant")
        XCTAssertEqual(item.model, "opus")
        // It goes when the app next finds the computer, as anything kept does.
        let desk = Desk()
        await outbox.flush(to: desk, place: fieldnotes.place)
        XCTAssertEqual(desk.lines.map(\.text), ["Buy oat milk"])
    }

    func testOnALockedPhoneItIsKeptAndNotRefused() async throws {
        let outbox = box()
        // Whether a connection is saved cannot be told, and the app left word of the vault.
        let outcome = await Handoff.capture("Buy oat milk", into: outbox, for: fieldnotes, paired: nil, model: nil, now: noon) { throw Locked() }
        XCTAssertEqual(outcome, .kept)
        XCTAssertEqual(outbox.items.first?.place, fieldnotes.place)
        // With no word left either, it is still kept: for the vault connected when it is sent.
        let bare = await Handoff.capture("Call Sam", into: outbox, for: nil, paired: nil, model: nil, now: noon) { throw Locked() }
        XCTAssertEqual(bare, .kept)
        XCTAssertEqual(outbox.count, 2)
        XCTAssertEqual(outbox.items.first { $0.text == "Call Sam" }.map { $0.place == nil }, true)
    }

    func testWithNoComputerConnectedNothingIsKept() async {
        let outbox = box()
        var reached = false
        let outcome = await Handoff.capture("Buy oat milk", into: outbox, for: nil, paired: false, model: nil) {
            reached = true
            throw Locked()
        }
        XCTAssertEqual(outcome, .unconnected)
        XCTAssertFalse(reached)
        XCTAssertEqual(outbox.count, 0)
        let empty = await Handoff.capture(" \n ", into: outbox, for: fieldnotes, paired: true, model: nil) { throw Locked() }
        XCTAssertEqual(empty, .empty)
        XCTAssertEqual(outbox.count, 0)
    }

    func testACaptureForAVaultThatIsNotOpenWaitsForIt() async {
        let outbox = box(), desk = Desk()
        let outcome = await Handoff.capture("Buy oat milk", into: outbox, for: fieldnotes, paired: true, model: nil, now: noon) {
            (desk, "https://mac.example.ts.net/|/home/me/Work")
        }
        XCTAssertEqual(outcome, .kept)
        XCTAssertEqual(desk.lines.count, 0)
        XCTAssertEqual(outbox.count, 1)
    }

    func testARequestIsHandedToClaudeAndANoteIsOnlyEverALine() async throws {
        let outbox = box(), desk = Desk()
        desk.able = true
        let asked = await Handoff.capture("When is the bin collected?", into: outbox, for: fieldnotes, paired: true, model: "opus", now: noon) {
            (desk, self.fieldnotes.place)
        }
        XCTAssertEqual(asked, .asked)
        XCTAssertEqual(desk.asked.map(\.text), ["When is the bin collected?"])
        XCTAssertEqual(desk.asked.first?.model, "opus")
        XCTAssertEqual(outbox.items.first?.request, "a1", "it stays until the app has seen it through")
        // The assistant has one in hand: the app follows it. A note goes meanwhile, without the words that asked for it.
        outbox.free = { false }
        let noted = await Handoff.capture("Note that the garden needs water", into: outbox, for: fieldnotes, paired: true, model: "opus", now: noon) {
            (desk, self.fieldnotes.place)
        }
        XCTAssertEqual(noted, .saved("today’s note"))
        XCTAssertEqual(desk.lines.map(\.text), ["The garden needs water"])
        XCTAssertEqual(desk.asked.count, 1)
    }

    func testWhatTheComputerWillNotTakeIsSaidAndStillKept() async {
        let outbox = box(), desk = Desk()
        desk.refusing = "Open a vault on the desktop first."
        let outcome = await Handoff.capture("Buy oat milk", into: outbox, for: fieldnotes, paired: true, model: nil, now: noon) {
            (desk, self.fieldnotes.place)
        }
        XCTAssertEqual(outcome, .refused("Open a vault on the desktop first."))
        XCTAssertEqual(outcome.sentence, "Your computer did not take it, so it is kept on this phone. Open a vault on the desktop first.")
        XCTAssertEqual(outbox.count, 1)
    }

    #if SWIFT_PACKAGE
    // Only the disposable loopback fixture in test-server.sh opts in.
    func testAShortcutsCaptureReachesARealComputer() async throws {
        guard let port = ProcessInfo.processInfo.environment["CORTEX_TEST_PORT"], Int(port) != nil,
              let code = ProcessInfo.processInfo.environment["CORTEX_TEST_CODE"] else {
            throw XCTSkip("Set CORTEX_TEST_PORT using test-server.sh to exercise a disposable Cortex server.")
        }
        let connection = try Connection(address: "http://127.0.0.1:" + port, code: code)
        // The computer is found with nothing of the app on screen, and its vault named as the app names it.
        let found = try await Handoff.reach(connection)
        XCTAssertTrue(found.place.hasPrefix(connection.base.absoluteString + "|/"))
        let (server, vault) = try await Server(connection: connection).activeVault()
        let destination = Destination(place: found.place, vault: vault)

        let outbox = box()
        outbox.now = { .now }
        let words = "Said to a shortcut " + UUID().uuidString.prefix(8)
        let outcome = await Handoff.capture(words, into: outbox, for: destination, paired: true, model: nil) { try await Handoff.reach(connection) }
        XCTAssertEqual(outcome, .saved("today’s note"))
        XCTAssertEqual(outbox.count, 0)
        let (journal, _) = try await server.configuration()
        let today = try await server.read(journal.path(Journal.day()))
        XCTAssertEqual(today.body.components(separatedBy: "\n").filter { $0.hasSuffix(words) }.count, 1)

        // A computer that is not there: the same capture is kept, for the vault the app left word of.
        let nowhere = try Connection(address: "http://127.0.0.1:9", code: code)
        let kept = await Handoff.capture("Kept " + words, into: outbox, for: destination, paired: true, model: nil) { try await Handoff.reach(nowhere) }
        XCTAssertEqual(kept, .kept)
        XCTAssertEqual(outbox.items.map(\.place), [found.place])
        // And it goes, once, when the computer is found again.
        await outbox.carry(to: found.host, place: found.place)
        XCTAssertEqual(outbox.count, 0)
        let after = try await server.read(journal.path(Journal.day()))
        XCTAssertEqual(after.body.components(separatedBy: "\n").filter { $0.hasSuffix("Kept " + words) }.count, 1)
    }
    #endif

    func testACaptureWaitsForASendingAlreadyUnderWayAndIsToldTheTruth() async throws {
        let outbox = box(), desk = Desk()
        try outbox.add(Held(text: "Earlier", plain: true, made: noon.addingTimeInterval(-60)), place: fieldnotes.place, vault: "Fieldnotes")
        // The app is sending what it had as the shortcut's capture arrives.
        async let sending: Void = outbox.flush(to: desk, place: fieldnotes.place)
        let outcome = await Handoff.capture("Buy oat milk", into: outbox, for: fieldnotes, paired: true, model: nil, now: noon) {
            (desk, self.fieldnotes.place)
        }
        await sending
        XCTAssertEqual(outcome, .saved("today’s note"))
        XCTAssertEqual(desk.lines.map(\.text), ["Earlier", "Buy oat milk"])
        XCTAssertEqual(outbox.count, 0)
    }
}
