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
    /// How many requests the computer's record holds of its conversation, and
    /// what the first of them asked. Nil from a computer that does not say.
    var turns: Int?
    var began: String?

    private enum CodingKeys: String, CodingKey {
        case id, at, ended, text, images, model, outcome, say, question, note, notes, files, commit, undo, thread, turns, began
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
        turns = try c.decodeIfPresent(Int.self, forKey: .turns)
        began = try c.decodeIfPresent(String.self, forKey: .began)
    }

    /// The computer can take this request's conversation up again.
    var canGoOn: Bool { thread != nil }
    /// The request it went on with, when it did not begin its conversation.
    var after: String? { thread == id ? nil : thread }
    /// The conversation it is listed under: its own when the computer names none.
    var talk: String { thread ?? id }
    /// The model that carried it out, as a person reads it.
    var by: String? { model.flatMap { $0.isEmpty ? nil : $0.prefix(1).uppercased() + $0.dropFirst() } }

    /// What was asked, as the list's line for it. A request that was only a picture says so.
    var asked: String {
        // Words that waited on the phone were sent with a note of when they were said: that is Claude's to read.
        let words = Outbox.unbelated(text.trimmed).trimmed
        if !words.isEmpty { return words }
        return images.count > 1 ? "\(images.count) pictures" : images.isEmpty ? "A request with no words" : "A picture"
    }

    var undone: Bool { outcome == "undone" }
    /// What it said, when that is more than how it ended.
    var said: String? {
        let words = say.trimmed
        return words.isEmpty || (outcome == "stopped" && words == "Stopped.") ? nil : words
    }
    /// The question it ended on, when it asked one.
    var asks: String? {
        let words = question?.trimmed ?? ""
        return words.isEmpty ? nil : words
    }
    /// A line or two to know it by in a list: the question it is waiting on,
    /// or what it said, without the marks that set words in bold or as a link.
    var preview: String? { (asks ?? said).map(Self.plain) }
    static func plain(_ text: String) -> String {
        String(Markdown.inline(text).characters).split(whereSeparator: \.isNewline).joined(separator: " ")
    }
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

/// A conversation with the assistant: the requests that went on from one
/// another, as far as they have been read.
struct Talk: Identifiable, Equatable {
    /// The request that began it.
    let id: String
    /// Oldest first.
    var turns: [Past]
    /// How many requests it has on the computer, which may be more than are read.
    var count: Int
    /// What it began with, in the words of its first request.
    var subject: String

    var latest: Past { turns[turns.count - 1] }
    /// What is said next can go on from it.
    var canGoOn: Bool { latest.canGoOn }
    /// The latest request, when it is not the one the conversation is named for.
    var since: String? { count > 1 && latest.asked != subject ? latest.asked : nil }
    /// "3 requests", or nothing for one that was never gone on with.
    var length: String? { count > 1 ? "\(count) requests" : nil }

    /// The list as conversations, the one last spoken in first. `entries` is
    /// newest first, as the computer sends it.
    static func gather(_ entries: [Past]) -> [Talk] {
        var talks: [Talk] = [], place: [String: Int] = [:]
        for entry in entries {
            if let at = place[entry.talk] {
                talks[at].turns.insert(entry, at: 0)
                talks[at].count = max(talks[at].count, talks[at].turns.count)
                // The oldest one read names it, unless the computer has said what began it.
                if talks[at].turns.allSatisfy({ $0.began == nil }) { talks[at].subject = entry.asked }
            } else {
                place[entry.talk] = talks.count
                let began = entry.began.map { Outbox.unbelated($0.trimmed) }
                talks.append(Talk(id: entry.talk, turns: [entry], count: max(entry.turns ?? 1, 1),
                                  subject: began?.isEmpty == false ? began! : entry.asked))
            }
        }
        return talks
    }

    /// One list of both, oldest first, an entry once: the later reading of it wins.
    static func merge(_ first: [Past], _ second: [Past]) -> [Past] {
        var byID: [String: Past] = [:], order: [String] = []
        for entry in second + first {
            if byID[entry.id] == nil { order.append(entry.id) }
            byID[entry.id] = entry
        }
        // The computer names a request by when it was taken, so the names sort as the requests came.
        return order.compactMap { byID[$0] }.sorted { ($0.at, $0.id) < ($1.at, $1.id) }
    }

    /// The conversations of each day, under the day each was last spoken in.
    struct Day: Identifiable, Equatable {
        let title: String
        var talks: [Talk]
        var id: String { title }
    }

    static func days(_ entries: [Past], now: Date = .now, calendar: Calendar = .current, locale: Locale = .current) -> [Day] {
        var days: [Day] = []
        for talk in gather(entries) {
            let title = Past.days([talk.latest], now: now, calendar: calendar, locale: locale).first?.title ?? "Earlier"
            if days.last?.title == title { days[days.count - 1].talks.append(talk) }
            else { days.append(Day(title: title, talks: [talk])) }
        }
        return days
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
    /// Older pages than the first have been read: they are kept when the newest is read again.
    private var deep = false
    /// The conversation last opened, for the list to return to.
    private(set) var left: String?
    /// Reading again while a page is on its way starts over, and the page that was coming is dropped.
    private var turn = 0
    static let page = 20

    /// The conversation that is open, and what has been read of it, oldest first.
    private(set) var thread: String?
    private(set) var spoken: [Past] = []
    /// The open conversation has been asked for by itself at least once.
    private(set) var whole = false
    /// Why the open conversation could not be read again.
    private(set) var threadProblem: String?
    private var threadTurn = 0
    /// The most requests of one conversation that are read at once.
    static let most = 100
    /// What is being typed to go on with a conversation, by the conversation:
    /// it is still there after a look at a note and back.
    var drafts: [String: String] = [:]
    /// Why the words in a conversation's box were not sent, by the conversation,
    /// until they are sent or cleared.
    var unsent: [String: String] = [:]

    /// The open conversation, with what the list already holds of it until the rest arrives.
    var talk: Talk? {
        guard let thread else { return nil }
        let held = entries.filter { $0.talk == thread }
        let turns = Talk.merge(spoken, held.reversed())
        guard let last = turns.last else { return nil }
        let began = turns.compactMap(\.began).first.map { Outbox.unbelated($0.trimmed) }
        return Talk(id: thread, turns: turns, count: max(turns.count, last.turns ?? 0),
                    subject: began?.isEmpty == false ? began! : turns[0].asked)
    }

    /// Forgets what was read. What is being typed to go on with is kept when it
    /// is the same vault that is read again (`keepingDrafts`): its computer was
    /// only started again.
    func clear(keepingDrafts: Bool = false) {
        let typed = (drafts, unsent)
        defer { if keepingDrafts { (drafts, unsent) = typed } }
        turn += 1
        entries = []; more = false; next = nil; problem = nil; refusals = [:]; takingBack = nil; read = false; reading = false
        deep = false; left = nil
        drafts = [:]
        unsent = [:]
        close()
    }

    /// Opens a conversation, or with nil closes the one that is open.
    func open(_ thread: String?) {
        guard thread != self.thread else { return }
        threadTurn += 1
        self.thread = thread
        if let thread { left = thread }
        spoken = []; whole = false; threadProblem = nil
    }

    func close() { open(nil) }

    /// The list has gone back to the conversation that was left, or is opened afresh.
    func arrived() { left = nil }

    /// Reads the open conversation again, whole. A computer that cannot list
    /// one by itself answers with everything, and what is not of it is left out.
    /// Read `quiet`ly, a failure is not said: it is a look to see whether anything is new.
    func loadTalk(from server: Server?, quiet: Bool = false) async {
        guard let server, let thread else { return }
        threadTurn += 1
        let mine = threadTurn
        do {
            let page: Page = try await server.call("assistant_history", ["limit": Self.most, "thread": thread])
            guard mine == threadTurn else { return }
            spoken = Talk.merge(page.entries.filter { $0.talk == thread }, [])
            whole = true
            threadProblem = nil
        } catch is CancellationError {
        } catch let error as URLError where error.code == .cancelled {
            // Left for somewhere else while it was being read: nothing went wrong.
        } catch {
            guard mine == threadTurn, !quiet else { return }
            threadProblem = Self.plain(error)
            whole = true
        }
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
            // Pages are of requests, and the list is of conversations: a page of older
            // requests that all went on with conversations already listed adds no row,
            // so reading goes on until one is added or there is nothing older.
            let listed = Talk.gather(entries).count
            var gathered = older ? entries : [], cursor = older ? next : nil
            repeat {
                var args: [String: Any] = ["limit": Self.page]
                if older, let cursor { args["before"] = cursor }
                let page: Page = try await server.call("assistant_history", args)
                guard mine == turn else { return }
                // A request that ended while the list was open comes in at the top of a fresh reading.
                let held = Set(gathered.map(\.id))
                gathered += page.entries.filter { !held.contains($0.id) }
                cursor = page.next
            } while older && cursor != nil && Talk.gather(gathered).count == listed
            if older {
                deep = true
            } else if deep {
                // Read again with earlier conversations showing (back from one of them, or a
                // request has just ended): what is new comes in at the top and they stay.
                let newest = Set(gathered.map(\.id))
                gathered += entries.filter { !newest.contains($0.id) }
                cursor = next
            }
            entries = gathered
            next = cursor
            more = cursor != nil
            problem = nil
            read = true
        } catch is CancellationError {
        } catch let error as URLError where error.code == .cancelled {
            // Left for somewhere else while it was being read: nothing went wrong.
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
            if let index = spoken.firstIndex(where: { $0.id == entry.id }) {
                spoken[index].outcome = "undone"
                spoken[index].undo = false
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
