import Foundation

// How a value reads once the computer has worked it out: numbers, dates,
// property names, and which of a row's properties a card has room for. The
// rules are the desktop's (src/lib), so a figure says the same thing on both.

extension String {
    func matches(_ pattern: String) -> Bool {
        range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    func all(_ pattern: String) -> [String] {
        guard let expression = try? NSRegularExpression(pattern: pattern) else { return [] }
        let whole = NSRange(startIndex..., in: self)
        return expression.matches(in: self, range: whole).compactMap { Range($0.range, in: self).map { String(self[$0]) } }
    }
}

// MARK: Numbers

enum Figures {
    /// The number formats a schema can ask for that the views know how to draw.
    static let formats: Set<String> = ["integer", "decimal", "percent", "progress", "ring", "currency", "stars"]

    static func number(_ n: Double, _ least: Int, _ most: Int, locale: Locale = .current) -> String {
        n.formatted(.number.precision(.fractionLength(least...most)).locale(locale))
    }

    /// A number as it is written in a file: 2024, 12.5, never 2,024 or 12.50.
    static func written(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : "\(n)"
    }

    /// Grouped, with at most two decimals: 1,549.09, 12, 0.25.
    static func plain(_ n: Double, locale: Locale = .current) -> String {
        n.isFinite ? number(n, 0, 2, locale: locale) : "—"
    }

    /// A share: at most one decimal and a `%`.
    static func percent(_ n: Double, locale: Locale = .current) -> String {
        n.isFinite ? number(n, 0, 1, locale: locale) + "%" : "—"
    }

    enum Tone { case negative, zero }

    /// A negative is a warning, a zero is quieter than a real amount.
    static func tone(_ n: Double?) -> Tone? {
        guard let n, n.isFinite else { return nil }
        return n < 0 ? .negative : n == 0 ? .zero : nil
    }

    /// The decimals a column of plain numbers is written with: as many as its
    /// most precise value has, at most two, so 12.5 beside 3.25 reads 12.50.
    static func columnDecimals(_ values: [Value]) -> Int {
        var decimals = 0
        for value in values {
            guard let n = value.number, n != n.rounded() else { continue }
            let fraction = written(n).split(separator: ".").dropFirst().first?.count ?? 0
            decimals = max(decimals, fraction == 0 ? 2 : fraction)
            if decimals >= 2 { return 2 }
        }
        return decimals
    }

    /// A plain number at its column's decimals, ungrouped (a year stays 2024).
    static func fixed(_ n: Double, _ decimals: Int) -> String {
        decimals > 0 ? String(format: "%.\(decimals)f", n) : written(n)
    }

    /// A number in the format its property declares.
    static func format(_ n: Double, _ schema: PropertyDef?, locale: Locale = .current) -> String {
        let unit = schema?.unit ?? ""
        switch schema?.format {
        case "percent": return percent(n, locale: locale)
        case "currency": return unit + number(n, 2, 2, locale: locale)
        case "integer": return number(n, 0, 0, locale: locale)
        case "decimal": return number(n, 1, 1, locale: locale)
        case "progress", "ring":
            // A bare 0–100 bar is a share; one with its own range or unit reads as itself.
            let bare = schema?.min == nil && schema?.max == nil && unit.isEmpty
            return plain(n, locale: locale) + (bare ? "%" : unit)
        default: return plain(n, locale: locale)
        }
    }

    /// How far along its range a number is, 0 to 1 unless `clamped` is off.
    static func share(_ n: Double, _ schema: PropertyDef?, clamped: Bool = true) -> Double {
        let low = schema?.min ?? 0, high = schema?.max ?? 100
        guard high > low else { return 0 }
        let share = (n - low) / (high - low)
        return clamped ? min(1, max(0, share)) : share
    }

    static let colors = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"]

    /// The colour a select value with none of its own is drawn in, the same
    /// one every time and never the fallback gray.
    static func autoColor(_ seed: String) -> String {
        var hash: UInt32 = 0
        for unit in seed.utf16 { hash = hash &* 31 &+ UInt32(unit) }
        return colors[1 + Int(hash % UInt32(colors.count - 1))]
    }

    /// The summary a table's foot or a group's heading shows for a column.
    static func summary(_ column: ViewColumn, _ function: String, _ value: Value?) -> String {
        guard let value, !value.isBlank else { return "—" }
        guard let n = value.number else { return value.cell }
        if function == "percent_checked" { return percent(n) }
        if ["count", "empty", "not_empty"].contains(function) { return plain(n) }
        if column.numberFormat != nil, !["stars", "progress", "ring"].contains(column.schema?.format ?? "") {
            return format(n, column.schema)
        }
        return plain(n)
    }

    static let summaryNames = ["count": "Count", "empty": "Empty", "not_empty": "Not empty", "percent_checked": "Checked",
                               "sum": "Sum", "avg": "Average", "min": "Min", "max": "Max"]

    /// The text of a cell that is not drawn as pills, stars or a bar.
    static func text(_ column: ViewColumn, _ value: Value?, decimals: Int = 0, now: Date = .now) -> String {
        let value = value ?? .null
        if let n = value.number {
            if column.numberFormat != nil { return format(n, column.schema) }
            if column.isPlainNumber { return fixed(n, decimals) }
        }
        if column.isDate, let date = Day.friendly(value, now: now) { return date }
        // A formula that works out to a day reads as one too.
        if ["rollup", "formula"].contains(column.schema?.type), let text = value.string, Day.exact(text) {
            return Day.friendly(text, now: now)
        }
        return value.cell
    }
}

// MARK: Names

enum Names {
    private static func words(_ key: String) -> String {
        key.replacingOccurrences(of: #"[_-]+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    /// How a property key reads as a label: `days_left` is "Days left". A key
    /// someone already cased keeps its casing.
    static func display(_ key: String) -> String {
        let words = words(key)
        return words.isEmpty ? key : words.prefix(1).uppercased() + words.dropFirst()
    }

    /// The same name in the middle of a sentence: "No due date".
    static func inline(_ key: String) -> String {
        let words = words(key)
        return words.isEmpty ? key : words
    }

    /// What one row of a collection is called: `tasks` is a "task",
    /// `habit-log` a "habit log entry".
    static func row(_ collection: String) -> String {
        var words = inline(collection).lowercased().split(separator: " ").map(String.init)
        guard let last = words.last else { return collection }
        let irregular = ["people": "person", "children": "child", "men": "man", "women": "woman"]
        var one = last
        if let known = irregular[last] { one = known }
        else if last.matches(#"[^aeiou]ies$"#) { one = last.dropLast(3) + "y" }
        else if last.matches(#"(ch|sh|x|ss)es$"#) { one = String(last.dropLast(2)) }
        else if last.hasSuffix("s") && !last.matches(#"(ss|us|is|news|series)$"#) { one = String(last.dropLast()) }
        else if last.matches(#"^(log|journal|diary|nutrition|training|reading|budget|content|income|inbox)$"#) { one = last + " entry" }
        words[words.count - 1] = one
        return words.joined(separator: " ")
    }

    static func rows(_ collection: String) -> String {
        let noun = row(collection)
        return noun.hasSuffix(" entry") ? noun.dropLast(" entry".count) + " entries" : inline(collection).lowercased()
    }

    /// The label of a button that adds a row: "New task", "New task in Doing".
    static func new(_ collection: String?, group: String? = nil) -> String {
        let noun = collection.map(row) ?? "row"
        return group.map { "New \(noun) in \($0)" } ?? "New \(noun)"
    }

    /// What an empty view says, in its rows' own words.
    static func empty(_ collection: String?, filtered: Bool) -> String {
        let rows = collection.map(rows) ?? "rows"
        return filtered ? "No \(rows) match these filters" : "No \(rows) yet"
    }

    /// Whether a filter narrows its rows. One that only ties them to the page
    /// they sit on (`project == @this`) scopes the view and does not.
    static func narrows(_ filter: String?, host: String = "") -> Bool {
        guard let filter = filter.map(Spec.unquoteDouble), !filter.trimmed.isEmpty else { return false }
        if filter.matches(#"\bor\b|[()]"#) { return true }
        let clauses = filter.replacingOccurrences(of: #"\s+and\s+"#, with: "\u{1}", options: [.regularExpression, .caseInsensitive])
        return clauses.split(separator: "\u{1}").contains { clause in
            guard let found = String(clause).trimmed.firstMatch(of: #/^[\w.-]+\s*==\s*(.+)$/#) else { return true }
            let value = Spec.unquote(String(found.1))
            return !(value == "@this" || (!host.trimmed.isEmpty && value == host.trimmed))
        }
    }
}

extension Spec {
    /// A whole value quoted for YAML: `filter: "project == @this"`.
    static func unquoteDouble(_ text: String) -> String {
        let value = text.trimmed
        return value.count >= 2 && value.hasPrefix("\"") && value.hasSuffix("\"") ? String(value.dropFirst().dropLast()) : value
    }
}

// MARK: Days

/// Days as the files write them, `2026-09-16`, on the phone's own calendar.
enum Day {
    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    /// Text that starts with a day.
    static func isDay(_ text: String) -> Bool { text.trimmed.matches(#"^\d{4}-\d{2}-\d{2}"#) }
    /// Text that is a day and nothing else.
    static func exact(_ text: String) -> Bool { text.matches(#"^\d{4}-\d{2}-\d{2}$"#) }
    /// The day a cell holds, or nothing.
    static func of(_ value: Value?) -> String? {
        guard let text = value?.string, text.count >= 10, exact(String(text.prefix(10))) else { return nil }
        return String(text.prefix(10))
    }

    /// A stored day, with its time when it has one. Nothing for a day that does not exist.
    static func date(_ text: String) -> Date? {
        guard let found = text.trimmed.firstMatch(of: #/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/#) else { return nil }
        let parts = DateComponents(year: Int(found.1), month: Int(found.2), day: Int(found.3),
                                   hour: found.4.flatMap { Int($0) } ?? 0, minute: found.5.flatMap { Int($0) } ?? 0)
        guard let date = calendar.date(from: parts) else { return nil }
        // 2026-02-31 rolls over into March: it is not a date.
        let back = calendar.dateComponents([.year, .month, .day], from: date)
        return back.year == parts.year && back.month == parts.month && back.day == parts.day ? date : nil
    }

    /// A day with an hour, written plainly: `2026-12-22T14:30`, with a space
    /// for the `T` or with seconds. One with a time zone is left to be typed.
    static func isTimed(_ text: String) -> Bool { text.matches(#"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$"#) }

    /// A day and an hour as `old` wrote its own: the same mark between them, and seconds if it had them.
    static func stamp(_ date: Date, like old: String = "") -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        let mark = old.count > 10 && Array(old)[10] == " " ? " " : "T"
        return text(date) + mark + String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0) + (old.count > 16 ? ":00" : "")
    }

    /// A run of days as a property holds it: one day has no end.
    static func span(_ start: String, _ end: String?) -> Value {
        guard let end, end > start else { return .map(["start": .text(start)]) }
        return .map(["start": .text(start), "end": .text(end)])
    }

    static func text(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    static func add(_ date: Date, days: Int) -> Date {
        calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: date)) ?? date
    }

    static func add(_ day: String, _ days: Int) -> String {
        number(day).map { from($0 + days) } ?? day
    }

    /// Whole days since 1 January 1970, by the calendar alone.
    static func number(_ day: String) -> Int? {
        guard let found = day.firstMatch(of: #/^(\d{4})-(\d{2})-(\d{2})/#),
              var year = Int(found.1), let month = Int(found.2), let date = Int(found.3) else { return nil }
        year -= month <= 2 ? 1 : 0
        let era = (year >= 0 ? year : year - 399) / 400
        let ofEra = year - era * 400
        let ofYear = (153 * (month > 2 ? month - 3 : month + 9) + 2) / 5 + date - 1
        return era * 146097 + ofEra * 365 + ofEra / 4 - ofEra / 100 + ofYear - 719468
    }

    static func from(_ number: Int) -> String {
        let shifted = number + 719468
        let era = (shifted >= 0 ? shifted : shifted - 146096) / 146097
        let ofEra = shifted - era * 146097
        let yearOfEra = (ofEra - ofEra / 1460 + ofEra / 36524 - ofEra / 146096) / 365
        let ofYear = ofEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let shiftedMonth = (5 * ofYear + 2) / 153
        let month = shiftedMonth < 10 ? shiftedMonth + 3 : shiftedMonth - 9
        return String(format: "%04d-%02d-%02d", yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, ofYear - (153 * shiftedMonth + 2) / 5 + 1)
    }

    static func between(_ first: String, _ last: String) -> Int {
        (number(last) ?? 0) - (number(first) ?? 0)
    }

    /// 0 for a Monday through 6 for a Sunday.
    static func weekday(_ day: String) -> Int {
        (((number(day) ?? 0) + 3) % 7 + 7) % 7
    }

    /// The Monday on or before a day.
    static func monday(_ day: String) -> String { add(day, -weekday(day)) }

    // The words a filter may use for a date (`@today`, `@monday-1`, `@month`):
    // a row added to a filtered view carries what the filter means.
    static func word(_ word: String, now: Date = .now) -> String? {
        guard let found = word.firstMatch(of: #/^@([A-Za-z]+)([+-]\d+)?$/#) else { return nil }
        let offset = found.2.flatMap { Int($0) } ?? 0
        let today = text(now)
        switch found.1.lowercased() {
        case "today", "date", "now": return add(today, offset)
        case "tomorrow": return add(today, 1 + offset)
        case "yesterday": return add(today, offset - 1)
        case "monday": return add(monday(today), offset * 7)
        case "sunday": return add(monday(today), offset * 7 + 6)
        case "month":
            let parts = calendar.dateComponents([.year, .month], from: now)
            let months = (parts.year ?? 0) * 12 + (parts.month ?? 1) - 1 + offset
            return String(format: "%04d-%02d", months / 12, months % 12 + 1)
        case "year": return String((calendar.dateComponents([.year], from: now).year ?? 0) + offset)
        default: return nil
        }
    }

    /// One seeded value: `@this` is the page the view sits on, a date word is
    /// that date, anything else is itself.
    static func seed(_ raw: String, here: String, now: Date = .now) -> String {
        let value = raw.trimmed
        if value.lowercased() == "@this" { return here }
        return word(value, now: now) ?? value
    }

    // MARK: As it reads

    private static func style(_ locale: Locale) -> Date.FormatStyle {
        Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    }

    private static func sameYear(_ date: Date, _ now: Date) -> Bool {
        calendar.component(.year, from: date) == calendar.component(.year, from: now)
    }

    /// "14 Dec", with the year only when it is another one.
    static func short(_ date: Date, now: Date = .now, locale: Locale = .current) -> String {
        let base = style(locale).day().month(.abbreviated)
        return date.formatted(sameYear(date, now) ? base : base.year())
    }

    /// "Monday, 14 December".
    static func long(_ date: Date, now: Date = .now, locale: Locale = .current) -> String {
        let base = style(locale).weekday(.wide).day().month(.wide)
        return date.formatted(sameYear(date, now) ? base : base.year())
    }

    /// A day and month with no year, for a place that already says the year.
    static func dayMonth(_ date: Date, locale: Locale = .current) -> String {
        date.formatted(style(locale).day().month(.abbreviated))
    }

    static func month(_ date: Date, wide: Bool = false, locale: Locale = .current) -> String {
        date.formatted(style(locale).month(wide ? .wide : .abbreviated).year())
    }

    /// A run of days sharing what it can: "8–14 Dec 2026".
    static func span(_ start: Date, _ end: Date, locale: Locale = .current) -> String {
        let style = Date.IntervalFormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        return style.day().month(.abbreviated).year().format(start..<end)
    }

    /// A stored date's text as it reads: `2026-09-16` is "16 Sep". Anything
    /// that is not a day comes back unchanged.
    static func friendly(_ text: String, now: Date = .now, locale: Locale = .current) -> String {
        guard let date = date(text) else { return text }
        let day = short(date, now: now, locale: locale)
        guard text.trimmed.matches(#"[T ]\d{2}:\d{2}"#) else { return day }
        return day + ", " + date.formatted(style(locale).hour().minute())
    }

    /// A date or a `{start, end}` range as it reads: "14 Sep → 21 Sep".
    static func friendly(_ value: Value, now: Date = .now, locale: Locale = .current) -> String? {
        if let text = value.string { return isDay(text) ? friendly(text, now: now, locale: locale) : nil }
        guard case .map = value, let range = value.range else { return nil }
        let start = friendly(range.start, now: now, locale: locale)
        guard let end = range.end, end != range.start else { return start }
        return start + " → " + friendly(end, now: now, locale: locale)
    }
}

// MARK: Cards

/// A column as a card sees it.
struct CardField: Equatable {
    var key: String
    var type: String?
    var date = false
    var computed = false
}

/// Which of a row's properties a card shows, and in what order. A card is a
/// summary, not the row: where it stands leads, then what decides what to do
/// next, and derived numbers and completion stamps come last.
enum Cards {
    /// Keys every note carries that say nothing about the row on a card.
    static let hidden: Set<String> = ["created", "updated", "modified", "tags", "type", "icon", "cover", "parent", "id", "$body", "pack"]
    private static let pills: Set<String> = ["status", "select", "multi_select", "person"]
    private static let done = #"^(done|complete|completed|closed|cancell?ed|dropped|archived|finished)$"#

    static func isStatus(_ field: CardField) -> Bool {
        field.type == "status" || (field.key.lowercased() == "status" && (field.type == nil || pills.contains(field.type ?? "")))
    }

    /// A field that holds a day something is due by.
    static func isDue(_ field: CardField) -> Bool { field.date && field.key.matches(#"(^|_)(due|deadline)(_|$)"#) }

    private static func tier(_ field: CardField) -> Int {
        if isStatus(field) { return 0 }
        if field.key.matches(#"^(completed|completed_on|completed_at|done_on|finished|finished_on|closed|closed_on)$"#) { return 6 }
        if field.key.matches(#"^(priority|prio|importance|urgency)$"#) { return 1 }
        if isDue(field) { return 2 }
        if field.computed { return 5 }
        if let type = field.type, pills.contains(type) { return 3 }
        return 4
    }

    /// Most useful first. Fields of one kind keep the view's order.
    static func rank(_ fields: [CardField]) -> [CardField] {
        fields.enumerated().sorted { (tier($0.element), $0.offset) < (tier($1.element), $1.offset) }.map(\.element)
    }

    /// The field shown beside a card's title: the status, unless the view is
    /// grouped by it and the heading already says so.
    static func lead(_ fields: [CardField], group: String? = nil) -> CardField? {
        fields.first { isStatus($0) && $0.key != group }
    }

    /// A status that means the work is over.
    static func isDone(_ status: String) -> Bool { status.trimmed.matches(done) }

    /// A due day that has passed on a row that is not finished.
    static func isOverdue(_ day: String, today: String, status: String = "") -> Bool {
        day.matches(#"^\d{4}-\d{2}-\d{2}"#) && String(day.prefix(10)) < today && !isDone(status)
    }

    static func daysOverdue(_ day: String, today: String, status: String = "") -> Int {
        isOverdue(day, today: today, status: status) ? Day.between(day, today) : 0
    }

    static func late(_ days: Int) -> String { "\(days) \(days == 1 ? "day" : "days") late" }

    /// A count of days to a deadline, which repeats a due date already shown.
    static func isDaysLeft(_ field: CardField) -> Bool {
        field.key.matches(#"^days?[_ -]?(left|until|remaining|to[_ -]?go)$"#)
    }

    /// The properties a card shows under its title. A view that names its
    /// columns chose them; otherwise the most useful few.
    static func fields(_ table: ViewTable, spec: String, without: [String], most: Int) -> [ViewColumn] {
        let columns = table.columns.filter { !without.contains($0.key) && !["$body", "id", "cover"].contains($0.key) }
        if Spec.peek(spec, "columns") != nil { return columns }
        let ranked = rank(columns.filter { !hidden.contains($0.key) }.map(\.card)).prefix(most)
        return ranked.compactMap { field in columns.first { $0.key == field.key } }
    }

    /// Whether a card shows a field for a row: it has a value, and not one the title already says.
    static func shows(_ column: ViewColumn, _ row: ViewRow, title: String) -> Bool {
        guard let value = row.cells[column.key], !value.isBlank else { return false }
        return column.key == title || value.cell.trimmed != (row.cells[title] ?? .null).cell.trimmed
    }

    /// The status column a row's "done" is read from, when the view shows one.
    static func statusKey(_ columns: [ViewColumn]) -> String? { lead(columns.map(\.card))?.key }

    /// How many days late a row is by this column's due day. Only judged when
    /// the view shows the row's status: a list of finished work is not late.
    static func late(_ column: ViewColumn, _ row: ViewRow, status: String?, today: String) -> Int {
        guard let status, isDue(column.card) else { return 0 }
        return daysOverdue((row.cells[column.key] ?? .null).input, today: today, status: (row.cells[status] ?? .null).input)
    }
}

// MARK: Stat tiles

/// What a stat tile says beyond its number: its unit, and for a change which
/// way it went and whether that is good. The computer returns the number; the
/// rest is read from the tile's own entry in the view.
enum Tiles {
    typealias Entry = [String: String]
    enum Sense { case up, down }
    enum Tone { case good, bad, flat }

    static func label(_ entry: Entry) -> String {
        for key in ["label", "field", "expr", "agg"] {
            if let text = entry[key], !text.isEmpty { return text.trimmed }
        }
        return "Stat"
    }

    /// "vs last month", "Change", "Growth", "Δ weight".
    static func isChange(_ label: String) -> Bool {
        label.trimmed.matches(#"^(vs\.?|versus)\s|\b(change|growth|delta|difference)\b|[Δ±]"#)
    }

    /// Whether a tile is a change, and which way is good.
    static func sense(_ entry: Entry?, label: String) -> Sense? {
        switch entry?["delta"]?.trimmed.lowercased() {
        case "false", "no", "none": return nil
        case "down", "invert", "inverted", "lower": return .down
        case "true", "yes", "up", "higher": return .up
        default: return isChange(label) ? .up : nil
        }
    }

    static func delta(_ n: Double, _ sense: Sense) -> (glyph: String, tone: Tone) {
        guard n.isFinite, n != 0 else { return ("", .flat) }
        return (n > 0 ? "▲" : "▼", (n > 0) == (sense == .up) ? .good : .bad)
    }

    /// A currency symbol goes before the number, a word after it.
    static func unitLeads(_ unit: String) -> Bool {
        unit.trimmed.range(of: #"^[^\p{L}\d\s]{1,3}$"#, options: .regularExpression) != nil
    }

    /// The unit of each tile, by label: its own, else its field's. A formula
    /// over other tiles takes the unit they share in the same format.
    static func units(_ entries: [Entry], source: String, schema: (String, String) -> String?,
                      format: (String) -> String? = { _ in nil }) -> [String: String] {
        func shown(_ entry: Entry) -> String { format(label(entry)) ?? entry["format"] ?? "" }
        var result: [String: String] = [:]
        var byFormat: [String: Set<String>] = [:]
        for entry in entries {
            var unit = entry["unit"]?.trimmed
            if unit?.isEmpty != false, entry["expr"] == nil {
                unit = schema(entry["source"].flatMap { $0.isEmpty ? nil : $0 } ?? source, entry["field"].flatMap { $0.isEmpty ? nil : $0 } ?? "title")
            }
            guard let unit, !unit.isEmpty else { continue }
            result[label(entry)] = unit
            byFormat[shown(entry), default: []].insert(unit)
        }
        for entry in entries where entry["expr"] != nil && result[label(entry)] == nil {
            let kind = shown(entry)
            if !kind.isEmpty, kind != "percent", let shared = byFormat[kind], shared.count == 1 { result[label(entry)] = shared.first }
        }
        return result
    }

    private static func key(_ label: String) -> String {
        label.trimmed.lowercased().replacingOccurrences(of: #"[^\p{L}\p{N}]+"#, with: "_", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "_"))
    }

    /// A comparison's label with the measure it compares: "vs last month" over
    /// `(spent - last_month) / last_month` reads "Spent vs last month".
    static func changeLabel(_ entry: Entry?, label: String, entries: [Entry]) -> String {
        guard let entry, let expr = entry["expr"], label.trimmed.matches(#"^(vs\.?|versus)\s"#) else { return label }
        var shown: [String: String] = [:]
        for other in entries where other != entry && Self.label(other) != label && other["hidden"] != "true" {
            shown[key(Self.label(other))] = Self.label(other)
        }
        for word in expr.all(#"[\p{L}_][\p{L}\p{N}_]*"#) {
            if let hit = shown[word.lowercased()] { return hit + " " + label.trimmed }
        }
        return label
    }

    /// How many tiles go to a row: two on a narrow page so a figure and a
    /// two-line label fit, three when there are exactly three, and on a wide
    /// one as many as fit, evened out so no row is left with a hole.
    static func columns(width: Double, count: Int) -> Int {
        guard count > 1, width > 0 else { return 1 }
        if width < 420 { return count == 3 ? 3 : 2 }
        let fit = max(1, min(count, Int((width + 12) / 144)))
        let rows = Int((Double(count) / Double(fit)).rounded(.up))
        return Int((Double(count) / Double(rows)).rounded(.up))
    }

    /// A tile's figure in its format. A change is written without its sign:
    /// the arrow beside it says which way.
    static func text(_ stat: Stat, unsigned: Bool = false, now: Date = .now, locale: Locale = .current) -> String {
        guard let value = stat.value else { return Day.isDay(stat.text) ? Day.friendly(stat.text, now: now, locale: locale) : stat.text }
        let n = unsigned ? abs(value) : value
        switch stat.format {
        case "percent", "progress", "ring": return Figures.percent(n, locale: locale)
        case "currency": return Figures.number(n, 2, 2, locale: locale)
        case "integer": return Figures.number(n, 0, 0, locale: locale)
        case "decimal": return Figures.number(n, 1, 1, locale: locale)
        default: return Figures.number(n, 0, 2, locale: locale)
        }
    }
}
