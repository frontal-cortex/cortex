import Foundation

// A collection is a folder of notes, one per row. The computer answers every
// query (filter, sort, group, formula, summary) with `run_view`, `run_chart`,
// `run_stats` and `run_tracker`, as it does for the desktop and the browser:
// the phone sends the same view text and draws what comes back.

// MARK: What the computer answers

struct SelectOption: Codable, Equatable {
    var name: String
    var color: String?
}

/// A property as its collection's schema file declares it.
struct PropertyDef: Codable, Equatable {
    var name: String
    var type: String
    var options: [SelectOption]?
    var collection, relation, property, function, from, expr, format, unit, auto: String?
    var min, max: Double?
}

struct ViewColumn: Decodable, Equatable, Identifiable {
    var key: String
    /// What the values look like: text, number, bool, date, list or date_range.
    var ty: String
    var schema: PropertyDef?
    var id: String { key }
}

struct ViewRow: Decodable, Equatable, Identifiable {
    var id: String
    /// Every field of the row, whatever columns the view shows.
    var cells: [String: Value]
}

struct ViewGroup: Decodable, Equatable {
    var key: String
    var label: String
    var rowIds: [String]
    var summary: [String: Value]?
}

struct ViewTable: Decodable, Equatable {
    var name: String
    var columns: [ViewColumn]
    var allColumns: [String]
    var rows: [ViewRow]
    var summary: [String: Value]?
    var summaryFunctions: [String: String]?
    var groups: [ViewGroup]?
}

struct ChartPoint: Decodable, Equatable {
    var x: String
    /// Nothing when a smallest or largest had no numbers to compare.
    var y: Double?
    /// A sum of nothing arrives as -0, which would be written "-0": adding 0 drops the sign.
    var value: Double { (y ?? 0) + 0 }
}

struct ChartSeries: Decodable, Equatable {
    var name: String
    var points: [ChartPoint]
}

struct ChartResult: Decodable, Equatable {
    var chartType: String
    var xLabel: String
    var yLabel: String
    var points: [ChartPoint]
    var series: [ChartSeries]
    var stack: Bool
    var labels: String
    var legend: Bool
    var height: String
}

struct Stat: Decodable, Equatable {
    var label: String
    var value: Double?
    var text: String
    var format: String?
    var error: String?
}

struct StatsResult: Decodable, Equatable {
    var stats: [Stat]
}

struct TrackerItem: Decodable, Equatable, Identifiable {
    var id: String
    var title: String
    var icon: String?
    var color: String?
    var frequency: String
    var target: Int
    /// done, missed, pending, free, off or future, one for each of the days.
    var cells: [String]
    var currentStreak: Int
    var longestStreak: Int
    var streakUnit: String
    var weekDone: Int
    var rangeDone: Int
    var rangeExpected: Int
}

struct TrackerDay: Decodable, Equatable {
    var date: String
    var done: Int
    var expected: Int
    var perfect: Bool
    var logId: String?
}

struct TrackerResult: Decodable, Equatable {
    var range: String
    var anchor: String
    var start: String
    var end: String
    /// The computer's day, which is the one its streaks are counted to.
    var today: String
    var logSource: String
    var dateField: String
    var doneField: String
    var items: [TrackerItem]
    var days: [TrackerDay]
}

// MARK: Cells

extension Value {
    /// A number, or text that reads as one.
    var number: Double? {
        switch self {
        case .number(let n): let d = NSDecimalNumber(decimal: n).doubleValue; return d.isFinite ? d : nil
        case .floating(let n): return n.isFinite ? n : nil
        case .text(let s): return s.trimmed.isEmpty ? nil : Double(s.trimmed).flatMap { $0.isFinite ? $0 : nil }
        default: return nil
        }
    }

    var list: [String]? {
        guard case .list(let items) = self else { return nil }
        return items.map(\.input)
    }

    /// A day, or a run of days written as `{start, end}`.
    var range: (start: String, end: String?)? {
        if case .map(let map) = self, let start = map["start"]?.string {
            let end = map["end"]?.string
            return (start, end?.isEmpty == false ? end : nil)
        }
        if let text = string, Day.isDay(text) { return (String(text.prefix(10)), nil) }
        return nil
    }

    /// The text an editor starts from: nothing for an empty cell.
    var input: String {
        switch self {
        case .null: return ""
        case .text(let s): return s
        case .flag(let b): return b ? "true" : "false"
        case .number(let n): return "\(n)"
        case .floating(let n): return Figures.written(n)
        case .list(let items): return items.map(\.input).joined(separator: ", ")
        case .map:
            guard let range else { return "" }
            return range.end.map { $0 == range.start ? range.start : "\(range.start) → \($0)" } ?? range.start
        }
    }

    var isBlank: Bool { input.trimmed.isEmpty }

    /// The text a cell reads as when nothing more fitting is known about it.
    var cell: String {
        switch self {
        case .flag(let b): return b ? "Yes" : "No"
        default: return isBlank ? "—" : input
        }
    }
}

extension ViewColumn {
    private var type: String? { schema?.type }

    /// Drawn as coloured pills. The far side of a relation is worked out, so it is not one.
    var isSelect: Bool {
        ["select", "status", "multi_select", "person"].contains(type) || (type == "relation" && schema?.from == nil)
    }
    var isMulti: Bool { type == "multi_select" || type == "relation" }
    var isRelation: Bool { type == "relation" }
    /// Worked out by the computer when the row is read, never typed in.
    var isComputed: Bool {
        ["rollup", "formula", "created_time", "created_by", "edited_time", "edited_by"].contains(type)
            || (type == "relation" && schema?.from != nil)
    }
    var isRange: Bool { type == "date_range" || (schema == nil && ty == "date_range") }
    var isNumeric: Bool { ["number", "rollup", "formula"].contains(type) || (type == nil && ty == "number") }
    var isDate: Bool { ty == "date" || ["date", "date_range", "created_time", "edited_time"].contains(type) }
    var isBool: Bool { ty == "bool" || type == "checkbox" }

    /// The way a number is shown, when the schema names one the views draw.
    var numberFormat: String? {
        guard let format = schema?.format, Figures.formats.contains(format) else { return nil }
        return format
    }
    var isPlainNumber: Bool { numberFormat == nil && (ty == "number" || type == "number") }
    /// A column of figures sits on the right so its digits line up.
    var alignsRight: Bool {
        let numeric = ty == "number" || type == "number" || (["rollup", "formula"].contains(type) && numberFormat != nil)
        return numeric && !["progress", "ring", "stars"].contains(schema?.format ?? "")
    }

    var card: CardField {
        CardField(key: key, type: type, date: isDate, computed: isComputed)
    }

    /// The colour a select value is drawn in: its option's, else one of its own.
    func color(of value: String) -> String {
        schema?.options?.first { $0.name == value }?.color ?? Figures.autoColor(value)
    }
}

extension ViewTable {
    func column(_ key: String?) -> ViewColumn? { columns.first { $0.key == key } }

    var titleField: String { columns.contains { $0.key == "title" } ? "title" : "id" }

    func title(of row: ViewRow) -> String {
        let text = (row.cells["title"] ?? .null).input.trimmed
        return text.isEmpty ? row.id : text
    }

    /// The decimals each column of plain numbers is written with.
    var decimals: [String: Int] {
        var result: [String: Int] = [:]
        for column in columns where column.isPlainNumber {
            result[column.key] = Figures.columnDecimals(rows.map { $0.cells[column.key] ?? .null })
        }
        return result
    }

    struct Section: Equatable, Identifiable {
        var key: String
        var label: String
        var rows: [ViewRow]
        var summary: [String: Value]?
        var id: String { key }
    }

    /// The sections of a grouped view, in the order the computer gives them:
    /// a select's options in their order, a date's buckets newest first. Rows
    /// with no value are the last section, keyed `—`.
    func sections(by field: String) -> [Section] {
        if let groups, !groups.isEmpty {
            let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            return groups.map { group in
                Section(key: group.key.isEmpty ? "—" : group.key, label: group.label,
                        rows: group.rowIds.compactMap { byID[$0] }, summary: group.summary)
            }.filter { !$0.rows.isEmpty }
        }
        var found: [String: [ViewRow]] = [:]
        for row in rows {
            let value = (row.cells[field] ?? .null).input
            found[value.isEmpty ? "—" : value, default: []].append(row)
        }
        let options = column(field)?.schema?.options?.map(\.name) ?? []
        let keys = options.filter { found[$0] != nil }
            + found.keys.filter { $0 != "—" && !options.contains($0) }.sorted()
            + (found["—"] == nil ? [] : ["—"])
        return keys.map { Section(key: $0, label: $0, rows: found[$0] ?? []) }
    }

    /// The rows a search leaves: every word is somewhere in the row.
    func searching(_ query: String) -> ViewTable {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty else { return self }
        var result = self
        result.rows = rows.filter { row in
            let text = (["title"] + columns.map(\.key) + ["$body"]).map { (row.cells[$0] ?? .null).input }
                .joined(separator: "\n").lowercased()
            return words.allSatisfy { text.contains($0) }
        }
        return result
    }
}

// MARK: Views as they are written

/// The text of one view: `key: value` lines, as a `cortex-view` block holds
/// them. The computer parses it; the phone only reads the few keys that say
/// how to draw.
enum Spec {
    static func peek(_ spec: String, _ key: String) -> String? {
        for line in spec.components(separatedBy: "\n") where line.hasPrefix(key + ":") {
            let value = line.dropFirst(key.count + 1).trimmingCharacters(in: .whitespaces)
            if !value.isEmpty { return value }
        }
        return nil
    }

    /// A value with the quotes YAML allows around it taken off.
    static func plain(_ spec: String, _ key: String) -> String? {
        peek(spec, key).map(unquote)
    }

    static func unquote(_ text: String) -> String {
        let value = text.trimmingCharacters(in: .whitespaces)
        guard value.count >= 2, let first = value.first, first == value.last, first == "\"" || first == "'" else { return value }
        return String(value.dropFirst().dropLast())
    }

    static func set(_ spec: String, _ key: String, _ value: String) -> String {
        var lines = spec.components(separatedBy: "\n").filter { !$0.trimmed.isEmpty }
        if let index = lines.firstIndex(where: { $0.hasPrefix(key + ":") }) { lines[index] = "\(key): \(value)" }
        else { lines.append("\(key): \(value)") }
        return lines.joined(separator: "\n") + "\n"
    }

    static func type(_ spec: String) -> String { plain(spec, "type") ?? "table" }
    static func source(_ spec: String) -> String { plain(spec, "source") ?? "" }

    /// The collection a source names, or nothing for a table kept in a file.
    static func collection(_ source: String) -> String? {
        guard source.hasPrefix("collections/") else { return nil }
        return source.dropFirst("collections/".count).split(separator: "/").first.map(String.init)
    }

    /// `@this` in a filter is the page the view sits on. The computer looks
    /// its title up from the path sent beside the view.
    static func here(_ spec: String, path: String) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        guard spec.contains("@this"), let data = try? encoder.encode(path),
              let quoted = String(data: data, encoding: .utf8) else { return spec }
        return spec.trimmingCharacters(in: .newlines) + "\nthis: \(quoted)\n"
    }

    /// What a new row needs to belong to a filtered view: `status == 'reading'`
    /// gives it that status, `date == @today` today's date.
    static func seed(_ spec: String, here: String = "", now: Date = .now) -> [String: String] {
        guard let filter = peek(spec, "filter"),
              filter.range(of: #"\bor\b"#, options: [.regularExpression, .caseInsensitive]) == nil else { return [:] }
        var seed: [String: String] = [:]
        let clauses = filter.replacingOccurrences(of: #"\band\b"#, with: "\u{1}", options: [.regularExpression, .caseInsensitive])
        for clause in clauses.split(separator: "\u{1}") {
            guard let found = String(clause).trimmed.firstMatch(of: #/^([A-Za-z_$][\w$]*)\s*==?\s*(.+)$/#) else { continue }
            let value = String(found.2).replacingOccurrences(of: #"^['"]|['"]$"#, with: "", options: .regularExpression)
            seed[String(found.1)] = Day.seed(value, here: here, now: now)
        }
        return seed
    }
}

/// One named view of a collection, kept in its page's frontmatter.
struct SavedView: Equatable {
    var name: String
    var type: String
    /// Every other option, as the text its line carries.
    var options: [String: String] = [:]

    /// What a collection with no views of its own shows.
    static let starters = [SavedView(name: "Table", type: "table"),
                           SavedView(name: "Board", type: "board", options: ["group": "status"])]

    private static let order = ["filter", "sort", "columns", "group", "bucket", "date", "mode", "limit", "summary", "widths",
                                "layout", "size", "x", "y", "agg", "chartType", "series", "stack", "labels", "legend", "height",
                                "log", "done", "range", "start", "end", "stats"]

    static func parse(_ frontmatter: [String: Value]) -> [SavedView] {
        guard case .list(let items) = frontmatter["views"] else { return [] }
        return items.compactMap { item in
            guard case .map(let map) = item, let type = map["type"]?.string else { return nil }
            var view = SavedView(name: map["name"]?.string ?? type, type: type)
            for (key, value) in map where key != "name" && key != "type" {
                if let text = text(key, value) { view.options[key] = text }
            }
            return view
        }
    }

    /// A list of names, a map of field to function, the tiles of a stats
    /// view, or a plain value: each in the one-line form a view's text uses.
    private static func text(_ key: String, _ value: Value) -> String? {
        switch (key, value) {
        case ("sort", .list(let items)), ("columns", .list(let items)):
            let names = items.compactMap(\.string)
            return names.isEmpty ? nil : "[" + names.joined(separator: ", ") + "]"
        case ("summary", .map(let map)), ("widths", .map(let map)):
            let pairs = map.keys.sorted().compactMap { key -> String? in
                let text = map[key]?.input ?? ""
                return key.isEmpty || text.isEmpty ? nil : "\(key): \(text)"
            }
            return pairs.isEmpty ? nil : "{" + pairs.joined(separator: ", ") + "}"
        case ("stats", .list(let items)):
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            guard !items.isEmpty, let data = try? encoder.encode(items) else { return nil }
            return String(data: data, encoding: .utf8)
        case (_, .text(let text)): return text.isEmpty ? nil : text
        case (_, .number), (_, .floating), (_, .flag): return value.input
        default: return nil
        }
    }

    func spec(source: String) -> String {
        let keys = options.keys.sorted {
            let a = Self.order.firstIndex(of: $0) ?? Self.order.count, b = Self.order.firstIndex(of: $1) ?? Self.order.count
            return a == b ? $0 < $1 : a < b
        }
        return keys.reduce("source: \(source)\ntype: \(type)\n") { $0 + "\($1): \(options[$1] ?? "")\n" }
    }

    /// The tiles of a stats view, every value as text.
    var stats: [[String: String]] {
        guard let data = options["stats"]?.data(using: .utf8),
              let items = try? JSONDecoder().decode([[String: Value]].self, from: data) else { return [] }
        return items.map { $0.compactMapValues { value in
            switch value {
            case .text, .number, .floating, .flag: return value.input
            default: return nil
            }
        } }
    }
}

// MARK: Rows

enum Row {
    /// The note behind a row, or nothing when the source is not a collection.
    static func path(_ source: String, _ id: String) -> String? {
        guard let collection = Spec.collection(source) else { return nil }
        return "collections/\(collection)/\(id).md"
    }

    /// The row a note is: not the collection's own page nor a row template.
    static func of(_ path: String) -> (source: String, id: String)? {
        guard let found = path.firstMatch(of: #/^collections\/([^\/]+)\/([^\/]+)\.md$/#), !found.2.hasPrefix("_") else { return nil }
        return ("collections/" + found.1, String(found.2))
    }

    /// The collection whose own page this note is.
    static func page(_ path: String) -> String? {
        path.firstMatch(of: #/^collections\/([^\/]+)\/_index\.md$/#).map { String($0.1) }
    }

    static func newID(_ now: Date = .now) -> String {
        "row-" + String(Int(now.timeIntervalSince1970 * 1000), radix: 36)
    }
}

// MARK: Buttons

/// A `cortex-button` block: one action a person presses.
struct ButtonSpec: Equatable {
    var label = ""
    var action = "add-row"
    var collection, template, target, view, item, url: String?
    var values: [String: String] = [:]
    var open = false
    /// Keys the block wrote that no button reads.
    var unknown: [String] = []

    static let actions = ["add-row", "open", "log", "set", "url"]
    var known: Bool { Self.actions.contains(action) }

    static func parse(_ text: String) -> ButtonSpec {
        var spec = ButtonSpec()
        let lines = text.replacingOccurrences(of: "\r", with: "").components(separatedBy: "\n")
        var i = 0
        while i < lines.count {
            let line = lines[i]
            i += 1
            guard !line.trimmed.isEmpty, !line.trimmed.hasPrefix("#"), line.first?.isWhitespace == false,
                  let found = line.firstMatch(of: #/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/#) else { continue }
            let key = String(found.1), raw = String(found.2), value = Spec.unquote(raw)
            switch key {
            case "values":
                if raw.trimmed.hasPrefix("{") { spec.values = flow(raw); continue }
                while i < lines.count, lines[i].first?.isWhitespace == true, !lines[i].trimmed.isEmpty {
                    if let pair = lines[i].trimmed.firstMatch(of: #/^([^:]+):\s*(.*)$/#) {
                        spec.values[String(pair.1).trimmed] = Spec.unquote(String(pair.2))
                    }
                    i += 1
                }
            case "label": spec.label = value
            case "action": spec.action = value
            case "collection":
                spec.collection = value.replacingOccurrences(of: #"^collections/|/$"#, with: "", options: .regularExpression)
            case "template": spec.template = value
            case "open": spec.open = value == "true" || value == "yes"
            case "target": spec.target = value
            case "view": spec.view = value
            case "item": spec.item = value
            case "url": spec.url = value
            default: spec.unknown.append(key)
            }
        }
        return spec
    }

    /// `{a: 1, b: "two, words"}` as a map. A comma inside quotes is kept.
    private static func flow(_ text: String) -> [String: String] {
        let inner = text.trimmed.replacingOccurrences(of: #"^\{|\}$"#, with: "", options: .regularExpression)
        var parts: [String] = [], current = "", quote: Character?
        for character in inner {
            if let open = quote {
                current.append(character)
                if character == open { quote = nil }
            } else if character == "\"" || character == "'" {
                quote = character
                current.append(character)
            } else if character == "," {
                parts.append(current)
                current = ""
            } else { current.append(character) }
        }
        if !current.trimmed.isEmpty { parts.append(current) }
        var result: [String: String] = [:]
        for part in parts {
            guard let colon = part.firstIndex(of: ":") else { continue }
            let key = part[..<colon].trimmingCharacters(in: .whitespaces)
            if !key.isEmpty { result[key] = Spec.unquote(String(part[part.index(after: colon)...])) }
        }
        return result
    }

    /// `{{today}}`, `{{today+7}}`, `{{date}}`, `{{time}}` and `{{this}}` in a
    /// value, as of the press. Anything else is left for the row's template.
    static func expand(_ value: String, now: Date = .now, here: String = "") -> String {
        var result = value
        while let found = result.firstMatch(of: #/\{\{\s*(?i:today|date)(?:\s*([+-])\s*(\d+))?\s*\}\}/#) {
            let days = (found.1 == "-" ? -1 : 1) * (found.2.flatMap { Int($0) } ?? 0)
            result.replaceSubrange(found.range, with: Day.text(Day.add(now, days: days)))
        }
        let time = Calendar.current.dateComponents([.hour, .minute], from: now)
        result = result.replacingOccurrences(of: #"\{\{\s*time\s*\}\}"#, with: String(format: "%02d:%02d", time.hour ?? 0, time.minute ?? 0),
                                             options: [.regularExpression, .caseInsensitive])
        return result.replacingOccurrences(of: #"\{\{\s*this\s*\}\}"#, with: here, options: [.regularExpression, .caseInsensitive])
    }

    func fields(now: Date = .now, here: String = "") -> [String: String] {
        values.mapValues { Self.expand($0, now: now, here: here) }
    }

    /// What pressing it does, in a line.
    var summary: String {
        switch action {
        case "add-row":
            return "Adds a row to \(collection ?? "?")" + (template.map { " from \($0)" } ?? "") + (open ? ", then opens it" : "")
        case "open":
            return collection.map { "Opens \($0)" + (view.map { " · \($0)" } ?? "") } ?? "Opens \(target ?? "?")"
        case "log": return "Ticks \(item ?? "?") today in \(collection ?? "?")"
        case "set":
            let pairs = values.keys.sorted().map { "\($0) = \(values[$0] ?? "")" }.joined(separator: ", ")
            return "Sets \(pairs.isEmpty ? "?" : pairs) on this row"
        case "url": return url ?? "?"
        default: return "Unknown action “\(action)”"
        }
    }

    /// Why the button cannot be pressed as written, if it cannot.
    func problem(on path: String) -> String? {
        switch action {
        case "add-row": return collection == nil ? "This button names no collection." : nil
        case "open": return collection == nil && target == nil ? "This button names nothing to open." : nil
        case "log": return collection == nil || item == nil ? "A log button needs a collection and an item." : nil
        case "set":
            if Row.of(path) == nil { return "Set works on a collection row’s page." }
            return values.isEmpty ? "This button sets nothing." : nil
        case "url":
            guard let url, let scheme = URL(string: url)?.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else {
                return "Only http, https and mailto links open from a button."
            }
            return nil
        default: return "Unknown action “\(action)”."
        }
    }
}

// MARK: Properties

/// One property of a row as its page shows it: what the schema says it is,
/// or what its value looks like when no schema names it.
struct Property: Equatable, Identifiable {
    var key: String
    var type: String
    var def: PropertyDef?
    var value: Value
    var id: String { key }

    var options: [SelectOption] { def?.options ?? [] }
    var computed: Bool {
        ["rollup", "formula", "created_time", "created_by", "edited_time", "edited_by"].contains(type)
            || (type == "relation" && def?.from != nil)
    }
    /// Nothing typed in: a box left unticked is a value, not a gap.
    var empty: Bool {
        if case .flag = value { return false }
        if case .list(let items) = value { return items.isEmpty }
        return value.isBlank
    }

    /// Keys that say what the note is, not what the row holds. The page shows
    /// the title, the tags and the day it was made in its own heading.
    static let hidden: Set<String> = ["title", "type", "icon", "cover", "views", "parent", "width", "pack", "tags", "created"]

    /// A name that says the property holds a day: `due`, `start_date`, `renewed_on`.
    static func dated(_ key: String) -> Bool {
        key.matches(#"(^|_)(due|deadline|date|birthday|anniversary|scheduled|expires|expiry)(_|$)|_on$"#)
    }

    /// The values the other rows hold for a property, the commonest first:
    /// what a choice is made from when no list of options was declared. A
    /// value held once is somebody's sentence, not a choice, so only values
    /// held by two rows or more are offered, and only when they are few.
    static func seen(_ key: String, in rows: [ViewRow], limit: Int = 12) -> [String] {
        var counts: [String: Int] = [:]
        var order: [String] = []
        for row in rows {
            let value = row.cells[key] ?? .null
            for name in value.list ?? [value.input] {
                let name = name.trimmed
                guard !name.isEmpty, name.count <= 40, !name.contains(where: \.isNewline) else { continue }
                if counts[name] == nil { order.append(name) }
                counts[name, default: 0] += 1
            }
        }
        let shared = order.filter { (counts[$0] ?? 0) > 1 }
        guard !shared.isEmpty, shared.count <= limit else { return [] }
        return shared.enumerated().sorted { a, b in
            let (x, y) = (counts[a.element] ?? 0, counts[b.element] ?? 0)
            return x == y ? a.offset < b.offset : x > y
        }.map(\.element)
    }

    /// The type a value has when nothing declares one.
    static func infer(_ value: Value) -> String {
        switch value {
        case .list: return "multi_select"
        case .map: return value.range == nil ? "text" : "date_range"
        case .flag: return "checkbox"
        case .number, .floating: return "number"
        case .text(let text): return Day.isDay(text) ? "date" : "text"
        case .null: return "text"
        }
    }

    /// A row's properties: the schema's in its order, then every other key
    /// the note carries. `columns` are the collection's, as the computer
    /// reads them: they carry the schema, and for a key with no schema and no
    /// value yet, what the other rows hold there. `cells` are this row's as
    /// the computer worked them out, which is where a formula's value is.
    static func list(_ frontmatter: [String: Value], columns: [ViewColumn] = [], cells: [String: Value] = [:]) -> [Property] {
        var result: [Property] = []
        for column in columns {
            guard let def = column.schema else { continue }
            let worked = ["rollup", "formula"].contains(def.type) || (def.type == "relation" && def.from != nil)
                || def.type.hasSuffix("_time") || def.type.hasSuffix("_by")
            result.append(Property(key: column.key, type: def.type, def: def,
                                   value: (worked ? cells[column.key] : frontmatter[column.key]) ?? .null))
        }
        for key in frontmatter.keys.sorted() where !hidden.contains(key) && !result.contains(where: { $0.key == key }) {
            let value = frontmatter[key] ?? .null
            var type = infer(value)
            if value == .null, let seen = columns.first(where: { $0.key == key })?.ty {
                type = ["number": "number", "bool": "checkbox", "date": "date", "list": "multi_select", "date_range": "date_range"][seen] ?? "text"
            }
            // Empty, with nothing to say what it holds but its name: `due` is a day.
            if value == .null, type == "text", dated(key) { type = "date" }
            result.append(Property(key: key, type: type, def: nil, value: value))
        }
        return result
    }

    /// What typed text is written as, or nothing when a number was asked
    /// for and this is not one. Nothing typed keeps the key, empty, so a row
    /// made from a template still lists the property afterwards.
    func typed(_ text: String) -> Value? {
        var entry = text.trimmed
        if entry.isEmpty { return .null }
        if type == "number" {
            // 84,5 is 84.5 where the keyboard's decimal mark is a comma.
            if !entry.contains("."), entry.filter({ $0 == "," }).count == 1 { entry = entry.replacingOccurrences(of: ",", with: ".") }
            guard entry.wholeMatch(of: #/-?\d*\.?\d+/#) != nil else { return nil }
            return Decimal(string: entry, locale: Locale(identifier: "en_US_POSIX")).map(Value.number)
        }
        // With no schema and nothing there yet, text that is a number is one,
        // as it would be written by hand in the file.
        if def == nil, value == .null, entry.wholeMatch(of: #/-?(0|[1-9]\d*)(\.\d+)?/#) != nil,
           let number = Decimal(string: entry, locale: Locale(identifier: "en_US_POSIX")) {
            return .number(number)
        }
        if type == "multi_select" || type == "relation" || type == "files" {
            return .list(entry.split(separator: ",").map { .text(String($0).trimmed) }.filter { $0 != .text("") })
        }
        return .text(entry)
    }
}
