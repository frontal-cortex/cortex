import Foundation

// The calendar of the whole vault: everything that belongs to a day. A note
// or a row is on a day when it was logged that day, when any date written on
// it is that day or a range covering it, when it is that day's journal note,
// or when an open task is due on it. The computer works that out
// (`read_calendar`, crates/cortex-core/src/calendar.rs); this keeps what it
// answered, turns the months and says how a day reads.

/// One thing on one day.
struct DayItem: Decodable, Equatable, Identifiable {
    /// The note or the row to open.
    var path: String
    var title: String
    /// What it is filed under, as a person reads it: a collection's own
    /// title, "Journal", "Notes" or "Tasks".
    var group: String
    /// The collection's folder, for a row.
    var collection: String?
    /// row, note, journal or task.
    var kind: String
    /// Why it is on this day: "Logged", "Visit on", "Due". Never empty.
    var labels: [String]
    /// For a range that covers this day, where it starts and ends.
    var start: String?
    var end: String?

    /// A task is its note's path and its own words: two tasks of one note are two things.
    var id: String { path + "\n" + title }
}

struct DatedDay: Decodable, Equatable {
    var date: String
    var items: [DayItem]
}

/// The computer's answer: only the days that hold something, earliest first.
struct DatedSpan: Decodable, Equatable {
    var from: String
    var to: String
    var days: [DatedDay]
}

struct Datebook: Equatable {
    /// What each day holds. A day with nothing on it is not here.
    private(set) var days: [String: [DayItem]] = [:]
    /// The stretches read so far, each from its first day to its last.
    private(set) var read: [ClosedRange<String>] = []

    /// What a mark stands for, which is what it is coloured by.
    enum Tone: Hashable {
        case journal, collection(String), note, task

        init(_ item: DayItem) {
            switch item.kind {
            case "journal": self = .journal
            case "task": self = .task
            case "row": self = .collection(item.collection ?? item.group)
            default: self = .note
            }
        }

        /// Journal first, then collections, then loose notes, then tasks: the computer's order.
        var rank: Int {
            switch self {
            case .journal: 0
            case .collection: 1
            case .note: 2
            case .task: 3
            }
        }
    }

    /// The things of one group on one day, or how many a month holds.
    struct Section: Equatable, Identifiable {
        var name: String
        var tone: Tone
        /// What the group is hidden and shown by (`key(_:)`).
        var key: String
        var items: [DayItem] = []
        var count = 0
        var id: String { "\(tone.rank) \(name)" }
    }

    /// The marks under a day's number: a dot for each thing, and how many
    /// more there are than there is room to mark.
    struct Marks: Equatable {
        var dots: [Tone] = []
        var more = 0
    }

    // MARK: Months

    /// The month a day is in: `2026-12`.
    static func month(_ day: String) -> String { String(day.prefix(7)) }

    static func step(_ month: String, by months: Int) -> String {
        Self.month(Habits.step(month + "-01", range: "month", by: months))
    }

    /// A month as weeks of seven days, Monday first, with the days of the
    /// months either side that fill its first and last week.
    static func weeks(of month: String) -> [[String]] {
        Almanac.weeks(of: month).map { monday in (0..<7).map { Day.add(monday, $0) } }
    }

    /// What is read to show a month: its own weeks and the month either
    /// side, so the next one turned to is already marked.
    static func window(around month: String) -> (from: String, to: String) {
        let first = weeks(of: step(month, by: -1)).first?.first ?? month + "-01"
        let last = weeks(of: step(month, by: 1)).last?.last ?? month + "-28"
        return (first, last)
    }

    /// The day picked when a month is turned to: today when it holds it, else its first.
    static func landing(in month: String, today: String) -> String {
        Self.month(today) == month ? today : month + "-01"
    }

    /// "December 2026".
    static func title(_ month: String, locale: Locale = .current) -> String {
        Day.date(month + "-01").map { Day.month($0, wide: true, locale: locale) } ?? month
    }

    // MARK: What was read

    /// Keeps an answer in place of whatever was known about its days.
    mutating func take(_ span: DatedSpan) {
        guard span.from <= span.to else { return }
        days = days.filter { $0.key < span.from || $0.key > span.to }
        for day in span.days where !day.items.isEmpty && day.date >= span.from && day.date <= span.to {
            days[day.date] = day.items
        }
        read.removeAll { $0.lowerBound >= span.from && $0.upperBound <= span.to }
        read.append(span.from...span.to)
    }

    /// Whether every day a month shows has been read: an unmarked day is then an empty one.
    func knows(_ month: String) -> Bool {
        let weeks = Self.weeks(of: month)
        guard let first = weeks.first?.first, let last = weeks.last?.last else { return false }
        return read.contains { $0.lowerBound <= first && $0.upperBound >= last }
    }

    func items(on day: String) -> [DayItem] { days[day] ?? [] }

    /// Nothing is dated to any day of the month itself.
    func isEmpty(_ month: String) -> Bool { !days.keys.contains { Self.month($0) == month } }

    // MARK: A day

    /// The day's own note, which leads it: the journal note kept at `path`.
    /// A task written in that note is a task, not the note.
    func note(on day: String, journal path: String) -> DayItem? {
        items(on: day).first { $0.path == path && $0.kind != "task" }
    }

    /// The rest of a day under what each thing is filed as, in the computer's order.
    func sections(on day: String, journal path: String) -> [Section] {
        let lead = note(on: day, journal: path)
        var result: [Section] = []
        for item in items(on: day) where item != lead {
            let tone = Tone(item)
            if let index = result.firstIndex(where: { $0.name == item.group && $0.tone == tone }) {
                result[index].items.append(item)
                result[index].count += 1
            } else {
                result.append(Section(name: item.group, tone: tone, key: Self.key(item), items: [item], count: 1))
            }
        }
        return result
    }

    /// A dot for each thing up to `most`, each group marked once before any
    /// is marked twice, so a busy day is a full row and still shows every
    /// kind of thing on it. Past `most`, the last place says there are more.
    func marks(on day: String, most: Int = 4) -> Marks {
        let items = items(on: day)
        var tones: [Tone] = [], left: [Int] = []
        for item in items {
            let tone = Tone(item)
            if let index = tones.firstIndex(of: tone) { left[index] += 1 } else {
                tones.append(tone)
                left.append(1)
            }
        }
        let room = items.count > most ? max(1, most - 1) : most
        var given = Array(repeating: 0, count: tones.count), placed = 0
        while placed < min(room, items.count) {
            for index in tones.indices where left[index] > 0 && placed < room {
                given[index] += 1
                left[index] -= 1
                placed += 1
            }
        }
        let dots = tones.indices.flatMap { Array(repeating: tones[$0], count: given[$0]) }
        return Marks(dots: dots, more: items.count - dots.count)
    }

    /// How many things each group has in a month, a thing that runs over
    /// several days counted once.
    func tally(_ month: String) -> [Section] {
        var seen = Set<String>(), result: [Section] = []
        for day in days.keys.sorted() where Self.month(day) == month {
            for item in days[day] ?? [] where seen.insert(item.id).inserted {
                let tone = Tone(item)
                if let index = result.firstIndex(where: { $0.name == item.group && $0.tone == tone }) {
                    result[index].count += 1
                } else {
                    result.append(Section(name: item.group, tone: tone, key: Self.key(item), count: 1))
                }
            }
        }
        return result.sorted { ($0.tone.rank, $0.name) < ($1.tone.rank, $1.name) }
    }

    // MARK: Groups hidden and shown

    /// What tells one group from another, as the desktop's calendar does
    /// (`groupKey` in src/lib/vaultCalendar.ts): the journal is one group
    /// wherever its notes are kept, a collection is its folder, since two may
    /// share a title, and the rest go by kind and name.
    static func key(_ item: DayItem) -> String {
        if item.kind == "journal" { return "journal" }
        if let collection = item.collection, !collection.isEmpty { return "collection:" + collection }
        return item.kind + ":" + item.group
    }

    /// The same days with the hidden groups' things taken out. What was read
    /// stays read: a day left with nothing is an empty day, not an unknown one.
    func without(_ hidden: Set<String>) -> Datebook {
        guard !hidden.isEmpty else { return self }
        var shown = self
        shown.days = days.compactMapValues { items in
            let kept = items.filter { !hidden.contains(Self.key($0)) }
            return kept.isEmpty ? nil : kept
        }
        return shown
    }

    /// How many of a day's things are in the hidden groups.
    func count(on day: String, in hidden: Set<String>) -> Int {
        hidden.isEmpty ? 0 : items(on: day).filter { hidden.contains(Self.key($0)) }.count
    }

    /// What is said of things that are on a day and not shown: "2 more things
    /// here are in a group you have hidden", or with nothing else on the day,
    /// "2 things here are in a group you have hidden".
    static func hiddenLine(_ count: Int, alone: Bool) -> String {
        let what = alone ? things(count) : count == 1 ? "1 more thing" : "\(count) more things"
        return what + " here " + (count == 1 ? "is" : "are") + " in a group you have hidden."
    }

    // MARK: As it reads

    /// What a thing is called on a day. A row or a note named for a day
    /// (`2026-12-27`, as a log's rows are) says nothing under that day's
    /// heading: it is an entry of its group, for the day it names.
    static func name(_ item: DayItem, on day: String, locale: Locale = .current) -> String {
        let title = item.title.trimmed
        guard Day.exact(title), let date = Day.date(title) else { return title.isEmpty ? "Untitled" : title }
        let what = item.kind == "journal" ? "Journal note" : "Entry"
        if item.kind == "journal", title == day { return what }
        // The year only when it is not the year of the day it is read on.
        return what + " for " + Day.short(date, now: Day.date(day) ?? date, locale: locale)
    }

    /// Whether a thing is named for a day and not for what it is.
    static func namedForDay(_ item: DayItem) -> Bool { Day.exact(item.title.trimmed) }

    /// Why a thing is on its day: "Logged · Found on", and for a run of days, where it runs.
    static func reason(_ item: DayItem) -> String {
        var parts = item.labels
        if let start = item.start, let end = item.end, start != end { parts.append(Schedule.span(start, end)) }
        return parts.joined(separator: " · ")
    }

    static func things(_ count: Int) -> String {
        count == 0 ? "nothing" : count == 1 ? "1 thing" : "\(count) things"
    }

    /// How many of one group a day's list shows before the rest are asked for.
    static let fold = 5

    /// How many of a group of `count` are showing. A group one over the fold
    /// is shown whole: the line that asks for the last one would take its place.
    static func showing(_ count: Int, opened: Bool) -> Int {
        opened || count <= fold + 1 ? count : fold
    }

    /// A day as it is read out: "27 December, 3 things".
    static func spoken(_ day: String, count: Int?, today: String, locale: Locale = .current) -> String {
        let style = Date.FormatStyle(locale: locale, calendar: Day.calendar, timeZone: Day.calendar.timeZone).day().month(.wide)
        let name = Day.date(day).map { $0.formatted(Self.month(day).prefix(4) == today.prefix(4) ? style : style.year()) } ?? day
        // A month not read yet has no count to give.
        return (day == today ? "Today, " : "") + name + (count.map { ", " + things($0) } ?? "")
    }

    /// A row as it is read out: its name, what it is filed under and why it is here.
    static func spoken(_ item: DayItem, on day: String, locale: Locale = .current) -> String {
        [name(item, on: day, locale: locale), item.group, reason(item)].joined(separator: ", ")
    }

    /// The place of each collection among a vault's collections, which is
    /// the colour its marks are drawn in: the same one in every month.
    static func palette(_ paths: [String]) -> [String: Int] {
        let names = Set(paths.compactMap { path -> String? in
            let parts = path.split(separator: "/")
            return parts.count > 2 && parts[0] == "collections" ? String(parts[1]) : nil
        })
        return Dictionary(uniqueKeysWithValues: names.sorted().enumerated().map { ($1, $0) })
    }

    /// What a row named for its day holds, since its name does not say:
    /// its first few figures, or what it lists when it has no figures.
    static func gist(_ table: ViewTable, row id: String, order: [String] = [], most: Int = 3) -> String? {
        guard let row = table.rows.first(where: { $0.id == id }) else { return nil }
        let columns = table.columns.filter { column in
            !Property.hidden.contains(column.key) && column.key != "$body" && !column.isDate && !column.isBool
                && !(row.cells[column.key] ?? .null).isBlank && Day.of(row.cells[column.key]) == nil
        }.sorted { (order.firstIndex(of: $0.key) ?? order.count) < (order.firstIndex(of: $1.key) ?? order.count) }
        func said(_ column: ViewColumn) -> String {
            // A figure as it was written, not padded to line up with a column of others.
            var text = Figures.text(column, row.cells[column.key])
            if column.numberFormat == nil, let unit = column.schema?.unit, !unit.isEmpty, row.cells[column.key]?.number != nil { text += " " + unit }
            return Names.display(column.key) + " " + text
        }
        let figures = columns.filter { row.cells[$0.key]?.number != nil && row.cells[$0.key]?.string == nil }
        let shown = (figures.isEmpty ? columns : figures).prefix(most).map(said)
        return shown.isEmpty ? nil : shown.joined(separator: " · ")
    }

    // MARK: Without a computer

    /// The same reading of notes kept on the phone, for the sample vault: a
    /// journal note on its day, every date a note carries, and its open
    /// tasks on the day each is due.
    static func local(notes: [Note], tasks: [Commitment], from: String, to: String) -> DatedSpan {
        var days: [String: [DayItem]] = [:]
        func put(_ day: String, _ item: DayItem) {
            guard day >= from, day <= to else { return }
            if let index = days[day]?.firstIndex(where: { $0.id == item.id }) {
                for label in item.labels where days[day]?[index].labels.contains(label) == false { days[day]?[index].labels.append(label) }
                if days[day]?[index].start == nil {
                    days[day]?[index].start = item.start
                    days[day]?[index].end = item.end
                }
            } else { days[day, default: []].append(item) }
        }
        var titles: [String: String] = [:]
        for note in notes where note.path.hasSuffix("/_index.md") && note.path.hasPrefix("collections/") {
            titles[String(note.path.split(separator: "/")[1])] = note.title
        }
        for note in notes.sorted(by: { $0.path < $1.path }) {
            let parts = note.path.split(separator: "/").map(String.init)
            guard let file = parts.last, file.hasSuffix(".md"), !file.hasPrefix("_"), !file.hasPrefix("."),
                  !["templates", "assets", "AGENTS.md", "VAULT.md"].contains(parts[0]), !parts.contains(where: { $0.hasPrefix(".") }) else { continue }
            let stem = String(file.dropLast(3))
            let collection = parts.count > 2 && parts[0] == "collections" ? parts[1] : nil
            let journal = parts.count > 1 && parts[parts.count - 2].lowercased() == "journal" && Day.exact(stem) && Day.date(stem) != nil ? stem : nil
            let group = journal != nil ? "Journal" : collection.map { titles[$0] ?? Names.display($0) } ?? "Notes"
            let kind = journal != nil ? "journal" : collection != nil ? "row" : "note"
            func item(_ label: String, _ start: String? = nil, _ end: String? = nil) -> DayItem {
                DayItem(path: note.path, title: note.title, group: group, collection: collection, kind: kind, labels: [label], start: start, end: end)
            }
            if let journal { put(journal, item("Journal")) }
            for key in note.frontmatter.keys.sorted() where key != "title" {
                guard let range = note.frontmatter[key]?.range, Day.date(range.start) != nil else { continue }
                let start = String(range.start.prefix(10))
                var end = range.end.map { String($0.prefix(10)) } ?? start
                if Day.date(end) == nil || end < start { end = start }
                if journal == start && key == "created" { continue }
                let label = key == "created" ? (collection != nil ? "Logged" : "Created") : Names.display(key)
                if start == end { put(start, item(label)); continue }
                var day = max(start, from)
                while day <= min(end, to) {
                    put(day, item(label, start, end))
                    day = Day.add(day, 1)
                }
            }
        }
        for task in tasks {
            guard let due = task.date, days[due]?.contains(where: { $0.path == task.path && $0.title == task.title }) != true else { continue }
            put(due, DayItem(path: task.path, title: task.title, group: "Tasks", collection: nil, kind: "task", labels: ["Due"]))
        }
        let sorted = days.keys.sorted().map { day in
            DatedDay(date: day, items: (days[day] ?? []).sorted {
                (Tone($0).rank, $0.group, $0.title, $0.path) < (Tone($1).rank, $1.group, $1.title, $1.path)
            })
        }
        return DatedSpan(from: from, to: to, days: sorted)
    }
}

/// The groups switched off in the calendar, for each vault by its name. The
/// choice is this phone's: the desktop keeps its own.
struct HiddenGroups: Equatable {
    /// Where the choice is kept between launches.
    static let key = "calendar.hidden"
    private var vaults: [String: [String]] = [:]

    init(_ data: Data = Data()) {
        vaults = (try? JSONDecoder().decode([String: [String]].self, from: data)) ?? [:]
    }

    var data: Data { (try? JSONEncoder().encode(vaults)) ?? Data() }

    func of(_ vault: String) -> Set<String> { Set(vaults[vault] ?? []) }

    /// Hides a group that is showing, or shows one that is hidden.
    mutating func toggle(_ group: String, in vault: String) {
        var hidden = vaults[vault] ?? []
        if hidden.contains(group) { hidden.removeAll { $0 == group } } else { hidden.append(group) }
        vaults[vault] = hidden.isEmpty ? nil : hidden
    }

    /// Shows every group again.
    mutating func clear(_ vault: String) { vaults[vault] = nil }
}
