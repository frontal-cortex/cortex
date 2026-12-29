import Foundation
import Observation

/// A request the assistant was given and has finished with, as the computer
/// keeps it (`assistant_history`, docs/voice.md under "What it did").
struct Past: Decodable, Identifiable, Equatable {
    struct Touched: Decodable, Equatable, Identifiable {
        let path, title, change: String
        var id: String { path }
        /// "Created", "Changed" or "Deleted", or the computer's own word for anything newer.
        var label: String { change.prefix(1).uppercased() + change.dropFirst() }
        /// A deleted note has nothing to open.
        var opens: Bool { change != "deleted" }
    }

    let id: String
    let at: String
    var ended: String?
    var text = ""
    var images: [String] = []
    var model: String?
    var outcome = "done"
    var say = ""
    var question: String?
    var note: String?
    var notes: [Touched] = []
    var files: [String] = []
    var commit: String?
    var undo = false
    /// The conversation it belongs to: the id of the request that began it,
    /// its own when it went on with nothing. Nil from a computer that cannot
    /// go on with a request.
    var thread: String?

    private enum CodingKeys: String, CodingKey {
        case id, at, ended, text, images, model, outcome, say, question, note, notes, files, commit, undo, thread
    }

    init(id: String, at: String, text: String = "", outcome: String = "done", say: String = "", question: String? = nil,
         notes: [Touched] = [], files: [String] = [], images: [String] = [], undo: Bool = false, thread: String? = nil) {
        self.id = id; self.at = at; self.text = text; self.outcome = outcome; self.say = say; self.question = question
        self.notes = notes; self.files = files; self.images = images; self.undo = undo; self.thread = thread
    }

    /// A computer newer or older than the phone may send more keys or fewer. Only what names the request is required.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        at = try c.decode(String.self, forKey: .at)
        ended = try c.decodeIfPresent(String.self, forKey: .ended)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        images = try c.decodeIfPresent([String].self, forKey: .images) ?? []
        model = try c.decodeIfPresent(String.self, forKey: .model)
        outcome = try c.decodeIfPresent(String.self, forKey: .outcome) ?? "done"
        say = try c.decodeIfPresent(String.self, forKey: .say) ?? ""
        question = try c.decodeIfPresent(String.self, forKey: .question)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        notes = try c.decodeIfPresent([Touched].self, forKey: .notes) ?? []
        files = try c.decodeIfPresent([String].self, forKey: .files) ?? []
        commit = try c.decodeIfPresent(String.self, forKey: .commit)
        undo = try c.decodeIfPresent(Bool.self, forKey: .undo) ?? false
        thread = try c.decodeIfPresent(String.self, forKey: .thread)
    }

    /// The computer can take this request's conversation up again.
    var canGoOn: Bool { thread != nil }
    /// The request it went on with, when it did not begin its conversation.
    var after: String? { thread == id ? nil : thread }

    /// What was asked, as the list's line for it. A request that was only a picture says so.
    var asked: String {
        let words = text.trimmed
        if !words.isEmpty { return words }
        return images.count > 1 ? "\(images.count) pictures" : images.isEmpty ? "A request with no words" : "A picture"
    }

    var undone: Bool { outcome == "undone" }
    /// There is something left to take back. The computer may still refuse, and says why.
    var canTakeBack: Bool { undo && !undone }

    /// How it ended, when that is not simply that it finished.
    var ending: String? {
        switch outcome {
        case "done": nil
        case "stopped": "Stopped"
        case "failed": "Could not finish"
        case "undone": "Taken back"
        default: outcome.prefix(1).uppercased() + outcome.dropFirst()
        }
    }

    /// What it changed, in a few words: "2 notes", "1 note and 1 other file", or nothing.
    var changed: String? {
        func count(_ n: Int, _ one: String, _ many: String) -> String { "\(n) \(n == 1 ? one : many)" }
        switch (notes.count, files.count) {
        case (0, 0): return nil
        case (let n, 0): return count(n, "note", "notes")
        case (0, let f): return count(f, "file", "files")
        case (let n, let f): return count(n, "note", "notes") + " and " + count(f, "other file", "other files")
        }
    }

    var date: Date? { Self.stamp.date(from: at) }
    private static let stamp: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    /// The requests of one day, under what that day is called.
    struct Day: Identifiable, Equatable {
        let title: String
        var entries: [Past]
        var id: String { title }
    }

    /// The list in days, newest first, as it arrived: "Today", "Yesterday", then the date.
    static func days(_ entries: [Past], now: Date = .now, calendar: Calendar = .current, locale: Locale = .current) -> [Day] {
        var days: [Day] = []
        for entry in entries {
            let title = entry.date.map { name($0, now: now, calendar: calendar, locale: locale) } ?? "Earlier"
            if days.last?.title == title { days[days.count - 1].entries.append(entry) }
            else { days.append(Day(title: title, entries: [entry])) }
        }
        return days
    }

    private static func name(_ date: Date, now: Date, calendar: Calendar, locale: Locale) -> String {
        let from = calendar.startOfDay(for: date), to = calendar.startOfDay(for: now)
        switch calendar.dateComponents([.day], from: from, to: to).day ?? 0 {
        case 0: return "Today"
        case 1: return "Yesterday"
        default:
            var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).weekday(.wide).day().month(.wide)
            if calendar.component(.year, from: date) != calendar.component(.year, from: now) { style = style.year() }
            return date.formatted(style)
        }
    }
}

/// What the assistant has done in this vault, read a page at a time, and the
/// taking back of any of it. What goes wrong is said beside the request it
/// went wrong for, not in an alert.
@MainActor @Observable
final class Ledger {
    private struct Page: Decodable { let entries: [Past]; let next: String? }

    private(set) var entries: [Past] = []
    /// There are older requests than the ones read.
    private(set) var more = false
    private(set) var reading = false
    /// The list has been read at least once, so an empty one means there is nothing.
    private(set) var read = false
    private(set) var problem: String?
    /// Why a request could not be taken back, by the request.
    private(set) var refusals: [String: String] = [:]
    /// The request being taken back.
    private(set) var takingBack: String?
    private var next: String?
    /// Reading again while a page is on its way starts over, and the page that was coming is dropped.
    private var turn = 0
    static let page = 20

    func clear() {
        turn += 1
        entries = []; more = false; next = nil; problem = nil; refusals = [:]; takingBack = nil; read = false; reading = false
    }

    /// Reads the newest requests, or with `older` the page after the ones held.
    func load(from server: Server?, older: Bool = false) async {
        guard let server else { clear(); read = true; return }
        if older, (reading || next == nil) { return }
        turn += 1
        let mine = turn
        reading = true
        defer { if mine == turn { reading = false } }
        do {
            var args: [String: Any] = ["limit": Self.page]
            if older, let next { args["before"] = next }
            let page: Page = try await server.call("assistant_history", args)
            guard mine == turn else { return }
            // A request that ended while the list was open comes in at the top of a fresh reading.
            let held = Set(older ? entries.map(\.id) : [])
            entries = older ? entries + page.entries.filter { !held.contains($0.id) } : page.entries
            next = page.next
            more = page.next != nil
            problem = nil
            read = true
        } catch is CancellationError {
        } catch {
            guard mine == turn else { return }
            problem = Self.plain(error)
            read = true
        }
    }

    /// Takes back what one request changed. True when the computer did.
    func takeBack(_ entry: Past, on server: Server?) async -> Bool {
        guard let server, takingBack == nil else { return false }
        takingBack = entry.id
        refusals[entry.id] = nil
        defer { takingBack = nil }
        do {
            try await server.send("assistant_undo", ["id": entry.id])
            if let index = entries.firstIndex(where: { $0.id == entry.id }) {
                entries[index].outcome = "undone"
                entries[index].undo = false
            }
            return true
        } catch {
            refusals[entry.id] = Self.plain(error)
            return false
        }
    }

    /// A computer that has not been updated has no such command, and says so in its own terms.
    private static func plain(_ error: Error) -> String {
        if let problem = error as? Problem, problem.status == 404 || problem.message.localizedCaseInsensitiveContains("unknown command") {
            return "The Cortex on your computer is older than this one and keeps no record of requests yet. Update it to see them here."
        }
        // Away is said the way the rest of the app says it, not in the system's words.
        if error.away { return Workspace.unreachable }
        return error.localizedDescription
    }
}
