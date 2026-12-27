import Foundation

// The numbers behind the drawn views, kept apart from the drawing so they can
// be tested: a chart's ticks and time axis, a calendar's weeks, a timeline's
// months, a habit grid's columns. The rules are the desktop's (src/lib).

// MARK: Charts

enum Plot {
    enum Baseline { case zero, fit }

    /// Ticks from the baseline to past the maximum on a 1/2/5 × 10ⁿ step, so
    /// an axis reads 0 · 2,000 · 4,000, never 7,512.1. A bar is read from
    /// zero; a line is read by its shape and fits its data. `whole` is for
    /// counts, whose axis steps by whole numbers too.
    static func ticks(_ low: Double, _ high: Double, target: Int = 4, baseline: Baseline = .zero, whole: Bool = false) -> [Double] {
        let lo = baseline == .zero ? min(0, low) : low
        let hi = high > lo ? high : lo + 1
        let raw = (hi - lo) / Double(max(1, target))
        let magnitude = pow(10, (log10(raw)).rounded(.down))
        let nice = [1, 2, 2.5, 5, 10].map { $0 * magnitude }.first { $0 >= raw } ?? 10 * magnitude
        // 2.5 × 10ⁿ is whole only from 25 up; below that the next whole step is 5.
        let step = whole ? (nice < 1 ? 1 : nice == nice.rounded() ? nice : (nice / 5).rounded(.up) * 5) : nice
        var ticks: [Double] = []
        var value = (lo / step).rounded(.down) * step
        while value < hi + step * 0.999 {
            ticks.append((value / step).rounded() * step)
            value += step
        }
        return ticks
    }

    /// The ticks of a count from zero. A small count runs to its peak in steps
    /// of one, so one task a week is not drawn at half height under an empty 2.
    static func countTicks(_ low: Double, _ high: Double) -> [Double] {
        if low < 0 || high > 4 { return ticks(low, high, baseline: .zero, whole: true) }
        return (0...Int(max(1, high.rounded(.up)))).map(Double.init)
    }

    /// How wide one bar may get before it reads as a block and not a mark.
    static let widestBar = 40.0

    /// One bar's width across `width` points: `count` values, `beside` bars side by side in each.
    static func barWidth(_ width: Double, count: Int, beside: Int = 1) -> Double {
        let slot = max(0, width) / Double(max(1, count))
        return max(2, min(widestBar, slot * 0.62 / Double(max(1, beside))))
    }

    enum Bucket: Equatable {
        case day, week, month, quarter, year

        /// The shortest run a bar chart shows, ending at the current period:
        /// two bars alone read as a broken chart.
        var fewest: Int { self == .day ? 7 : 4 }

        func index(_ x: String) -> Int {
            switch self {
            case .day: return Day.number(x) ?? 0
            case .week: return Int((Double((Day.number(x) ?? 0) - 4) / 7).rounded(.down))
            case .month: return (Int(x.prefix(4)) ?? 0) * 12 + (Int(x.dropFirst(5).prefix(2)) ?? 1) - 1
            case .quarter: return (Int(x.prefix(4)) ?? 0) * 4 + (Int(x.dropFirst(6)) ?? 1) - 1
            case .year: return Int(x) ?? 0
            }
        }

        func key(_ index: Int) -> String {
            switch self {
            case .day: return Day.from(index)
            // Day 4 since 1970 is a Monday: week n starts on day 4 + 7n.
            case .week: return Day.from(index * 7 + 4)
            case .month: return String(format: "%04d-%02d", index / 12, index % 12 + 1)
            case .quarter: return "\(index / 4)-Q\(index % 4 + 1)"
            case .year: return String(index)
            }
        }

        /// The bucket a day falls in.
        func of(_ day: String) -> String {
            switch self {
            case .day: return day
            case .week: return Day.monday(day)
            case .month: return String(day.prefix(7))
            case .quarter: return "\(day.prefix(4))-Q\(((Int(day.dropFirst(5).prefix(2)) ?? 1) - 1) / 3 + 1)"
            case .year: return String(day.prefix(4))
            }
        }
    }

    /// Which bucket a set of x values is, or nothing when they are not dates.
    /// Days that are all Mondays are weeks: the computer keys a week by its Monday.
    static func bucket(_ xs: [String]) -> Bucket? {
        guard !xs.isEmpty else { return nil }
        func all(_ pattern: String) -> Bool { xs.allSatisfy { $0.range(of: pattern, options: .regularExpression) != nil } }
        if all(#"^\d{4}-\d{2}-\d{2}$"#) {
            return xs.allSatisfy { Day.weekday($0) == 0 } ? .week : .day
        }
        if all(#"^\d{4}-(0[1-9]|1[0-2])$"#) { return .month }
        if all(#"^\d{4}-Q[1-4]$"#) { return .quarter }
        if all(#"^(19|20|21)\d{2}$"#) { return .year }
        return nil
    }

    /// Date-bucketed x values with the empty buckets between them put back,
    /// run on to the bucket `today` falls in and back to at least a few of
    /// them, so a sparse series sits on a real stretch of time ending now.
    /// Planned dates past today keep their own end, and a run that would only
    /// reach today by passing `most` buckets ends at the data. `xs` is sorted.
    static func timeAxis(_ xs: [String], today: String?, most: Int = 120) -> [String] {
        guard let kind = bucket(xs), let first = xs.first.map(kind.index), let last = xs.last.map(kind.index) else { return xs }
        var start = first, end = last
        if let today {
            let now = kind.index(kind.of(today))
            if max(last, now) - first < most { end = max(last, now) }
            start = min(first, end - kind.fewest + 1)
        }
        if end - start >= most { return xs }
        return (start...end).map(kind.key)
    }

    static func fillGaps(_ xs: [String]) -> [String] {
        xs.count < 2 ? xs : timeAxis(xs, today: nil)
    }

    /// A bar chart's x axis: date buckets start at the first one holding a
    /// value, then run on to now. Categories are left alone. `xs` is sorted.
    static func barAxis(_ xs: [String], today: String?, hasValue: (String) -> Bool) -> [String] {
        guard bucket(xs) != nil else { return xs }
        let first = xs.firstIndex(where: hasValue) ?? 0
        return timeAxis(first > 0 ? Array(xs[first...]) : xs, today: today)
    }

    /// A value short enough to sit on top of a bar: 950, 1.2k, 12k, 3.4M.
    static func compact(_ n: Double) -> String {
        guard n.isFinite else { return "—" }
        let size = abs(n)
        func trim(_ text: String) -> String { text.hasSuffix(".0") ? String(text.dropLast(2)) : text }
        if size >= 1e6 { return trim(String(format: size >= 1e7 ? "%.0f" : "%.1f", n / 1e6)) + "M" }
        if size >= 1e4 { return String(format: "%.0f", n / 1e3) + "k" }
        if size >= 1e3 { return trim(String(format: "%.1f", n / 1e3)) + "k" }
        if n == n.rounded() { return String(Int(n)) }
        if size >= 100 { return String(format: "%.0f", n) }
        // Under ten a second decimal still matters: 0.25 is not 0.3.
        let text = String(format: size >= 10 ? "%.1f" : "%.2f", n)
        return trim(text.contains(".") && text.hasSuffix("0") && !text.hasSuffix(".0") ? String(text.dropLast()) : text)
    }

    /// What a chart's numbers are. A row's title can only have been counted.
    static func measure(_ field: String) -> String {
        ["", "title", "name", "file", "id"].contains(field.trimmed.lowercased()) ? "Count" : Names.display(field)
    }

    /// An x value as a person reads it: `2026-07` is "Jul 2026", a day "14 Jul".
    static func label(_ x: String, now: Date = .now, locale: Locale = .current) -> String {
        if x.range(of: #"^\d{4}-(0[1-9]|1[0-2])$"#, options: .regularExpression) != nil, let date = Day.date(x + "-01") {
            return Day.month(date, locale: locale)
        }
        return Day.exact(x) ? Day.friendly(x, now: now, locale: locale) : x
    }

    /// x values once each, in order: numbers by size, everything else as text.
    static func sorted(_ xs: [String]) -> [String] {
        var seen = Set<String>()
        return xs.filter { seen.insert($0).inserted }.sorted { a, b in
            if !a.trimmed.isEmpty, !b.trimmed.isEmpty, let p = Double(a), let q = Double(b) { return p < q }
            return a.localizedCompare(b) == .orderedAscending
        }
    }

    /// Series biggest first: the largest sits at the foot of a stack and takes the first colour.
    static func ordered(_ series: [ChartSeries]) -> [ChartSeries] {
        func total(_ one: ChartSeries) -> Double { one.points.reduce(0) { $0 + max(0, $1.value) } }
        return series.sorted { (total($1), $0.name) < (total($0), $1.name) }
    }

    /// A round chart's slices with those under 3% of the whole folded into
    /// one "Other", kept last. One sliver alone keeps its name.
    static func foldSlivers(_ points: [ChartPoint]) -> [ChartPoint] {
        let total = points.reduce(0) { $0 + $1.value }
        let thin = points.filter { $0.x != "Other" && $0.value / total < 0.03 }
        guard thin.count >= 2 else { return points }
        let kept = points.filter { $0.x != "Other" && !thin.contains($0) }
        let other = points.filter { $0.x == "Other" || thin.contains($0) }.reduce(0) { $0 + $1.value }
        return kept + [ChartPoint(x: "Other", y: other)]
    }

    /// The colour each category of a select field is drawn in, so a chart
    /// agrees with the pills beside it. Nothing when that would not tell the
    /// categories apart: two share a colour, or one is not an option at all.
    static func optionColors(_ names: [String], _ options: [SelectOption]) -> [String: String]? {
        guard !options.isEmpty, !names.isEmpty else { return nil }
        var result: [String: String] = [:]
        var used = Set<String>()
        for name in names {
            guard let option = options.first(where: { $0.name == name }) else { return nil }
            var color = option.color.flatMap { $0.isEmpty ? nil : $0 } ?? Figures.autoColor(name)
            if !Figures.colors.contains(color) { color = "gray" }
            guard used.insert(color).inserted else { return nil }
            result[name] = color
        }
        return result
    }

    /// The marks of a line, area or bar chart, ready to draw.
    struct Frame: Equatable {
        struct Line: Equatable, Identifiable {
            var name: String
            /// A value for every x of the frame, nothing counted as zero.
            var values: [Double]
            var id: String { name }
            var total: Double { values.reduce(0, +) }
        }
        var xs: [String]
        var lines: [Line]
        var ticks: [Double]
        var stacked: Bool
        var multi: Bool
        var allZero: Bool { lines.allSatisfy { $0.values.allSatisfy { $0 == 0 } } }
    }

    static func frame(_ chart: ChartResult, showing: Set<String> = [], today: String) -> Frame {
        let multi = chart.series.count > 1
        let bar = chart.chartType == "bar", area = chart.chartType == "area"
        let all = multi ? ordered(chart.series) : [ChartSeries(name: chart.yLabel, points: chart.points)]
        let shown = showing.isEmpty ? all : all.filter { showing.contains($0.name) }
        let stacked = multi && chart.stack && (bar || area)
        // A repeated x keeps its last value.
        let lookup = all.map { series in Dictionary(series.points.map { ($0.x, $0.value) }, uniquingKeysWith: { _, last in last }) }
        var xs = sorted(all.flatMap { $0.points.map(\.x) })
        if bar { xs = barAxis(xs, today: today) { x in lookup.contains { ($0[x] ?? 0) != 0 } } }
        let lines = shown.map { series in
            let values = lookup[all.firstIndex(of: series) ?? 0]
            return Frame.Line(name: series.name, values: xs.map { values[$0] ?? 0 })
        }
        let peaks = stacked ? xs.indices.map { i in lines.reduce(0) { $0 + max(0, $1.values[i]) } } : lines.flatMap(\.values)
        let low = peaks.min() ?? 0, high = peaks.max() ?? 0
        let whole = all.allSatisfy { $0.points.allSatisfy { $0.value == $0.value.rounded() } }
        let zero = bar || area
        let ticks = whole && zero ? countTicks(low, high) : ticks(low, high, baseline: zero ? .zero : .fit, whole: whole)
        return Frame(xs: xs, lines: lines, ticks: ticks, stacked: stacked, multi: multi)
    }
}

// MARK: Calendar

enum Almanac {
    struct Event: Equatable, Identifiable {
        var id: String
        var title: String
        var start: String
        var end: String
        var color: String?
    }

    /// An event placed in one week: its first column (0 for Monday), how many
    /// days it runs, its lane, and whether it comes in from the week before or
    /// runs on past the Sunday.
    struct Placed: Equatable, Identifiable {
        var event: Event
        var column: Int
        var span: Int
        var lane: Int
        var before: Bool
        var after: Bool
        var id: String { event.id }
    }

    /// The date that places a row: the view's `date:`, else a date column, else a usual name.
    static func dateField(_ table: ViewTable, spec: String) -> String {
        if let declared = Spec.plain(spec, "date") { return declared }
        if let column = table.columns.first(where: { ($0.ty == "date" || $0.ty == "date_range") && $0.key != "$body" }) { return column.key }
        return ["date", "created", "due"].first { key in table.columns.contains { $0.key == key } } ?? "created"
    }

    /// The field that ends a span: `end:` in the view, else `end` when rows
    /// are placed by `start`. Two unrelated dates are never paired on their own.
    static func endField(_ table: ViewTable, spec: String, date: String) -> String? {
        func has(_ key: String) -> Bool { table.allColumns.contains(key) || table.columns.contains { $0.key == key } }
        if let declared = Spec.plain(spec, "end"), declared != date, has(declared) { return declared }
        return date == "start" && has("end") ? "end" : nil
    }

    /// A span written in one cell: `2026-09-01/2026-09-05`, also `..`, `→` and `to`.
    static func span(_ value: Value?) -> (String, String)? {
        guard let text = value?.string?.trimmed,
              let found = text.firstMatch(of: #/^(\d{4}-\d{2}-\d{2})\s*(?:\/|\.\.|–|—|->|→|to)\s*(\d{4}-\d{2}-\d{2})$/#) else { return nil }
        return (String(found.1), String(found.2))
    }

    /// One event for each row with a date. Its colour is that of its first select or status value.
    static func events(_ table: ViewTable, spec: String) -> [Event] {
        let field = dateField(table, spec: spec), endField = endField(table, spec: spec, date: field)
        let colored = table.columns.first { $0.schema?.type == "select" || $0.schema?.type == "status" }
        return table.rows.compactMap { row in
            let raw = row.cells[field]
            var start: String?, end: String?
            if let written = span(raw) { (start, end) = (written.0, written.1) }
            else if case .map = raw, let range = raw?.range { (start, end) = (range.start, range.end) }
            else {
                start = Day.of(raw)
                end = endField.flatMap { Day.of(row.cells[$0]) }
            }
            guard let start else { return nil }
            let value = colored.map { (row.cells[$0.key] ?? .null).input } ?? ""
            return Event(id: row.id, title: table.title(of: row), start: start, end: end.flatMap { $0 < start ? nil : $0 } ?? start,
                         color: colored?.schema?.options?.first { $0.name == value }?.color)
        }
    }

    /// The Mondays of every week that touches a month (`2026-12`).
    static func weeks(of month: String) -> [String] {
        let first = month + "-01"
        guard let start = Day.date(first), let days = Day.calendar.range(of: .day, in: .month, for: start)?.count else { return [] }
        let last = Day.add(first, days - 1)
        return stride(from: 0, through: Day.between(Day.monday(first), last), by: 7).map { Day.add(Day.monday(first), $0) }
    }

    /// One week's events in lanes: earliest first, longer first among equals,
    /// each in the first lane where it fits.
    static func place(_ events: [Event], week: String) -> [Placed] {
        let end = Day.add(week, 6)
        var ends: [Int] = []
        return events.filter { $0.start <= end && $0.end >= week }.map { event -> Placed in
            let column = event.start < week ? 0 : Day.between(week, event.start)
            let last = event.end > end ? 6 : Day.between(week, event.end)
            return Placed(event: event, column: column, span: last - column + 1, lane: 0, before: event.start < week, after: event.end > end)
        }.sorted {
            ($0.column, -$0.span, $0.event.title) < ($1.column, -$1.span, $1.event.title)
        }.map { placed in
            var placed = placed
            placed.lane = ends.firstIndex { $0 < placed.column } ?? ends.count
            if placed.lane == ends.count { ends.append(0) }
            ends[placed.lane] = placed.column + placed.span - 1
            return placed
        }
    }

    /// The month a calendar opens on: the one with the most rows, else this one.
    static func opening(_ events: [Event], today: String) -> String {
        var tally: [String: Int] = [:]
        for event in events { tally[String(event.start.prefix(7)), default: 0] += 1 }
        return tally.max { ($0.value, $1.key) < ($1.value, $0.key) }?.key ?? String(today.prefix(7))
    }
}

// MARK: Timeline

enum Schedule {
    struct Bar: Equatable, Identifiable {
        var id: String
        var title: String
        var start: String
        var end: String
        /// The value of the row's first select or status, and that value's colour.
        var tag: String?
        var color: String?
        var days: Int { Day.between(start, end) + 1 }
    }

    /// The fields a bar runs between: the view's `start:` and `end:`, else a
    /// `start` column, a date range, or the first dates the rows carry.
    static func fields(_ table: ViewTable, spec: String) -> (start: String?, end: String?) {
        func has(_ key: String?) -> Bool { key != nil && table.columns.contains { $0.key == key } }
        func ranged(_ key: String?) -> Bool { table.column(key).map { $0.ty == "date_range" || $0.schema?.type == "date_range" } ?? false }
        let ranges = table.columns.filter { $0.ty == "date_range" || $0.schema?.type == "date_range" }.map(\.key)
        let dates = table.columns.filter { $0.ty == "date" && $0.key != "$body" }.map(\.key)
        let declared = Spec.peek(spec, "start"), declaredEnd = Spec.peek(spec, "end")
        let start = has(declared) ? declared : has("start") ? "start" : ranges.first ?? dates.first
        if ranged(start) { return (start, start) }
        let end = has(declaredEnd) ? declaredEnd : has("end") && start != "end" ? "end" : dates.first { $0 != start }
        return (start, end)
    }

    /// Rows with a start, earliest first, and the rows with none.
    static func bars(_ table: ViewTable, start: String, end: String?) -> (scheduled: [Bar], unscheduled: [ViewRow]) {
        let colored = table.columns.first { $0.schema?.type == "select" || $0.schema?.type == "status" }
        var bars: [Bar] = [], rest: [ViewRow] = []
        for row in table.rows {
            guard let range = row.cells[start]?.range, Day.exact(range.start) else { rest.append(row); continue }
            var last = end == start ? range.end : end.flatMap { Day.of(row.cells[$0]) }
            if last.map({ $0 < range.start }) != false { last = range.start }
            let value = colored.map { (row.cells[$0.key] ?? .null).input } ?? ""
            bars.append(Bar(id: row.id, title: table.title(of: row), start: range.start, end: last ?? range.start,
                            tag: value.isEmpty ? nil : value, color: value.isEmpty ? nil : colored?.color(of: value)))
        }
        return (bars.enumerated().sorted { ($0.element.start, $0.offset) < ($1.element.start, $1.offset) }.map(\.element), rest)
    }

    struct Axis: Equatable {
        /// The Monday the axis starts on, a week before the first bar or today.
        var start: String
        var weeks: Int
        var days: Int { weeks * 7 }
        func offset(_ day: String) -> Int { Day.between(start, day) }
    }

    static func axis(_ bars: [Bar], today: String) -> Axis {
        let low = ([today] + bars.map(\.start)).min() ?? today, high = ([today] + bars.map(\.end)).max() ?? today
        let start = Day.monday(Day.add(low, -7))
        return Axis(start: start, weeks: max(8, Int((Double(Day.between(start, Day.add(high, 7)) + 1) / 7).rounded(.up))))
    }

    struct Month: Equatable {
        /// The first day of the span, counted from the axis start.
        var start: Int
        var days: Int
        /// 1 for January.
        var month: Int
        var year: Int
    }

    /// The months under `days` days from `start`, cut to the axis at both ends.
    static func months(from start: String, days: Int) -> [Month] {
        var result: [Month] = []
        var offset = 0
        while offset < days {
            let day = Day.add(start, offset)
            guard let date = Day.date(day), let length = Day.calendar.range(of: .day, in: .month, for: date)?.count,
                  let year = Int(day.prefix(4)), let month = Int(day.dropFirst(5).prefix(2)), let number = Int(day.suffix(2)) else { break }
            let span = min(length - number + 1, days - offset)
            result.append(Month(start: offset, days: span, month: month, year: year))
            offset += span
        }
        return result
    }

    private static let short = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    private static let full = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

    /// A month named to fit `width` points: "December 2026", "Dec 2026", "Dec", or nothing.
    static func monthLabel(_ month: Int, _ year: Int, width: Double) -> String {
        width >= 120 ? "\(full[month - 1]) \(year)" : width >= 72 ? "\(short[month - 1]) \(year)" : width >= 30 ? short[month - 1] : ""
    }

    /// What a bar says: its dates, since its title is in the column beside it.
    static func span(_ start: String, _ end: String) -> String {
        let from = start.split(separator: "-").compactMap { Int($0) }, to = end.split(separator: "-").compactMap { Int($0) }
        guard from.count == 3, to.count == 3 else { return start }
        if start == end { return "\(from[2]) \(short[from[1] - 1])" }
        return from[1] == to[1] && from[0] == to[0] ? "\(from[2]) – \(to[2]) \(short[to[1] - 1])"
            : "\(from[2]) \(short[from[1] - 1]) – \(to[2]) \(short[to[1] - 1])"
    }

    /// Whether a bar `width` points long holds its label, or carries it to its right.
    static func labelInside(_ width: Double, _ label: String) -> Bool {
        width >= (Double(label.count) * 6.6).rounded(.up) + 16
    }

    /// The label column's width: the longest title, between a floor and a ceiling.
    static func labelWidth(_ titles: [String], least: Double = 120, most: Double = 200) -> Double {
        let longest = titles.map(\.count).max() ?? 0
        return max(least, min(most, (Double(longest) * 7.2).rounded(.up) + 28))
    }

    /// Where the axis opens: as much of the earlier bars as fits while today
    /// stays in view with the next stretch ahead of it.
    static func opening(today: Double, first: Double, view: Double, pad: Double = 24) -> Double {
        max(0, max(today - view * 0.75, min(first - pad, today - view / 3)))
    }
}

// MARK: Habit grid

enum Habits {
    /// The colour a habit's marks are drawn in: its category's, by name.
    static let palette = ["blue": 0, "orange": 1, "green": 2, "red": 3, "purple": 4, "yellow": 5, "pink": 7, "brown": 8, "gray": 9]

    static func nameWidth(_ characters: Int) -> Double {
        max(127, min(220, (Double(characters) * 7.2).rounded(.up) + 40))
    }

    private static func nameNeed(_ width: Double, _ characters: Int) -> Double {
        min(nameWidth(characters), max(96, (width * 0.4).rounded()))
    }

    struct Grid: Equatable {
        var nameWidth: Double
        var dayWidth: Double
        /// The smallest a day's column gets before the grid scrolls.
        var least: Double
        var mark: Double
        /// Room for each habit's streak, and in a week for "3/5".
        var streak: Bool
        var week: Bool
        /// Weekdays spelt "Mon", not "M".
        var longDays: Bool
        /// Every day carries its number; otherwise only every fifth and today.
        var allNumbers: Bool
        /// Days are too many to fit: the grid scrolls sideways under its names.
        var scrolls: Bool
        var perView: Int
        /// The bands before the first and after the last day in view of a
        /// scrolled grid, so no day sits half under the edge.
        var edge: Double
        var edgeEnd: Double
        var minWidth: Double
    }

    static let streakWidth = 56.0, weekWidth = 52.0, scrollEdge = 12.0

    /// How a week or a month of days fits `width` points: the names are read
    /// whole first, the streak columns go when there is no room for them, and
    /// the days divide the rest. Below the smallest day that is still a
    /// target (a fingertip on a touch screen) the grid scrolls instead.
    static func grid(_ width: Double, days: Int, month: Bool, touch: Bool = true, nameCharacters: Int = 12) -> Grid {
        let least = touch ? 30.0 : month ? 18.0 : 28.0
        let comfy = month ? (touch ? 32.0 : 24.0) : touch ? 36.0 : 40.0
        let need = nameNeed(width, nameCharacters), count = Double(days)
        func fits(_ stats: Double) -> Bool { width - stats - need >= count * least }
        var streak = month ? width >= 640 : width >= 420
        var week = !month && width >= 560
        if !fits((streak ? streakWidth : 0) + (week ? weekWidth : 0)) { streak = false; week = false }
        let stats = (streak ? streakWidth : 0) + (week ? weekWidth : 0)
        func mark(_ day: Double) -> Double {
            month ? max(min(12, day - 4), min(16, day - 8)) : max(20, min(28, day - (touch ? 6 : 10)))
        }
        if days > 0 && !fits(stats) {
            let view = max(least, width - need - 2 * scrollEdge)
            let perView = max(1, min(days, Int(view / least)))
            let day = (view / Double(perView)).rounded(.down)
            let edgeEnd = scrollEdge + max(0, view - Double(perView) * day)
            return Grid(nameWidth: need, dayWidth: day, least: least, mark: mark(day), streak: streak, week: week,
                        longDays: day >= 40, allNumbers: !month || day >= 22, scrolls: true, perView: perView,
                        edge: scrollEdge, edgeEnd: edgeEnd, minWidth: need + scrollEdge + count * day + edgeEnd)
        }
        let room = width - stats
        let name = need + max(0, min(220 - need, room - need - count * comfy))
        let day = days == 0 ? least : ((room - name) / count).rounded(.down)
        return Grid(nameWidth: name, dayWidth: day, least: least, mark: mark(day), streak: streak, week: week,
                    longDays: day >= 40, allNumbers: !month || day >= 22, scrolls: false, perView: days,
                    edge: 0, edgeEnd: 0, minWidth: name + stats + count * least)
    }

    /// Whether a month's day shows its number when not all can: the first,
    /// every fifth and today, but not the neighbours of today.
    static func majorDay(_ day: Int, isToday: Bool, today: Int) -> Bool {
        isToday || ((day == 1 || day % 5 == 0) && abs(day - today) > 1)
    }

    /// How full a day was, 0 to 4.
    static func heat(_ done: Int, _ expected: Int) -> Int {
        expected == 0 ? 0 : min(4, Int((4 * Double(done) / Double(expected)).rounded(.up)))
    }

    /// The same for a day of the year view. Nothing when no habit asked for the day.
    static func level(_ done: Int, _ expected: Int) -> Int? {
        expected == 0 ? (done > 0 ? 4 : nil) : heat(done, expected)
    }

    /// The week column each month of a year view starts in, and the month (1 for January).
    static func monthColumns(_ days: [String]) -> [(column: Int, month: Int)] {
        var result: [(column: Int, month: Int)] = []
        for (index, day) in days.enumerated() where day.hasSuffix("-01") {
            result.append((index / 7, Int(day.dropFirst(5).prefix(2)) ?? 1))
        }
        if let first = days.first, result.first.map({ $0.column >= 3 }) ?? true {
            result.insert((0, Int(first.dropFirst(5).prefix(2)) ?? 1), at: 0)
        }
        return result
    }

    /// The day a step lands on: a day, a week, a month or a year either way.
    static func step(_ anchor: String, range: String, by direction: Int) -> String {
        switch range {
        case "today": return Day.add(anchor, direction)
        case "month":
            let months = (Int(anchor.prefix(4)) ?? 0) * 12 + (Int(anchor.dropFirst(5).prefix(2)) ?? 1) - 1 + direction
            return String(format: "%04d-%02d-01", months / 12, months % 12 + 1)
        case "year": return Day.add(anchor, direction * 364)
        default: return Day.add(anchor, direction * 7)
        }
    }

    private static let weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    private static let fullMonths = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

    /// The period on show, named: "Tue 8 Sep 2026", "8 – 14 Sep 2026", "September 2026".
    static func title(range: String, start: String, end: String) -> String {
        func parts(_ day: String) -> (year: Int, month: Int, day: Int) {
            (Int(day.prefix(4)) ?? 0, Int(day.dropFirst(5).prefix(2)) ?? 1, Int(day.suffix(2)) ?? 1)
        }
        let from = parts(start), to = parts(end)
        switch range {
        case "today": return "\(weekdays[Day.weekday(start)]) \(from.day) \(months[from.month - 1]) \(from.year)"
        case "month": return "\(fullMonths[from.month - 1]) \(from.year)"
        case "year": return "\(months[from.month - 1]) \(from.year) – \(months[to.month - 1]) \(to.year)"
        default:
            return from.month == to.month ? "\(from.day) – \(to.day) \(months[to.month - 1]) \(to.year)"
                : "\(from.day) \(months[from.month - 1]) – \(to.day) \(months[to.month - 1]) \(to.year)"
        }
    }

    static func weekday(_ day: String, short: Bool) -> String {
        let name = weekdays[Day.weekday(day)]
        return short ? String(name.prefix(1)) : name
    }

    /// How much of a range is done: everything ticked, of what was due up to
    /// today. Days still to come are not yet owed.
    static func progress(_ days: [TrackerDay], today: String) -> (done: Int, expected: Int) {
        (days.reduce(0) { $0 + $1.done }, days.filter { $0.date <= today }.reduce(0) { $0 + $1.expected })
    }

    /// What an item's streak reads as on the Today list.
    static func streak(_ item: TrackerItem) -> (text: String, live: Bool) {
        let unit = item.streakUnit == "weeks" ? "week" : "day"
        if item.currentStreak > 0 { return ("\(item.currentStreak)-\(unit) streak", true) }
        if item.longestStreak > 0 { return ("Best \(item.longestStreak)-\(unit) streak", false) }
        return ("No streak", false)
    }

    /// A tick shown at once, before the computer answers: a day unticked is
    /// due again today and missed on any earlier day.
    static func toggled(_ cell: String, day: String, today: String) -> String {
        cell == "done" ? (day == today ? "pending" : "missed") : "done"
    }
}
