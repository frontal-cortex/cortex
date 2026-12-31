import Foundation

/// One open task, as the computer's briefing lists it.
struct Commitment: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    let path: String
    var kind = "checkbox"
    var date: String?
    var priority = 2
    /// The task's text as the computer read it. Done is refused if it has changed since.
    var revision: String?
    var thread: String?
    /// The computer can mark this one done by itself. Others are finished in their note.
    var actionable: Bool?

    /// What a chosen focus names: a task keeps it through a reschedule.
    var key: String { thread ?? id }
    /// A dated checkbox in the journal: done or not today, with no note worth opening first.
    var simple: Bool { kind == "checkbox" && path.hasPrefix("notes/journal/") }
}

struct Brief: Codable {
    let date: String
    var queue: [Commitment] = []
    var upcoming: [Commitment]?
    var remaining: [Commitment] = []
}

/// A task marked done here, and what takes it back.
struct Completion: Decodable, Equatable {
    let tip: String
    let title: String
}

/// What this phone has chosen about Home. The tasks themselves stay in the notes.
struct HomeChoices: Codable, Equatable {
    var focus: String?
    /// Tasks put off with Not today, each with the day it returns.
    var hidden: [String: String] = [:]

    static func key(_ vault: String?) -> String { "home." + (vault ?? "sample") }

    static func saved(for vault: String?, today: String = Journal.day()) -> Self {
        let data = UserDefaults.standard.data(forKey: key(vault)) ?? Data()
        var choices = (try? JSONDecoder().decode(Self.self, from: data)) ?? Self()
        choices.hidden = choices.hidden.filter { $0.value > today }
        return choices
    }

    func remember(for vault: String?) {
        UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Self.key(vault))
    }
}

/// Home's view of the open tasks: one first, a few after it, the rest a tap away.
/// The same choices the desktop makes (exposure in src/lib/brief.ts and
/// homeAgenda in src/lib/home.ts), so both show the same task first.
struct Agenda: Equatable {
    let today: String
    let focus: String?
    private(set) var first: Commitment?
    /// Up to three more, late ones first.
    private(set) var rows: [Commitment] = []
    /// Due or late work Home has no room for.
    private(set) var crowded = false
    /// Home's list, as an inbox: the focus when one is chosen, then what is
    /// late, what is due today and what is due tomorrow. A short list is
    /// filled out with what comes after. No one task is set above the rest.
    private(set) var inbox: [Commitment] = []
    /// How many tasks that are late or due by tomorrow the list has no room for.
    private(set) var left = 0
    /// The most the list holds, and how far a short one is filled out with later work.
    static let room = 7
    static let few = 3
    private(set) var dueToday: [Commitment] = []
    private(set) var overdue: [Commitment] = []
    private(set) var comingUp: [Commitment] = []
    private(set) var undated: [Commitment] = []
    /// Put off until tomorrow from this phone.
    private(set) var postponed: [Commitment] = []
    var count: Int { dueToday.count + overdue.count + comingUp.count + undated.count }
    var isEmpty: Bool { count == 0 }
    var pinned: Bool { first != nil && first?.key == focus }

    static func day(_ date: String, offset: Int) -> String {
        let style = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        guard let start = try? style.parse(date),
              let moved = Calendar.current.date(byAdding: .day, value: offset, to: start.addingTimeInterval(12 * 3600)) else { return date }
        return Journal.day(moved)
    }

    init(_ brief: Brief, choices: HomeChoices = HomeChoices()) {
        today = brief.date
        focus = choices.focus
        let tomorrow = Self.day(today, offset: 1)
        var known = Set<String>()
        let all = (brief.queue + (brief.upcoming ?? []) + brief.remaining)
            .filter { $0.kind != "insight" && known.insert($0.id).inserted }
        postponed = all.filter { (choices.hidden[$0.id] ?? "") > today }
        let work = all.filter { (choices.hidden[$0.id] ?? "") <= today }
        // Each list keeps the computer's order among equals, as the desktop's sort does.
        func ordered(_ items: [Commitment], by before: (Commitment, Commitment) -> Bool) -> [Commitment] {
            items.enumerated().sorted { a, b in
                before(a.element, b.element) || (!before(b.element, a.element) && a.offset < b.offset)
            }.map(\.element)
        }
        let dated = work.filter { $0.date != nil }
        let imminent = ordered(dated.filter { $0.date! >= today && $0.date! <= tomorrow }) {
            $0.date! != $1.date! ? $0.date! < $1.date! : $0.priority < $1.priority
        }
        overdue = ordered(dated.filter { $0.date! < today }) { $0.date! < $1.date! }
        let later = ordered(dated.filter { $0.date! > tomorrow }) { $0.date! < $1.date! }
        undated = work.filter { $0.date == nil }
        dueToday = imminent.filter { $0.date == today }
        let next = Array(imminent.dropFirst(dueToday.count))
        comingUp = next + later

        let late = ordered(overdue) { $0.priority < $1.priority }
        let urgent = ordered(late + dueToday) { $0.priority < $1.priority }
        // A focus may be any open task, an undated one too.
        let chosen = work.first { $0.key == focus }
        first = chosen ?? urgent.first ?? next.first ?? later.first
        var picked: [Commitment] = []
        for item in [dueToday.first, late.first].compactMap({ $0 }) + urgent + next
        where item != first && !picked.contains(item) { picked.append(item) }
        picked = Array(picked.prefix(3))
        rows = (late + dueToday + next).filter { picked.contains($0) }
        crowded = (dueToday + late).contains { $0 != first && !picked.contains($0) }

        var pressing: [Commitment] = []
        for item in [chosen].compactMap({ $0 }) + late + dueToday + next where !pressing.contains(item) { pressing.append(item) }
        inbox = Array(pressing.prefix(Self.room))
        left = pressing.count - inbox.count
        for item in later where inbox.count < Self.few && !inbox.contains(item) { inbox.append(item) }
    }

    /// When a task is due, as Home says it beside the title.
    func label(_ item: Commitment) -> String {
        guard let date = item.date else { return "" }
        if date == today { return "Due today" }
        if date == Self.day(today, offset: 1) { return "Tomorrow" }
        if date == Self.day(today, offset: -1) { return "1 day overdue" }
        let style = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        let shown = (try? style.parse(date))?.addingTimeInterval(12 * 3600)
            .formatted(.dateTime.month(.abbreviated).day()) ?? date
        return (date < today ? "Overdue · " : "Due ") + shown
    }

    func late(_ item: Commitment) -> Bool { item.date.map { $0 < today } ?? false }

    static func greeting(hour: Int) -> String {
        if hour < 5 { return "Good evening" }
        if hour < 12 { return "Good morning" }
        if hour < 18 { return "Good afternoon" }
        return "Good evening"
    }

    /// The notes opened last, or before there are any, the ones changed last.
    /// Pages only, and never an untitled one (jumpBackIn in src/lib/home.ts).
    static func recent(_ notes: [Entry], opened: [String], omit: String? = nil, limit: Int = 3) -> [Entry] {
        let usable = notes.filter { note in
            let title = note.title.trimmed.lowercased()
            return !title.isEmpty && title != "untitled" && note.path != omit
                && !["AGENTS.md", "VAULT.md"].contains(note.path)
        }
        var seen = Set<String>()
        let visited = opened.filter { seen.insert($0).inserted }
            .compactMap { path in usable.first { $0.path == path } }
        if !visited.isEmpty { return Array(visited.prefix(limit)) }
        return Array(usable.filter { !$0.path.hasPrefix("templates/") && !$0.path.hasPrefix("collections/") }
            .sorted { $0.modified > $1.modified }.prefix(limit))
    }
}

// The sample vault stays on the phone, so its tasks are read from its own
// notes: an open checkbox is a task, and `@due(2026-12-18)` gives it a day.
extension Sample {
    private static let box = #"^\s*[-*] \[ \] "#
    private static let due = #"\s@due\(\d{4}-\d{2}-\d{2}\)"#

    private func tasks(in note: Note) -> [(line: Int, item: Commitment)] {
        var fenced = false
        var found: [(Int, Commitment)] = []
        for (index, line) in note.body.components(separatedBy: "\n").enumerated() {
            if line.trimmed.hasPrefix("```") { fenced.toggle(); continue }
            guard !fenced, let box = line.range(of: Self.box, options: .regularExpression) else { continue }
            let text = String(line[box.upperBound...])
            // The day is the ten characters inside the marker's brackets.
            let date = text.range(of: Self.due, options: .regularExpression).map { String(text[$0].dropFirst(6).dropLast()) }
            let title = text.replacingOccurrences(of: Self.due, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"\[\[(?:[^\]|]*\|)?([^\]]+)\]\]"#, with: "$1", options: .regularExpression)
                .replacingOccurrences(of: #"\*\*|__|`"#, with: "", options: .regularExpression).trimmed
            guard !title.isEmpty else { continue }
            found.append((index, Commitment(id: "\(note.path)#\(index)", title: title, path: note.path,
                                            date: date, revision: line, actionable: true)))
        }
        return found
    }

    func brief(today: String) -> Brief {
        let items = notes.values.sorted { $0.path < $1.path }.flatMap { tasks(in: $0).map(\.item) }
        return Brief(date: today, queue: items)
    }

    /// Ticks the task's box where it is written, with the day it was finished.
    mutating func finish(_ item: Commitment, today: String) throws -> Completion {
        guard var note = notes[item.path],
              let line = tasks(in: note).first(where: { $0.item.id == item.id && $0.item.revision == item.revision })?.line else {
            throw Problem("Task changed. Refresh and try again.")
        }
        var lines = note.body.components(separatedBy: "\n")
        let done = lines[line].replacingOccurrences(of: "[ ]", with: "[x]", range: lines[line].range(of: "[ ]"))
            + " @completed(\(today))"
        lines[line] = done
        note.body = lines.joined(separator: "\n")
        put(note)
        return Completion(tip: "\(item.path)\n\(done)", title: item.title)
    }

    /// Opens the box again, if the line is still as Done left it.
    mutating func reopen(_ completion: Completion) throws {
        let parts = completion.tip.split(separator: "\n", maxSplits: 1).map(String.init)
        guard parts.count == 2, var note = notes[parts[0]] else { throw Problem("That note is not there any more.") }
        var lines = note.body.components(separatedBy: "\n")
        guard let line = lines.firstIndex(of: parts[1]) else {
            throw Problem("The note changed since. Open it to reopen the task.")
        }
        lines[line] = lines[line].replacingOccurrences(of: "[x]", with: "[ ]", range: lines[line].range(of: "[x]"))
            .replacingOccurrences(of: #" @completed\(\d{4}-\d{2}-\d{2}\)$"#, with: "", options: .regularExpression)
        note.body = lines.joined(separator: "\n")
        put(note)
    }

    /// Adds a dated task to the day's note, starting the note if there is none.
    mutating func add(task text: String, due: String, to path: String, day: String) {
        var note = notes[path] ?? {
            var daily = Note.new(day, tags: ["journal"])
            daily.path = path
            return daily
        }()
        let line = "- [ ] \(text) @due(\(due))"
        note.body = note.body.isEmpty ? line : note.body + (note.body.hasSuffix("\n") ? "" : "\n") + line
        put(note)
    }
}

/// A task's day as its line holds it: `@due(2026-12-18)`, the last thing on
/// the line but for the day it was finished. The computer reads it nowhere else.
enum Due {
    /// The marker, whole or half written: `@due`, `@due(`, `@due(2026-12`.
    private static let marker = #"\s*(?<!\S)@due(?:\([^)\s]*\)?)?(?=\s|$)"#
    private static let finished = #"\s+@completed\([^)]*\)\s*$"#
    private static let bare = #"^\s*[-*] \[[ xX]\]$"#

    static func isTask(_ line: String) -> Bool {
        line.range(of: #"^\s*[-*] \[[ xX]\] "#, options: .regularExpression) != nil
    }

    /// The day the line gives, or nothing: a day that does not exist is no day.
    static func day(in line: String) -> String? {
        guard let found = line.matches(of: #/(?:^|\s)@due\((\d{4}-\d{2}-\d{2})\)/#).last else { return nil }
        let day = String(found.1)
        return Day.date(day) == nil ? nil : day
    }

    /// The line as it reads, without its day.
    static func words(_ line: String) -> String {
        let text = line.replacingOccurrences(of: marker, with: "", options: .regularExpression)
        // A box with nothing after it is a box only while its space is there.
        return text.range(of: bare, options: .regularExpression) == nil ? text : text + " "
    }

    /// The day a ticked task was finished, as Done wrote it at the end of the line.
    static func finished(in line: String) -> String? {
        guard let found = line.firstMatch(of: #/\s@completed\((\d{4}-\d{2}-\d{2})\)\s*$/#) else { return nil }
        let day = String(found.1)
        return Day.date(day) == nil ? nil : day
    }

    /// A finished task as it reads: without its day, and without the day it was finished.
    static func done(_ line: String) -> String {
        words(line.replacingOccurrences(of: finished, with: "", options: .regularExpression))
    }

    /// The line with this day, or with none. The day goes where the computer
    /// looks for it: after the words, before the day the task was finished.
    static func set(_ day: String?, in line: String) -> String {
        var text = words(line)
        guard let day else { return text }
        var tail = ""
        if let done = text.range(of: finished, options: .regularExpression) {
            tail = " " + String(text[done]).trimmed
            text.removeSubrange(done)
        }
        while text.last?.isWhitespace == true { text.removeLast() }
        if text.range(of: bare, options: .regularExpression) != nil { text += " " }
        return text + " @due(\(day))" + tail
    }

    /// The line as a task: a heading, a bullet or plain words get a box.
    static func task(_ line: String) -> String {
        guard !isTask(line) else { return line }
        let indent = line.prefix { $0 == " " || $0 == "\t" }
        let rest = String(line.dropFirst(indent.count))
            .replacingOccurrences(of: #"^(?:#{1,6} |[-*] (?:\[[xX ]\]$)?|> )"#, with: "", options: .regularExpression)
        return indent + "- [ ] " + rest
    }

    /// A task's words as they are compared: links and emphasis read as their
    /// text, and a run of spaces as one.
    static func plain(_ text: String) -> String {
        text.replacingOccurrences(of: #"\[\[(?:[^\]|]*\|)?([^\]]+)\]\]"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"\*\*|__|`"#, with: "", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The note with one of its tasks moved to another day, or left without
    /// one. The task is the open box that reads as `title` and is due on
    /// `date`; a task note keeps its day among its properties, and that moves
    /// with it. Nothing when the note no longer holds the task as it was read.
    static func move(_ title: String, from date: String?, to day: String?, in note: Note) -> Note? {
        var note = note
        var lines = note.body.components(separatedBy: "\n")
        var fenced = false
        var changed = false
        for (index, line) in lines.enumerated() {
            if line.trimmed.hasPrefix("```") { fenced.toggle(); continue }
            guard !fenced, let box = line.range(of: #"^\s*[-*] \[ \] "#, options: .regularExpression),
                  Due.day(in: line) == date, plain(String(words(line)[box.upperBound...])) == plain(title) else { continue }
            lines[index] = set(day, in: line)
            note.body = lines.joined(separator: "\n")
            changed = true
            break
        }
        if let date, Day.of(note.frontmatter["due"]) == date {
            note.frontmatter["due"] = day.map(Value.text) ?? .null
            changed = true
        }
        return changed ? note : nil
    }

    /// The day as a reader says it: "Today", "Tomorrow", "22 Dec".
    static func label(_ day: String, today: String = Journal.day()) -> String {
        switch Day.number(day).flatMap({ at in Day.number(today).map { at - $0 } }) {
        case 0: "Today"
        case 1: "Tomorrow"
        case -1: "Yesterday"
        default: Day.friendly(day)
        }
    }
}
