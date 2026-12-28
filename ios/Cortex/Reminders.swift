import Foundation

// Reminders: what the phone says, unasked, about the tasks it last read. A
// line in the morning for each day that has something due, and each of that
// day's tasks by itself in the afternoon. They are planned days ahead and
// handed to iOS, which delivers them with nothing else running: the computer
// that holds the vault can be asleep. Every reading of the tasks plans them
// again, so a task since done or moved is not announced.
//
// This file decides which reminders there are. Handing them to iOS is in
// Notices.swift.

/// Whether this phone reminds, and when the morning line comes. Kept on this phone.
struct ReminderSettings: Codable, Equatable {
    /// Off until the person turns it on.
    var on = false
    /// The hour of the morning line.
    var hour = 8

    /// The hours a morning line can come at.
    static let hours = Array(5...11)
    static let key = "reminders"

    static func saved(in defaults: UserDefaults = .standard) -> Self {
        var settings = (try? JSONDecoder().decode(Self.self, from: defaults.data(forKey: key) ?? Data())) ?? Self()
        if !hours.contains(settings.hour) { settings.hour = 8 }
        return settings
    }

    func remember(in defaults: UserDefaults = .standard) {
        defaults.set(try? JSONEncoder().encode(self), forKey: Self.key)
    }
}

/// One reminder to come.
struct Reminder: Equatable, Identifiable {
    enum Kind: String { case morning, task }
    /// The name iOS keeps it under: the same task on the same day is the same reminder.
    var id: String
    var kind: Kind
    /// The day and the hour it comes, by the phone's own clock.
    var day: String
    var hour: Int
    var title: String
    var body: String
    /// The note a press opens. The morning line has none: it opens Home.
    var path: String?
}

enum Reminders {
    /// What every reminder's name starts with, to tell them from anything else the app is told by iOS.
    static let mark = "reminder."
    /// Today and the six days after it are planned.
    static let ahead = 7
    /// iOS keeps 64 waiting for an app and drops the rest without a word.
    static let most = 60
    /// A day's tasks past this many are in the morning line's count and have no reminder of their own.
    static let aDay = 8
    /// When a task still open is announced by itself: after the latest morning line.
    static let taskHour = 13

    /// A point in a day, to the hour: reminders come on the hour.
    struct Moment: Equatable {
        var day: String
        var hour: Int

        init(day: String, hour: Int) {
            self.day = day
            self.hour = hour
        }

        init(_ date: Date = .now) {
            day = Day.text(date)
            hour = Day.calendar.component(.hour, from: date)
        }
    }

    static func morning(_ day: String) -> String { mark + "morning." + day }
    static func task(_ id: String, on day: String) -> String { mark + "task." + day + "." + id }

    /// The tasks due on a day, most pressing first and otherwise in the
    /// computer's order. A task put off with Not today is
    /// left out until the day it returns.
    private static func dueTasks(_ tasks: [Commitment], hidden: [String: String], on day: String) -> [Commitment] {
        var seen = Set<String>()
        return tasks.filter { task in
            guard let date = task.date, date.prefix(10) == day, !task.title.trimmed.isEmpty else { return false }
            return (hidden[task.id] ?? "") <= day && seen.insert(task.id).inserted
        }
        .enumerated().sorted { ($0.element.priority, $0.offset) < ($1.element.priority, $1.offset) }.map(\.element)
    }

    /// The reminders there are for these open tasks, earliest first.
    ///
    /// - A morning line for each day with something due, at the chosen hour.
    /// - Each of the day's tasks by itself at `taskHour`, up to `aDay` of them.
    /// - Nothing for a moment that has passed, a task with no day, or a day gone by.
    /// - Never more than `most`: every morning line is kept, and the tasks
    ///   nearest in time take what room is left.
    static func plan(_ tasks: [Commitment], hidden: [String: String] = [:], at now: Moment, settings: ReminderSettings,
                     days: Int = ahead, most: Int = most, aDay: Int = aDay) -> [Reminder] {
        guard settings.on, most > 0 else { return [] }
        var lines: [Reminder] = [], nudges: [Reminder] = []
        for offset in 0..<max(0, days) {
            let day = Day.add(now.day, offset)
            let due = dueTasks(tasks, hidden: hidden, on: day)
            if due.isEmpty { continue }
            func toCome(_ hour: Int) -> Bool { offset > 0 || hour > now.hour }
            if toCome(settings.hour) {
                let said = line(due.map(\.title))
                lines.append(Reminder(id: morning(day), kind: .morning, day: day, hour: settings.hour, title: said.title, body: said.body))
            }
            if toCome(taskHour) {
                nudges += due.prefix(max(0, aDay)).map {
                    Reminder(id: task($0.id, on: day), kind: .task, day: day, hour: taskHour,
                             title: $0.title.trimmed, body: "Due today", path: $0.path)
                }
            }
        }
        lines = Array(lines.prefix(most))
        let kept = lines + nudges.prefix(most - lines.count)
        return kept.enumerated().sorted { ($0.element.day, $0.element.hour, $0.offset) < ($1.element.day, $1.element.hour, $1.offset) }.map(\.element)
    }

    /// The morning line: "3 due today", and under it the first few by name.
    /// Only titles: nothing of a note's text is put on the Lock Screen.
    static func line(_ titles: [String], named: Int = 3) -> (title: String, body: String) {
        let names = titles.map(\.trimmed)
        let rest = names.count - named
        let body = names.prefix(named).joined(separator: ", ") + (rest > 0 ? " and \(rest) more" : "")
        return ("\(names.count) due today", body)
    }

    /// Of the reminders that have come and are still on the Lock Screen or in
    /// Notification Centre, the ones that no longer say anything true: those
    /// of a day gone by, and a task since done, moved or put off.
    static func spent(_ delivered: [String], tasks: [Commitment], hidden: [String: String] = [:], today: String) -> [String] {
        let due = dueTasks(tasks, hidden: hidden, on: today)
        var current = Set(due.map { task($0.id, on: today) })
        if !due.isEmpty { current.insert(morning(today)) }
        return delivered.filter { $0.hasPrefix(mark) && !current.contains($0) }
    }

    /// An hour as the phone writes the time: "8:00 AM", or "08:00".
    static func clock(_ hour: Int, locale: Locale = .current) -> String {
        let parts = DateComponents(year: 2026, month: 1, day: 1, hour: hour)
        guard let date = Day.calendar.date(from: parts) else { return "\(hour):00" }
        return date.formatted(Date.FormatStyle(locale: locale, calendar: Day.calendar, timeZone: Day.calendar.timeZone).hour().minute())
    }
}

extension Agenda {
    /// Every open task that has a day, the ones put off with Not today among
    /// them: a reminder is planned for the day a task is due, which may be
    /// after it returns.
    var dated: [Commitment] { dueToday + comingUp + postponed.filter { $0.date != nil } }
}
