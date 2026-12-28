import XCTest
@testable import Cortex

final class ShelfTests: XCTestCase {
    private func entry(_ path: String, _ title: String? = nil, at modified: TimeInterval = 1, icon: String? = nil, parent: String? = nil) -> Entry {
        Entry(path: path, title: title ?? path, modified: modified, tags: [], icon: icon, parent: parent)
    }

    private func ids(_ rows: [Outline.Row]) -> [String] { rows.map(\.id) }

    func testACollectionIsOneLineHoweverManyRowsItHolds() {
        let shelf = Shelf([
            entry("collections/apartment/_index.md", "Apartment", icon: "🏠"),
            entry("collections/apartment/garage-door.md"), entry("collections/apartment/leak.md"),
            entry("collections/apartment/_issue.md"),
            entry("notes/plan.md"),
        ])
        XCTAssertEqual(shelf.collections, [Shelf.Collection(name: "apartment", title: "Apartment", icon: "🏠",
                                                            page: "collections/apartment/_index.md", rows: 2, depth: 0)])
        XCTAssertEqual(ids(shelf.notes.rows(expanded: [])), ["note-notes/plan.md"])
        XCTAssertEqual(shelf.noteCount, 1)
        XCTAssertTrue(shelf.rows.isEmpty)
    }

    func testACollectionWithNoPageIsNamedForItsFolderAndKeepsItsRows() {
        let shelf = Shelf([entry("collections/habit-log/a.md", at: 1), entry("collections/habit-log/b.md", at: 5)])
        XCTAssertEqual(shelf.collections.map(\.title), ["Habit log"])
        XCTAssertNil(shelf.collections[0].page)
        XCTAssertEqual(shelf.rows["collections/habit-log"]?.map(\.path), ["collections/habit-log/b.md", "collections/habit-log/a.md"])
    }

    func testCollectionsAreByTitleWithAChildUnderItsParent() {
        let shelf = Shelf([
            entry("collections/zebra/_index.md", "Animals"),
            entry("collections/work/_index.md", "Work"),
            entry("collections/tasks/_index.md", "Tasks", parent: "work"),
            entry("collections/boat/_index.md", "Boat", parent: "notes/projects"),
        ])
        XCTAssertEqual(shelf.collections.map(\.title), ["Animals", "Boat", "Work", "Tasks"])
        XCTAssertEqual(shelf.collections.map(\.depth), [0, 0, 0, 1])
    }

    func testCollectionsNamingEachOtherAreBothListed() {
        let shelf = Shelf([
            entry("collections/a/_index.md", "A", parent: "b"), entry("collections/b/_index.md", "B", parent: "a"),
            entry("collections/c/_index.md", "C", parent: "c"),
        ])
        XCTAssertEqual(shelf.collections.map(\.title), ["A", "B", "C"])
        XCTAssertEqual(shelf.collections.map(\.depth), [0, 0, 0])
    }

    func testTheDaysNotesAreLeftToTheCalendar() {
        let shelf = Shelf([
            entry("notes/journal/2026-12-27.md"), entry("notes/journal/sam/2026-12-28.md"),
            entry("notes/journal/how-i-journal.md"), entry("notes/2026-12-27.md"),
        ])
        XCTAssertEqual(shelf.noteCount, 2)
        XCTAssertEqual(ids(shelf.notes.rows(expanded: ["notes/journal"])),
                       ["folder-notes/journal", "note-notes/journal/how-i-journal.md", "note-notes/2026-12-27.md"])
    }

    func testTemplatesAndTheVaultsOwnFilesAreKeptApart() {
        let shelf = Shelf([entry("AGENTS.md", "Agents"), entry("VAULT.md", "Vault"), entry("templates/daily.md", "Daily"), entry("notes/a.md")])
        XCTAssertEqual(shelf.vaultCount, 3)
        XCTAssertEqual(ids(shelf.vault.rows(expanded: ["templates"])),
                       ["folder-templates", "note-templates/daily.md", "note-AGENTS.md", "note-VAULT.md"])
        XCTAssertTrue(shelf.vault.lists("AGENTS.md"))
        XCTAssertFalse(shelf.notes.lists("AGENTS.md"))
        XCTAssertTrue(shelf.notes.lists("notes/a.md"))
    }

    func testNotesAreNewestFirstAFolderCountingAsItsNewestNote() {
        let shelf = Shelf([
            entry("notes/old.md", "Old", at: 10), entry("notes/new.md", "New", at: 90),
            entry("notes/trips/alps.md", "Alps", at: 50), entry("notes/trips/coast.md", "Coast", at: 70),
            entry("notes/attic/box.md", "Box", at: 5),
        ])
        XCTAssertEqual(ids(shelf.notes.rows(expanded: ["notes/trips"])), [
            "note-notes/new.md", "folder-notes/trips", "note-notes/trips/coast.md", "note-notes/trips/alps.md",
            "note-notes/old.md", "folder-notes/attic",
        ])
    }

    func testNotesChangedTogetherAreByName() {
        let shelf = Shelf(["c", "a", "b"].map { entry("notes/\($0).md", $0.uppercased(), at: 7) })
        XCTAssertEqual(ids(shelf.notes.rows(expanded: [])), ["note-notes/a.md", "note-notes/b.md", "note-notes/c.md"])
    }

    func testALongFolderHoldsTheRestBack() {
        let notes = (1...12).map { entry("notes/n\($0).md", "N\($0)", at: TimeInterval(100 - $0)) }
        let tree = Shelf(notes).notes
        let short = tree.rows(expanded: [], limit: 7)
        XCTAssertEqual(short.count, 8)
        XCTAssertEqual(short.last?.id, "more-")
        guard case .more("", 5, 0)? = short.last else { return XCTFail("the last row says how many are held back") }

        let whole = tree.rows(expanded: [], whole: [""], limit: 7)
        XCTAssertEqual(whole.count, 13)
        guard case .fewer("", 0)? = whole.last else { return XCTFail("a folder showing everything can be cut short again") }
    }

    func testTheNoteBeingReadIsListedPastTheLimit() {
        let notes = (1...12).map { entry("notes/n\($0).md", "N\($0)", at: TimeInterval(100 - $0)) }
        let rows = Shelf(notes).notes.rows(expanded: [], limit: 7, keep: "notes/n11.md")
        XCTAssertEqual(ids(rows).suffix(2), ["note-notes/n11.md", "more-"])
        guard case .more("", 4, 0)? = rows.last else { return XCTFail() }
        // One already on show is not listed twice.
        XCTAssertEqual(Shelf(notes).notes.rows(expanded: [], limit: 7, keep: "notes/n2.md").count, 8)
    }

    func testAFolderHoldingTheNoteBeingReadIsListedPastTheLimit() {
        var notes = (1...9).map { entry("notes/n\($0).md", "N\($0)", at: TimeInterval(100 - $0)) }
        notes.append(entry("notes/attic/box.md", "Box", at: 1))
        let rows = Shelf(notes).notes.rows(expanded: ["notes/attic"], limit: 7, keep: "notes/attic/box.md")
        XCTAssertEqual(ids(rows).suffix(3), ["folder-notes/attic", "note-notes/attic/box.md", "more-"])
    }

    func testAListOneOverTheLimitIsShownWhole() {
        let notes = (1...8).map { entry("notes/n\($0).md", "N\($0)", at: TimeInterval(100 - $0)) }
        let rows = Shelf(notes).notes.rows(expanded: [], limit: 7)
        XCTAssertEqual(rows.count, 8)
        XCTAssertFalse(ids(rows).contains("more-"))
    }

    func testALongFolderInsideHoldsItsOwnRestBack() {
        let notes = (1...10).map { entry("notes/trips/n\($0).md", "N\($0)", at: TimeInterval(100 - $0)) }
        let tree = Shelf(notes).notes
        XCTAssertEqual(ids(tree.rows(expanded: ["notes/trips"], limit: 7)).last, "more-notes/trips")
        XCTAssertEqual(tree.rows(expanded: ["notes/trips"], whole: ["notes/trips"], limit: 7).count, 12)
    }

    func testRecentListsTheNewestFewThatStillExist() {
        let entries = (1...8).map { entry("notes/n\($0).md") }
        let opened = ["notes/gone.md"] + (1...8).map { "notes/n\($0).md" }
        XCTAssertEqual(Shelf.recent(opened, among: entries).map(\.path), (1...5).map { "notes/n\($0).md" })
    }

    func testTheCollectionAPathIsIn() {
        XCTAssertEqual(Shelf.collection(of: "collections/apartment/leak.md"), "apartment")
        XCTAssertEqual(Shelf.collection(of: "collections/apartment/_index.md"), "apartment")
        XCTAssertNil(Shelf.collection(of: "notes/collections/a.md"))
        XCTAssertNil(Shelf.collection(of: "collections/loose.md"))
    }

    func testTrashIsNewestFirst() {
        let items = [Trashed(id: "a", original_path: "notes/a.md", title: "A", deleted_at: 5),
                     Trashed(id: "b", original_path: "notes/b.md", title: "B", deleted_at: 9)]
        XCTAssertEqual(Trashed.newestFirst(items).map(\.id), ["b", "a"])
    }
}
