import XCTest
@testable import Cortex

final class CalendarTests: XCTestCase {
    private let today = "2026-12-27"
    private let journal = "notes/journal/2026-12-27.md"

    private func item(_ title: String, _ group: String, _ kind: String = "row", labels: [String] = ["Logged"],
                      path: String? = nil, start: String? = nil, end: String? = nil) -> DayItem {
        let collection = kind == "row" ? group.slug : nil
        let folder = collection.map { "collections/\($0)" } ?? (kind == "journal" ? "notes/journal" : "notes")
        return DayItem(path: path ?? "\(folder)/\(title.slug).md", title: title, group: group, collection: collection,
                       kind: kind, labels: labels, start: start, end: end)
    }

    private func book(_ days: [String: [DayItem]], from: String = "2026-11-30", to: String = "2027-01-03") -> Datebook {
        var book = Datebook()
        book.take(DatedSpan(from: from, to: to, days: days.keys.sorted().map { DatedDay(date: $0, items: days[$0] ?? []) }))
        return book
    }

    // MARK: The computer's answer

    func testTheComputersAnswerIsRead() throws {
        let json = """
        { "from": "2026-12-01", "to": "2027-01-31",
          "days": [ { "date": "2026-12-27", "items": [
            { "path": "notes/journal/2026-12-27.md", "title": "2026-12-27", "group": "Journal", "collection": null, "kind": "journal", "labels": ["Journal"], "start": null, "end": null },
            { "path": "collections/apartment/garage-door-stuck.md", "title": "Garage door stuck at about 70% height", "group": "Apartment Issues", "collection": "apartment", "kind": "row", "labels": ["Logged", "Found on"], "start": null, "end": null },
            { "path": "collections/muscle/row-my69sjzj.md", "title": "2026-12-27", "group": "Muscle Tracker", "collection": "muscle", "kind": "row", "labels": ["Logged", "Date"], "start": null, "end": null } ] },
            { "date": "2026-12-30", "items": [
            { "path": "collections/trips/lisbon.md", "title": "Lisbon", "group": "Trips", "collection": "trips", "kind": "row", "labels": ["Trip"], "start": "2026-12-30", "end": "2027-01-02" } ] } ] }
        """
        let span = try JSONDecoder().decode(DatedSpan.self, from: Data(json.utf8))
        XCTAssertEqual(span.days.map(\.date), ["2026-12-27", "2026-12-30"])
        var book = Datebook()
        book.take(span)
        XCTAssertEqual(book.items(on: today).map(\.kind), ["journal", "row", "row"])
        XCTAssertEqual(book.items(on: today)[1].labels, ["Logged", "Found on"])
        XCTAssertEqual(book.items(on: "2026-12-30").first?.end, "2027-01-02")
        XCTAssertTrue(book.items(on: "2026-12-28").isEmpty)
        // The day's note leads the day, and the rest is under what it is filed as.
        XCTAssertEqual(book.note(on: today, journal: journal)?.kind, "journal")
        let sections = book.sections(on: today, journal: journal)
        XCTAssertEqual(sections.map(\.name), ["Apartment Issues", "Muscle Tracker"])
        XCTAssertEqual(sections.map(\.tone), [.collection("apartment"), .collection("muscle")])
        XCTAssertEqual(Datebook.name(sections[1].items[0], on: today, locale: Locale(identifier: "en_GB")), "Entry for 27 Dec")
    }

    // MARK: Months

    func testAMonthIsWeeksFromMondayWithTheDaysEitherSide() {
        let december = Datebook.weeks(of: "2026-12")
        XCTAssertEqual(december.count, 5)
        XCTAssertTrue(december.allSatisfy { $0.count == 7 })
        XCTAssertEqual(december.first?.first, "2026-11-30")
        XCTAssertEqual(december.last?.last, "2027-01-03")
        // February 2027 starts on a Monday and is four whole weeks.
        let february = Datebook.weeks(of: "2027-02")
        XCTAssertEqual(february.count, 4)
        XCTAssertEqual(february.first?.first, "2027-02-01")
        XCTAssertEqual(february.last?.last, "2027-02-28")
        // A leap February, and a month that needs six weeks.
        XCTAssertEqual(Datebook.weeks(of: "2028-02").last?.last, "2028-03-05")
        XCTAssertEqual(Datebook.weeks(of: "2026-08").count, 6)
        XCTAssertEqual(Datebook.weeks(of: "2026-08").first?.first, "2026-07-27")
        XCTAssertEqual(Datebook.weeks(of: "2026-08").last?.last, "2026-09-06")
    }

    func testMonthsTurnAcrossAYear() {
        XCTAssertEqual(Datebook.month("2026-12-27"), "2026-12")
        XCTAssertEqual(Datebook.step("2026-12", by: 1), "2027-01")
        XCTAssertEqual(Datebook.step("2027-01", by: -1), "2026-12")
        XCTAssertEqual(Datebook.step("2026-12", by: -12), "2025-12")
        XCTAssertEqual(Datebook.step("2026-12", by: 14), "2028-02")
        XCTAssertEqual(Datebook.step("2026-12", by: 0), "2026-12")
        // A month is entered on today when it holds it, else on its first day.
        XCTAssertEqual(Datebook.landing(in: "2026-12", today: today), today)
        XCTAssertEqual(Datebook.landing(in: "2027-01", today: today), "2027-01-01")
        XCTAssertEqual(Datebook.title("2026-12", locale: Locale(identifier: "en_GB")), "December 2026")
    }

    func testWhatIsReadCoversTheMonthAndItsNeighboursAndNeverTooMuch() {
        let window = Datebook.window(around: "2026-12")
        XCTAssertEqual(window.from, "2026-10-26")
        XCTAssertEqual(window.to, "2027-01-31")
        // The computer reads at most 400 days at once.
        for month in ["2026-12", "2027-02", "2028-02", "2026-08"] {
            let window = Datebook.window(around: month)
            XCTAssertLessThan(Day.between(window.from, window.to), 400, month)
            XCTAssertLessThanOrEqual(window.from, Datebook.weeks(of: month).first?.first ?? "", month)
            XCTAssertGreaterThanOrEqual(window.to, Datebook.weeks(of: month).last?.last ?? "", month)
        }
    }

    func testAMonthIsKnownOnceEveryDayItShowsHasBeenRead() {
        var book = Datebook()
        XCTAssertFalse(book.knows("2026-12"))
        XCTAssertTrue(book.isEmpty("2026-12"))
        let window = Datebook.window(around: "2026-12")
        book.take(DatedSpan(from: window.from, to: window.to, days: [DatedDay(date: today, items: [item("Lisbon", "Trips")])]))
        XCTAssertTrue(book.knows("2026-11"))
        XCTAssertTrue(book.knows("2026-12"))
        XCTAssertTrue(book.knows("2027-01"))
        // October and February were not read.
        XCTAssertFalse(book.knows("2026-10"))
        XCTAssertFalse(book.knows("2027-02"))
        XCTAssertFalse(book.isEmpty("2026-12"))
        XCTAssertTrue(book.isEmpty("2027-01"))
        // A backwards span is not an answer.
        book.take(DatedSpan(from: "2027-03-01", to: "2027-02-01", days: []))
        XCTAssertEqual(book.read.count, 1)
    }

    func testALaterReadingReplacesWhatWasKnownOfItsDaysOnly() {
        var book = book([today: [item("Lisbon", "Trips")], "2026-12-28": [item("Porto", "Trips")]])
        // The 27th was emptied and the 29th gained a row; the 28th was not read again.
        book.take(DatedSpan(from: "2026-12-27", to: "2026-12-27", days: []))
        book.take(DatedSpan(from: "2026-12-29", to: "2026-12-29", days: [DatedDay(date: "2026-12-29", items: [item("Faro", "Trips")]),
                                                                           DatedDay(date: "2027-06-01", items: [item("Stray", "Trips")])]))
        XCTAssertTrue(book.items(on: today).isEmpty)
        XCTAssertEqual(book.items(on: "2026-12-28").map(\.title), ["Porto"])
        XCTAssertEqual(book.items(on: "2026-12-29").map(\.title), ["Faro"])
        XCTAssertTrue(book.items(on: "2027-06-01").isEmpty, "a day outside what was asked for is not kept")
        XCTAssertTrue(book.knows("2026-12"))
    }

    // MARK: A day

    func testADayIsGroupedUnderWhatEachThingIsFiledAs() {
        let note = item(today, "Journal", "journal", labels: ["Journal"], path: journal)
        let task = item("Read for 10 mins", "Tasks", "task", labels: ["Due"], path: journal)
        let other = item(today, "Journal", "journal", labels: ["Journal"], path: "notes/journal/sam/2026-12-27.md")
        let book = book([today: [note, other, item("Garage door", "Apartment Issues"), item("Fan", "Apartment Issues"),
                                 item(today, "Muscle Tracker"), item("Boat", "Notes", "note", labels: ["Created"]), task]])
        XCTAssertEqual(book.note(on: today, journal: journal), note)
        let sections = book.sections(on: today, journal: journal)
        XCTAssertEqual(sections.map(\.name), ["Journal", "Apartment Issues", "Muscle Tracker", "Notes", "Tasks"])
        XCTAssertEqual(sections.map(\.count), [1, 2, 1, 1, 1])
        XCTAssertEqual(sections[0].items, [other], "someone else's note for the day is listed, not put first")
        XCTAssertEqual(sections[4].items, [task], "a task written in the day's note is a task")
        XCTAssertEqual(sections.map(\.tone), [.journal, .collection("apartment-issues"), .collection("muscle-tracker"), .note, .task])
        // A day whose note is kept somewhere else has no note of its own here.
        XCTAssertNil(book.note(on: today, journal: "collections/daily/2026-12-27.md"))
        XCTAssertEqual(book.sections(on: today, journal: "collections/daily/2026-12-27.md").first?.count, 2)
        XCTAssertNil(book.note(on: "2026-12-28", journal: "notes/journal/2026-12-28.md"))
        XCTAssertTrue(book.sections(on: "2026-12-28", journal: "notes/journal/2026-12-28.md").isEmpty)
        // A collection called Notes is not the loose notes.
        let mixed = self.book([today: [item("A", "Notes"), item("B", "Notes", "note")]])
        XCTAssertEqual(mixed.sections(on: today, journal: journal).map(\.id), ["1 Notes", "2 Notes"])
    }

    func testMarksTellABusyDayFromAQuietOneAndKeepEveryKind() {
        let muscle = (1...7).map { item("m\($0)", "Muscle Tracker") }
        let note = item(today, "Journal", "journal")
        let issue = item("Garage door", "Apartment Issues")
        let task = item("Call", "Tasks", "task")
        let book = book([
            "2026-12-01": [issue],
            "2026-12-02": [note, issue],
            "2026-12-03": [issue, muscle[0], muscle[1], task],
            "2026-12-04": [note, issue] + muscle,
            "2026-12-05": muscle,
            "2026-12-06": [note, issue, muscle[0], item("Boat", "Notes", "note"), task]
        ])
        let m = Datebook.Tone.collection("muscle-tracker"), a = Datebook.Tone.collection("apartment-issues")
        XCTAssertEqual(book.marks(on: "2026-12-10"), Datebook.Marks(dots: [], more: 0))
        XCTAssertEqual(book.marks(on: "2026-12-01"), Datebook.Marks(dots: [a], more: 0))
        XCTAssertEqual(book.marks(on: "2026-12-02"), Datebook.Marks(dots: [.journal, a], more: 0))
        XCTAssertEqual(book.marks(on: "2026-12-03"), Datebook.Marks(dots: [a, m, m, .task], more: 0))
        // Nine things: each kind is marked once before the busiest is marked twice, and the rest are a plus.
        XCTAssertEqual(book.marks(on: "2026-12-04"), Datebook.Marks(dots: [.journal, a, m], more: 6))
        XCTAssertEqual(book.marks(on: "2026-12-05"), Datebook.Marks(dots: [m, m, m], more: 4))
        // More kinds than places: the first in the day's order are marked.
        XCTAssertEqual(book.marks(on: "2026-12-06"), Datebook.Marks(dots: [.journal, a, m], more: 2))
        XCTAssertEqual(book.marks(on: "2026-12-06", most: 6), Datebook.Marks(dots: [.journal, a, m, .note, .task], more: 0))
        XCTAssertEqual(book.marks(on: "2026-12-04", most: 1), Datebook.Marks(dots: [.journal], more: 8))
    }

    func testAMonthsTallyCountsARunOfDaysOnce() {
        let trip = item("Lisbon", "Trips", labels: ["Trip"], start: "2026-12-30", end: "2027-01-02")
        let book = book([
            "2026-12-27": [item(today, "Journal", "journal"), item("Garage door", "Apartment Issues"), item("Call", "Tasks", "task")],
            "2026-12-29": [item("Garage door", "Apartment Issues", labels: ["Fixed on"]), item("Fan", "Apartment Issues")],
            "2026-12-30": [trip], "2026-12-31": [trip], "2027-01-01": [trip], "2027-01-02": [trip]
        ])
        XCTAssertEqual(book.tally("2026-12").map(\.name), ["Journal", "Apartment Issues", "Trips", "Tasks"])
        XCTAssertEqual(book.tally("2026-12").map(\.count), [1, 2, 1, 1])
        XCTAssertEqual(book.tally("2027-01").map(\.count), [1])
        XCTAssertTrue(book.tally("2027-02").isEmpty)
    }

    // MARK: Groups hidden and shown

    func testAGroupIsToldFromAnotherAsTheDesktopTellsThem() {
        XCTAssertEqual(Datebook.key(item(today, "Journal", "journal")), "journal")
        // A journal note kept in someone's own folder is still the journal.
        XCTAssertEqual(Datebook.key(item(today, "Journal", "journal", path: "notes/journal/ana/2026-12-27.md")), "journal")
        XCTAssertEqual(Datebook.key(item("Garage door", "Apartment Issues")), "collection:apartment-issues")
        XCTAssertEqual(Datebook.key(item("Boat", "Notes", "note")), "note:Notes")
        XCTAssertEqual(Datebook.key(item("Call", "Tasks", "task")), "task:Tasks")
        // Two collections may share a title: each is its own folder.
        var other = item("Leak", "Apartment Issues")
        other.collection = "old-flat"
        XCTAssertEqual(Datebook.key(other), "collection:old-flat")
        // A day's sections and a month's tally carry the same keys.
        let book = book([today: [item("Garage door", "Apartment Issues"), item("Boat", "Notes", "note"), item("Call", "Tasks", "task")]])
        XCTAssertEqual(book.sections(on: today, journal: journal).map(\.key), ["collection:apartment-issues", "note:Notes", "task:Tasks"])
        XCTAssertEqual(book.tally("2026-12").map(\.key), ["collection:apartment-issues", "note:Notes", "task:Tasks"])
    }

    func testAHiddenGroupLeavesTheDaysTheirMarksAndTheirCounts() {
        let note = item(today, "Journal", "journal")
        let issue = item("Garage door", "Apartment Issues")
        let muscle = (1...3).map { item("m\($0)", "Muscle Tracker") }
        let boat = item("Boat", "Notes", "note"), plan = item("Plan", "Notes", "note", labels: ["Created"])
        let task = item("Call", "Tasks", "task")
        let all = book([
            "2026-12-26": [boat, plan],
            today: [note, issue] + muscle + [boat, plan, task],
            "2026-12-28": [issue, task]
        ])
        // Nothing hidden is the same calendar.
        XCTAssertEqual(all.without([]), all)

        let quiet = all.without(["note:Notes"])
        let a = Datebook.Tone.collection("apartment-issues"), m = Datebook.Tone.collection("muscle-tracker")
        // The day's list: one group fewer, the rest as they were.
        XCTAssertEqual(quiet.items(on: today).count, 6)
        XCTAssertEqual(quiet.sections(on: today, journal: journal).map(\.name), ["Apartment Issues", "Muscle Tracker", "Tasks"])
        XCTAssertEqual(quiet.sections(on: today, journal: journal).map(\.count), [1, 3, 1])
        XCTAssertEqual(quiet.note(on: today, journal: journal), note)
        // The day's cell: eight things were three marks and a plus; six still are, without a grey one among them.
        XCTAssertEqual(all.marks(on: today), Datebook.Marks(dots: [.journal, a, m], more: 5))
        XCTAssertEqual(quiet.marks(on: today), Datebook.Marks(dots: [.journal, a, m], more: 3))
        XCTAssertEqual(all.marks(on: today, most: 8).dots.filter { $0 == .note }.count, 2)
        XCTAssertFalse(quiet.marks(on: today, most: 8).dots.contains(.note))
        // A day that held only hidden things is an empty day of a month that was read, not an unread one.
        XCTAssertTrue(quiet.items(on: "2026-12-26").isEmpty)
        XCTAssertEqual(quiet.marks(on: "2026-12-26"), Datebook.Marks())
        XCTAssertTrue(quiet.knows("2026-12"))
        XCTAssertFalse(quiet.isEmpty("2026-12"))
        // How many are out of sight on each day, which the day's list says.
        XCTAssertEqual(all.count(on: today, in: ["note:Notes"]), 2)
        XCTAssertEqual(all.count(on: "2026-12-28", in: ["note:Notes"]), 0)
        XCTAssertEqual(all.count(on: today, in: []), 0)

        // Several at once, the journal among them: its note no longer leads the day.
        let bare = all.without(["journal", "collection:muscle-tracker", "task:Tasks"])
        XCTAssertNil(bare.note(on: today, journal: journal))
        XCTAssertEqual(bare.sections(on: today, journal: journal).map(\.name), ["Apartment Issues", "Notes"])
        XCTAssertEqual(bare.items(on: "2026-12-28"), [issue])
        XCTAssertEqual(all.count(on: today, in: ["journal", "collection:muscle-tracker", "task:Tasks"]), 5)
        // Everything hidden: the month was read and holds nothing to show.
        let none = all.without(Set(all.tally("2026-12").map(\.key)))
        XCTAssertTrue(none.isEmpty("2026-12"))
        XCTAssertTrue(none.knows("2026-12"))
        XCTAssertFalse(all.isEmpty("2026-12"))
        // The chips go on counting what the month holds, hidden or not.
        XCTAssertEqual(all.tally("2026-12").map(\.count), [1, 1, 3, 2, 1])
        // A group this calendar does not have hides nothing.
        XCTAssertEqual(all.without(["collection:gone"]), all)
    }

    func testAReadingAfterAGroupWasHiddenIsFilteredToo() {
        var all = book(["2026-12-26": [item("Boat", "Notes", "note")]])
        all.take(DatedSpan(from: "2026-12-28", to: "2027-01-31", days: [
            DatedDay(date: "2027-01-05", items: [item("Plan", "Notes", "note"), item("Call", "Tasks", "task")])
        ]))
        let quiet = all.without(["note:Notes"])
        XCTAssertEqual(quiet.items(on: "2027-01-05").map(\.title), ["Call"])
        XCTAssertTrue(quiet.knows("2027-01"))
    }

    func testWhatIsSaidOfThingsOutOfSight() {
        XCTAssertEqual(Datebook.hiddenLine(1, alone: false), "1 more thing here is in a group you have hidden.")
        XCTAssertEqual(Datebook.hiddenLine(3, alone: false), "3 more things here are in a group you have hidden.")
        XCTAssertEqual(Datebook.hiddenLine(1, alone: true), "1 thing here is in a group you have hidden.")
        XCTAssertEqual(Datebook.hiddenLine(4, alone: true), "4 things here are in a group you have hidden.")
    }

    func testHiddenGroupsAreRememberedForEachVault() {
        var groups = HiddenGroups()
        XCTAssertTrue(groups.of("Home").isEmpty)
        groups.toggle("note:Notes", in: "Home")
        groups.toggle("task:Tasks", in: "Home")
        groups.toggle("journal", in: "Work")
        XCTAssertEqual(groups.of("Home"), ["note:Notes", "task:Tasks"])
        XCTAssertEqual(groups.of("Work"), ["journal"])
        // Pressed again, a group is back.
        groups.toggle("note:Notes", in: "Home")
        XCTAssertEqual(groups.of("Home"), ["task:Tasks"])
        // What is written down is what is read at the next launch.
        let again = HiddenGroups(groups.data)
        XCTAssertEqual(again, groups)
        XCTAssertEqual(again.of("Home"), ["task:Tasks"])
        groups.clear("Home")
        XCTAssertTrue(groups.of("Home").isEmpty)
        XCTAssertEqual(groups.of("Work"), ["journal"])
        // Nothing hidden leaves nothing written for the vault.
        groups.toggle("journal", in: "Work")
        XCTAssertEqual(HiddenGroups(groups.data), HiddenGroups())
        // Something that is not a record of hidden groups hides nothing.
        XCTAssertTrue(HiddenGroups(Data("nonsense".utf8)).of("Home").isEmpty)
    }

    // MARK: As it reads

    func testARowNamedForItsDayIsAnEntryOfItsGroup() {
        let locale = Locale(identifier: "en_GB")
        func name(_ item: DayItem) -> String { Datebook.name(item, on: today, locale: locale) }
        XCTAssertEqual(name(item("Garage door stuck", "Apartment Issues")), "Garage door stuck")
        XCTAssertEqual(name(item("  ", "Notes", "note")), "Untitled")
        let row = item(today, "Muscle Tracker")
        XCTAssertTrue(Datebook.namedForDay(row))
        XCTAssertFalse(Datebook.namedForDay(item("27 December", "Muscle Tracker")))
        XCTAssertEqual(name(row), "Entry for 27 Dec")
        // Logged today for a day in October, and for a day of another year.
        XCTAssertEqual(name(item("2026-10-04", "Muscle Tracker")), "Entry for 4 Oct")
        XCTAssertEqual(name(item("2025-10-04", "Muscle Tracker")), "Entry for 4 Oct 2025")
        XCTAssertEqual(name(item(today, "Journal", "journal")), "Journal note")
        XCTAssertEqual(name(item("2026-12-20", "Journal", "journal")), "Journal note for 20 Dec")
        // A name that only looks like a day is left as it is.
        XCTAssertEqual(name(item("2026-13-40", "Muscle Tracker")), "2026-13-40")
    }

    func testWhyAThingIsOnItsDay() {
        XCTAssertEqual(Datebook.reason(item("Garage door", "Apartment Issues", labels: ["Logged", "Found on"])), "Logged · Found on")
        XCTAssertEqual(Datebook.reason(item("Lisbon", "Trips", labels: ["Trip"], start: "2026-12-30", end: "2027-01-02")), "Trip · 30 Dec – 2 Jan")
        XCTAssertEqual(Datebook.reason(item("Fair", "Trips", labels: ["Trip"], start: "2026-12-08", end: "2026-12-14")), "Trip · 8 – 14 Dec")
        XCTAssertEqual(Datebook.reason(item("Day out", "Trips", labels: ["Trip"], start: today, end: today)), "Trip")
        let locale = Locale(identifier: "en_GB")
        XCTAssertEqual(Datebook.spoken(today, count: 3, today: "2026-12-01", locale: locale), "27 December, 3 things")
        XCTAssertEqual(Datebook.spoken(today, count: 1, today: today, locale: locale), "Today, 27 December, 1 thing")
        XCTAssertEqual(Datebook.spoken("2027-01-03", count: 0, today: today, locale: locale), "3 January 2027, nothing")
        XCTAssertEqual(Datebook.spoken("2027-01-03", count: nil, today: today, locale: locale), "3 January 2027")
        XCTAssertEqual(Datebook.spoken(item(today, "Muscle Tracker", labels: ["Logged", "Date"]), on: today, locale: locale),
                       "Entry for 27 Dec, Muscle Tracker, Logged · Date")
    }

    func testEachCollectionKeepsItsPlaceAmongTheVaultsCollections() {
        let palette = Datebook.palette(["collections/muscle/row-1.md", "collections/apartment/a.md", "collections/apartment/_index.md",
                                        "notes/collections/x/y.md", "collections/loose.md", "collections/books/deep/one.md"])
        XCTAssertEqual(palette, ["apartment": 0, "books": 1, "muscle": 2])
    }

    func testARowNamedForItsDaySaysWhatItHolds() {
        func column(_ key: String, _ ty: String, unit: String? = nil) -> ViewColumn {
            ViewColumn(key: key, ty: ty, schema: unit.map { PropertyDef(name: key, type: "number", unit: $0) })
        }
        let columns = [column("arm_left", "number"), column("chest", "number"), column("created", "date"), column("date", "date"),
                       column("done", "list"), column("ok", "bool"), column("shoulders", "number"), column("title", "text"),
                       column("unit", "text"), column("waist", "number"), column("weight", "number", unit: "kg")]
        let rows = [
            ViewRow(id: "row-1", cells: ["title": .text("2026-10-04"), "created": .text(today), "date": .text("2026-10-04"), "unit": .text("cm"),
                                         "arm_left": .number(Decimal(string: "36.5")!), "chest": .number(Decimal(string: "99.5")!),
                                         "shoulders": .number(118), "waist": .number(84), "weight": .null, "ok": .flag(true)]),
            ViewRow(id: "row-2", cells: ["title": .text(today), "date": .text(today), "done": .list([.text("Run"), .text("Stretch")]), "unit": .null]),
            ViewRow(id: "row-3", cells: ["title": .text(today), "date": .text(today), "weight": .number(Decimal(string: "84.5")!)]),
            ViewRow(id: "row-4", cells: ["title": .text(today), "created": .text(today)])
        ]
        let table = ViewTable(name: "", columns: columns, allColumns: columns.map(\.key), rows: rows)
        // Figures lead, in the order the collection declares its properties, else as the computer lists them.
        XCTAssertEqual(Datebook.gist(table, row: "row-1"), "Arm left 36.5 · Chest 99.5 · Shoulders 118")
        XCTAssertEqual(Datebook.gist(table, row: "row-1", order: ["waist", "shoulders"], most: 2), "Waist 84 · Shoulders 118")
        // With no figures, what it lists.
        XCTAssertEqual(Datebook.gist(table, row: "row-2"), "Done Run, Stretch")
        XCTAssertEqual(Datebook.gist(table, row: "row-3"), "Weight 84.5 kg")
        XCTAssertNil(Datebook.gist(table, row: "row-4"), "a row that holds only its dates says nothing more")
        XCTAssertNil(Datebook.gist(table, row: "missing"))
    }

    func testALongGroupShowsItsFirstFiveUntilAsked() {
        // Up to one over the fold, the whole group: asking for one more takes the room of showing it.
        for count in 0...6 { XCTAssertEqual(Datebook.showing(count, opened: false), count) }
        XCTAssertEqual(Datebook.showing(7, opened: false), 5)
        XCTAssertEqual(Datebook.showing(40, opened: false), 5)
        XCTAssertEqual(Datebook.showing(40, opened: true), 40)
    }

    // MARK: Without a computer

    func testTheSampleVaultsDaysAreReadFromItsOwnNotes() {
        func note(_ path: String, _ frontmatter: [String: Value]) -> Note { Note(path: path, frontmatter: frontmatter, body: "") }
        let notes = [
            note(journal, ["title": .text(today), "created": .text(today)]),
            note("notes/travel/alps.md", ["title": .text("A weekend in the Alps"), "created": .text(today),
                                         "trip": .map(["start": .text("2026-12-30"), "end": .text("2027-01-02")])]),
            note("notes/ideas/boat.md", ["title": .text("Build a boat"), "created": .text("2026-12-28T09:30"), "due": .text("2027-01-03")]),
            note("collections/apartment/_index.md", ["title": .text("Apartment Issues"), "created": .text(today)]),
            note("collections/apartment/_template-apartment.md", ["title": .text("New issue"), "created": .text(today)]),
            note("collections/apartment/garage-door.md", ["title": .text("Garage door stuck"), "created": .text(today), "found_on": .text(today),
                                                          "visit_on": .text("2027-01-03"), "fixed_on": .null, "cost": .number(750)]),
            note("collections/muscle/row-1.md", ["title": .text(today), "created": .text(today), "date": .text(today)]),
            note("templates/daily.md", ["title": .text("Daily"), "created": .text(today)]),
            note("VAULT.md", ["created": .text(today)]),
            note("notes/plain.md", [:]),
            note("notes/odd.md", ["title": .text("Odd"), "when": .text("2026-02-31"), "span": .map(["start": .text("2026-12-29"), "end": .text("2026-12-01")])])
        ]
        let tasks = [
            Commitment(id: "1", title: "Call the landlord", path: journal, date: "2027-01-03"),
            // This one is the note itself, already there by its `due`.
            Commitment(id: "2", title: "Build a boat", path: "notes/ideas/boat.md", date: "2027-01-03"),
            Commitment(id: "3", title: "Out of range", path: journal, date: "2028-01-01"),
            Commitment(id: "4", title: "Some day", path: journal)
        ]
        let span = Datebook.local(notes: notes, tasks: tasks, from: "2026-12-01", to: "2027-01-31")
        XCTAssertEqual(span.days.map(\.date), ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"])
        func on(_ day: String) -> [String] {
            (span.days.first { $0.date == day }?.items ?? []).map { "\($0.group): \($0.title) [\($0.labels.joined(separator: ", "))]" }
        }
        // The cases of crates/cortex-core/src/calendar.rs: the phone reads its own notes as the computer would.
        XCTAssertEqual(on(today), ["Journal: 2026-12-27 [Journal]", "Apartment Issues: Garage door stuck [Logged, Found on]",
                                   "Muscle: 2026-12-27 [Logged, Date]", "Notes: A weekend in the Alps [Created]"])
        XCTAssertEqual(on("2026-12-28"), ["Notes: Build a boat [Created]"])
        XCTAssertEqual(on("2026-12-29"), ["Notes: Odd [Span]"], "a range that ends before it starts is its first day")
        XCTAssertEqual(on("2027-01-03"), ["Apartment Issues: Garage door stuck [Visit on]", "Notes: Build a boat [Due]", "Tasks: Call the landlord [Due]"])
        let trip = span.days.first { $0.date == "2026-12-31" }?.items.first
        XCTAssertEqual(trip?.start, "2026-12-30")
        XCTAssertEqual(trip?.end, "2027-01-02")
        XCTAssertEqual(span.days.first { $0.date == today }?.items.map(\.kind), ["journal", "row", "row", "note"])
        // Only the days asked for.
        let narrow = Datebook.local(notes: notes, tasks: tasks, from: "2026-12-31", to: "2027-01-01")
        XCTAssertEqual(narrow.days.map(\.date), ["2026-12-31", "2027-01-01"])
        XCTAssertEqual(narrow.days[0].items.map(\.title), ["A weekend in the Alps"])
    }

    @MainActor
    func testTheCalendarOfAVaultOnThePhoneAndTheWayBackToADay() async throws {
        // A vault kept in memory: nothing of the phone's own sample is read or written.
        let today = Journal.day(), tomorrow = Day.add(today, 1)
        var sample = Sample()
        var daily = Note.new(today, body: "- [ ] Finish the route for [[Reading list]] @due(\(today))\n- [ ] Pick up film @due(\(tomorrow))", tags: ["journal"])
        daily.path = Journal().path(today)
        sample.put(daily)
        sample.put(Note.new("Reading list", body: "- [ ] The Peregrine"))
        var trip = Note.new("A weekend in the Alps")
        trip.frontmatter["trip"] = .map(["start": .text(tomorrow), "end": .text(Day.add(today, 3))])
        sample.put(trip)
        let book = Workspace()
        book.show(sample)
        XCTAssertTrue(book.atHome)
        XCTAssertFalse(book.atCalendar)
        book.pick("2020-02-02")
        // The toolbar's button always shows today.
        book.showCalendar()
        XCTAssertTrue(book.atCalendar)
        XCTAssertFalse(book.atHome)
        XCTAssertTrue(book.reading)
        XCTAssertNil(book.shownPath)
        XCTAssertFalse(book.canGoBack)
        XCTAssertEqual(book.calendarDay, today)
        XCTAssertEqual(book.calendarMonth, Datebook.month(today))
        XCTAssertFalse(book.datebook.knows(book.calendarMonth))
        await book.loadCalendar()
        XCTAssertNil(book.calendarProblem)
        XCTAssertEqual(book.calendarReading, 0)
        XCTAssertTrue(book.datebook.knows(book.calendarMonth))
        let path = book.journalPath(today)
        XCTAssertEqual(path, book.todayPath)
        XCTAssertEqual(book.datebook.note(on: today, journal: path)?.kind, "journal")
        let sections = book.datebook.sections(on: today, journal: path)
        XCTAssertEqual(sections.map(\.name), ["Notes", "Tasks"])
        XCTAssertEqual(sections.first?.items.map(\.labels), [["Created"], ["Created"]])
        XCTAssertEqual(sections.last?.items.map(\.title), ["Finish the route for Reading list"])
        XCTAssertEqual(book.datebook.items(on: tomorrow).map(\.title), ["A weekend in the Alps", "Pick up film"])
        XCTAssertEqual(book.datebook.items(on: tomorrow).first?.end, Day.add(today, 3))

        // Turning months and coming back.
        book.turnMonth(by: 1)
        XCTAssertEqual(book.calendarMonth, Datebook.step(Datebook.month(today), by: 1))
        XCTAssertEqual(book.calendarDay, book.calendarMonth + "-01")
        book.turnMonth(by: -1)
        XCTAssertEqual(book.calendarDay, today)
        book.pick(tomorrow)
        XCTAssertEqual(book.calendarMonth, Datebook.month(tomorrow))

        // A thing opened from a day goes back to that day, through a link followed from it too.
        let task = try XCTUnwrap(book.datebook.items(on: tomorrow).last)
        try await book.visit(task)
        XCTAssertFalse(book.atCalendar)
        XCTAssertEqual(book.shownPath, path)
        XCTAssertTrue(book.canGoBack)
        try await book.follow("Reading list")
        XCTAssertEqual(book.selected?.title, "Reading list")
        try await book.back()
        XCTAssertEqual(book.shownPath, path)
        XCTAssertFalse(book.atCalendar)
        try await book.back()
        XCTAssertTrue(book.atCalendar)
        XCTAssertEqual(book.calendarDay, tomorrow)
        XCTAssertEqual(book.calendarMonth, Datebook.month(tomorrow))
        XCTAssertFalse(book.canGoBack)
        XCTAssertTrue(book.reading)

        // Today's note is one press from today, and Back is the calendar again.
        book.showCalendar()
        try await book.today(fromCalendar: true)
        XCTAssertEqual(book.shownPath, path)
        XCTAssertNil(book.draft, "a note that is there is read, not edited")
        XCTAssertTrue(book.canGoBack)
        try await book.back()
        XCTAssertTrue(book.atCalendar)
        XCTAssertEqual(book.calendarDay, today)

        // Home, a note from the list and another vault each leave the calendar.
        book.showHome()
        XCTAssertFalse(book.atCalendar)
        book.showCalendar()
        try await book.open(path)
        XCTAssertFalse(book.atCalendar)
        XCTAssertFalse(book.canGoBack)
        try await book.today()
        XCTAssertFalse(book.canGoBack, "today's note opened any other way is not under the calendar")
        book.showCalendar()
        book.pick(tomorrow)
        book.show(Sample())
        XCTAssertFalse(book.atCalendar)
        XCTAssertEqual(book.calendarDay, today)
        XCTAssertTrue(book.datebook.items(on: today).isEmpty)
        XCTAssertFalse(book.datebook.knows(book.calendarMonth))
    }

    #if SWIFT_PACKAGE
    // Only the disposable loopback fixture in test-server.sh opts in: the
    // starter vault's dated rows, and today's note started from the calendar.
    @MainActor
    func testCalendarAgainstCortexServe() async throws {
        guard let port = ProcessInfo.processInfo.environment["CORTEX_TEST_PORT"], Int(port) != nil,
              let code = ProcessInfo.processInfo.environment["CORTEX_TEST_CODE"] else {
            throw XCTSkip("Set CORTEX_TEST_PORT using test-server.sh to exercise a disposable Cortex server.")
        }
        let book = Workspace()
        try await book.restore(Connection(address: "http://127.0.0.1:" + port, code: code))
        let today = Journal.day(), path = book.journalPath(today)
        let started = !book.entries.contains { $0.path == path }
        book.showCalendar()
        XCTAssertTrue(book.atCalendar)
        // Today's note is started from today when there is none, and opens to be written.
        // Saved, it is still under the day it was started from.
        try await book.today(fromCalendar: true)
        XCTAssertEqual(book.selected?.path, path)
        XCTAssertFalse(book.atCalendar)
        XCTAssertEqual(book.draft != nil, started)
        if let draft = book.draft {
            draft.content += "\nWalked."
            try await book.save(draft.note(copy: false), original: draft.original)
            book.panel = nil
        }
        XCTAssertTrue(book.canGoBack)
        try await book.back()
        XCTAssertTrue(book.atCalendar)
        XCTAssertEqual(book.calendarDay, today)
        XCTAssertFalse(book.canGoBack)

        try await book.refresh()
        XCTAssertTrue(book.atCalendar, "reading the notes again leaves the calendar up")
        await book.loadCalendar()
        XCTAssertNil(book.calendarProblem)
        XCTAssertTrue(book.datebook.knows(book.calendarMonth))
        let note = try XCTUnwrap(book.datebook.note(on: today, journal: path))
        XCTAssertEqual(note.kind, "journal")
        XCTAssertTrue(note.labels.contains("Journal"))
        // What the phone asks for a month is never more than the computer reads at once.
        let window = Datebook.window(around: "2026-08")
        let summer: DatedSpan = try await book.query("read_calendar", ["from": window.from, "to": window.to, "today": today])
        XCTAssertEqual(summer.from, window.from)
        XCTAssertEqual(summer.to, window.to)
        XCTAssertEqual(summer.days.map(\.date), summer.days.map(\.date).sorted())
        XCTAssertTrue(summer.days.allSatisfy { day in !day.items.isEmpty && day.items.allSatisfy { !$0.labels.isEmpty } })
        // The starter vault's books are rows, on the days they were logged, started and finished.
        let year: DatedSpan = try await book.query("read_calendar", ["from": Day.add(today, -399), "to": today, "today": today])
        let rows = year.days.flatMap(\.items).filter { $0.collection == "books" }
        XCTAssertFalse(rows.isEmpty)
        XCTAssertTrue(rows.allSatisfy { $0.kind == "row" && $0.group == "Books" })
        do {
            let _: DatedSpan = try await book.query("read_calendar", ["from": "2020-01-01", "to": today, "today": today])
            XCTFail("More than the computer reads at once was answered")
        } catch is Problem {}
        // The vault is left as it was found: the other tests here start from one with no note for today.
        if started {
            try await book.open(path)
            try await book.trash(try XCTUnwrap(book.selected))
            await book.loadCalendar()
            XCTAssertNil(book.datebook.note(on: today, journal: path))
        }
    }
    #endif
}
