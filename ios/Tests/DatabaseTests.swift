import XCTest
@testable import Cortex

// The desktop's own cases (src/lib/*.test.ts), so a view reads the same on
// the phone, and the phone's reading of a view's text and a row's properties.
final class DatabaseTests: XCTestCase {
    private func at(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 0, _ minute: Int = 0) -> Date {
        Day.calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }
    private let us = Locale(identifier: "en_US"), uk = Locale(identifier: "en_GB")

    private func decode<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    private func table(_ columns: [(String, String, String?)], rows: [[String: Value]] = []) -> ViewTable {
        ViewTable(name: "", columns: columns.map { key, ty, type in
            ViewColumn(key: key, ty: ty, schema: type.map { PropertyDef(name: key, type: $0) })
        }, allColumns: columns.map(\.0), rows: rows.enumerated().map { ViewRow(id: "r\($0.offset)", cells: $0.element) })
    }

    // MARK: numberFormat.test.ts

    func testNumbers() {
        XCTAssertEqual(Figures.plain(1549.094, locale: us), "1,549.09")
        XCTAssertEqual(Figures.plain(12, locale: us), "12")
        XCTAssertEqual(Figures.plain(0.25, locale: us), "0.25")
        XCTAssertEqual(Figures.plain(.infinity), "—")
        XCTAssertEqual(Figures.percent(51.634, locale: us), "51.6%")
        XCTAssertEqual(Figures.percent(96, locale: us), "96%")
        XCTAssertEqual(Figures.percent(.nan), "—")
        XCTAssertEqual(Figures.tone(-1), .negative)
        XCTAssertEqual(Figures.tone(0), .zero)
        XCTAssertNil(Figures.tone(3))
        XCTAssertNil(Figures.tone(nil))
        XCTAssertNil(Figures.tone(.nan))
        XCTAssertEqual(Figures.columnDecimals([.number(1), .number(2), .text("3")]), 0)
        XCTAssertEqual(Figures.columnDecimals([.floating(12.5), .number(3)]), 1)
        XCTAssertEqual(Figures.columnDecimals([.floating(12.5), .text("3.25"), .null, .text("")]), 2)
        XCTAssertEqual(Figures.columnDecimals([.floating(3.14159)]), 2)
        XCTAssertEqual(Figures.columnDecimals([.text("n/a"), .null]), 0)
        XCTAssertEqual(Figures.fixed(2024, 0), "2024")
        XCTAssertEqual(Figures.fixed(12.5, 2), "12.50")
        XCTAssertEqual(Figures.fixed(-1, 0), "-1")
    }

    func testNumberFormats() {
        func schema(_ format: String, unit: String? = nil, max: Double? = nil) -> PropertyDef {
            PropertyDef(name: "n", type: "number", format: format, unit: unit, max: max)
        }
        XCTAssertEqual(Figures.format(1549.5, schema("currency", unit: "€"), locale: us), "€1,549.50")
        XCTAssertEqual(Figures.format(12.34, schema("integer"), locale: us), "12")
        XCTAssertEqual(Figures.format(12.34, schema("decimal"), locale: us), "12.3")
        XCTAssertEqual(Figures.format(40, schema("progress"), locale: us), "40%")
        XCTAssertEqual(Figures.format(40, schema("ring", unit: "g", max: 120), locale: us), "40g")
        XCTAssertEqual(Figures.share(40, schema("ring", max: 120)), 1.0 / 3, accuracy: 1e-9)
        XCTAssertEqual(Figures.share(500, schema("ring", max: 120)), 1)
        XCTAssertEqual(Figures.written(38.5), "38.5")
        XCTAssertEqual(Figures.written(102), "102")
    }

    // MARK: cardFields.test.ts

    func testCardFields() {
        let task = [CardField(key: "title"), CardField(key: "area", type: "select"),
                    CardField(key: "days_left", type: "formula", computed: true),
                    CardField(key: "completed", type: "date", date: true), CardField(key: "due", type: "date", date: true),
                    CardField(key: "project", type: "text"), CardField(key: "priority", type: "select"),
                    CardField(key: "status", type: "status")]
        XCTAssertEqual(Cards.rank(task).map(\.key), ["status", "priority", "due", "area", "title", "project", "days_left", "completed"])
        XCTAssertEqual(Cards.rank([CardField(key: "b", type: "text"), CardField(key: "a", type: "text")]).map(\.key), ["b", "a"])
        XCTAssertEqual(Cards.lead(task)?.key, "status")
        XCTAssertNil(Cards.lead(task, group: "status"))
        XCTAssertNil(Cards.lead([CardField(key: "area", type: "select")]))
        XCTAssertEqual(Cards.lead([CardField(key: "status")])?.key, "status")
        XCTAssertNil(Cards.lead([CardField(key: "status", type: "date", date: true)]))
    }

    func testOverdue() {
        XCTAssertTrue(Cards.isOverdue("2026-12-13", today: "2026-12-14"))
        XCTAssertFalse(Cards.isOverdue("2026-12-14", today: "2026-12-14"))
        XCTAssertFalse(Cards.isOverdue("2026-12-13", today: "2026-12-14", status: "done"))
        XCTAssertTrue(Cards.isOverdue("2026-12-13", today: "2026-12-14", status: "Doing"))
        XCTAssertFalse(Cards.isOverdue("", today: "2026-12-14"))
        XCTAssertEqual(Cards.daysOverdue("2026-12-13", today: "2026-12-14"), 1)
        XCTAssertEqual(Cards.daysOverdue("2026-11-30", today: "2026-12-14"), 14)
        XCTAssertEqual(Cards.daysOverdue("2026-03-28", today: "2026-03-30"), 2)
        XCTAssertEqual(Cards.daysOverdue("2026-12-14", today: "2026-12-14"), 0)
        XCTAssertEqual(Cards.daysOverdue("2026-12-13", today: "2026-12-14", status: "done"), 0)
        XCTAssertEqual(Cards.late(1), "1 day late")
        XCTAssertEqual(Cards.late(3), "3 days late")
        for key in ["days_left", "days_until", "Days to go"] { XCTAssertTrue(Cards.isDaysLeft(CardField(key: key)), key) }
        for key in ["days", "due"] { XCTAssertFalse(Cards.isDaysLeft(CardField(key: key)), key) }
        for value in ["done", "Done", " complete ", "Finished", "closed"] { XCTAssertTrue(Cards.isDone(value), value) }
        for value in ["doing", "todo", "", "done soon"] { XCTAssertFalse(Cards.isDone(value), value) }
    }

    func testCardShowsTheViewsColumnsOrTheMostUsefulFew() {
        let books = table([("title", "text", nil), ("author", "text", "text"), ("status", "text", "status"),
                           ("pages", "number", "number"), ("finished", "date", "date"), ("days", "number", "formula"),
                           ("created", "date", nil)],
                          rows: [["title": .text("Dune"), "author": .text("Dune"), "status": .text("reading"), "pages": .null]])
        XCTAssertEqual(Cards.fields(books, spec: "type: board\n", without: ["title", "status"], most: 3).map(\.key), ["author", "pages", "days"])
        XCTAssertEqual(Cards.fields(books, spec: "type: board\ncolumns: [title, pages]\n", without: ["title"], most: 3).map(\.key),
                       ["author", "status", "pages", "finished", "days", "created"])
        let row = books.rows[0]
        XCTAssertFalse(Cards.shows(books.columns[3], row, title: "title"), "nothing to show")
        XCTAssertFalse(Cards.shows(books.columns[1], row, title: "title"), "the title already says it")
        XCTAssertTrue(Cards.shows(books.columns[2], row, title: "title"))
    }

    // MARK: statTiles.test.ts

    func testStatTiles() {
        XCTAssertTrue(Tiles.isChange("vs last month"))
        XCTAssertTrue(Tiles.isChange("Weight change"))
        XCTAssertTrue(Tiles.isChange("Δ weight"))
        XCTAssertFalse(Tiles.isChange("Saved"))
        XCTAssertFalse(Tiles.isChange("Versatility"))
        XCTAssertEqual(Tiles.sense(nil, label: "vs last month"), .up)
        XCTAssertEqual(Tiles.sense(["delta": "invert"], label: "vs last month"), .down)
        XCTAssertNil(Tiles.sense(["delta": "false"], label: "vs last month"))
        XCTAssertEqual(Tiles.sense(["delta": "true"], label: "Net"), .up)
        XCTAssertNil(Tiles.sense([:], label: "Net"))
        XCTAssertTrue(Tiles.delta(34.7, .up) == ("▲", .good))
        XCTAssertTrue(Tiles.delta(34.7, .down) == ("▲", .bad))
        XCTAssertTrue(Tiles.delta(-3, .down) == ("▼", .good))
        XCTAssertTrue(Tiles.delta(0, .up) == ("", .flat))
        XCTAssertTrue(Tiles.unitLeads("€"))
        XCTAssertTrue(Tiles.unitLeads("$"))
        XCTAssertFalse(Tiles.unitLeads("kg"))
        XCTAssertFalse(Tiles.unitLeads("kcal"))
    }

    func testStatUnitsAndLabels() {
        let entries: [Tiles.Entry] = [
            ["label": "Spent", "field": "amount", "source": "collections/expenses"],
            ["label": "Earned", "field": "amount", "source": "collections/income", "format": "currency"],
            ["label": "Net", "expr": "Earned - Spent", "format": "currency"],
            ["label": "Saved", "expr": "net / earned * 100", "format": "percent"],
            ["label": "Weight", "field": "kg", "unit": "kg"]]
        let formats = ["Spent": "currency", "Earned": "currency", "Net": "currency"]
        let units = Tiles.units(entries, source: "collections/expenses", schema: { _, field in field == "amount" ? "€" : nil },
                                format: { formats[$0] })
        XCTAssertEqual(units["Spent"], "€")
        XCTAssertEqual(units["Net"], "€")
        XCTAssertNil(units["Saved"])
        XCTAssertEqual(units["Weight"], "kg")

        let compared: [Tiles.Entry] = [
            ["label": "Spent", "agg": "sum", "field": "amount"],
            ["label": "Last month", "agg": "sum", "field": "amount", "hidden": "true"],
            ["label": "vs last month", "expr": "if(last_month > 0, (spent - last_month) / last_month * 100, 0)"]]
        XCTAssertEqual(Tiles.changeLabel(compared[2], label: "vs last month", entries: compared), "Spent vs last month")
        XCTAssertEqual(Tiles.changeLabel(compared[0], label: "Spent", entries: compared), "Spent")
        XCTAssertEqual(Tiles.changeLabel(["label": "vs goal", "expr": "goal - 3"], label: "vs goal", entries: compared), "vs goal")

        XCTAssertEqual(Tiles.columns(width: 350, count: 6), 2)
        XCTAssertEqual(Tiles.columns(width: 350, count: 3), 3)
        XCTAssertEqual(Tiles.columns(width: 350, count: 1), 1)
        XCTAssertEqual(Tiles.columns(width: 600, count: 6), 3, "two even rows, not four and two")
        XCTAssertEqual(Tiles.columns(width: 900, count: 6), 6)
        XCTAssertEqual(Tiles.columns(width: 0, count: 6), 1)

        XCTAssertEqual(Tiles.text(Stat(label: "a", value: -12.346, text: ""), unsigned: true, locale: us), "12.35")
        XCTAssertEqual(Tiles.text(Stat(label: "a", value: 51.63, text: "", format: "percent"), locale: us), "51.6%")
        XCTAssertEqual(Tiles.text(Stat(label: "a", value: nil, text: "2026-01-05"), now: at(2026, 12, 14), locale: us), "Jan 5")
        XCTAssertEqual(Tiles.text(Stat(label: "a", value: nil, text: "Dune")), "Dune")
    }

    // MARK: chartMath.test.ts

    func testTicks() {
        XCTAssertEqual(Plot.ticks(0, 6900), [0, 2000, 4000, 6000, 8000])
        XCTAssertEqual(Plot.ticks(0, 7512.1), [0, 2000, 4000, 6000, 8000])
        XCTAssertEqual(Plot.ticks(0, 38), [0, 10, 20, 30, 40])
        XCTAssertEqual(Plot.ticks(-50, 100), [-50, 0, 50, 100])
        XCTAssertEqual(Plot.ticks(0, 0), [0, 0.25, 0.5, 0.75, 1])
        XCTAssertEqual(Plot.ticks(0, 1500), [0, 500, 1000, 1500])

        let fit = Plot.ticks(86.7, 87.8, baseline: .fit)
        XCTAssertGreaterThanOrEqual(fit[0], 86)
        XCTAssertLessThanOrEqual(fit.last!, 89)
        XCTAssertEqual(Plot.ticks(86.7, 87.8)[0], 0)
        let one = Plot.ticks(72, 72, baseline: .fit)
        XCTAssertGreaterThanOrEqual(one.count, 2)
        XCTAssertTrue(one[0] <= 72 && one.last! >= 72)

        XCTAssertEqual(Plot.ticks(0, 1, whole: true), [0, 1])
        XCTAssertEqual(Plot.ticks(0, 2, whole: true), [0, 1, 2])
        XCTAssertEqual(Plot.ticks(0, 3, whole: true), [0, 1, 2, 3])
        XCTAssertEqual(Plot.ticks(0, 7, whole: true), [0, 2, 4, 6, 8])
        XCTAssertEqual(Plot.ticks(0, 9, whole: true), [0, 5, 10])
        XCTAssertEqual(Plot.ticks(0, 38, whole: true), [0, 10, 20, 30, 40])
        XCTAssertEqual(Plot.countTicks(0, 1), [0, 1])
        XCTAssertEqual(Plot.countTicks(0, 4), [0, 1, 2, 3, 4])
        XCTAssertEqual(Plot.countTicks(0, 5), Plot.ticks(0, 5, whole: true))
        XCTAssertEqual(Plot.countTicks(0, 0), [0, 1])
        XCTAssertEqual(Plot.countTicks(0, 7), Plot.ticks(0, 7, whole: true))
        XCTAssertEqual(Plot.countTicks(-2, 3), Plot.ticks(-2, 3, whole: true))
        XCTAssertTrue(Plot.ticks(0, 0, whole: true).allSatisfy { $0 == $0.rounded() })

        for (low, high, whole) in [(0.0, 1.0, true), (0, 7, true), (0, 0.4, false), (5, 5, false), (0, 1549, false)] {
            let ticks = Plot.ticks(low, high, whole: whole)
            XCTAssertTrue(ticks.count >= 2 && ticks.last! >= high, "\(low)..\(high) reaches the data")
            XCTAssertTrue(ticks[ticks.count - 2] < high || high == 0, "\(low)..\(high) stops at the first tick past it")
        }
    }

    func testChartText() {
        XCTAssertEqual(Plot.compact(950), "950")
        XCTAssertEqual(Plot.compact(1549.09), "1.5k")
        XCTAssertEqual(Plot.compact(6900), "6.9k")
        XCTAssertEqual(Plot.compact(12345), "12k")
        XCTAssertEqual(Plot.compact(3_400_000), "3.4M")
        XCTAssertEqual(Plot.compact(12.5), "12.5")
        XCTAssertEqual(Plot.compact(2000), "2k")
        XCTAssertEqual(Plot.compact(0.25), "0.25")
        XCTAssertEqual(Plot.compact(0.5), "0.5")
        XCTAssertEqual(Plot.compact(7.5), "7.5")

        XCTAssertEqual(Plot.label("2026-07", locale: us), "Jul 2026")
        XCTAssertEqual(Plot.label("2026-12-14", now: at(2026, 1, 1), locale: us), "Dec 14")
        XCTAssertEqual(Plot.label("2026-12-14", now: at(2026, 1, 1), locale: uk), "14 Dec")
        XCTAssertEqual(Plot.label("Groceries"), "Groceries")
        XCTAssertEqual(Plot.sorted(["2026-09", "2026-07", "2026-08", "2026-07"]), ["2026-07", "2026-08", "2026-09"])
        XCTAssertEqual(Plot.sorted(["10", "9", "100"]), ["9", "10", "100"])

        XCTAssertEqual(Plot.measure("amount"), "Amount")
        XCTAssertEqual(Plot.measure("title"), "Count")
        XCTAssertEqual(Plot.measure("days_left"), "Days left")
    }

    func testSeriesOrderAndSlivers() {
        func series(_ name: String, _ values: [Double]) -> ChartSeries {
            ChartSeries(name: name, points: values.enumerated().map { ChartPoint(x: "\($0.offset)", y: $0.element) })
        }
        let ordered = Plot.ordered([series("Dining", [10]), series("Housing", [1150, 1150]), series("Bank fees", [10])])
        XCTAssertEqual(ordered.map(\.name), ["Housing", "Bank fees", "Dining"])

        let points = [("Housing", 1150), ("Groceries", 159.3), ("Dining", 3.8), ("Subscriptions", 10.99), ("Transport", 45)]
            .map { ChartPoint(x: $0.0, y: $0.1) }
        XCTAssertEqual(Plot.foldSlivers(points).map(\.x), ["Housing", "Groceries", "Transport", "Other"])
        XCTAssertEqual(Plot.foldSlivers(points).last?.value ?? 0, 3.8 + 10.99, accuracy: 1e-9)
        let lone = [ChartPoint(x: "A", y: 100), ChartPoint(x: "B", y: 1)]
        XCTAssertEqual(Plot.foldSlivers(lone), lone)
    }

    func testBarsStayMarks() {
        XCTAssertEqual(Plot.barWidth(1070, count: 2), Plot.widestBar)
        XCTAssertLessThan(Plot.barWidth(1070, count: 40), 1070 / 40)
        XCTAssertLessThan(Plot.barWidth(400, count: 4, beside: 3), Plot.barWidth(400, count: 4))
    }

    func testTimeAxis() {
        let weeks = Plot.timeAxis(["2026-12-07", "2026-12-14"], today: "2026-12-16")
        XCTAssertEqual(weeks.count, 4)
        XCTAssertEqual(weeks.last, "2026-12-14")
        XCTAssertEqual(weeks.first, "2026-11-23")
        XCTAssertEqual(Plot.timeAxis(["2026-11", "2026-12"], today: "2026-12-14"), ["2026-09", "2026-10", "2026-11", "2026-12"])
        XCTAssertEqual(Plot.timeAxis(["2026-12-10"], today: "2026-12-14").count, 7)
        XCTAssertEqual(Plot.timeAxis(["2026-12-10"], today: "2026-12-14").last, "2026-12-14")
        XCTAssertEqual(Plot.timeAxis(["2026-Q4"], today: "2026-12-14"), ["2026-Q1", "2026-Q2", "2026-Q3", "2026-Q4"])
        XCTAssertEqual(Plot.timeAxis(["2026-09"], today: "2026-12-14").suffix(4), ["2026-09", "2026-10", "2026-11", "2026-12"])
        XCTAssertEqual(Plot.timeAxis(["2026-01", "2026-12"], today: "2026-12-14").count, 12)
        XCTAssertEqual(Plot.timeAxis(["2027-03"], today: "2026-12-14").last, "2027-03")
        XCTAssertEqual(Plot.timeAxis(["2019-01-01", "2019-01-03"], today: "2026-12-14").last, "2019-01-03")
        XCTAssertEqual(Plot.timeAxis(["Dining", "Housing"], today: "2026-12-14"), ["Dining", "Housing"])

        let months = ["2026-01", "2026-02", "2026-03", "2026-10", "2026-11", "2026-12"]
        let live: Set = ["2026-11", "2026-12"]
        XCTAssertEqual(Plot.barAxis(months, today: "2026-12-14") { live.contains($0) }, ["2026-09", "2026-10", "2026-11", "2026-12"])
        XCTAssertEqual(Plot.barAxis(months, today: "2026-12-14") { _ in true }.count, 12)
        XCTAssertEqual(Plot.barAxis(months, today: "2026-12-14") { _ in false }.first, "2026-01")
        XCTAssertEqual(Plot.barAxis(["Dining", "Housing"], today: "2026-12-14") { _ in false }, ["Dining", "Housing"])

        XCTAssertEqual(Plot.bucket(["2026-12-07", "2026-12-21"]), .week)
        XCTAssertEqual(Plot.bucket(["2026-12-07", "2026-12-08"]), .day)
        XCTAssertEqual(Plot.bucket(["2026-07", "2026-08"]), .month)
        XCTAssertNil(Plot.bucket(["Groceries"]))

        XCTAssertEqual(Plot.fillGaps(["2026-11-23", "2026-12-07"]), ["2026-11-23", "2026-11-30", "2026-12-07"])
        XCTAssertEqual(Plot.fillGaps(["2026-12-07", "2026-12-14"]), ["2026-12-07", "2026-12-14"])
        XCTAssertEqual(Plot.fillGaps(["2026-12-08", "2026-12-10"]), ["2026-12-08", "2026-12-09", "2026-12-10"])
        XCTAssertEqual(Plot.fillGaps(["2026-11", "2027-02"]), ["2026-11", "2026-12", "2027-01", "2027-02"])
        XCTAssertEqual(Plot.fillGaps(["2026-Q3", "2027-Q1"]), ["2026-Q3", "2026-Q4", "2027-Q1"])
        XCTAssertEqual(Plot.fillGaps(["2024", "2026"]), ["2024", "2025", "2026"])
        XCTAssertEqual(Plot.fillGaps(["Dining", "Housing"]), ["Dining", "Housing"])
        XCTAssertEqual(Plot.fillGaps(["1", "5"]), ["1", "5"])
        XCTAssertEqual(Plot.fillGaps(["2020-01-01", "2026-01-01"]), ["2020-01-01", "2026-01-01"])
    }

    func testChartFrame() throws {
        XCTAssertEqual(Figures.plain(ChartPoint(x: "reading", y: -0.0).value, locale: us), "0", "a sum of nothing is not minus nothing")
        // A line of weigh-ins fits its data; the same numbers as bars stand on zero and run on to today.
        let line: ChartResult = try decode("""
        {"chartType":"line","height":"small","labels":"","legend":true,"stack":false,"xLabel":"date","yLabel":"waist","series":[],
         "points":[{"x":"2026-12-06","y":84.5},{"x":"2026-10-04","y":86},{"x":"2026-12-27","y":null}]}
        """)
        let fitted = Plot.frame(line, today: "2026-12-27")
        XCTAssertEqual(fitted.xs, ["2026-10-04", "2026-12-06", "2026-12-27"])
        XCTAssertEqual(fitted.lines.map(\.values), [[86, 84.5, 0]])
        XCTAssertFalse(fitted.multi)

        var bars = line
        bars.chartType = "bar"
        bars.points = [ChartPoint(x: "2026-11", y: 2), ChartPoint(x: "2026-12", y: 3)]
        let stood = Plot.frame(bars, today: "2026-12-27")
        XCTAssertEqual(stood.xs, ["2026-09", "2026-10", "2026-11", "2026-12"])
        XCTAssertEqual(stood.ticks, [0, 1, 2, 3])

        var stacked = bars
        stacked.stack = true
        stacked.series = [ChartSeries(name: "paper", points: [ChartPoint(x: "2026-12", y: 3)]),
                          ChartSeries(name: "audio", points: [ChartPoint(x: "2026-11", y: 4), ChartPoint(x: "2026-12", y: 4)])]
        let piled = Plot.frame(stacked, today: "2026-12-27")
        XCTAssertEqual(piled.lines.map(\.name), ["audio", "paper"], "the biggest first")
        XCTAssertTrue(piled.stacked)
        XCTAssertEqual(piled.ticks.last, 8, "the axis reaches the pile, not its tallest part")
        XCTAssertEqual(Plot.frame(stacked, showing: ["paper"], today: "2026-12-27").lines.map(\.name), ["paper"])
        XCTAssertFalse(piled.allZero)
    }

    // MARK: colors.test.ts

    func testOptionColours() {
        let options = [SelectOption(name: "work", color: "green"), SelectOption(name: "learning", color: "red"), SelectOption(name: "home")]
        XCTAssertEqual(Plot.optionColors(["work", "learning"], options), ["work": "green", "learning": "red"])
        XCTAssertEqual(Plot.optionColors(["work", "home"], options)?["home"], Figures.autoColor("home"))
        XCTAssertNil(Plot.optionColors(["work", "Other"], options))
        XCTAssertNil(Plot.optionColors(["a", "b"], [SelectOption(name: "a", color: "blue"), SelectOption(name: "b", color: "blue")]))
        XCTAssertNil(Plot.optionColors(["a"], []))
        XCTAssertNotEqual(Figures.autoColor("anything"), "gray")
        XCTAssertEqual(Figures.autoColor("home"), Figures.autoColor("home"))
    }

    // MARK: timelineAxis.test.ts

    func testTimelineAxis() {
        let spans = Schedule.months(from: "2026-11-23", days: 56)
        XCTAssertEqual(spans, [Schedule.Month(start: 0, days: 8, month: 11, year: 2026),
                               Schedule.Month(start: 8, days: 31, month: 12, year: 2026),
                               Schedule.Month(start: 39, days: 17, month: 1, year: 2027)])
        XCTAssertEqual(Schedule.monthLabel(12, 2026, width: 31 * 18), "December 2026")
        XCTAssertEqual(Schedule.monthLabel(12, 2026, width: 31 * 3), "Dec 2026")
        XCTAssertEqual(Schedule.monthLabel(11, 2026, width: 8 * 4), "Nov")
        XCTAssertEqual(Schedule.monthLabel(11, 2026, width: 4), "")
        XCTAssertTrue(Schedule.labelInside(200, "Move flat"))
        XCTAssertFalse(Schedule.labelInside(40, "Move flat"))
        XCTAssertFalse(Schedule.labelInside(18, "M"))
        XCTAssertEqual(Schedule.labelWidth([]), 120)
        XCTAssertEqual(Schedule.labelWidth(["Move flat"]), 120)
        XCTAssertEqual(Schedule.labelWidth(["A rather long project title for the timeline"]), 200)
        let mid = Schedule.labelWidth(["Website relaunch"])
        XCTAssertTrue(mid > 120 && mid < 200)
        XCTAssertEqual(Schedule.opening(today: 600, first: 200, view: 900), 176)
        XCTAssertEqual(Schedule.opening(today: 2000, first: 100, view: 800), 1400)
        XCTAssertEqual(Schedule.opening(today: 1200, first: 1500, view: 900), 900)
        XCTAssertEqual(Schedule.opening(today: 100, first: 0, view: 900), 0)
        XCTAssertEqual(Schedule.span("2026-11-09", "2026-11-16"), "9 – 16 Nov")
        XCTAssertEqual(Schedule.span("2026-11-23", "2027-01-14"), "23 Nov – 14 Jan")
        XCTAssertEqual(Schedule.span("2026-12-14", "2026-12-14"), "14 Dec")
        XCTAssertEqual(Schedule.span("2026-11-09", "2027-11-16"), "9 Nov – 16 Nov")
    }

    func testTimelineBars() {
        let books = table([("title", "text", nil), ("status", "text", "status"), ("started", "date", "date"), ("finished", "date", "date")], rows: [
            ["title": .text("Later"), "started": .text("2026-12-01"), "finished": .text("2026-12-20")],
            ["title": .text("Unread"), "started": .null],
            ["title": .text("Earlier"), "started": .text("2026-11-03"), "finished": .null],
            ["title": .text("Backwards"), "started": .text("2026-11-10"), "finished": .text("2026-11-01")]])
        let fields = Schedule.fields(books, spec: "type: timeline\nstart: started\nend: finished\n")
        XCTAssertEqual(fields.start, "started")
        XCTAssertEqual(fields.end, "finished")
        let found = Schedule.fields(books, spec: "type: timeline\n")
        XCTAssertEqual(found.start, "started", "the first date the rows carry")
        XCTAssertEqual(found.end, "finished")

        let (bars, rest) = Schedule.bars(books, start: "started", end: "finished")
        XCTAssertEqual(bars.map(\.title), ["Earlier", "Backwards", "Later"])
        XCTAssertEqual(bars.map(\.days), [1, 1, 20], "no end, or an end before the start, is the one day")
        XCTAssertEqual(rest.map { books.title(of: $0) }, ["Unread"])

        let axis = Schedule.axis(bars, today: "2026-12-27")
        XCTAssertEqual(axis.start, "2026-10-26", "the Monday a week before the first bar")
        XCTAssertEqual(axis.offset("2026-11-03"), 8)
        XCTAssertGreaterThanOrEqual(axis.weeks, 8)
        XCTAssertGreaterThan(axis.days, axis.offset("2026-12-27") + 6, "a week of room past today")

        let ranged = table([("title", "text", nil), ("when", "date_range", "date_range")], rows: [
            ["title": .text("Trip"), "when": .map(["start": .text("2026-09-01"), "end": .text("2026-09-05")])]])
        let range = Schedule.fields(ranged, spec: "type: timeline\n")
        XCTAssertEqual(range.start, "when")
        XCTAssertEqual(range.end, "when")
        XCTAssertEqual(Schedule.bars(ranged, start: "when", end: "when").scheduled.first?.days, 5)
    }

    // MARK: Calendar

    func testCalendarEvents() {
        let muscle = table([("title", "text", nil), ("date", "date", nil), ("kind", "text", "select")], rows: [
            ["title": .text("One"), "date": .text("2026-12-06")],
            ["title": .text("Span"), "date": .text("2026-12-10/2026-12-16")],
            ["title": .text("Ranged"), "date": .map(["start": .text("2026-12-30"), "end": .text("2027-01-02")])],
            ["title": .text("None"), "date": .null]])
        XCTAssertEqual(Almanac.dateField(muscle, spec: "type: calendar\ndate: date\n"), "date")
        XCTAssertEqual(Almanac.dateField(muscle, spec: "type: calendar\n"), "date")
        XCTAssertEqual(Almanac.dateField(table([("title", "text", nil), ("due", "text", nil)]), spec: ""), "due")
        XCTAssertEqual(Almanac.dateField(table([("title", "text", nil)]), spec: ""), "created")
        let events = Almanac.events(muscle, spec: "type: calendar\ndate: date\n")
        XCTAssertEqual(events.map(\.title), ["One", "Span", "Ranged"])
        XCTAssertEqual(events[1].end, "2026-12-16")
        XCTAssertEqual(events[2].end, "2027-01-02")
        XCTAssertEqual(Almanac.opening(events, today: "2026-03-01"), "2026-12")
        XCTAssertEqual(Almanac.opening([], today: "2026-03-01"), "2026-03")

        let paired = table([("title", "text", nil), ("start", "date", nil), ("end", "date", nil), ("due", "date", nil)])
        XCTAssertEqual(Almanac.endField(paired, spec: "", date: "start"), "end")
        XCTAssertNil(Almanac.endField(paired, spec: "", date: "due"), "two unrelated dates are not paired")
        XCTAssertEqual(Almanac.endField(paired, spec: "end: due\n", date: "start"), "due")
    }

    func testCalendarWeeks() {
        XCTAssertEqual(Almanac.weeks(of: "2026-12"), ["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"])
        XCTAssertEqual(Almanac.weeks(of: "2027-02").count, 4, "a February of four whole weeks")
        XCTAssertEqual(Almanac.weeks(of: "2026-08").count, 6)

        func event(_ id: String, _ start: String, _ end: String) -> Almanac.Event {
            Almanac.Event(id: id, title: id, start: start, end: end)
        }
        let placed = Almanac.place([event("late", "2026-12-12", "2026-12-12"), event("long", "2026-12-04", "2026-12-16"),
                                    event("mid", "2026-12-08", "2026-12-09"), event("after", "2026-12-10", "2026-12-10"),
                                    event("other", "2026-12-20", "2026-12-20")], week: "2026-12-07")
        XCTAssertEqual(placed.map(\.id), ["long", "mid", "after", "late"])
        let long = placed[0]
        XCTAssertEqual([long.column, long.span, long.lane], [0, 7, 0])
        XCTAssertTrue(long.before && long.after)
        XCTAssertEqual(placed.map(\.lane), [0, 1, 1, 1], "each in the first lane where it fits")
        XCTAssertEqual(placed[1].column, 1)
        XCTAssertEqual(placed[1].span, 2)
    }

    // MARK: trackerLayout.test.ts

    func testHabitGrid() {
        let column = Habits.grid(500, days: 31, month: true, touch: false, nameCharacters: 11)
        XCTAssertEqual(column.nameWidth, Habits.nameWidth(11))
        XCTAssertFalse(column.streak)
        XCTAssertTrue(column.scrolls)
        XCTAssertEqual(column.dayWidth, 18)
        XCTAssertEqual(column.mark, 12)
        XCTAssertEqual(column.minWidth, column.nameWidth + column.edge + 31 * 18 + column.edgeEnd)
        XCTAssertFalse(column.allNumbers)

        for (width, touch) in [(500.0, false), (517, false), (340, true), (390, true)] {
            let grid = Habits.grid(width, days: 31, month: true, touch: touch, nameCharacters: 11)
            XCTAssertTrue(grid.scrolls)
            XCTAssertEqual(grid.nameWidth + grid.edge + Double(grid.perView) * grid.dayWidth + grid.edgeEnd, width)
            XCTAssertGreaterThanOrEqual(grid.dayWidth, grid.least)
            XCTAssertTrue(grid.edge >= 12 && grid.edgeEnd >= grid.edge && grid.edgeEnd < grid.edge + Double(grid.perView))
        }

        let room = Habits.grid(700, days: 31, month: true, touch: false, nameCharacters: 11)
        XCTAssertFalse(room.scrolls)
        XCTAssertFalse(room.streak)
        XCTAssertEqual(room.edge, 0)

        let page = Habits.grid(1100, days: 31, month: true, touch: false)
        XCTAssertTrue(page.streak && page.allNumbers && !page.scrolls)
        XCTAssertGreaterThanOrEqual(page.dayWidth, 18)
        XCTAssertEqual(page.mark, 16)
        XCTAssertLessThanOrEqual(page.nameWidth + 31 * page.dayWidth + 56, 1100)

        let phone = Habits.grid(340, days: 31, month: true)
        XCTAssertTrue(phone.scrolls)
        XCTAssertGreaterThanOrEqual(phone.dayWidth, 30)
        XCTAssertEqual(phone.minWidth, phone.nameWidth + phone.edge + 31 * phone.dayWidth + phone.edgeEnd)
        XCTAssertLessThanOrEqual(phone.nameWidth, 340 * 0.4)
        XCTAssertTrue(phone.allNumbers)

        let week = Habits.grid(340, days: 7, month: false)
        XCTAssertFalse(week.scrolls)
        XCTAssertGreaterThanOrEqual(week.dayWidth, 30)
        XCTAssertFalse(week.longDays)
        XCTAssertFalse(week.week)
        XCTAssertTrue(week.mark >= 20 && week.mark <= week.dayWidth)
        XCTAssertGreaterThanOrEqual(week.nameWidth, Habits.nameWidth(12))

        let wide = Habits.grid(800, days: 7, month: false, touch: false)
        XCTAssertTrue(wide.longDays && wide.streak && wide.week)
        XCTAssertEqual(wide.mark, 28)
        XCTAssertEqual(wide.nameWidth, 220)
    }

    func testHabitMarks() {
        XCTAssertTrue(Habits.majorDay(1, isToday: false, today: 14))
        XCTAssertFalse(Habits.majorDay(15, isToday: false, today: 14))
        XCTAssertTrue(Habits.majorDay(14, isToday: true, today: 14))
        XCTAssertTrue(Habits.majorDay(10, isToday: false, today: 14))
        XCTAssertFalse(Habits.majorDay(7, isToday: false, today: -9))
        XCTAssertEqual([Habits.heat(0, 0), Habits.heat(0, 3), Habits.heat(1, 3), Habits.heat(3, 3), Habits.heat(5, 3)], [0, 0, 2, 4, 4])
        XCTAssertEqual(Habits.palette["green"], 2)
        XCTAssertEqual(Habits.palette["gray"], 9)
        XCTAssertNil(Habits.palette["chartreuse"])
        XCTAssertEqual(Habits.nameWidth(3), Habits.nameWidth(12))
        XCTAssertGreaterThan(Habits.nameWidth(20), Habits.nameWidth(12))
        XCTAssertEqual(Habits.nameWidth(200), 220)
        XCTAssertNil(Habits.level(0, 0))
        XCTAssertEqual(Habits.level(0, 3), 0)
        XCTAssertEqual(Habits.level(3, 3), 4)
        XCTAssertEqual(Habits.level(1, 0), 4)
    }

    func testHabitYear() {
        func days(from start: String, _ count: Int) -> [String] { (0..<count).map { Day.add(start, $0) } }
        func pairs(_ columns: [(column: Int, month: Int)]) -> [[Int]] { columns.map { [$0.column, $0.month] } }
        XCTAssertEqual(pairs(Habits.monthColumns(days(from: "2025-12-29", 42))), [[0, 1], [4, 2]])
        XCTAssertEqual(Array(pairs(Habits.monthColumns(days(from: "2026-09-07", 63))).prefix(2)), [[0, 9], [3, 10]])
        XCTAssertEqual(pairs(Habits.monthColumns(days(from: "2025-12-22", 21))).first, [1, 1])
    }

    func testHabitPeriods() {
        let days = [TrackerDay(date: "2026-12-26", done: 2, expected: 3, perfect: false), TrackerDay(date: "2026-12-27", done: 3, expected: 3, perfect: true),
                    TrackerDay(date: "2026-12-28", done: 0, expected: 4, perfect: false)]
        XCTAssertTrue(Habits.progress(days, today: "2026-12-27") == (5, 6), "days still to come are not yet owed")
        XCTAssertEqual(Habits.step("2026-09-08", range: "today", by: -1), "2026-09-07")
        XCTAssertEqual(Habits.step("2026-09-08", range: "week", by: 1), "2026-09-15")
        XCTAssertEqual(Habits.step("2026-12-31", range: "month", by: 1), "2027-01-01")
        XCTAssertEqual(Habits.step("2026-01-15", range: "month", by: -1), "2025-12-01")
        XCTAssertEqual(Habits.step("2026-09-08", range: "year", by: -1), "2025-09-09")
        XCTAssertEqual(Habits.title(range: "today", start: "2026-09-08", end: "2026-09-08"), "Tue 8 Sep 2026")
        XCTAssertEqual(Habits.title(range: "week", start: "2026-09-07", end: "2026-09-13"), "7 – 13 Sep 2026")
        XCTAssertEqual(Habits.title(range: "week", start: "2026-09-28", end: "2026-10-04"), "28 Sep – 4 Oct 2026")
        XCTAssertEqual(Habits.title(range: "month", start: "2026-09-01", end: "2026-09-30"), "September 2026")
        XCTAssertEqual(Habits.toggled("done", day: "2026-09-08", today: "2026-09-08"), "pending")
        XCTAssertEqual(Habits.toggled("done", day: "2026-09-07", today: "2026-09-08"), "missed")
        XCTAssertEqual(Habits.toggled("missed", day: "2026-09-07", today: "2026-09-08"), "done")
    }

    // MARK: buttons.test.ts

    func testButtons() {
        let fence = """
        label: New expense
        action: add-row
        collection: budget
        values: {kind: expense, date: "{{today}}", note: "a, b"}
        template: quick
        open: true

        """
        let spec = ButtonSpec.parse(fence)
        XCTAssertEqual(spec.label, "New expense")
        XCTAssertEqual(spec.action, "add-row")
        XCTAssertEqual(spec.collection, "budget")
        XCTAssertEqual(spec.values, ["kind": "expense", "date": "{{today}}", "note": "a, b"])
        XCTAssertEqual(spec.template, "quick")
        XCTAssertTrue(spec.open)
        XCTAssertEqual(spec.unknown, [])
        XCTAssertEqual(spec.fields(now: at(2026, 9, 10)), ["kind": "expense", "date": "2026-09-10", "note": "a, b"])

        let block = ButtonSpec.parse("label: Log\naction: log\ncollection: collections/habits/\nitem: Read\nvalues:\n  mood: good\n  energy: 7\ncolour: red\n")
        XCTAssertEqual(block.collection, "habits")
        XCTAssertEqual(block.values, ["mood": "good", "energy": "7"])
        XCTAssertEqual(block.unknown, ["colour"])

        let now = at(2026, 9, 10, 9, 5)
        XCTAssertEqual(ButtonSpec.expand("{{today}}", now: now), "2026-09-10")
        XCTAssertEqual(ButtonSpec.expand("{{today-9}}", now: now), "2026-09-01")
        XCTAssertEqual(ButtonSpec.expand("{{date+1}} at {{time}}", now: now), "2026-09-11 at 09:05")
        XCTAssertEqual(ButtonSpec.expand("{{title}}", now: now), "{{title}}")
        XCTAssertEqual(ButtonSpec.expand("{{this}}", now: now, here: "Leg day"), "Leg day")
    }

    func testButtonsSayWhyTheyCannotBePressed() {
        func button(_ text: String) -> ButtonSpec { ButtonSpec.parse(text) }
        XCTAssertNil(button("action: add-row\ncollection: tasks").problem(on: "n.md"))
        XCTAssertNotNil(button("action: add-row").problem(on: "n.md"))
        XCTAssertNil(button("action: set\nvalues: {paid: true}").problem(on: "collections/bills/rent.md"))
        XCTAssertNotNil(button("action: set\nvalues: {paid: true}").problem(on: "notes/a.md"))
        XCTAssertNil(button("action: url\nurl: https://example.com").problem(on: "n.md"))
        XCTAssertNotNil(button("action: url\nurl: file:///etc/passwd").problem(on: "n.md"))
        XCTAssertNotNil(button("action: launch").problem(on: "n.md"))
        XCTAssertFalse(button("action: launch").known)
        XCTAssertNotNil(button("action: log\ncollection: habits").problem(on: "n.md"))

        XCTAssertTrue(Row.of("collections/budget/rent.md")! == ("collections/budget", "rent"))
        XCTAssertNil(Row.of("collections/budget/_index.md"))
        XCTAssertNil(Row.of("notes/a.md"))
        XCTAssertEqual(Row.page("collections/budget/_index.md"), "budget")
        XCTAssertEqual(Row.path("collections/budget", "rent"), "collections/budget/rent.md")
        XCTAssertNil(Row.path("data/prices.csv", "3"))
        XCTAssertTrue(Row.newID(at(2026, 9, 10)).hasPrefix("row-"))
    }

    // MARK: seedValues.test.ts

    func testSeeds() {
        let thursday = at(2026, 9, 17)
        XCTAssertEqual(Day.seed("@this", here: "Leg day", now: thursday), "Leg day")
        XCTAssertEqual(Day.seed("@today", here: "", now: thursday), "2026-09-17")
        XCTAssertEqual(Day.seed("@today-1", here: "", now: thursday), "2026-09-16")
        XCTAssertEqual(Day.seed("working", here: "", now: thursday), "working")
        XCTAssertEqual(Day.seed("@nonsense", here: "", now: thursday), "@nonsense")
        XCTAssertEqual(Day.word("@monday", now: thursday), "2026-09-14")
        XCTAssertEqual(Day.word("@monday-1", now: thursday), "2026-09-07")
        XCTAssertEqual(Day.word("@sunday", now: thursday), "2026-09-20")
        XCTAssertEqual(Day.word("@tomorrow", now: thursday), "2026-09-18")
        XCTAssertEqual(Day.word("@yesterday", now: thursday), "2026-09-16")
        XCTAssertEqual(Day.word("@month", now: thursday), "2026-09")
        XCTAssertEqual(Day.word("@month-1", now: thursday), "2026-08")
        XCTAssertEqual(Day.word("@year", now: thursday), "2026")
        XCTAssertNil(Day.word("Groceries", now: thursday))

        XCTAssertEqual(Spec.seed("filter: status == 'reading' and date == @today\n", now: thursday), ["status": "reading", "date": "2026-09-17"])
        XCTAssertEqual(Spec.seed("filter: project == @this\n", here: "Learn to cook"), ["project": "Learn to cook"])
        XCTAssertEqual(Spec.seed("filter: status == 'a' or status == 'b'\n"), [:], "either would be a guess")
        XCTAssertEqual(Spec.seed("filter: pages > 100\n"), [:])
    }

    // MARK: displayName.test.ts

    func testNames() {
        XCTAssertEqual(Names.display("days_left"), "Days left")
        XCTAssertEqual(Names.display("next_milestone"), "Next milestone")
        XCTAssertEqual(Names.display("monthly-budget"), "Monthly budget")
        XCTAssertEqual(Names.display("open__tasks"), "Open tasks")
        XCTAssertEqual(Names.display("title"), "Title")
        XCTAssertEqual(Names.display("ISBN"), "ISBN")
        XCTAssertEqual(Names.display("Due date"), "Due date")
        XCTAssertEqual(Names.display("dueDate"), "DueDate")
        XCTAssertEqual(Names.display(""), "")
        XCTAssertEqual(Names.display("_"), "_")
        XCTAssertEqual(Names.inline("due_date"), "due date")
        XCTAssertEqual(Names.inline("ISBN"), "ISBN")

        let nouns = ["tasks": "task", "milestones": "milestone", "goal-milestones": "goal milestone", "categories": "category",
                     "people": "person", "expenses": "expense", "boxes": "box", "habit-log": "habit log entry",
                     "journal": "journal entry", "status": "status"]
        for (collection, noun) in nouns { XCTAssertEqual(Names.row(collection), noun) }
        XCTAssertEqual(Names.new("tasks"), "New task")
        XCTAssertEqual(Names.new("tasks", group: "Doing"), "New task in Doing")
        XCTAssertEqual(Names.new(nil), "New row")
        XCTAssertEqual(Names.new("muscle"), "New muscle")
        XCTAssertEqual(Names.rows("tasks"), "tasks")
        XCTAssertEqual(Names.rows("goal-milestones"), "goal milestones")
        XCTAssertEqual(Names.rows("food-log"), "food log entries")
        XCTAssertEqual(Names.empty("milestones", filtered: false), "No milestones yet")
        XCTAssertEqual(Names.empty("tasks", filtered: true), "No tasks match these filters")
        XCTAssertEqual(Names.empty(nil, filtered: false), "No rows yet")

        XCTAssertFalse(Names.narrows(nil))
        XCTAssertFalse(Names.narrows("project == @this"))
        XCTAssertFalse(Names.narrows("project == 'Learn to cook'", host: "Learn to cook"))
        XCTAssertTrue(Names.narrows("project == 'Learn to cook' and done != true", host: "Learn to cook"))
        XCTAssertTrue(Names.narrows("done != true and date >= @today-7"))
        XCTAssertTrue(Names.narrows("project == 'Other'", host: "Learn to cook"))
    }

    // MARK: displayDate.test.ts

    func testDates() {
        let now = at(2026, 12, 14)
        XCTAssertEqual(Day.short(now, now: now, locale: us), "Dec 14")
        XCTAssertEqual(Day.short(now, now: now, locale: uk), "14 Dec")
        XCTAssertEqual(Day.long(now, now: now, locale: us), "Monday, December 14")
        XCTAssertEqual(Day.long(now, now: now, locale: uk), "Monday 14 December")
        XCTAssertEqual(Day.short(at(2027, 3, 1), now: now, locale: us), "Mar 1, 2027")
        XCTAssertEqual(Day.short(at(2025, 12, 31), now: now, locale: uk), "31 Dec 2025")
        XCTAssertEqual(Day.month(at(2026, 7, 1), locale: uk), "Jul 2026")
        XCTAssertEqual(Day.dayMonth(at(2027, 1, 1), locale: us), "Jan 1")

        XCTAssertEqual(Day.friendly("2026-01-05", now: now, locale: us), "Jan 5")
        XCTAssertTrue(Day.friendly("2026-09-16T08:30:00", now: now, locale: us).hasPrefix("Sep 16, 8:30"))
        XCTAssertEqual(Day.friendly("next week", now: now, locale: uk), "next week")
        XCTAssertEqual(Day.friendly("2026-13-01", now: now, locale: uk), "2026-13-01")
        XCTAssertEqual(Day.friendly("2026-02-31", now: now, locale: uk), "2026-02-31")
        XCTAssertNotNil(Day.date("2026-02-28"))

        XCTAssertEqual(Day.friendly(.map(["start": .text("2026-09-14"), "end": .text("2026-09-21")]), now: now, locale: us), "Sep 14 → Sep 21")
        XCTAssertEqual(Day.friendly(.map(["start": .text("2026-09-14")]), now: now, locale: us), "Sep 14")
        XCTAssertEqual(Day.friendly(.text("2026-09-14"), now: now, locale: us), "Sep 14")
        XCTAssertNil(Day.friendly(.text("Groceries")))
        XCTAssertNil(Day.friendly(.number(12)))

        XCTAssertEqual(Day.weekday("2026-12-14"), 0)
        XCTAssertEqual(Day.weekday("2026-12-20"), 6)
        XCTAssertEqual(Day.monday("2026-12-17"), "2026-12-14")
        XCTAssertEqual(Day.add("2026-12-31", 1), "2027-01-01")
        XCTAssertEqual(Day.add("2024-02-28", 2), "2024-03-01")
        XCTAssertEqual(Day.between("2026-03-28", "2026-03-30"), 2)
        XCTAssertEqual(Day.from(Day.number("1969-12-31")!), "1969-12-31")
    }

    // MARK: columns.test.ts and the other blocks a page is made of

    func testColumns() {
        let lines = ["before", "::: columns 1 2 1", "## Left", "l1", ":::", "mid", ":::", "::: end", "after"]
        let blocks = Markdown.blocks(lines)
        XCTAssertEqual(blocks, [.line(0), .columns(1, [1, 2, 1], [[.line(2), .line(3)], [.line(5)], []]), .line(8)])
        XCTAssertEqual(blocks.map(\.sourceLine), [0, 1, 8])

        let open = Markdown.blocks(["::: columns", "a", ":::", "b"])
        XCTAssertEqual(open, [.columns(0, [1, 1], [[.line(1)], [.line(3)]])])
        XCTAssertEqual(Markdown.ratios("2 1", count: 2), [2, 1])
        XCTAssertEqual(Markdown.ratios("2", count: 3), [2, 1, 1])
        XCTAssertEqual(Markdown.ratios("", count: 2), [1, 1])

        // A fence inside a column is its block, and a column's blank edges are not content.
        let dashboard = ["::: columns 1 2", "", "```cortex-button", "label: New measurement", "action: add-row", "collection: muscle",
                         "open: true", "```", "", ":::", "", "```cortex-views", "collection: muscle", "```", "", "::: end"]
        guard case .columns(0, [1, 2], let columns) = Markdown.blocks(dashboard)[0] else { return XCTFail("no columns") }
        XCTAssertEqual(columns[1], [.views(11, "muscle")])
        guard case .buttons(2, let buttons) = columns[0].first, columns[0].count == 1 else { return XCTFail("no button") }
        XCTAssertEqual(buttons.map(\.label), ["New measurement"])
        XCTAssertTrue(buttons[0].open)
        XCTAssertEqual(Markdown.blocks([":::", "plain"]), [.line(0), .line(1)], "a stray rule is a line")
    }

    func testViewBlocks() {
        let lines = ["```cortex-view", "source: collections/books", "type: board", "group: status", "```", "",
                     "```cortex-chart", "source: collections/muscle", "x: date", "y: waist", "```",
                     "```cortex-view", "source: collections/books", "```",
                     "```cortex-button", "label: A", "action: url", "url: https://a", "```", "",
                     "```cortex-button", "label: B", "action: open", "target: Welcome", "```", "text",
                     "```cortex-button", "label: C", "```"]
        let blocks = Markdown.blocks(lines)
        XCTAssertEqual(blocks[0], .view(0, "board", "source: collections/books\ntype: board\ngroup: status"))
        XCTAssertEqual(blocks[2], .view(6, "chart", "source: collections/muscle\nx: date\ny: waist"))
        XCTAssertEqual(blocks[3], .view(11, "table", "source: collections/books"))
        guard case .buttons(14, let pair) = blocks[4] else { return XCTFail("no buttons") }
        XCTAssertEqual(pair.map(\.label), ["A", "B"], "buttons one after another share a row")
        XCTAssertEqual(blocks[5], .line(25))
        guard case .buttons(26, let alone) = blocks[6] else { return XCTFail("no button") }
        XCTAssertEqual(alone.map(\.label), ["C"])
        XCTAssertEqual(blocks.count, 7)
        XCTAssertEqual(blocks.map(\.isTall), [true, false, true, true, false, false, false], "a page that holds views is laid out whole")
    }

    func testMarkdownTables() {
        let lines = ["| Measure | Where | cm |", "|:--|:-:|--:|", "| Arm | Widest \\| flexed | 38.5 |", "| Chest |", "after"]
        let blocks = Markdown.blocks(lines)
        XCTAssertEqual(blocks.count, 2)
        guard case .table(0, let table) = blocks[0] else { return XCTFail("no table") }
        XCTAssertEqual(table.header, ["Measure", "Where", "cm"])
        XCTAssertEqual(table.sides, [.leading, .center, .trailing])
        XCTAssertEqual(table.rows, [["Arm", "Widest | flexed", "38.5"], ["Chest", "", ""]])
        XCTAssertEqual(blocks[1], .line(4))
        XCTAssertEqual(Markdown.blocks(["| not | a table |", "plain"]), [.line(0), .line(1)])
        XCTAssertEqual(Markdown.blocks(["| a | b |", "|---|"]), [.line(0), .line(1)], "a rule of another width is not this table's")
    }

    // MARK: Views as they are written

    func testSpecText() {
        let spec = "source: collections/books\ntype: timeline\nstart: started\nfilter: \"author == @this\"\n"
        XCTAssertEqual(Spec.type(spec), "timeline")
        XCTAssertEqual(Spec.type("source: collections/books\n"), "table")
        XCTAssertEqual(Spec.source(spec), "collections/books")
        XCTAssertEqual(Spec.collection("collections/books"), "books")
        XCTAssertNil(Spec.collection("data/prices.csv"))
        XCTAssertEqual(Spec.peek(spec, "start"), "started")
        XCTAssertNil(Spec.peek(spec, "end"))
        XCTAssertEqual(Spec.plain(spec, "filter"), "author == @this")
        XCTAssertEqual(Spec.here(spec, path: "notes/le guin.md"), spec.dropLast() + "\nthis: \"notes/le guin.md\"\n")
        XCTAssertEqual(Spec.here("source: a\n", path: "n.md"), "source: a\n", "only a view that asks for its page is told it")
        XCTAssertEqual(Spec.set("source: a\nrange: week\n", "range", "month"), "source: a\nrange: month\n")
        XCTAssertEqual(Spec.set("source: a\n", "range", "month"), "source: a\nrange: month\n")
    }

    func testSavedViews() throws {
        let note: [String: Value] = try decode("""
        {"type":"database","views":[
          {"name":"Shelf","type":"table","columns":["title","author","days"],"sort":["status","started desc"],"summary":{"pages":"sum"}},
          {"name":"By status","type":"board","group":"status"},
          {"name":"Reading over time","type":"timeline","start":"started","end":"finished","filter":"started != ''"},
          {"name":"Numbers","type":"stats","stats":[{"label":"Books","agg":"count"},{"label":"Pages","agg":"sum","field":"pages","unit":"p"}]},
          {"type":"chart","x":"status","y":"title","agg":"count","chartType":"donut","legend":true,"limit":5},
          {"name":"Broken"}]}
        """)
        let views = SavedView.parse(note)
        XCTAssertEqual(views.map(\.name), ["Shelf", "By status", "Reading over time", "Numbers", "chart"])
        XCTAssertEqual(views[0].spec(source: "collections/books"),
                       "source: collections/books\ntype: table\nsort: [status, started desc]\ncolumns: [title, author, days]\nsummary: {pages: sum}\n")
        XCTAssertEqual(views[1].spec(source: "collections/books"), "source: collections/books\ntype: board\ngroup: status\n")
        XCTAssertEqual(views[2].spec(source: "collections/books"),
                       "source: collections/books\ntype: timeline\nfilter: started != ''\nstart: started\nend: finished\n")
        XCTAssertEqual(views[4].spec(source: "collections/books"),
                       "source: collections/books\ntype: chart\nlimit: 5\nx: status\ny: title\nagg: count\nchartType: donut\nlegend: true\n")
        XCTAssertEqual(views[3].stats, [["label": "Books", "agg": "count"], ["label": "Pages", "agg": "sum", "field": "pages", "unit": "p"]])
        XCTAssertTrue(views[3].spec(source: "collections/books").contains("stats: [{\"agg\":\"count\",\"label\":\"Books\"}"))
        XCTAssertEqual(SavedView.parse(["type": .text("database")]), [])
        XCTAssertEqual(SavedView.starters.map(\.type), ["table", "board"])
    }

    func testWhereACollectionsOwnViewsGo() {
        let saved: [String: Value] = ["views": .list([.map(["name": .text("All"), "type": .text("table")])])]
        func place(_ lines: [String], _ frontmatter: [String: Value] = [:], path: String = "collections/books/_index.md") -> Markdown.OwnViews? {
            Markdown.ownViews(Markdown.blocks(lines), path: path, frontmatter: frontmatter)
        }
        XCTAssertEqual(place(["Some words."]), .first, "an ordinary page shows its views first")
        XCTAssertEqual(place([]), .first)
        XCTAssertEqual(place(["```cortex-view", "source: collections/books", "```"], saved), .last, "a dashboard comes before them")
        XCTAssertEqual(place(["::: columns", "a", ":::", "b", "::: end"], saved), .last)
        XCTAssertNil(place(["```cortex-view", "source: collections/other", "```"]), "a dashboard with no views of its own gets none")
        XCTAssertNil(place(["::: columns", "```cortex-views", "collection: books", "```", "::: end"], saved), "the page already places them")
        XCTAssertNil(place(["Some words."], saved, path: "collections/books/dune.md"), "a row is not its collection's page")
        XCTAssertNil(place(["Some words."], saved, path: "notes/a.md"))
    }

    // MARK: Cells and properties

    func testViewTableDecodesAsTheComputerAnswers() throws {
        let table: ViewTable = try decode("""
        {"name":"","allColumns":["title","status","pages","days"],
         "columns":[{"key":"title","ty":"text"},
                    {"key":"status","ty":"text","schema":{"name":"status","type":"status","options":[{"name":"reading","color":"blue"},{"name":"finished"}]}},
                    {"key":"pages","ty":"number","schema":{"name":"pages","type":"number"}},
                    {"key":"days","ty":"number","schema":{"name":"days","type":"formula","expr":"finished - started"}}],
         "rows":[{"id":"dune","cells":{"title":"Dune","status":"finished","pages":412,"days":15.0,"$body":"Sand."}},
                 {"id":"emma","cells":{"title":"Emma","status":"reading","pages":null,"days":null}},
                 {"id":"untitled","cells":{"status":null}}],
         "summary":{"pages":412.0},"summaryFunctions":{"pages":"sum"},
         "groups":[{"key":"reading","label":"reading","rowIds":["emma"]},{"key":"finished","label":"finished","rowIds":["dune"],"summary":{"pages":412.0}},
                   {"key":"","label":"—","rowIds":["untitled"]},{"key":"abandoned","label":"abandoned","rowIds":[]}]}
        """)
        XCTAssertEqual(table.title(of: table.rows[0]), "Dune")
        XCTAssertEqual(table.title(of: table.rows[2]), "untitled")
        XCTAssertTrue(table.columns[1].isSelect)
        XCTAssertTrue(table.columns[3].isComputed)
        XCTAssertTrue(table.columns[2].alignsRight)
        XCTAssertEqual(table.columns[1].color(of: "reading"), "blue")
        XCTAssertEqual(table.columns[1].color(of: "finished"), Figures.autoColor("finished"))
        XCTAssertEqual(Figures.text(table.columns[2], table.rows[0].cells["pages"]), "412")
        XCTAssertEqual(Figures.text(table.columns[3], table.rows[0].cells["days"]), "15")
        XCTAssertEqual(Figures.text(table.columns[2], table.rows[1].cells["pages"]), "—")
        XCTAssertEqual(Figures.summary(table.columns[2], "sum", table.summary?["pages"]), Figures.plain(412))
        XCTAssertEqual(Figures.summary(table.columns[2], "sum", nil), "—")

        let sections = table.sections(by: "status")
        XCTAssertEqual(sections.map(\.key), ["reading", "finished", "—"], "the computer's order, without the empty group")
        XCTAssertEqual(sections[1].summary?["pages"]?.number, 412)
        var plain = table
        plain.groups = nil
        XCTAssertEqual(plain.sections(by: "status").map(\.key), ["reading", "finished", "—"], "options in their order, nothing last")
        XCTAssertEqual(table.searching("sand").rows.map(\.id), ["dune"], "the page's own words are searched")
        XCTAssertEqual(table.searching("EM read").rows.map(\.id), ["emma"])
        XCTAssertEqual(table.searching(" ").rows.count, 3)
    }

    func testCells() {
        XCTAssertEqual(Value.text("12.5").number, 12.5)
        XCTAssertNil(Value.text("").number)
        XCTAssertEqual(Value.number(3).input, "3")
        XCTAssertEqual(Value.floating(15).input, "15")
        XCTAssertEqual(Value.floating(38.5).input, "38.5")
        XCTAssertEqual(Value.null.cell, "—")
        XCTAssertEqual(Value.flag(true).cell, "Yes")
        XCTAssertEqual(Value.list([.text("a"), .text("b")]).input, "a, b")
        XCTAssertEqual(Value.map(["start": .text("2026-09-01"), "end": .text("2026-09-05")]).input, "2026-09-01 → 2026-09-05")
        XCTAssertTrue(Value.text("2026-09-01T10:00").range! == ("2026-09-01", nil))
        XCTAssertNil(Value.text("soon").range)
    }

    func testPropertiesOfARow() throws {
        // A measurement made from the collection's template: no schema, every measure empty.
        let note: [String: Value] = ["title": .text("27 Dec"), "created": .text("2026-12-27"), "date": .text("2026-12-27"),
                                     "tags": .list([]), "unit": .text("cm"), "waist": .null, "chest": .number(102), "flexed": .flag(false)]
        let columns = [ViewColumn(key: "title", ty: "text"), ViewColumn(key: "waist", ty: "number"), ViewColumn(key: "date", ty: "date")]
        let properties = Property.list(note, columns: columns)
        XCTAssertEqual(properties.map(\.key), ["chest", "date", "flexed", "unit", "waist"])
        XCTAssertEqual(properties.map(\.type), ["number", "date", "checkbox", "text", "number"], "an empty measure is a number where the other rows hold one")
        XCTAssertEqual(Property.list(note).last?.type, "text", "and text when nothing says otherwise")
        XCTAssertTrue(properties[4].empty)
        XCTAssertFalse(properties[2].empty, "a box left unticked is a value")
        XCTAssertEqual(properties[4].typed("84,5"), .number(Decimal(string: "84.5")!), "a comma is the decimal mark on many keyboards")
        XCTAssertNil(properties[4].typed("about 84"), "a number stays a number")
        XCTAssertEqual(properties[4].typed(" 84.5 "), .number(Decimal(string: "84.5")!))
        XCTAssertEqual(properties[4].typed(""), .null, "the key stays, empty")
        XCTAssertEqual(properties[3].typed("in"), .text("in"))
        XCTAssertEqual(Property(key: "new", type: "text", def: nil, value: .null).typed("42"), .number(42), "as it would be written by hand")
        XCTAssertEqual(Property(key: "isbn", type: "text", def: PropertyDef(name: "isbn", type: "text"), value: .null).typed("42"), .text("42"))
        XCTAssertEqual(Property(key: "tags", type: "multi_select", def: nil, value: .null).typed("a, b,"), .list([.text("a"), .text("b")]))

        // A book: the schema's order first, a formula's value from what the computer worked out.
        let schema: [ViewColumn] = try decode("""
        [{"key":"title","ty":"text"},
         {"key":"author","ty":"text","schema":{"name":"author","type":"text"}},
         {"key":"status","ty":"text","schema":{"name":"status","type":"status","options":[{"name":"reading"},{"name":"finished"}]}},
         {"key":"rating","ty":"number","schema":{"name":"rating","type":"number","format":"stars","min":0,"max":5}},
         {"key":"days","ty":"number","schema":{"name":"days","type":"formula","expr":"finished - started"}}]
        """)
        let book = Property.list(["title": .text("Dune"), "status": .text("finished"), "rating": .number(5), "zone": .text("home"),
                                  "type": .text("book"), "icon": .text("📕")],
                                 columns: schema, cells: ["days": .floating(15), "author": .text("ignored")])
        XCTAssertEqual(book.map(\.key), ["author", "status", "rating", "days", "zone"])
        XCTAssertEqual(book[0].value, .null, "what is written, not what a view showed")
        XCTAssertEqual(book[3].value, .floating(15))
        XCTAssertTrue(book[3].computed)
        XCTAssertEqual(book[1].options.map(\.name), ["reading", "finished"])
        XCTAssertEqual(Property.infer(.map(["start": .text("2026-09-01")])), "date_range")
        XCTAssertEqual(Property.infer(.list([])), "multi_select")
    }

    #if SWIFT_PACKAGE
    // Only the disposable loopback fixture in test-server.sh opts in: a new
    // vault's Books collection, read and added to as the pages do it.
    @MainActor
    func testViewsAgainstCortexServe() async throws {
        guard let port = ProcessInfo.processInfo.environment["CORTEX_TEST_PORT"], Int(port) != nil,
              let code = ProcessInfo.processInfo.environment["CORTEX_TEST_CODE"] else {
            throw XCTSkip("Set CORTEX_TEST_PORT using test-server.sh to exercise a disposable Cortex server.")
        }
        let book = Workspace()
        try await book.restore(Connection(address: "http://127.0.0.1:" + port, code: code))
        XCTAssertTrue(book.hasDesktop)

        let views = await book.views(of: "books")
        XCTAssertEqual(views.map(\.type), ["table", "board", "timeline"])
        let shelf: ViewTable = try await book.query("run_view", ["spec": views[0].spec(source: "collections/books")])
        XCTAssertEqual(shelf.columns.map(\.key), ["title", "author", "status", "format", "rating", "days"])
        XCTAssertEqual(shelf.column("status")?.schema?.options?.map(\.name), ["to_read", "reading", "finished"])
        XCTAssertTrue(shelf.column("days")?.isComputed == true)
        let rows = shelf.rows.count
        XCTAssertGreaterThan(rows, 0)
        let lanes: ViewTable = try await book.query("run_view", ["spec": views[1].spec(source: "collections/books")])
        XCTAssertEqual(lanes.sections(by: "status").map(\.rows.count).reduce(0, +), rows)

        let chart: ChartResult = try await book.query("run_chart", ["spec": "source: collections/books\nchartType: bar\nx: status\ny: pages\nagg: sum\n"])
        XCTAssertEqual(Set(chart.points.map(\.x)), ["to_read", "reading", "finished"], "one measure is points, not series")
        let stats: StatsResult = try await book.query("run_stats", ["spec": "source: collections/books\nstats:\n  - {label: Books, agg: count}\n"])
        XCTAssertEqual(stats.stats.first?.value, Double(rows))
        let schema = await book.schema("books")
        XCTAssertEqual(schema.first { $0.name == "rating" }?.format, "stars")
        do {
            let _: ViewTable = try await book.query("run_view", ["spec": "source: collections/nowhere\ntype: table\n"])
            XCTFail("A collection that is not there has no rows to show")
        } catch is Problem {}

        // A button that adds a row and opens it; then its properties, saved as the page saves them.
        let button = ButtonSpec.parse("label: New book\naction: add-row\ncollection: books\nvalues: {status: reading}\nopen: true")
        try await book.open("collections/books/_index.md")
        _ = try await book.press(button, on: try XCTUnwrap(book.selected))
        let row = try XCTUnwrap(book.selected)
        XCTAssertNotNil(Row.of(row.path))
        XCTAssertEqual(row.frontmatter["status"], .text("reading"))
        try await book.set("pages", to: .number(Decimal(string: "39.2")!), on: row)
        try await book.set("rating", to: .number(4), on: try XCTUnwrap(book.selected))
        let after: ViewTable = try await book.query("run_view", ["spec": "source: collections/books\ntype: table\n"])
        XCTAssertEqual(after.rows.count, rows + 1)
        let cells = try XCTUnwrap(after.rows.first { $0.id == Row.of(row.path)?.id }?.cells)
        XCTAssertEqual(cells["pages"]?.number, 39.2)
        XCTAssertEqual(cells["rating"]?.number, 4)
        let vault = try XCTUnwrap(ProcessInfo.processInfo.environment["CORTEX_TEST_VAULT"])
        let written = try String(contentsOf: URL(filePath: vault).appending(path: row.path), encoding: .utf8)
        XCTAssertTrue(written.contains("pages: 39.2\n"), "a measurement is written as it was typed, not as a float")
    }
    #endif
}
