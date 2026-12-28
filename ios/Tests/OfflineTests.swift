import XCTest
@testable import Cortex

@MainActor
final class OfflineTests: XCTestCase {
    private var directory: URL!
    /// Nothing listens there: a computer that is away, and says so at once.
    private let address = "http://127.0.0.1:9"
    private var place: String { address + "|/home/someone/Fieldnotes" }

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appending(path: "offline-" + UUID().uuidString, directoryHint: .isDirectory)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directory)
    }

    private func note(_ path: String, _ title: String, _ body: String) -> Note {
        Note(path: path, frontmatter: ["title": .text(title)], body: body)
    }

    private func listing(_ notes: [Note], place: String? = nil, brief: Brief? = nil) -> OfflineCopy.Listing {
        OfflineCopy.Listing(place: place ?? self.place, name: "Fieldnotes",
                            entries: notes.enumerated().map { $1.entry(at: Date(timeIntervalSince1970: 1_000 + Double($0))) },
                            favorites: notes.first.map { [$0.path] } ?? [], preferences: .sample, template: "daily.md", user: "", brief: brief)
    }

    func testTheCopyKeepsWhatWasListedAndWhenItIsFrom() throws {
        let copy = OfflineCopy(directory: directory)
        XCTAssertNil(copy.listing())
        let birds = note("notes/birds.md", "Birds", "A heron at the weir.")
        let taken = Date(timeIntervalSince1970: 1_800_000_000)
        copy.keep(listing([birds]), at: taken)
        copy.keep(birds)
        let kept = try XCTUnwrap(copy.listing(at: address))
        XCTAssertEqual(kept.taken, taken)
        XCTAssertEqual(kept.listing.name, "Fieldnotes")
        XCTAssertEqual(kept.listing.entries.map(\.path), ["notes/birds.md"])
        XCTAssertEqual(kept.listing.favorites, ["notes/birds.md"])
        XCTAssertEqual(copy.note("notes/birds.md"), birds)
        XCTAssertNil(copy.note("notes/other.md"))
        XCTAssertEqual(copy.kept(among: ["notes/birds.md", "notes/other.md"]), ["notes/birds.md"])
        // Read again and found the same, it is from the later time.
        copy.keep(listing([birds]), at: taken.addingTimeInterval(60))
        XCTAssertEqual(copy.listing()?.taken, taken.addingTimeInterval(60))
        // It is the copy of that computer's vault and of no other.
        XCTAssertNil(copy.listing(at: "https://elsewhere.example"))
        // No note's path or title is in a file's name.
        let names = try FileManager.default.subpathsOfDirectory(atPath: directory.path)
        XCTAssertFalse(names.contains { $0.localizedCaseInsensitiveContains("birds") })
    }

    func testOnlyTheNotesReadLastAreKept() {
        let copy = OfflineCopy(directory: directory)
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        for index in 0..<(OfflineCopy.most + 5) {
            copy.keep(note("notes/\(index).md", "Note \(index)", "Body \(index)"), at: start.addingTimeInterval(Double(index)))
        }
        XCTAssertNil(copy.note("notes/0.md"))
        XCTAssertNil(copy.note("notes/4.md"))
        XCTAssertNotNil(copy.note("notes/5.md"))
        // One read again is not the oldest any more.
        copy.keep(note("notes/5.md", "Note 5", "Body 5"), at: start.addingTimeInterval(1_000))
        copy.keep(note("notes/new.md", "New", "New"), at: start.addingTimeInterval(1_001))
        XCTAssertNotNil(copy.note("notes/5.md"))
        XCTAssertNil(copy.note("notes/6.md"))
    }

    func testACopyOfAnotherVaultIsThrownAway() {
        let copy = OfflineCopy(directory: directory)
        let birds = note("notes/birds.md", "Birds", "A heron at the weir.")
        copy.keep(listing([birds]))
        copy.keep(birds)
        copy.keep(listing([], place: address + "|/home/someone/Atlas"))
        XCTAssertNil(copy.note("notes/birds.md"))
        XCTAssertEqual(copy.listing()?.listing.entries.count, 0)
        copy.clear()
        XCTAssertNil(copy.listing())
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
    }

    func testACopySaysWhenItIsFrom() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let now = calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 9, minute: 0))!
        let time = now.addingTimeInterval(-3600).formatted(date: .omitted, time: .shortened)
        XCTAssertEqual(OfflineCopy.when(now.addingTimeInterval(-3600), now: now, calendar: calendar), time)
        XCTAssertTrue(OfflineCopy.when(now.addingTimeInterval(-86_400), now: now, calendar: calendar).hasPrefix("yesterday, "))
        XCTAssertFalse(OfflineCopy.when(now.addingTimeInterval(-5 * 86_400), now: now, calendar: calendar).contains("yesterday"))
    }

    // ── The app, with the computer away ─────────────────────────────────────

    private func away(_ notes: [Note], kept: [Note], brief: Brief? = nil, taken: Date = .now) async throws -> Workspace {
        let copy = OfflineCopy(directory: directory)
        copy.keep(listing(notes, brief: brief), at: taken)
        kept.forEach { copy.keep($0) }
        let book = Workspace()
        book.keep = copy
        await book.resume(try Connection(address: address, code: ""))
        return book
    }

    func testAVaultOpensFromItsCopyWhenTheComputerIsAway() async throws {
        let birds = note("notes/birds.md", "Birds", "A heron at the weir. See [[Tides]].")
        let tides = note("notes/tides.md", "Tides", "High water at six.")
        let taken = Date(timeIntervalSince1970: 1_800_000_000)
        let task = Commitment(id: "t1", title: "Renew the domain", path: "notes/birds.md", date: "2020-01-01")
        let book = try await away([birds, tides], kept: [birds], brief: Brief(date: "2020-01-01", queue: [task]), taken: taken)
        // No error: the list, the favorites and Home's tasks, marked as a copy and from when.
        XCTAssertNil(book.error)
        XCTAssertTrue(book.offline)
        XCTAssertEqual(book.copied, taken)
        XCTAssertEqual(book.name, "Fieldnotes")
        XCTAssertEqual(Set(book.entries.map(\.path)), ["notes/birds.md", "notes/tides.md"])
        XCTAssertEqual(book.favorites, ["notes/birds.md"])
        XCTAssertTrue(book.atHome)
        XCTAssertEqual(book.agenda?.first?.title, "Renew the domain")
        // Counted from today, not from the day it was read: due then, it is overdue now.
        XCTAssertEqual(book.agenda?.today, Journal.day())
        XCTAssertEqual(book.agenda?.overdue.map(\.id), ["t1"])
        await book.loadAgenda()
        XCTAssertNil(book.agendaProblem)
        XCTAssertEqual(book.agenda?.first?.title, "Renew the domain")

        // A note read before opens; one that was not says so and is marked in the list.
        XCTAssertTrue(book.readable("notes/birds.md"))
        XCTAssertFalse(book.readable("notes/tides.md"))
        try await book.open("notes/birds.md")
        XCTAssertEqual(book.selected, birds)
        try await book.open("notes/tides.md")
        // Said in the page, with what was on show still there.
        XCTAssertEqual(book.missed, "Tides")
        XCTAssertEqual(book.selected, birds)
        try await book.open("notes/birds.md")
        XCTAssertNil(book.missed)
        // A link is followed without the computer, to a note that is listed.
        try await book.follow("Tides")
        XCTAssertEqual(book.missed, "Tides")
        XCTAssertEqual(book.selected, birds)
        // What is searched is what the phone has.
        let found = try await book.search("heron")
        XCTAssertEqual(found.map(\.path), ["notes/birds.md"])
        let named = try await book.search("tides")
        XCTAssertEqual(Set(named.map(\.path)), ["notes/birds.md", "notes/tides.md"])
    }

    func testNothingIsChangedWhileOnlyTheCopyIsOnShow() async throws {
        let birds = note("notes/birds.md", "Birds", "- [ ] Count the herons")
        let book = try await away([birds], kept: [birds])
        book.edit(birds)
        XCTAssertNil(book.draft)
        book.edit(nil)
        XCTAssertNil(book.draft)
        XCTAssertFalse(book.canFinish)
        XCTAssertFalse(book.hasDesktop)
        var changed = birds
        changed.body = "- [x] Count the herons"
        for write in [{ try await book.save(changed, original: birds) }, { try await book.favorite("notes/birds.md") },
                      { try await book.trash(birds) }, { try await book.addTask("Call Sam", due: Journal.day()) },
                      { try await book.today() }] as [() async throws -> Void] {
            do {
                try await write()
                XCTFail("Nothing is written to a copy")
            } catch {
                XCTAssertTrue(error.localizedDescription.hasPrefix(Workspace.unreachable))
            }
        }
        // The copy is as it was.
        XCTAssertEqual(book.keep.note("notes/birds.md"), birds)
        XCTAssertEqual(book.favorites, ["notes/birds.md"])
        // Capture is still offered: there is a computer to send it to, later.
        XCTAssertNotNil(book.voiceHost)
        XCTAssertEqual(book.place, place)
    }

    func testWithNoCopyAComputerThatIsAwayIsSaid() async throws {
        let book = Workspace()
        book.keep = OfflineCopy(directory: directory)
        await book.resume(try Connection(address: address, code: ""))
        XCTAssertFalse(book.offline)
        XCTAssertNotNil(book.error)
        XCTAssertTrue(book.entries.isEmpty)
    }

    func testACopyOfAnotherComputersVaultIsNotOpened() async throws {
        let copy = OfflineCopy(directory: directory)
        copy.keep(listing([note("notes/birds.md", "Birds", "A heron.")], place: "https://elsewhere.example|/vault"))
        let book = Workspace()
        book.keep = copy
        await book.resume(try Connection(address: address, code: ""))
        XCTAssertTrue(book.entries.isEmpty)
        XCTAssertFalse(book.offline)
    }
}
