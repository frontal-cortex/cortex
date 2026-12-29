import XCTest
@testable import Cortex

final class CortexTests: XCTestCase {
    func testOutlineSeparatesSameNamedSubfolders() {
        let notes = ["notes/a/trips/one.md", "notes/b/trips/two.md", "notes/plain.md"].map {
            Entry(path: $0, title: $0, modified: 1, tags: [])
        }
        let tree = Outline(notes)
        XCTAssertEqual(tree.count["notes/a/trips"], 1)
        XCTAssertEqual(tree.rows(expanded: []).count, 3)
        let rows = tree.rows(expanded: ["notes/a", "notes/a/trips"])
        XCTAssertTrue(rows.contains { $0.id == "note-notes/a/trips/one.md" })
        XCTAssertFalse(rows.contains { $0.id == "note-notes/b/trips/two.md" })
    }

    func testPaletteFollowsDesktopAccentOverride() {
        var settings = Preferences.sample
        XCTAssertEqual(settings.accentHex, "#e78a4e")
        settings.accent = "green"
        XCTAssertEqual(settings.accentHex, "#a9b665")
        settings.accent = "#2357cf"
        XCTAssertEqual(settings.accentHex, "#2357cf")
    }

    func testFencedCodeDoesNotProduceTasks() {
        let blocks = Markdown.blocks(["~~~swift", "- [ ] example", "~~~", "- [ ] real"])
        XCTAssertEqual(blocks, [.code(0, "swift", "- [ ] example"), .line(3)])
    }

    @MainActor
    func testTappingTwiceStartsWritingWhereItWasTapped() {
        let lines = ["# Plans", "", "Buy plywood 📒", "```swift", "let a = 1", "```", "Last line"]
        let note = Note.new("Test", body: lines.joined(separator: "\n"))
        let blocks = Markdown.blocks(lines)
        // On a line of text: the keyboard is up at the end of that line.
        let book = Workspace()
        book.edit(note, at: .line(blocks[2].writingLine))
        XCTAssertEqual(book.draft?.selection.location, "# Plans\n\nBuy plywood 📒".utf16.count)
        XCTAssertEqual(book.draft?.bodyFocused, true)
        XCTAssertEqual(book.draft?.titleFocused, false)
        XCTAssertEqual(book.draft?.started, true)
        // A second double tap while it is being written starts nothing over.
        book.draft?.content += "!"
        book.edit(note, at: .end)
        XCTAssertEqual(book.draft?.content, note.body + "!")
        // On code: the first line inside the fence.
        XCTAssertEqual(blocks[3], .code(3, "swift", "let a = 1"))
        XCTAssertEqual(Draft.end(ofLine: blocks[3].writingLine, in: note.body), "# Plans\n\nBuy plywood 📒\n```swift\nlet a = 1".utf16.count)
        // Anywhere else on the page: the end of the note. A line that is not there is the end too.
        let other = Workspace()
        other.edit(note, at: .end)
        XCTAssertEqual(other.draft?.selection.location, note.body.utf16.count)
        XCTAssertEqual(Draft.end(ofLine: 99, in: note.body), note.body.utf16.count)
        XCTAssertEqual(Draft.end(ofLine: 0, in: ""), 0)
        XCTAssertEqual(Draft.end(ofLine: -1, in: "a\nb"), 1)
        // On the title: the title is what is written.
        let third = Workspace()
        third.edit(note, at: .title)
        XCTAssertEqual(third.draft?.titleFocused, true)
        XCTAssertEqual(third.draft?.bodyFocused, false)
        // Opened with Edit note, it still waits to be pressed, where it was being read.
        let fourth = Workspace()
        fourth.edit(note)
        XCTAssertEqual(fourth.draft?.bodyFocused, false)
        XCTAssertEqual(fourth.draft?.started, false)
    }

    @MainActor
    func testEditFromReaderAfterRichContent() {
        let book = Workspace()
        let lines = ["📒", "> [!tip] Hello", "> there", "```", "example", "```", "End"]
        let original = Note.new("Test", body: lines.joined(separator: "\n"))
        XCTAssertEqual(Markdown.blocks(lines)[1], .callout(1, "tip", "Hello\nthere"))
        book.readingAnchors[original.path] = 3
        book.edit(original)
        XCTAssertEqual(book.draft?.selection.location, original.body.utf16.count - 3)
        XCTAssertEqual(book.draft?.readingAnchor, 3)
        book.draft?.selection.location = "📒\n> [!tip] Hello\n> th".utf16.count
        XCTAssertEqual(book.draft?.readingAnchor, 1)
        book.draft?.selection.location = 0
        XCTAssertNil(book.draft?.readingAnchor)
        book.draft?.content += "\nLast"
        book.draft?.selection.location = original.body.utf16.count + 5
        XCTAssertEqual(book.draft?.readingAnchor, 4)
    }

    func testFormatPreservesCaretAndReplacesMarker() {
        let draft = Draft(Note.new("Plan", body: "## Plan\n📝 Ideas"))
        draft.format("- [ ] ")
        XCTAssertEqual(draft.content, "- [ ] Plan\n📝 Ideas")
        XCTAssertEqual(draft.selection.location, 6)
        draft.format("- [ ] ")
        XCTAssertEqual(draft.content, "Plan\n📝 Ideas")
        draft.selection = NSRange(location: 8, length: 5)
        draft.format("[[")
        XCTAssertEqual(draft.content, "Plan\n📝 [[Ideas]]")
        XCTAssertEqual(draft.note(copy: true).path, draft.note(copy: true).path)
    }

    func testATaskLineIsGivenItsDayWhereTheComputerLooksForIt() {
        XCTAssertEqual(Due.day(in: "- [ ] Call mum @due(2026-12-22)"), "2026-12-22")
        XCTAssertNil(Due.day(in: "- [ ] Call mum"))
        XCTAssertNil(Due.day(in: "- [ ] Call mum @due(2026-02-31)"), "a day that does not exist")
        XCTAssertNil(Due.day(in: "- [ ] Write to me@due(2026-12-22)"))
        XCTAssertEqual(Due.words("- [ ] Call mum @due(2026-12-22)"), "- [ ] Call mum")
        XCTAssertEqual(Due.words("- [ ] Write to me@due.example"), "- [ ] Write to me@due.example")

        XCTAssertEqual(Due.set("2026-12-24", in: "- [ ] Call mum"), "- [ ] Call mum @due(2026-12-24)")
        XCTAssertEqual(Due.set("2026-12-24", in: "- [ ] Call mum @due(2026-12-22)"), "- [ ] Call mum @due(2026-12-24)")
        XCTAssertEqual(Due.set(nil, in: "- [ ] Call mum @due(2026-12-22)"), "- [ ] Call mum")
        // Written in the middle of the words, the computer would not read it: it goes last.
        XCTAssertEqual(Due.set("2026-12-24", in: "- [ ] Call @due(2026-12-22) mum"), "- [ ] Call mum @due(2026-12-24)")
        // Half written, it is finished and not doubled.
        for half in ["@due", "@due(", "@due(2026-12", "@due()"] {
            XCTAssertEqual(Due.set("2026-12-24", in: "- [ ] Call mum " + half), "- [ ] Call mum @due(2026-12-24)", half)
        }
        // The day a task was finished stays the last thing on its line.
        XCTAssertEqual(Due.set("2026-12-24", in: "- [x] Call mum @due(2026-12-22) @completed(2026-12-23)"),
                       "- [x] Call mum @due(2026-12-24) @completed(2026-12-23)")
        XCTAssertEqual(Due.set("2026-12-24", in: "- [x] Call mum @completed(2026-12-23)"),
                       "- [x] Call mum @due(2026-12-24) @completed(2026-12-23)")
        XCTAssertEqual(Due.set(nil, in: "- [ ] @due(2026-12-22)"), "- [ ] ", "the box keeps its space")

        // A finished task reads without either day.
        XCTAssertEqual(Due.finished(in: "- [x] Call mum @due(2026-12-22) @completed(2026-12-23)"), "2026-12-23")
        XCTAssertNil(Due.finished(in: "- [x] Call mum @due(2026-12-22)"))
        XCTAssertEqual(Due.done("- [x] Call mum @due(2026-12-22) @completed(2026-12-23)"), "- [x] Call mum")

        XCTAssertEqual(Due.task("Call mum"), "- [ ] Call mum")
        XCTAssertEqual(Due.task("  - Call mum"), "  - [ ] Call mum")
        XCTAssertEqual(Due.task("## Call mum"), "- [ ] Call mum")
        XCTAssertEqual(Due.task("* [x] Called"), "* [x] Called")

        XCTAssertEqual(Due.label("2026-12-22", today: "2026-12-22"), "Today")
        XCTAssertEqual(Due.label("2026-12-23", today: "2026-12-22"), "Tomorrow")
        XCTAssertEqual(Due.label("2026-12-21", today: "2026-12-22"), "Yesterday")
        XCTAssertEqual(Due.label("2027-01-02", today: "2026-12-22"), Day.friendly("2027-01-02"))
    }

    func testTheLineBeingWrittenIsGivenADay() {
        let draft = Draft(Note.new("Plan", body: "Intro\nCall mum\n- [ ] Post the film @due(2026-12-22)\n"))
        draft.selection = NSRange(location: 9, length: 0)
        XCTAssertNil(draft.due)
        XCTAssertEqual(draft.dueWords, "Call mum")
        draft.due("2026-12-24")
        XCTAssertEqual(draft.content, "Intro\n- [ ] Call mum @due(2026-12-24)\n- [ ] Post the film @due(2026-12-22)\n")
        XCTAssertEqual(draft.due, "2026-12-24")
        // Writing goes on at the end of the words, before the day.
        XCTAssertEqual(draft.selection, NSRange(location: 20, length: 0))
        XCTAssertTrue(draft.bodyFocused)

        // Another day replaces it, and no day takes it away without unticking anything.
        draft.due("2026-12-25")
        XCTAssertEqual(draft.content, "Intro\n- [ ] Call mum @due(2026-12-25)\n- [ ] Post the film @due(2026-12-22)\n")
        draft.due(nil)
        XCTAssertEqual(draft.content, "Intro\n- [ ] Call mum\n- [ ] Post the film @due(2026-12-22)\n")
        XCTAssertEqual(draft.selection, NSRange(location: 20, length: 0))

        // The other task is untouched until the caret is on it.
        draft.selection = NSRange(location: (draft.content as NSString).length - 1, length: 0)
        XCTAssertEqual(draft.due, "2026-12-22")
        draft.due(nil)
        XCTAssertEqual(draft.content, "Intro\n- [ ] Call mum\n- [ ] Post the film\n")
    }

    func testWritingAtDueAsksForTheCalendar() {
        let draft = Draft(Note.new("Plan", body: "- [ ] Call mum @due"))
        draft.selection = NSRange(location: 19, length: 0)
        XCTAssertTrue(draft.askedForDue)
        draft.due("2026-12-24")
        XCTAssertEqual(draft.content, "- [ ] Call mum @due(2026-12-24)")
        XCTAssertFalse(draft.askedForDue)
        // An empty line becomes a task with room for its words.
        let empty = Draft(Note.new("Plan", body: "One\n"))
        empty.selection = NSRange(location: 4, length: 0)
        empty.due("2026-12-24")
        XCTAssertEqual(empty.content, "One\n- [ ]  @due(2026-12-24)")
        XCTAssertEqual(empty.selection, NSRange(location: 10, length: 0))
        // An address is not a day.
        let address = Draft(Note.new("Plan", body: "me@due"))
        address.selection = NSRange(location: 6, length: 0)
        XCTAssertFalse(address.askedForDue)
    }

    func testATaskIsMovedToAnotherDayWhereItIsWritten() {
        var note = Note.new("List", body: "- [ ] Call mum @due(2026-12-22)\n```\n- [ ] Call mum @due(2026-12-22)\n```\n- [ ] Read [[The Alps|the guide]] **twice** @due(2026-12-22)\n- [x] Call mum @due(2026-12-22)")
        let moved = Due.move("Call mum", from: "2026-12-22", to: "2026-12-29", in: note)
        XCTAssertEqual(moved?.body.components(separatedBy: "\n").first, "- [ ] Call mum @due(2026-12-29)")
        // Only the open task moves: not the example in the code, nor the one already done.
        XCTAssertEqual(moved?.body.components(separatedBy: "\n").dropFirst(), note.body.components(separatedBy: "\n").dropFirst())
        // A task reads as its words: its link and its emphasis are not part of its name.
        XCTAssertEqual(Due.move("Read the guide twice", from: "2026-12-22", to: nil, in: note)?.body.components(separatedBy: "\n")[4],
                       "- [ ] Read [[The Alps|the guide]] **twice**")
        // Changed since it was read, it is not found, and nothing is written.
        XCTAssertNil(Due.move("Call mum", from: "2026-12-21", to: "2026-12-29", in: note))
        XCTAssertNil(Due.move("Call dad", from: "2026-12-22", to: "2026-12-29", in: note))
        // A task note keeps its day among its properties, and that moves with the line.
        note.frontmatter["due"] = .text("2026-12-22")
        let both = Due.move("Call mum", from: "2026-12-22", to: "2026-12-29", in: note)
        XCTAssertEqual(both?.frontmatter["due"], .text("2026-12-29"))
        XCTAssertEqual(both?.body.components(separatedBy: "\n").first, "- [ ] Call mum @due(2026-12-29)")
        let only = Due.move("A task with no line", from: "2026-12-22", to: "2026-12-29", in: note)
        XCTAssertEqual(only?.frontmatter["due"], .text("2026-12-29"))
        XCTAssertEqual(only?.body, note.body)
        // An undated task is given its first day.
        let bare = Note.new("List", body: "- [ ] Water the plants")
        XCTAssertEqual(Due.move("Water the plants", from: nil, to: "2026-12-29", in: bare)?.body, "- [ ] Water the plants @due(2026-12-29)")
    }

    func testALinkOrATagBeingWrittenIsFinishedFromTheVault() {
        let draft = Draft(Note.new("Plan", body: "See [[Wee"))
        draft.selection = NSRange(location: 9, length: 0)
        XCTAssertEqual(draft.completing, .link("Wee"))
        draft.complete("A weekend in the Alps")
        XCTAssertEqual(draft.content, "See [[A weekend in the Alps]]")
        XCTAssertEqual(draft.selection, NSRange(location: 29, length: 0))
        XCTAssertNil(draft.completing)

        // The link button leaves the brackets closed around the caret: they are not doubled.
        let closed = Draft(Note.new("Plan", body: "See [[]] soon"))
        closed.selection = NSRange(location: 6, length: 0)
        XCTAssertEqual(closed.completing, .link(""))
        closed.complete("Reading list")
        XCTAssertEqual(closed.content, "See [[Reading list]] soon")
        XCTAssertEqual(closed.selection, NSRange(location: 20, length: 0))

        let tag = Draft(Note.new("Plan", body: "Booked #tr"))
        tag.selection = NSRange(location: 10, length: 0)
        XCTAssertEqual(tag.completing, .tag("tr"))
        tag.complete("travel/alps")
        XCTAssertEqual(tag.content, "Booked #travel/alps ")
        XCTAssertEqual(tag.selection, NSRange(location: 20, length: 0))

        // A heading being begun, a tag inside one, an address and a link already closed are none of these.
        for (text, caret) in [("#", 1), ("## Plans #tr", 12), ("see x.example/#tr", 17), ("[[Done]] and", 12), ("plain", 5)] {
            let other = Draft(Note.new("Plan", body: text))
            other.selection = NSRange(location: caret, length: 0)
            XCTAssertNil(other.completing, text)
        }
        let first = Draft(Note.new("Plan", body: "#t"))
        first.selection = NSRange(location: 2, length: 0)
        XCTAssertEqual(first.completing, .tag("t"))

        let names = ["Travel plans", "A weekend in the Alps", "Reading list", "travel plans", "Train times"]
        XCTAssertEqual(Draft.fitting("tra", among: names), ["Travel plans", "Train times"])
        XCTAssertEqual(Draft.fitting("alps", among: names), ["A weekend in the Alps"])
        XCTAssertEqual(Draft.fitting("", among: names, limit: 2), ["Travel plans", "A weekend in the Alps"])
        XCTAssertEqual(Draft.fitting("Reading list", among: names), [], "written out in full")
    }

    func testAPropertyNamedForADayIsADayAndRowsOfferWhatOthersHold() {
        for key in ["due", "due_date", "start_date", "deadline", "renewed_on", "birthday"] { XCTAssertTrue(Property.dated(key), key) }
        for key in ["duet", "status", "updated", "notes", "one"] { XCTAssertFalse(Property.dated(key), key) }
        let listed = Property.list(["due": .null, "owner": .null, "deadline": .text("soon")])
        XCTAssertEqual(listed.map(\.type), ["text", "date", "text"], "deadline, due, owner: only the empty one is guessed")

        func row(_ id: String, _ place: Value, _ kinds: Value = .null) -> ViewRow { ViewRow(id: id, cells: ["place": place, "kinds": kinds]) }
        let rows = [row("a", .text("Lisbon"), .list([.text("city"), .text("coast")])), row("b", .text("Porto"), .list([.text("city")])),
                    row("c", .text("Lisbon"), .list([.text("coast")])), row("d", .text("Porto")), row("e", .text("Lisbon")), row("f", .text("Faro")), row("g", .null)]
        XCTAssertEqual(Property.seen("place", in: rows), ["Lisbon", "Porto"], "the commonest first; one held once is not a choice")
        XCTAssertEqual(Property.seen("kinds", in: rows), ["city", "coast"])
        XCTAssertEqual(Property.seen("place", in: rows, limit: 1), [], "too many to be a choice")
        XCTAssertEqual(Property.seen("absent", in: rows), [])

        XCTAssertTrue(Day.isTimed("2026-12-22T14:30") && Day.isTimed("2026-12-22 14:30:00"))
        XCTAssertFalse(Day.isTimed("2026-12-22") || Day.isTimed("2026-12-22T14:30:00Z") || Day.isTimed("2026-12-22T14:30+01:00"))
        let moment = Day.date("2026-12-24T09:05")!
        XCTAssertEqual(Day.stamp(moment), "2026-12-24T09:05")
        XCTAssertEqual(Day.stamp(moment, like: "2026-12-22 14:30"), "2026-12-24 09:05")
        XCTAssertEqual(Day.stamp(moment, like: "2026-12-22T14:30:00"), "2026-12-24T09:05:00")
        XCTAssertEqual(Day.span("2026-09-10", "2026-09-14"), .map(["start": .text("2026-09-10"), "end": .text("2026-09-14")]))
        XCTAssertEqual(Day.span("2026-09-10", "2026-09-10"), .map(["start": .text("2026-09-10")]), "one day has no end")
        XCTAssertEqual(Day.span("2026-09-10", nil).range?.start, "2026-09-10")
    }

    func testCodeExamplesStayLiteral() {
        let rendered = Markdown.inline("See `[[Welcome]]` and ``[[API]]`` then [[Welcome|home]].")
        XCTAssertEqual(String(rendered.characters), "See [[Welcome]] and [[API]] then home.")
        XCTAssertEqual(rendered.runs.compactMap(\.link).count, 1)
        let blocks = Markdown.blocks(["```md", "```example", "- [ ] code", "```` ", "- [ ] real"])
        XCTAssertEqual(blocks, [.code(0, "md", "```example\n- [ ] code"), .line(4)])
    }

    func testBodyOnlyEditPreservesTitle() {
        let draft = Draft(Note.new(" Plan "))
        draft.content = "Changed"
        XCTAssertEqual(draft.note(copy: false).title, " Plan ")
        draft.title = " New title "
        XCTAssertEqual(draft.note(copy: false).title, "New title")
    }

    func testAddress() throws {
        let c = try Connection(address: "  my-mac.example.ts.net  ", code: "  example ")
        XCTAssertEqual(c.base.absoluteString, "https://my-mac.example.ts.net")
        XCTAssertEqual(c.token, "example")
        for invalid in ["http://desktop", "https://login@host", "https://server/path", "https://host?key=value", ""] {
            XCTAssertThrowsError(try Connection(address: invalid, code: ""))
        }
    }

    /// Asking for a note moves the list's mark, and a note that does not arrive
    /// gives the mark back. Nothing else about the page changes for the asking.
    @MainActor
    func testListMarksTheNoteAskedFor() async {
        final class Seen: @unchecked Sendable { var moved = false }
        let book = Workspace()
        book.showHome()
        XCTAssertNil(book.shownPath)
        let seen = Seen()
        withObservationTracking { _ = book.shownPath } onChange: { seen.moved = true }
        // Nothing is loaded here, so the note cannot be read.
        do {
            try await book.open("notes/missing.md")
            XCTFail("Opened a note that is not there")
        } catch {}
        XCTAssertTrue(seen.moved)
        XCTAssertNil(book.opening)
        XCTAssertNil(book.shownPath)
        XCTAssertTrue(book.atHome)
        XCTAssertNil(book.selected)
        // Going through `run`, the failure is reported and nothing is left waiting.
        await book.run { try await book.open("notes/missing.md") }
        XCTAssertNotNil(book.error)
        XCTAssertFalse(book.busy)
        XCTAssertNil(book.opening)
    }

    @MainActor
    func testDraftLivesOutsideReaderLayout() {
        let book = Workspace()
        let original = Note.new("Mountain log", body: "First day")
        book.panel = .editor(Draft(original))
        guard case .editor(let first) = book.panel else { return XCTFail("No draft") }
        first.content += "\nSecond day"
        book.reading.toggle()
        guard case .editor(let rebuilt) = book.panel else { return XCTFail("Draft lost") }
        XCTAssertEqual(rebuilt.content, "First day\nSecond day")
        XCTAssertTrue(rebuilt.dirty)
        XCTAssertEqual(rebuilt.note(copy: false).path, original.path)
        XCTAssertNotEqual(rebuilt.note(copy: true).path, original.path)
        XCTAssertEqual(rebuilt.original?.body, "First day")
    }

    func testJournalPaths() {
        let date = "2026-03-19"
        XCTAssertEqual(Journal().path(date), "notes/journal/2026-03-19.md")
        XCTAssertEqual(Journal(user: " A. León ").path(date), "notes/journal/a-le-n/2026-03-19.md")
        XCTAssertEqual(Journal(template: "collections/diary/", user: "Alex").path(date), "collections/diary/2026-03-19.md")
    }

    func testMetadataSurvivesEdits() throws {
        let source = #"{"path":"notes/a.md","body":"abc","frontmatter":{"title":"A","tags":["B"],"count":12.5,"hidden":false,"date":{"start":"2026-06-08","end":null},"links":["x",4,true]}}"#
        var note = try JSONDecoder().decode(Note.self, from: Data(source.utf8))
        let original = note.frontmatter
        note.body += "!"
        let saved = try JSONDecoder().decode(Note.self, from: JSONEncoder().encode(note))
        XCTAssertEqual(saved.frontmatter, original)
        XCTAssertEqual(saved.frontmatter["date"], .map(["start": .text("2026-06-08"), "end": .null]))
        XCTAssertEqual(saved.frontmatter["links"], .list([.text("x"), .number(4), .flag(true)]))
        XCTAssertEqual(saved.frontmatter["count"], .number(12.5))
        XCTAssertEqual(saved.frontmatter["hidden"], .flag(false))
        XCTAssertEqual(saved.tags, ["B"])
        XCTAssertEqual(saved.title, "A")
        XCTAssertEqual(saved.body, "abc!")
    }

    func testWikiLinkWithAlias() {
        let text = Markdown.inline("Open [[Near & far|the trip]] next.")
        XCTAssertEqual(String(text.characters), "Open the trip next.")
        let url = text.runs.compactMap(\.link).first
        XCTAssertEqual(url?.scheme, "cortex")
        XCTAssertEqual(url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems?.first?.value }, "Near & far")
    }

    #if SWIFT_PACKAGE
    // Only the disposable loopback fixture in test-server.sh opts in.
    @MainActor
    func testCortexServe() async throws {
        guard let port = ProcessInfo.processInfo.environment["CORTEX_TEST_PORT"], Int(port) != nil,
              let code = ProcessInfo.processInfo.environment["CORTEX_TEST_CODE"] else {
            throw XCTSkip("Set CORTEX_TEST_PORT using test-server.sh to exercise a disposable Cortex server.")
        }
        let address = "http://127.0.0.1:" + port
        let connection = try Connection(address: address, code: code)
        let refused = try Server(connection: Connection(address: address, code: "wrong"))
        do {
            _ = try await refused.activeVault()
            XCTFail("An invalid pairing code was accepted")
        } catch is Problem {}
        let (host, vault) = try await Server(connection: connection).activeVault()
        guard vault == "Fieldnotes" else { XCTFail("Unexpected test vault"); return }
        let workspace = Workspace()
        try await workspace.restore(connection)
        XCTAssertEqual(workspace.name, vault)
        XCTAssertTrue(workspace.entries.contains { $0.path == "notes/broken.md" })
        XCTAssertTrue(workspace.error?.contains("broken") == true)
        XCTAssertNil(workspace.selected)
        // A vault opens on Home, whether or not a note could be read.
        XCTAssertTrue(workspace.atHome)
        XCTAssertTrue(workspace.reading)
        try await workspace.open("notes/welcome.md")
        XCTAssertFalse(workspace.atHome)
        XCTAssertFalse(workspace.canGoBack)
        XCTAssertEqual(workspace.selected?.path, "notes/welcome.md")
        // Only the page waits for a note. The list marks it from the moment it is
        // asked for, and the page keeps what it shows until the note arrives.
        workspace.showHome()
        let asked = Task { @MainActor in try await workspace.open("notes/welcome.md") }
        await Task.yield()
        XCTAssertEqual(workspace.opening, "notes/welcome.md")
        XCTAssertEqual(workspace.shownPath, "notes/welcome.md")
        XCTAssertTrue(workspace.atHome)
        XCTAssertFalse(workspace.busy)
        try await asked.value
        XCTAssertNil(workspace.opening)
        XCTAssertFalse(workspace.atHome)
        XCTAssertEqual(workspace.shownPath, "notes/welcome.md")
        // A note that cannot be read leaves the mark on the one showing.
        do {
            try await workspace.open("notes/broken.md")
            XCTFail("Opened a note that cannot be read")
        } catch {}
        XCTAssertNil(workspace.opening)
        XCTAssertEqual(workspace.shownPath, "notes/welcome.md")
        let revision = workspace.revision
        try await workspace.refresh()
        XCTAssertGreaterThan(workspace.revision, revision)

        let stale = Server(connection: connection, vaultID: "previous-vault")
        do {
            try await stale.send("set_favorites", ["paths": ["notes/other.md"]])
            XCTFail("Accepted a mutation from a previous vault")
        } catch let problem as Problem {
            XCTAssertTrue(problem.message.contains("switched vaults"))
        }
        let entries: [Entry] = try await host.call("list_notes")
        XCTAssertFalse(entries.isEmpty)
        let (journal, _) = try await host.configuration()
        XCTAssertTrue(journal.path("2026-04-15").hasSuffix("/2026-04-15.md"))
        let date = Journal.day()
        let today = try await host.openDay(journal, date: date)
        XCTAssertEqual(today.note.path, journal.path(date))
        try await workspace.today()
        XCTAssertEqual(workspace.selected?.path, today.note.path)
        XCTAssertNil(workspace.draft)
        let existing = try await host.openDay(journal, date: date)
        XCTAssertFalse(existing.created)
        XCTAssertEqual(existing.note, today.note)
        let welcome = try await host.read("notes/welcome.md")
        var note = Note.new("Duo test", body: "mountains and lakes [[Welcome]]", tags: ["travel"])
        note.frontmatter["metadata"] = .map(["large": .floating(1e200)])
        try await host.save(note, original: nil)
        let links: [Entry] = try await host.call("get_backlinks", ["path": welcome.path])
        XCTAssertTrue(links.contains { $0.path == note.path })
        try await host.send("set_favorites", ["paths": [note.path]])
        let stars: [String] = try await host.call("get_favorites")
        XCTAssertEqual(stars, [note.path])
        let original = try await host.read(note.path)
        XCTAssertEqual(original, note)
        let matches: [Entry] = try await host.call("search_notes", ["query": "mountains"])
        XCTAssertTrue(matches.contains { $0.path == note.path })
        note.body = "    indented code"
        try await host.save(note, original: original)
        try await host.save(note, original: original) // Simulate retrying after a lost response.
        let reread = try await host.read(note.path)
        XCTAssertEqual(reread.body, "    indented code")
        XCTAssertEqual(reread.frontmatter["metadata"], .map(["large": .floating(1e200)]))
        do {
            try await host.save(original, original: original)
            XCTFail("A stale write should have failed")
        } catch let problem as Problem {
            XCTAssertTrue(problem.message.contains("changed on the desktop"))
        }
        let saved = try await host.read(note.path)
        XCTAssertEqual(saved, note)
        try await workspace.refresh()
        try await workspace.trash(saved)
        XCTAssertNil(workspace.selected)
        XCTAssertFalse(workspace.reading)
        XCTAssertTrue(workspace.error?.contains("Note removed") == true)
        let updated: [Entry] = try await host.call("list_notes")
        XCTAssertFalse(updated.contains { $0.path == note.path })

        // Voice: a spoken line is written once, however often it is sent, and
        // is taken back exactly as it was written.
        let heard = ServerVoice(server: host, user: journal.user.slug)
        // The test host has no model installed: it says so and takes no recording.
        let engine = try await heard.status()
        XCTAssertFalse(engine.ready)
        let line = Capture("Water the garden")
        try await heard.append(line)
        try await heard.append(line) // A retry after a lost answer.
        let written = try await host.read(journal.path(line.date)).body
        XCTAssertEqual(written.components(separatedBy: "- \(line.time) Water the garden").count, 2)
        try await heard.retract(line)
        let after = try await host.read(journal.path(line.date)).body
        XCTAssertFalse(after.contains("Water the garden"))
        do {
            try await heard.retract(Capture("Never said"))
            XCTFail("Took back a line this phone never wrote")
        } catch let problem as Problem {
            XCTAssertTrue(problem.message.contains("not saved from this device"))
        }

        // A photograph goes with a capture: the computer keeps the file, the
        // line refers to it, it reads back as it was sent, and the whole line
        // is taken back as one.
        let pixels = Data([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
        let kept = try await heard.attach(name: Attachment(name: "White board.JPG", data: pixels).name, data: pixels)
        XCTAssertTrue(kept.hasPrefix("assets/White-board-"))
        XCTAssertTrue(kept.hasSuffix(".jpg"))
        let pictured = Capture("Whiteboard from planning", attached: [Attached(path: kept, name: "White-board.jpg")])
        try await heard.append(pictured)
        let shown = try await host.read(journal.path(pictured.date)).body
        XCTAssertTrue(shown.contains("- \(pictured.time) Whiteboard from planning ![White-board.jpg](\(kept))"))
        XCTAssertEqual(Markdown.pictures(in: shown.components(separatedBy: "\n").first { $0.contains(kept) } ?? "").paths, [kept])
        let back = await workspace.asset(kept)
        XCTAssertEqual(back, pixels)
        try await heard.retract(pictured)
        let cleared = try await host.read(journal.path(pictured.date)).body
        XCTAssertFalse(cleared.contains("Whiteboard from planning"))

        // Home: a task added on the phone is a dated line in today's note, and
        // the computer's briefing hands it back as the task to do first.
        workspace.showHome()
        await workspace.loadAgenda()
        XCTAssertNil(workspace.agendaProblem)
        let before = workspace.agenda?.count ?? -1
        try await workspace.addTask("Confirm the workshop venue", due: date)
        await workspace.loadAgenda()
        XCTAssertEqual(workspace.agenda?.count, before + 1)
        let task = try XCTUnwrap(workspace.agenda?.dueToday.first { $0.title == "Confirm the workshop venue" })
        XCTAssertEqual(task.path, journal.path(date))
        XCTAssertEqual(workspace.agenda?.label(task), "Due today")
        let text = try await host.read(task.path).body
        XCTAssertTrue(text.contains("- [ ] Confirm the workshop venue @due(\(date))"))
        do {
            try await workspace.addTask("Two\nlines", due: date)
            XCTFail("A task was written across two lines")
        } catch is Problem {}
        // Not today takes it off Home on this phone only, until it is brought back.
        workspace.postpone(task)
        XCTAssertFalse(workspace.agenda?.dueToday.contains(task) ?? true)
        XCTAssertEqual(workspace.agenda?.postponed, [task])
        workspace.bringBack(task)
        XCTAssertTrue(workspace.agenda?.dueToday.contains(task) ?? false)
        // A paired phone is nobody in particular, so the computer will not mark
        // a task done for it. Done opens the note, and Back leads home again.
        XCTAssertFalse(workspace.canFinish)
        do {
            let _: Completion = try await host.call("finish_commitment", [
                "vault": try await host.vaultPath(), "date": date, "id": task.id, "revision": task.revision ?? ""
            ])
            XCTFail("A task was completed for a phone the computer cannot name")
        } catch let problem as Problem {
            XCTAssertTrue(problem.message.contains("signed-in identity"))
        }
        try await workspace.finish(task)
        XCTAssertEqual(workspace.selected?.path, task.path)
        XCTAssertFalse(workspace.atHome)
        XCTAssertTrue(workspace.canGoBack)
        try await workspace.back()
        XCTAssertTrue(workspace.atHome)
        XCTAssertFalse(workspace.canGoBack)
        let unchanged = try await host.read(task.path).body
        XCTAssertEqual(unchanged, text)
    }
    #endif
}
