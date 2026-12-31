import XCTest
@testable import Cortex

final class HomeTests: XCTestCase {
    private let today = "2026-12-16"

    private func item(_ id: String, _ date: String?, _ priority: Int = 3) -> Commitment {
        Commitment(id: id, title: id, path: id + ".md", date: date, priority: priority)
    }

    private func agenda(_ queue: [Commitment], focus: String? = nil, hidden: [String: String] = [:]) -> Agenda {
        Agenda(Brief(date: today, queue: queue), choices: HomeChoices(focus: focus, hidden: hidden))
    }

    // The cases of src/lib/home.test.ts: the phone leads with the task the desktop leads with.
    func testUrgentLateTaskLeadsButNeverOverAChosenFocus() {
        let queue = [item("email", today), item("bill", "2026-12-14", 1), item("draft", nil)]
        XCTAssertEqual(agenda(queue).first?.id, "bill")
        XCTAssertFalse(agenda(queue).pinned)
        XCTAssertEqual(agenda(queue, focus: "draft").first?.id, "draft")
        XCTAssertTrue(agenda(queue, focus: "draft").pinned)
        let hidden = agenda(queue, focus: "draft", hidden: ["draft": "2026-12-17", "bill": "2026-12-17"])
        XCTAssertEqual(hidden.first?.id, "email")
        XCTAssertEqual(hidden.postponed.map(\.id), ["bill", "draft"])
        // A task put off until today is back.
        XCTAssertEqual(agenda(queue, hidden: ["bill": today]).first?.id, "bill")
    }

    func testHomeKeepsALateTaskInAShortList() {
        let queue = (0..<6).map { item(String($0), today) } + [item("late", "2026-12-14", 4), item("later", "2026-12-17")]
        let home = agenda(queue)
        XCTAssertEqual(home.first?.id, "0")
        XCTAssertEqual(home.rows.map(\.id), ["late", "1", "2"])
        XCTAssertTrue(home.crowded)
        XCTAssertEqual(home.dueToday.count, 6)
        XCTAssertEqual(home.overdue.map(\.id), ["late"])
        XCTAssertEqual(home.comingUp.map(\.id), ["later"])
        XCTAssertEqual(home.count, 8)
        XCTAssertEqual(agenda([item("late", "2026-12-14"), item("now", today)]).first?.id, "late")
        XCTAssertFalse(agenda([item("late", "2026-12-14"), item("now", today)]).crowded)
    }

    func testHomeListsWhatIsDueAsAnInboxWithNoTaskSetApart() {
        let queue = [item("tomorrow", "2026-12-17"), item("email", today), item("bill", "2026-12-14", 1), item("old", "2026-12-10", 4),
                     item("draft", nil), item("later", "2026-12-20"), item("far", "2026-12-28")]
        // Late first, most pressing of it first, then today, then tomorrow. What has no day waits in All tasks.
        XCTAssertEqual(agenda(queue).inbox.map(\.id), ["bill", "old", "email", "tomorrow"])
        XCTAssertEqual(agenda(queue).left, 0)
        // A chosen focus is the first line of the same list, once.
        XCTAssertEqual(agenda(queue, focus: "draft").inbox.map(\.id), ["draft", "bill", "old", "email", "tomorrow"])
        XCTAssertEqual(agenda(queue, focus: "email").inbox.map(\.id), ["email", "bill", "old", "tomorrow"])
        // Put off, a task is out of the list until it is back.
        XCTAssertEqual(agenda(queue, hidden: ["bill": "2026-12-17"]).inbox.map(\.id), ["old", "email", "tomorrow"])

        // A short list is filled out with what comes after, and never past a few.
        XCTAssertEqual(agenda([item("email", today), item("later", "2026-12-20"), item("far", "2026-12-28"), item("farther", "2026-12-29")]).inbox.map(\.id),
                       ["email", "later", "far"])
        XCTAssertEqual(agenda([item("far", "2026-12-28"), item("later", "2026-12-20")]).inbox.map(\.id), ["later", "far"])
        XCTAssertTrue(agenda([item("draft", nil)]).inbox.isEmpty)
        XCTAssertTrue(agenda([]).inbox.isEmpty)

        // More due than there is room for: the list says how many it leaves out.
        let busy = agenda((0..<10).map { item(String($0), today) } + [item("later", "2026-12-20")])
        XCTAssertEqual(busy.inbox.map(\.id), (0..<Agenda.room).map(String.init))
        XCTAssertEqual(busy.left, 3)
    }

    func testTomorrowCannotDisplaceLateWork() {
        let home = agenda([item("later", "2026-12-17", 1), item("late", "2026-12-10")])
        XCTAssertEqual(home.first?.id, "late")
        XCTAssertEqual(home.rows.map(\.id), ["later"])
        XCTAssertNil(agenda([]).first)
        XCTAssertTrue(agenda([]).rows.isEmpty)
        XCTAssertTrue(agenda([]).isEmpty)
        // With nothing due, the next deadline leads. An undated task never does by itself.
        XCTAssertEqual(agenda([item("someday", nil), item("far", "2026-12-30")]).first?.id, "far")
        XCTAssertNil(agenda([item("someday", nil)]).first)
        XCTAssertEqual(agenda([item("someday", nil)]).undated.count, 1)
    }

    func testEachTaskIsListedOnce() throws {
        // The computer lists a task due today under more than one heading.
        let json = """
        {"date":"2026-12-16","monday":"2026-12-14","completed":[],"unknown":[],"followups":[],"captures":[],"reviews":[],"skipped":0,
         "queue":[{"id":"a","thread":"t","path":"notes/journal/2026-12-16.md","title":"Call","kind":"checkbox","date":"2026-12-16",
                   "reason":"Due today","priority":2,"occurrence":1,"revision":"r1","actionable":true},
                  {"id":"i","thread":"i","path":"x.md","title":"A finding","kind":"insight","date":null,
                   "reason":"","priority":3,"occurrence":1,"revision":"","actionable":false}],
         "upcoming":[],
         "remaining":[{"id":"a","thread":"t","path":"notes/journal/2026-12-16.md","title":"Call","kind":"checkbox","date":"2026-12-16",
                       "reason":"Due today","priority":2,"occurrence":1,"revision":"r1","actionable":true}]}
        """
        let home = Agenda(try JSONDecoder().decode(Brief.self, from: Data(json.utf8)))
        XCTAssertEqual(home.count, 1)
        XCTAssertEqual(home.first?.key, "t")
        XCTAssertEqual(home.first?.simple, true)
        XCTAssertTrue(home.rows.isEmpty)
    }

    func testDueLabels() {
        let home = agenda([])
        XCTAssertEqual(home.label(item("a", today)), "Due today")
        XCTAssertEqual(home.label(item("a", "2026-12-17")), "Tomorrow")
        XCTAssertEqual(home.label(item("a", "2026-12-15")), "1 day overdue")
        XCTAssertTrue(home.label(item("a", "2026-12-01")).hasPrefix("Overdue · "))
        XCTAssertTrue(home.label(item("a", "2026-12-24")).hasPrefix("Due "))
        XCTAssertEqual(home.label(item("a", nil)), "")
        XCTAssertTrue(home.late(item("a", "2026-12-15")))
        XCTAssertFalse(home.late(item("a", today)))
        // A month's and a year's end are days like any other.
        XCTAssertEqual(Agenda.day("2026-12-31", offset: 1), "2027-01-01")
        XCTAssertEqual(Agenda.day("2028-03-01", offset: -1), "2028-02-29")
        XCTAssertEqual([4, 5, 11, 12, 17, 18, 23].map(Agenda.greeting), [
            "Good evening", "Good morning", "Good morning", "Good afternoon", "Good afternoon", "Good evening", "Good evening"
        ])
    }

    func testRecentNotesAreTheOnesOpenedLast() {
        func entry(_ path: String, _ title: String, _ modified: TimeInterval) -> Entry {
            Entry(path: path, title: title, modified: modified, tags: [])
        }
        let notes = [
            entry("notes/a.md", "A", 10), entry("notes/b.md", "B", 30), entry("notes/c.md", "Untitled", 99),
            entry("templates/daily.md", "Daily", 80), entry("collections/tasks/x.md", "Row", 70),
            entry("AGENTS.md", "Agents", 60), entry("notes/d.md", "D", 20)
        ]
        // Before anything has been opened: the pages changed last.
        XCTAssertEqual(Agenda.recent(notes, opened: []).map(\.path), ["notes/b.md", "notes/d.md", "notes/a.md"])
        XCTAssertEqual(Agenda.recent(notes, opened: [], omit: "notes/b.md").map(\.path), ["notes/d.md", "notes/a.md"])
        // A row opened on purpose is somewhere to go back to. A note since removed is not.
        let opened = ["notes/a.md", "collections/tasks/x.md", "notes/gone.md", "notes/a.md", "notes/c.md"]
        XCTAssertEqual(Agenda.recent(notes, opened: opened).map(\.path), ["notes/a.md", "collections/tasks/x.md"])
    }

    func testSampleVaultReadsItsOwnTasks() throws {
        var book = Sample()
        var note = Note.new("Trip")
        note.path = "notes/trip.md"
        note.body = """
        - [x] Packed
        - [ ] Book **train** tickets for [[notes/alps|the Alps]] @due(2026-12-16)
        * [ ] Buy film
        ```
        - [ ] Not a task @due(2026-12-16)
        ```
        - [ ]
        """
        book.put(note)
        let brief = book.brief(today: today)
        XCTAssertEqual(brief.queue.map(\.title), ["Book train tickets for the Alps", "Buy film"])
        XCTAssertEqual(brief.queue.map(\.date), [today, nil])
        let task = brief.queue[0]

        let done = try book.finish(task, today: today)
        XCTAssertEqual(done.title, task.title)
        let lines = book.notes[note.path]?.body.components(separatedBy: "\n") ?? []
        XCTAssertEqual(lines[1], "- [x] Book **train** tickets for [[notes/alps|the Alps]] @due(2026-12-16) @completed(2026-12-16)")
        XCTAssertEqual(book.brief(today: today).queue.map(\.title), ["Buy film"])
        // The same tick cannot be made twice.
        XCTAssertThrowsError(try book.finish(task, today: today))

        try book.reopen(done)
        XCTAssertEqual(book.notes[note.path]?.body, note.body)
        // Once the line has been edited, undo leaves it alone.
        let again = try book.finish(task, today: today)
        var edited = try XCTUnwrap(book.notes[note.path])
        edited.body = edited.body.replacingOccurrences(of: "tickets", with: "seats")
        book.put(edited)
        XCTAssertThrowsError(try book.reopen(again))

        book.add(task: "Call the lab", due: "2026-12-17", to: "notes/journal/2026-12-16.md", day: today)
        book.add(task: "Pay the deposit", due: today, to: "notes/journal/2026-12-16.md", day: today)
        XCTAssertEqual(book.notes["notes/journal/2026-12-16.md"]?.body,
                       "- [ ] Call the lab @due(2026-12-17)\n- [ ] Pay the deposit @due(2026-12-16)")
        let home = Agenda(book.brief(today: today))
        XCTAssertEqual(home.first?.title, "Pay the deposit")
        XCTAssertEqual(home.rows.map(\.title), ["Call the lab"])
    }

    func testChoicesAreKeptPerVaultAndExpire() {
        let vault = "/tmp/home-test-" + UUID().uuidString
        defer { UserDefaults.standard.removeObject(forKey: HomeChoices.key(vault)) }
        XCTAssertEqual(HomeChoices.saved(for: vault), HomeChoices())
        HomeChoices(focus: "t", hidden: ["a": "2026-12-17", "b": "2026-12-16"]).remember(for: vault)
        XCTAssertEqual(HomeChoices.saved(for: vault, today: today), HomeChoices(focus: "t", hidden: ["a": "2026-12-17"]))
        XCTAssertEqual(HomeChoices.saved(for: vault, today: "2026-12-17"), HomeChoices(focus: "t"))
        XCTAssertEqual(HomeChoices.saved(for: vault + "-other"), HomeChoices())
    }

    func testALinesPicturesAreFoundAndTakenOutOfItsWords() {
        let line = "- 11:48 Whiteboard ![Photo.jpg](assets/Photo-17.jpg) [plan.pdf](assets/plan-3.pdf) ![b](assets/b-2.png)"
        let found = Markdown.pictures(in: line)
        XCTAssertEqual(found.paths, ["assets/Photo-17.jpg", "assets/b-2.png"])
        // The file stays in the words as the link it is.
        XCTAssertEqual(found.text, "- 11:48 Whiteboard [plan.pdf](assets/plan-3.pdf)")
        XCTAssertEqual(Markdown.pictures(in: "No pictures here").paths, [])
        // Only files inside the vault's assets are fetched.
        XCTAssertEqual(Markdown.pictures(in: "![x](https://example.com/x.png)").paths, [])
    }
}
