import XCTest
@testable import Cortex

final class ReminderTests: XCTestCase {
    private let today = "2026-12-28"
    private let on = ReminderSettings(on: true, hour: 8)

    private func task(_ id: String, _ date: String?, _ priority: Int = 2, title: String? = nil) -> Commitment {
        Commitment(id: id, title: title ?? id.capitalized, path: "notes/\(id).md", date: date, priority: priority)
    }

    private func plan(_ tasks: [Commitment], hidden: [String: String] = [:], hour: Int = 6, settings: ReminderSettings? = nil,
                      days: Int = Reminders.ahead, most: Int = Reminders.most, aDay: Int = Reminders.aDay) -> [Reminder] {
        Reminders.plan(tasks, hidden: hidden, at: Reminders.Moment(day: today, hour: hour), settings: settings ?? on,
                       days: days, most: most, aDay: aDay)
    }

    // MARK: What is planned

    func testNothingIsPlannedUntilItIsTurnedOn() {
        let tasks = [task("rent", today), task("call", "2026-12-29")]
        XCTAssertFalse(ReminderSettings().on)
        XCTAssertTrue(plan(tasks, settings: ReminderSettings()).isEmpty)
        XCTAssertTrue(plan(tasks, settings: ReminderSettings(on: false, hour: 9)).isEmpty)
        XCTAssertFalse(plan(tasks).isEmpty)
    }

    func testADayWithTasksHasAMorningLineAndEachTaskItsOwnReminder() {
        let made = plan([task("rent", today), task("call", today), task("book", "2026-12-30"), task("someday", nil)])
        XCTAssertEqual(made.map(\.id), [
            "reminder.morning.2026-12-28", "reminder.task.2026-12-28.rent", "reminder.task.2026-12-28.call",
            "reminder.morning.2026-12-30", "reminder.task.2026-12-30.book"
        ])
        XCTAssertEqual(made.map(\.hour), [8, 13, 13, 8, 13])
        XCTAssertEqual(made.map(\.day), [today, today, today, "2026-12-30", "2026-12-30"])
        // The morning line opens Home; a task's reminder opens its note.
        XCTAssertEqual(made[0].kind, .morning)
        XCTAssertNil(made[0].path)
        XCTAssertEqual(made[0].title, "2 due today")
        XCTAssertEqual(made[0].body, "Rent, Call")
        XCTAssertEqual(made[1], Reminder(id: "reminder.task.2026-12-28.rent", kind: .task, day: today, hour: 13,
                                         title: "Rent", body: "Due today", path: "notes/rent.md"))
        XCTAssertEqual(made[3].title, "1 due today")
        XCTAssertEqual(made[3].body, "Book")
        // A day with nothing due has no line, and a task with no day has no reminder.
        XCTAssertFalse(made.contains { $0.day == "2026-12-29" })
        XCTAssertFalse(made.contains { $0.id.contains("someday") })
    }

    func testTheMorningLineComesAtTheChosenHour() {
        let late = plan([task("rent", "2026-12-29")], settings: ReminderSettings(on: true, hour: 10))
        XCTAssertEqual(late.map(\.hour), [10, 13])
        XCTAssertTrue(ReminderSettings.hours.allSatisfy { $0 < Reminders.taskHour })
    }

    func testAMomentThatHasPassedIsNotPlanned() {
        let tasks = [task("rent", today), task("call", "2026-12-29")]
        // Before the morning line: everything.
        XCTAssertEqual(plan(tasks, hour: 7).filter { $0.day == today }.map(\.kind), [.morning, .task])
        // At the hour itself and after it, the line has gone; the task's own reminder is still to come.
        XCTAssertEqual(plan(tasks, hour: 8).filter { $0.day == today }.map(\.kind), [.task])
        XCTAssertEqual(plan(tasks, hour: 12).filter { $0.day == today }.map(\.kind), [.task])
        // In the afternoon nothing more comes today, and tomorrow is whole.
        XCTAssertTrue(plan(tasks, hour: 13).filter { $0.day == today }.isEmpty)
        XCTAssertEqual(plan(tasks, hour: 23).map(\.id), ["reminder.morning.2026-12-29", "reminder.task.2026-12-29.call"])
        // A task whose day has gone by is late, which Home says; it is not announced again.
        XCTAssertTrue(plan([task("old", "2026-12-20")]).isEmpty)
    }

    func testOnlyTheDaysAheadArePlanned() {
        let tasks = (0..<10).map { task("t\($0)", Day.add(today, $0)) }
        let made = plan(tasks)
        XCTAssertEqual(Set(made.map(\.day)).sorted(), (0..<7).map { Day.add(today, $0) })
        XCTAssertEqual(made.count, 14)
        XCTAssertEqual(plan(tasks, days: 2).count, 4)
        XCTAssertTrue(plan(tasks, days: 0).isEmpty)
        // Across the end of a month and of a year.
        XCTAssertEqual(made.last?.day, "2027-01-03")
    }

    func testTheMostPressingTaskIsNamedFirst() {
        let made = plan([task("c", today, 3), task("a", today, 1), task("b", today, 3), task("d", today, 2), task("e", today, 1)])
        XCTAssertEqual(made[0].title, "5 due today")
        XCTAssertEqual(made[0].body, "A, E, D and 2 more")
        // Among equals, the computer's order.
        XCTAssertEqual(made.dropFirst().map(\.title), ["A", "E", "D", "C", "B"])
    }

    func testTheMorningLineNamesAFewAndCountsTheRest() {
        XCTAssertEqual(Reminders.line(["Renew the domain"]).title, "1 due today")
        XCTAssertEqual(Reminders.line(["Renew the domain"]).body, "Renew the domain")
        XCTAssertEqual(Reminders.line(["A", "B", "C"]).body, "A, B, C")
        XCTAssertEqual(Reminders.line(["A", "B", "C", "D"]).body, "A, B, C and 1 more")
        XCTAssertEqual(Reminders.line([" A ", "B", "C", "D", "E", "F"]).title, "6 due today")
        XCTAssertEqual(Reminders.line([" A ", "B", "C", "D", "E", "F"]).body, "A, B, C and 3 more")
    }

    // MARK: A task since done, moved or put off

    func testATaskSinceDoneOrMovedIsNotInTheNextPlan() {
        let before = plan([task("rent", today), task("call", today), task("book", "2026-12-30")])
        // Rent was done, and the call moved to Thursday.
        let after = plan([task("call", "2026-12-31"), task("book", "2026-12-30")])
        XCTAssertTrue(before.contains { $0.id == "reminder.task.2026-12-28.rent" })
        XCTAssertFalse(after.contains { $0.id.hasSuffix(".rent") })
        XCTAssertFalse(after.contains { $0.day == today })
        XCTAssertEqual(after.map(\.id), [
            "reminder.morning.2026-12-30", "reminder.task.2026-12-30.book",
            "reminder.morning.2026-12-31", "reminder.task.2026-12-31.call"
        ])
        // What iOS still holds and the new plan does not is what is taken back.
        let stale = Set(before.map(\.id)).subtracting(after.map(\.id))
        XCTAssertEqual(stale, ["reminder.morning.2026-12-28", "reminder.task.2026-12-28.rent", "reminder.task.2026-12-28.call"])
        // One of two done: the line counts one.
        XCTAssertEqual(plan([task("call", today)]).first?.title, "1 due today")
    }

    func testATaskPutOffWithNotTodayIsQuietUntilItReturns() {
        let tasks = [task("rent", today), task("call", today), task("book", "2026-12-29")]
        // Rent is off Home until tomorrow: no reminder of it today, and the line counts what is left.
        let made = plan(tasks, hidden: ["rent": "2026-12-29", "book": "2026-12-29"])
        XCTAssertEqual(made.filter { $0.day == today }.map(\.id), ["reminder.morning.2026-12-28", "reminder.task.2026-12-28.call"])
        XCTAssertEqual(made[0].title, "1 due today")
        // Book is due the day it returns, so it is announced then.
        XCTAssertTrue(made.contains { $0.id == "reminder.task.2026-12-29.book" })
        // Home's own reading keeps a put-off task apart: the plan is made from all of them.
        let agenda = Agenda(Brief(date: today, queue: tasks + [task("someday", nil), task("old", "2026-12-01")]),
                            choices: HomeChoices(hidden: ["book": "2026-12-29", "someday": "2026-12-29"]))
        XCTAssertEqual(agenda.dated.map(\.id), ["rent", "call", "book"])
    }

    func testTheSameTaskIsRemindedOnce() {
        let made = plan([task("rent", today), task("rent", today), task("blank", today, title: "  ")])
        XCTAssertEqual(made.map(\.id), ["reminder.morning.2026-12-28", "reminder.task.2026-12-28.rent"])
        XCTAssertEqual(made[0].title, "1 due today")
        // A day written with a time is still its day.
        XCTAssertEqual(plan([task("call", "2026-12-29T09:30")]).map(\.day), ["2026-12-29", "2026-12-29"])
    }

    // MARK: iOS keeps 64

    func testThePlanStaysUnderWhatIOSKeeps() {
        // Forty tasks a day for a fortnight.
        let tasks = (0..<14).flatMap { day in (0..<40).map { self.task("d\(day)t\($0)", Day.add(self.today, day)) } }
        let made = plan(tasks)
        XCTAssertLessThanOrEqual(made.count, 60)
        XCTAssertLessThan(Reminders.most, 64)
        // Every day ahead still has its morning line, and the line counts every task.
        XCTAssertEqual(made.filter { $0.kind == .morning }.count, 7)
        XCTAssertTrue(made.filter { $0.kind == .morning }.allSatisfy { $0.title == "40 due today" })
        // No day announces more than eight tasks one by one.
        for day in Set(made.map(\.day)) {
            XCTAssertLessThanOrEqual(made.filter { $0.day == day && $0.kind == .task }.count, 8)
        }
        // The room left goes to the nearest days: 7 lines and 53 tasks, the last day short.
        XCTAssertEqual(made.filter { $0.kind == .task }.count, 53)
        XCTAssertEqual(made.filter { $0.kind == .task && $0.day == today }.count, 8)
        XCTAssertEqual(made.filter { $0.kind == .task && $0.day == Day.add(today, 6) }.count, 5)
        // Each name is its own.
        XCTAssertEqual(Set(made.map(\.id)).count, made.count)
        // Earliest first.
        XCTAssertEqual(made.map { "\($0.day) \(String(format: "%02d", $0.hour))" }, made.map { "\($0.day) \(String(format: "%02d", $0.hour))" }.sorted())
        // A smaller allowance is kept to as well.
        XCTAssertEqual(plan(tasks, most: 10).count, 10)
        XCTAssertEqual(plan(tasks, most: 10).filter { $0.kind == .morning }.count, 7)
        XCTAssertEqual(plan(tasks, most: 3).map(\.kind), [.morning, .morning, .morning])
        XCTAssertTrue(plan(tasks, most: 0).isEmpty)
    }

    // MARK: What has already come

    func testAReminderThatNoLongerHoldsIsTakenOffTheLockScreen() {
        let delivered = [
            "reminder.morning.2026-12-27", "reminder.task.2026-12-27.old",
            "reminder.morning.2026-12-28", "reminder.task.2026-12-28.rent", "reminder.task.2026-12-28.call",
            "com.cortex.duo.assistant.1234"
        ]
        // Rent is still open; the call was done. Yesterday's are over.
        let spent = Reminders.spent(delivered, tasks: [task("rent", today), task("book", "2026-12-30")], today: today)
        XCTAssertEqual(spent, ["reminder.morning.2026-12-27", "reminder.task.2026-12-27.old", "reminder.task.2026-12-28.call"])
        // Nothing left due today: the morning line goes too. What is not a reminder is never touched.
        XCTAssertEqual(Reminders.spent(delivered, tasks: [], today: today),
                       delivered.filter { $0.hasPrefix("reminder.") })
        // Put off with Not today, a task's reminder goes as a done one's does.
        XCTAssertTrue(Reminders.spent(delivered, tasks: [task("rent", today)], hidden: ["rent": "2026-12-29"], today: today)
            .contains("reminder.task.2026-12-28.rent"))
    }

    // MARK: Settings

    func testSettingsAreKeptAndStartOff() throws {
        let name = "reminders.test.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        XCTAssertEqual(ReminderSettings.saved(in: defaults), ReminderSettings(on: false, hour: 8))
        ReminderSettings(on: true, hour: 6).remember(in: defaults)
        XCTAssertEqual(ReminderSettings.saved(in: defaults), ReminderSettings(on: true, hour: 6))
        // An hour that is not a morning's is the usual one.
        ReminderSettings(on: true, hour: 19).remember(in: defaults)
        XCTAssertEqual(ReminderSettings.saved(in: defaults), ReminderSettings(on: true, hour: 8))
    }

    func testAnHourIsWrittenAsThePhoneWritesTheTime() {
        XCTAssertEqual(Reminders.clock(8, locale: Locale(identifier: "en_GB")), "08:00")
        XCTAssertEqual(Reminders.clock(13, locale: Locale(identifier: "de_DE")), "13:00")
        let american = Reminders.clock(8, locale: Locale(identifier: "en_US"))
        XCTAssertTrue(american.hasPrefix("8:00"))
        XCTAssertTrue(american.hasSuffix("AM"))
    }

    func testAMomentIsTheDayAndTheHour() throws {
        let date = try XCTUnwrap(Day.calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 7, minute: 59)))
        XCTAssertEqual(Reminders.Moment(date), Reminders.Moment(day: today, hour: 7))
    }
}
