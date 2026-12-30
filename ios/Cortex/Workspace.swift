import Foundation
import Observation

// Own the draft above the view hierarchy. Switching display or sheet size
// can rebuild the editor without replacing the note being edited.
@Observable
final class Draft {
    let original: Note?
    var title: String
    var content: String
    var selection = NSRange(location: 0, length: 0)
    var bodyFocused = false
    var titleFocused = false
    var started = false
    private var newNote: Note?

    init(_ note: Note?) {
        original = note
        title = note?.title ?? ""
        content = note?.body ?? ""
    }

    var dirty: Bool { title != (original?.title ?? "") || content != (original?.body ?? "") }

    /// Where a line of the text ends, counted as the editor counts: the place
    /// to go on writing from. A line past the last is the end of the text.
    static func end(ofLine line: Int, in text: String) -> Int {
        let lines = text.components(separatedBy: "\n")
        let last = min(max(line, 0), lines.count - 1)
        return lines.prefix(last + 1).reduce(0) { $0 + $1.utf16.count + 1 } - 1
    }

    func format(_ marker: String) {
        let source = content as NSString
        guard NSMaxRange(selection) <= source.length else { return }
        if marker == "[[" {
            let text = source.substring(with: selection)
            content = source.replacingCharacters(in: selection, with: "[[" + text + "]]")
            selection = NSRange(location: selection.location + 2 + text.utf16.count, length: 0)
        } else {
            // Change the current paragraph's style without stacking list markers.
            let line = source.lineRange(for: NSRange(location: selection.location, length: 0))
            let text = source.substring(with: line)
            let prefix = text.prefix { $0 == " " || $0 == "\t" }
            let start = line.location + prefix.utf16.count
            let existing = source.range(of: #"^(?:#{1,6} |[-*] (?:\[[xX ]\] )?)"#, options: .regularExpression,
                                        range: NSRange(location: start, length: NSMaxRange(line) - start))
            let replacement = existing.location == NSNotFound ? NSRange(location: start, length: 0) : existing
            let next = source.substring(with: replacement) == marker ? "" : marker
            content = source.replacingCharacters(in: replacement, with: next)
            let caret = max(selection.location, NSMaxRange(replacement)) + next.utf16.count - replacement.length
            selection = NSRange(location: caret, length: 0)
        }
        bodyFocused = true
    }

    /// The line the caret is on, without its line break.
    private var line: (range: NSRange, text: String) {
        let source = content as NSString
        let at = min(selection.location, source.length)
        var range = source.lineRange(for: NSRange(location: at, length: 0))
        while range.length > 0, [10, 13].contains(source.character(at: NSMaxRange(range) - 1)) { range.length -= 1 }
        return (range, source.substring(with: range))
    }

    /// The day the line being written is due, and the line's words.
    var due: String? { Due.day(in: line.text) }
    var dueWords: String {
        Due.words(line.text).replacingOccurrences(of: #"^\s*(?:#{1,6} |[-*] (?:\[[xX ]\] ?)?|> )"#, with: "", options: .regularExpression).trimmed
    }

    /// `@due` has just been written: the calendar is what comes next.
    var askedForDue: Bool {
        let before = (line.text as NSString).substring(to: min(max(selection.location - line.range.location, 0), line.range.length))
        return before.range(of: #"(?:^|\s)@due$"#, options: .regularExpression) != nil
    }

    /// Gives the line being written a day, or takes its day away. Only a
    /// task has a day, so a line that is not one becomes one.
    func due(_ day: String?) {
        let (range, text) = line
        let next = Due.set(day, in: day == nil ? text : Due.task(text))
        content = (content as NSString).replacingCharacters(in: range, with: next)
        // Writing goes on at the end of the words, and the day stays last.
        let marker = (next as NSString).range(of: " @due(", options: .backwards)
        let caret = marker.location == NSNotFound ? (next as NSString).length : marker.location
        selection = NSRange(location: range.location + caret, length: 0)
        bodyFocused = true
    }

    /// What is being written that the vault already has names for.
    enum Completing: Equatable {
        /// A link to a note, open at `[[`, and the words written after it.
        case link(String)
        /// A tag, after its `#`.
        case tag(String)

        var written: String {
            switch self { case .link(let text), .tag(let text): text }
        }
    }

    /// The link or tag the caret is at the end of, or nothing.
    var completing: Completing? {
        guard selection.length == 0 else { return nil }
        let before = (line.text as NSString).substring(to: min(max(selection.location - line.range.location, 0), line.range.length))
        if let open = before.range(of: "[[", options: .backwards) {
            let written = String(before[open.upperBound...])
            if !written.contains("]"), !written.contains("|") { return .link(written) }
        }
        // `#` and a space begin a heading: at the start of a line a tag is offered once it has a letter.
        // The computer reads no tag in a heading either.
        if let found = before.firstMatch(of: #/(^|\s)#([\p{L}\p{N}_\/-]*)$/#),
           !(found.2.isEmpty && before.trimmed == "#"), !before.matches(#"^\s*#{1,6} "#) {
            return .tag(String(found.2))
        }
        return nil
    }

    /// The few names that fit what is being written, the closest first: those
    /// that begin with it, then those that hold it. The order they came in
    /// (the newest first) is kept within each.
    static func fitting(_ written: String, among names: [String], limit: Int = 8) -> [String] {
        var seen = Set<String>()
        let all = names.filter { !$0.trimmed.isEmpty && seen.insert($0.lowercased()).inserted }
        let text = written.trimmed
        guard !text.isEmpty else { return Array(all.prefix(limit)) }
        let begins = all.filter { $0.range(of: text, options: [.caseInsensitive, .diacriticInsensitive, .anchored]) != nil }
        let holds = all.filter { name in
            !begins.contains(name) && name.range(of: text, options: [.caseInsensitive, .diacriticInsensitive]) != nil
        }
        // Written out in full, there is nothing left to offer.
        return Array((begins + holds).filter { $0.caseInsensitiveCompare(text) != .orderedSame || all.count == 1 }.prefix(limit))
    }

    /// Finishes the link or tag being written with a name chosen from the
    /// vault, and goes on writing after it.
    func complete(_ name: String) {
        guard let completing else { return }
        let source = content as NSString
        let start = selection.location - completing.written.utf16.count
        var end = selection.location
        var text = name
        if case .link = completing {
            // The link's own brackets may already be closed after the caret.
            if end + 2 <= source.length, source.substring(with: NSRange(location: end, length: 2)) == "]]" { end += 2 }
            text += "]]"
        } else if end == source.length || source.substring(with: NSRange(location: end, length: 1)) != " " {
            text += " "
        }
        content = source.replacingCharacters(in: NSRange(location: start, length: end - start), with: text)
        selection = NSRange(location: start + text.utf16.count, length: 0)
        bodyFocused = true
    }

    var readingAnchor: Int? {
        let lines = content.components(separatedBy: "\n")
        var remaining = selection.location
        var line = 0
        while line < lines.count, remaining > lines[line].utf16.count {
            remaining -= lines[line].utf16.count + 1
            line += 1
        }
        let index = Markdown.blocks(lines).lastIndex { $0.sourceLine <= line }
        return index == 0 ? nil : index
    }

    func note(copy: Bool) -> Note {
        let name = title.trimmed.isEmpty ? String(content.trimmed.prefix(50).prefix(while: { !$0.isNewline })) : title.trimmed
        var note = (copy ? nil : original) ?? newNote ?? Note.new(name)
        if copy || original == nil { newNote = note }
        if (copy || title != original?.title) && name != note.title { note.title = name }
        note.body = content
        return note
    }
}

enum Panel: Identifiable {
    case connection, editor(Draft)
    var id: String {
        switch self {
        case .connection: "connection"
        case .editor(let draft): draft.original?.path ?? "new"
        }
    }
}

@MainActor @Observable
final class Workspace {
    private(set) var server: Server?
    private(set) var name = ""
    private(set) var revision = 0
    private(set) var entries: [Entry] = [] {
        didSet {
            shelf = Shelf(entries)
            revision += 1
        }
    }
    /// What the side panel lists of those notes.
    private(set) var shelf = Shelf()
    /// What is in the trash, for the foot of the side panel.
    private(set) var trashed: [Trashed] = []
    private(set) var favorites: [String] = []
    private(set) var selected: Note?
    private var sample: Sample?
    private var journal = Journal()
    private var history: [String] = []
    var panel: Panel?
    var readingAnchors: [String: Int] = [:]
    var libraryAnchor: String?
    var draft: Draft? {
        if case .editor(let draft) = panel { return draft }
        return nil
    }
    var connecting: Bool {
        get { if case .connection = panel { return true }; return false }
        set { panel = newValue ? .connection : nil }
    }
    /// Where in a note writing begins when it is opened by a double tap.
    enum Place: Equatable {
        /// At the end of this line of the text.
        case line(Int)
        case end, title
    }

    /// Opens the editor. With a `place`, the keyboard comes up there at once:
    /// that is what a double tap on the page asks for, and the only way a
    /// note on show is edited. Without one the note opens where it was being
    /// read and waits to be pressed; a new note (`nil`) opens on its title.
    func edit(_ note: Note?, at place: Place? = nil) {
        // Nothing is written while only the copy is on show: there is nowhere to save it.
        guard !offline, !busy, draft == nil else { return }
        let draft = Draft(note)
        if let note, let place {
            draft.started = true
            switch place {
            case .title: draft.titleFocused = true
            case .line(let line):
                draft.selection.location = Draft.end(ofLine: line, in: note.body)
                draft.bodyFocused = true
            case .end:
                draft.selection.location = (note.body as NSString).length
                draft.bodyFocused = true
            }
        } else if let note, let index = readingAnchors[note.path], index > 0 {
            let lines = note.body.components(separatedBy: "\n")
            let blocks = Markdown.blocks(lines)
            if blocks.indices.contains(index) {
                let line = blocks[index].sourceLine
                draft.selection.location = lines.prefix(line).reduce(0) { $0 + $1.utf16.count + 1 }
            }
        }
        panel = .editor(draft)
    }
    var reading = false
    var error: String?
    var busy = false
    private(set) var preferences = Preferences.sample
    private(set) var recent: [String] = []
    var collapsed: Set<String> = Workspace.folded
    var expandedFolders = Set<String>()
    /// The long folders showing everything they hold. The top of the notes is "".
    var wholeFolders = Set<String>()
    /// The groups of the side panel that start closed.
    private static let folded: Set<String> = ["recent", "vault", "trash"]
    var searchRequested = false
    var hideSidebar = false
    var query = ""
    var day = Journal.day()
    var todayPath: String { journal.path(day) }
    var canGoBack: Bool { !history.isEmpty || underHome || underCalendar || underHistory || (atHome && allTasks) || atTalk }
    /// Home is showing every task, not only today's. Back returns to today's.
    var allTasks = false
    /// Home has the page's place. The note behind it stays loaded.
    private(set) var atHome = false
    /// The note showing was opened from Home, so Back returns there.
    private var underHome = false
    private var brief: Brief?
    private(set) var agenda: Agenda?
    /// The reading of the notes the open tasks were last read after, so that
    /// what plans from them (Notices.swift) reads them only when Home has not.
    private(set) var agendaAsOf: Int?
    private(set) var agendaProblem: String?
    private(set) var choices = HomeChoices()
    private var choicesKey: String?
    /// The last task marked done here, while it can still be taken back.
    private(set) var undo: Completion?
    /// Done or Undo is waiting on a yes: the note has edits not yet in its history.
    var consent: Consent?
    /// Notes opened on any device, as the computer remembers them.
    private var visited: [String] = []
    /// A paired phone the computer cannot name opens the note instead, and so
    /// does one that cannot reach the computer.
    var canFinish: Bool { (server?.person ?? true) && !offline }
    /// A note that was asked for and has not arrived. The page keeps what it shows until it does.
    private(set) var opening: String?
    /// The note the list should mark: the one asked for, from the moment it is
    /// asked for, and none while Home is showing.
    var shownPath: String? { opening ?? (atHome || atCalendar || atHistory ? nil : selected?.path) }
    func recentNotes(omit: String?) -> [Entry] { Agenda.recent(entries, opened: recent + visited, omit: omit) }
    /// The computer serving this vault, as voice reaches it; nil in the sample vault.
    var voiceHost: VoiceHost? { server.map { ServerVoice(server: $0, user: journal.user.slug, collection: journal.isCollection) } }
    var ordered: [Entry] { entries.sorted { $0.modified > $1.modified } }
    var current: Entry? { entries.first { $0.path == selected?.path } }

    struct Consent: Identifiable {
        enum Step { case done(Commitment), undo(revision: String) }
        let id = UUID()
        let step: Step
        let path: String
    }

    func run(_ action: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { try await action() }
        catch is CancellationError {}
        catch { self.error = error.localizedDescription }
    }

    /// The same for a control that says what went wrong in its own place.
    func attempt(_ action: () async throws -> Void) async -> String? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        do { try await action() }
        catch is CancellationError {}
        catch { return error.localizedDescription }
        return nil
    }

    func start() async {
        do {
            guard let connection = try Connection.saved() else { return try useSample() }
            await resume(connection)
        } catch { self.error = error.localizedDescription }
    }

    /// Opens the vault this phone is paired with: what was last read of it at
    /// once, and the vault itself as soon as the computer answers.
    func resume(_ connection: Connection) async {
        // Keep the address available for retries after an offline launch.
        server = Server(connection: connection)
        if let kept = keep.listing(at: connection.base.absoluteString) { show(kept.listing, from: kept.taken) }
        checking = true
        await sync()
        checking = false
    }

    func restore(_ connection: Connection) async throws {
        server = Server(connection: connection)
        try await refresh()
    }

    func useSample() throws {
        let book = try Sample.load()
        try Connection.forget()
        // Unpaired: nothing of the vault stays on the phone.
        keep.clear()
        show(book)
    }

    // MARK: The copy on this phone

    /// What is on show is the copy kept on this phone, last read from the
    /// computer then. Nil while the computer answers.
    private(set) var copied: Date?
    /// Only the copy is on show: it is read, and nothing is changed.
    var offline: Bool { copied != nil }
    /// The computer is being asked for the first time since the app opened.
    private(set) var checking = false
    /// The notes whose text is on the phone, while only the copy is on show.
    private(set) var keptNotes: Set<String> = []
    /// A note that was asked for and is not in the copy: said where the copy
    /// is said, in the page, and not put up over it.
    private(set) var missed: String?
    /// The vault on show: the computer's address and the vault's folder
    /// there. What is kept on the phone is kept for it.
    private(set) var place: String?
    /// When the computer last gave the list.
    @ObservationIgnored private var listed: Date?
    @ObservationIgnored private var syncing = false
    @ObservationIgnored private var todayKept: TimeInterval?
    @ObservationIgnored var keep = OfflineCopy()
    static let unreachable = "Your computer can’t be reached."

    /// Whether a note can be opened now: always, unless only the copy is on show and it is not in it.
    func readable(_ path: String) -> Bool { !offline || keptNotes.contains(path) }

    /// Reads the vault again if the computer answers. If it does not, what is
    /// on show stays, marked as a copy. Nothing waits on a computer that is
    /// away, and nothing is put up to say so unless there is nothing to show.
    func sync(quietly: Bool = false) async {
        day = Journal.day()
        guard let server, !syncing else { return }
        syncing = true
        defer { syncing = false }
        do {
            // Asked first, holding nothing up: a computer that is away takes its time to say nothing.
            let (host, vault) = try await server.activeVault(timeout: 8)
            guard !busy else { return }
            busy = true
            defer { busy = false }
            try await load(host, vault: vault, connecting: false)
        } catch is CancellationError {
        } catch let error where error.away {
            if !stale(), !quietly { self.error = error.localizedDescription }
        } catch {
            if !quietly { self.error = error.localizedDescription }
        }
    }

    /// The computer did not answer: what is on show is a copy from when it
    /// last did. False when nothing is on show.
    @discardableResult private func stale() -> Bool {
        guard server != nil, !name.isEmpty else { return false }
        if copied == nil {
            copied = listed ?? .now
            keptNotes = keep.kept(among: entries.map(\.path))
        }
        return true
    }

    /// Nothing is changed while only the copy is on show.
    private func reachable() throws {
        if offline { throw Problem(Self.unreachable + " Nothing can be changed until it can.") }
    }

    /// Opens what was last read of the vault while the computer is away.
    private func show(_ kept: OfflineCopy.Listing, from taken: Date) {
        sample = nil
        name = kept.name
        preferences = kept.preferences
        journal = Journal(template: kept.template, user: kept.user)
        entries = kept.entries
        favorites = kept.favorites
        reset()
        place = kept.place
        copied = taken
        listed = taken
        keptNotes = keep.kept(among: kept.entries.map(\.path))
        visited = kept.visited
        let today = Journal.day()
        let folder = kept.place.split(separator: "|", maxSplits: 1).dropFirst().first.map(String.init)
        choicesKey = folder
        choices = .saved(for: folder, today: today)
        if let tasks = kept.brief {
            // The same tasks, counted from today and not from the day they were read.
            let next = Brief(date: today, queue: tasks.queue, upcoming: tasks.upcoming, remaining: tasks.remaining)
            brief = next
            agenda = Agenda(next, choices: choices)
        }
        selected = keep.note(todayPath) ?? ordered.first { keptNotes.contains($0.path) }.flatMap { keep.note($0.path) }
        revealSelection()
        showHome()
    }

    private func remember() {
        guard let place else { return }
        keep.keep(OfflineCopy.Listing(place: place, name: name, entries: entries, favorites: favorites, preferences: preferences,
                                      template: journal.template, user: journal.user, brief: brief, visited: visited))
    }

    /// Opens a vault kept on the phone.
    func show(_ book: Sample) {
        server = nil
        copied = nil
        missed = nil
        place = nil
        listed = nil
        keptNotes = []
        sample = book
        preferences = .sample
        name = "Sample vault"
        journal = Journal()
        entries = book.entries
        favorites = book.favorites
        reset()
        selected = book.notes[todayPath] ?? ordered.first.flatMap { book.notes[$0.path] }
        revealSelection()
        showHome()
    }

    private func reset(same: Bool = false) {
        pictures = [:]
        pickedViews = [:]
        reading = false
        selected = nil
        history = []
        atHome = false
        underHome = false
        atCalendar = false
        underCalendar = false
        atHistory = false
        underHistory = false
        ledger.clear(keepingDrafts: same)
        datebook = Datebook()
        calendarProblem = nil
        calendarAnchor = nil
        calendarDay = Journal.day()
        calendarMonth = Datebook.month(calendarDay)
        brief = nil
        agenda = nil
        agendaProblem = nil
        undo = nil
        consent = nil
        visited = []
        readingAnchors = [:]
        libraryAnchor = nil
        expandedFolders = []
        wholeFolders = []
        trashed = []
        collapsed = Workspace.folded
        recent = []
        hideSidebar = false
        searchRequested = false
        query = ""
    }

    func connect(_ connection: Connection) async throws {
        let (host, vault) = try await Server(connection: connection).activeVault()
        try await load(host, vault: vault, connecting: true)
    }

    func refresh() async throws {
        day = Journal.day()
        guard let server else { return }
        do {
            let (host, vault) = try await server.activeVault()
            try await load(host, vault: vault, connecting: false)
        } catch let error where error.away {
            stale()
            throw error
        }
    }

    private func load(_ host: Server, vault: String, connecting: Bool) async throws {
        async let list: [Entry] = host.call("list_notes")
        async let stars: [String] = host.call("get_favorites")
        async let settings = host.configuration()
        async let bin: [Trashed]? = try? host.call("list_trash")
        async let folder = host.vaultPath()
        let (notes, paths, (daily, prefs)) = try await (list, stars, settings)
        let binned = await bin ?? []
        let spot = host.connection.base.absoluteString + "|" + (try await folder)
        // Back from the copy of this same vault: the reader stays where they were.
        let returning = copied != nil && spot == place
        let switching = connecting || (server?.vaultID != host.vaultID && !returning)
        let path = switching ? nil : selected?.path
        let next = notes.first { $0.path == path } ?? notes.first { $0.path == daily.path(day) }
            ?? notes.max { $0.modified < $1.modified }
        var detail: Note?
        var readFailure: String?
        if let next {
            do { detail = try await host.read(next.path) }
            catch {
                try Task.checkCancellation()
                readFailure = "Couldn’t open “\(next.title)”. " + error.localizedDescription
            }
        }
        try Task.checkCancellation()
        if connecting { try host.connection.remember() }
        if switching { reset(same: spot == place) }
        schemas = [:]
        server = host
        sample = nil
        name = vault
        entries = notes
        trashed = Trashed.newestFirst(binned)
        favorites = paths
        preferences = prefs
        journal = daily
        selected = detail
        if switching || path != detail?.path { revealSelection() }
        // A vault opens on Home, as it does on the desktop.
        if switching { showHome() }
        if detail == nil && !atHome && !atCalendar && !atHistory { reading = false; hideSidebar = false }
        if let readFailure { error = readFailure }
        // The computer answered: this is the vault itself, and the copy is brought up to date.
        place = spot
        copied = nil
        missed = nil
        keptNotes = []
        listed = .now
        remember()
        if let detail { keep.keep(detail) }
        // Today's note is kept whether or not it was opened today.
        if let today = notes.first(where: { $0.path == daily.path(day) }), today.path != detail?.path, today.modified != todayKept {
            Task {
                guard let note = try? await host.read(today.path), self.place == spot else { return }
                self.keep.keep(note)
                self.todayKept = today.modified
            }
        }
    }

    private func revealSelection() {
        guard let path = selected?.path else { return }
        recent.removeAll { $0 == path }
        recent.insert(path, at: 0)
        recent = Array(recent.prefix(10))
        // A collection's row is marked by its collection's line, which has nothing to open.
        if path != todayPath, Shelf.collection(of: path) == nil { expandedFolders.formUnion(Entry.ancestors(of: path)) }
    }

    func search(_ text: String) async throws -> [Entry] {
        if let server, !offline { return try await server.call("search_notes", ["query": text]) }
        // The copy is searched by what the phone has of it: titles, tags, and the notes kept here.
        return ordered.filter { entry in
            let body = sample?.notes[entry.path]?.body ?? (keptNotes.contains(entry.path) ? keep.note(entry.path)?.body : nil) ?? ""
            return [entry.title, entry.tags.joined(separator: " "), body].contains { $0.localizedStandardContains(text) }
        }
    }

    private func read(_ path: String) async throws -> Note {
        guard let server else {
            guard let note = sample?.notes[path] else { throw Problem("This note couldn’t be found.") }
            return note
        }
        func unkept() -> Problem {
            Problem(Self.unreachable + " “\(entries.first { $0.path == path }?.title ?? "This note")” was not read on this phone before, so there is no copy of it here.")
        }
        if offline {
            guard let note = keep.note(path) else { throw unkept() }
            return note
        }
        do {
            let note = try await server.read(path)
            // What is read is kept, to be read again when the computer is away.
            if place != nil { keep.keep(note) }
            return note
        } catch let problem as Problem where problem.status == 404 {
            keep.forget(path)
            throw problem
        } catch let error where error.away {
            // It went away since the list was read: the copy is opened, if this note is in it.
            stale()
            guard let note = keep.note(path) else { throw offline ? unkept() : error }
            return note
        }
    }

    func open(_ path: String, linked: Bool = false, fromHome: Bool = false, fromCalendar: Bool = false, fromHistory: Bool = false) async throws {
        missed = nil
        if offline, server != nil, !keptNotes.contains(path) {
            missed = entries.first { $0.path == path }?.title ?? "That note"
            return
        }
        opening = path
        // Put down with the note, in one change, or alone when it could not be read.
        defer { if opening == path { opening = nil } }
        let note = try await read(path)
        if linked, !atHome, !atCalendar, !atHistory, let previous = selected?.path, previous != path { history.append(previous) }
        if !linked { history = [] }
        if !linked { underHome = fromHome; underCalendar = fromCalendar; underHistory = fromHistory }
        atHome = false
        atCalendar = false
        atHistory = false
        selected = note
        revealSelection()
        reading = true
    }

    func follow(_ target: String) async throws {
        let entry: Entry?
        if let server, !offline {
            entry = try await server.call("resolve_note", ["target": target])
        } else {
            entry = entries.first { $0.title.caseInsensitiveCompare(target) == .orderedSame || $0.path == target }
        }
        guard let entry else { throw Problem("No note matches “\(target)”.") }
        try await open(entry.path, linked: true)
    }

    func back() async throws {
        if atHome, allTasks { allTasks = false; return }
        // A conversation goes back to where it was opened from: the list, or Home.
        if atTalk {
            if talkFromHome { showHome() } else { ledger.close() }
            return
        }
        guard let previous = history.last else {
            // A task opened from the whole list goes back to the whole list,
            // and a thing opened from a day goes back to that day.
            if underCalendar { showCalendar(on: calendarDay) }
            // A note opened from a conversation goes back to that conversation.
            else if underHistory { showHistory(keeping: true) }
            else if underHome { let all = allTasks; showHome(); allTasks = all } else { reading = false }
            return
        }
        opening = previous
        defer { if opening == previous { opening = nil } }
        selected = try await read(previous)
        history.removeLast()
        revealSelection()
    }

    func links(to note: Note) async throws -> [Entry] {
        if offline { return [] }
        if let server { return try await server.call("get_backlinks", ["path": note.path]) }
        return ordered.filter { sample?.notes[$0.path]?.body.contains("[[\(note.title)]]") == true }
    }

    /// Opens today's note, starting it when there is none. From the
    /// calendar, Back returns to the day it was opened from.
    func today(fromCalendar: Bool = false) async throws {
        day = Journal.day()
        if entries.contains(where: { $0.path == todayPath }) { return try await open(todayPath, fromCalendar: fromCalendar) }
        let note: Note
        try reachable()
        if let server {
            let result = try await server.openDay(journal, date: day)
            note = result.note
            if !result.created {
                showSaved(note)
                history = []
                underCalendar = fromCalendar
                return
            }
        } else {
            var daily = Note.new(day, body: "## Today’s focus\n\n- [ ] ", tags: ["journal"])
            daily.path = todayPath
            note = daily
            try updateSample { $0.put(note) }
        }
        showSaved(note)
        history = []
        underCalendar = fromCalendar
        edit(note)
    }

    private func updateSample(_ edit: (inout Sample) throws -> Void) throws {
        guard var book = sample else { throw Problem("Open a vault first.") }
        try edit(&book)
        try book.persist()
        sample = book
    }

    // MARK: Collections

    /// A view's rows, chart and tiles are worked out by the computer. The
    /// sample vault has none to ask.
    var hasDesktop: Bool { server != nil && !offline }
    /// Why there is none to ask: it is away, or there never was one.
    func needsDesktop(_ sample: String) -> String { offline ? Self.unreachable : sample }
    /// The view each collection's page is showing, by the page's path. A
    /// button can ask for one by name before the page opens.
    var pickedViews: [String: String] = [:]
    @ObservationIgnored private var schemas: [String: [PropertyDef]] = [:]

    func query<T: Decodable & Sendable>(_ command: String, _ args: [String: Any] = [:]) async throws -> T {
        guard let server else { throw Problem("Connect a desktop to see this view.") }
        return try await server.call(command, args, timeout: 30)
    }

    /// The properties a collection's schema file declares: none when it has no file.
    func schema(_ collection: String) async -> [PropertyDef] {
        struct Schema: Decodable { let properties: [PropertyDef] }
        if let known = schemas[collection] { return known }
        guard let server else { return [] }
        do {
            let found: Schema? = try await server.call("get_schema", ["key": collection])
            schemas[collection] = found?.properties ?? []
        } catch {}
        return schemas[collection] ?? []
    }

    /// The views a collection's page keeps, or the two every collection starts with.
    func views(of collection: String) async -> [SavedView] {
        let path = "collections/\(collection)/_index.md"
        let frontmatter = selected?.path == path ? selected?.frontmatter : (try? await read(path))?.frontmatter
        let saved = SavedView.parse(frontmatter ?? [:])
        return saved.isEmpty ? SavedView.starters : saved
    }

    /// Adds a row to a collection, from the collection's own row template
    /// when it has one, as the desktop does.
    func addRow(to collection: String, template: String? = nil, fields: [String: String] = [:], open: Bool) async throws {
        guard let server else { throw Problem("Connect a desktop to add to a collection.") }
        try reachable()
        let source = "collections/" + collection, id = Row.newID()
        var template = template
        if template == nil, let own: [String] = try? await server.call("list_row_templates", ["source": source]), own.contains(collection) {
            template = collection
        }
        if let template {
            try await server.send("add_row_from_template", ["source": source, "id": id, "template": template, "fields": fields])
        } else {
            let seeded = ["title": "Untitled", "created": Journal.day()].merging(fields) { _, given in given }
            try await server.send("add_row", ["source": source, "id": id, "fields": seeded])
        }
        try await refresh()
        if open { try await self.open("\(source)/\(id).md", linked: true) }
    }

    /// Does what a button on a page stands for, and says what it did when
    /// nothing on the page will show it. A link is the page's own to open.
    func press(_ button: ButtonSpec, on note: Note) async throws -> String? {
        if let problem = button.problem(on: note.path) { throw Problem(problem) }
        switch button.action {
        case "add-row":
            try await addRow(to: button.collection ?? "", template: button.template, fields: button.fields(here: note.title), open: button.open)
            return button.open ? nil : "Added to \(Names.inline(button.collection ?? ""))"
        case "open":
            if let collection = button.collection {
                let path = "collections/\(collection)/_index.md"
                pickedViews[path] = button.view
                try await open(path, linked: true)
            } else if let target = button.target {
                if target.contains("/") || target.hasSuffix(".md") { try await open(target, linked: true) } else { try await follow(target) }
            }
            return nil
        case "log":
            struct Tracker: Decodable { let collection, spec: String }
            let collection = button.collection ?? "", item = button.item ?? ""
            let trackers: [Tracker] = try await query("list_trackers")
            guard let tracker = trackers.first(where: { $0.collection == collection }) else {
                throw Problem("\(Names.display(collection)) has no tracker view to log into.")
            }
            let _: Bool = try await query("tracker_toggle", [
                "logSource": Spec.plain(tracker.spec, "log") ?? "collections/\(collection)-log",
                "dateField": Spec.plain(tracker.spec, "date") ?? "date", "doneField": Spec.plain(tracker.spec, "done") ?? "done",
                "date": Journal.day(), "item": item, "on": true])
            try await refresh()
            return "Logged \(item) for today"
        case "set":
            guard let server, let row = Row.of(note.path) else { throw Problem("Connect a desktop to change this row.") }
            let values = button.fields(here: note.title)
            for key in values.keys.sorted() {
                try await server.send("set_cell", ["source": row.source, "rowId": row.id, "field": key, "value": values[key] ?? "", "ty": "text"])
            }
            try await refresh()
            return "Set " + values.keys.sorted().map(Names.inline).joined(separator: ", ")
        default:
            return nil
        }
    }

    /// Writes one property of a row's note, through the check every edit
    /// here goes through: the note must still be as it was read.
    func set(_ key: String, to value: Value, on note: Note) async throws {
        var updated = note
        updated.frontmatter[key] = value
        try await save(updated, original: note)
    }

    // MARK: Pictures

    @ObservationIgnored private var pictures: [String: Data] = [:]

    /// A file under the vault's `assets`, as a note's picture refers to it.
    /// The few most recently shown are kept so a note scrolled back to does
    /// not fetch them again.
    func asset(_ path: String) async -> Data? {
        if let kept = pictures[path] { return kept }
        guard let server, let uri: String = try? await server.call("read_asset", ["relPath": path], timeout: 60),
              let comma = uri.firstIndex(of: ","), let data = Data(base64Encoded: String(uri[uri.index(after: comma)...])) else { return nil }
        if pictures.count >= 16 { pictures.removeAll() }
        pictures[path] = data
        return data
    }

    // MARK: Calendar

    /// The calendar has the page's place. The note behind it stays loaded.
    private(set) var atCalendar = false
    /// The note showing was opened from a day, so Back returns to that day.
    private var underCalendar = false
    /// What has been read of the vault's days.
    private(set) var datebook = Datebook()
    /// The day picked and the month on show. They stay while a note opened
    /// from the day is read, and when the phone is opened or closed.
    private(set) var calendarDay = Journal.day()
    private(set) var calendarMonth = Datebook.month(Journal.day())
    private(set) var calendarProblem: String?
    /// What was at the top of the calendar's list when it was left.
    var calendarAnchor: String?
    /// How many readings are under way.
    private(set) var calendarReading = 0
    /// Where a day's journal note is kept.
    func journalPath(_ day: String) -> String { journal.path(day) }

    /// Shows the calendar: on today, or on the day it was left at.
    func showCalendar(on day: String? = nil) {
        // The toolbar's button starts the calendar at its top; Back returns to where it was.
        if day == nil { calendarAnchor = nil }
        let day = day ?? Journal.day()
        calendarDay = day
        calendarMonth = Datebook.month(day)
        atCalendar = true
        underCalendar = false
        atHistory = false
        underHistory = false
        atHome = false
        underHome = false
        allTasks = false
        history = []
        reading = true
    }

    func pick(_ day: String) {
        calendarDay = day
        calendarMonth = Datebook.month(day)
    }

    func turnMonth(by months: Int) {
        calendarMonth = Datebook.step(calendarMonth, by: months)
        calendarDay = Datebook.landing(in: calendarMonth, today: Journal.day())
    }

    /// Reads the month on show and the one either side. The calendar keeps
    /// what it had until they arrive, and when they do not.
    func loadCalendar() async {
        let span = Datebook.window(around: calendarMonth)
        let today = Journal.day()
        let vault = server?.vaultID
        // The calendar is not in the copy: it keeps what it had read, and says why there is no more.
        if offline {
            calendarProblem = Self.unreachable
            return
        }
        calendarReading += 1
        defer { calendarReading -= 1 }
        do {
            let answer: DatedSpan
            if let server {
                answer = try await server.call("read_calendar", ["from": span.from, "to": span.to, "today": today], timeout: 30)
                guard self.server?.vaultID == vault else { return }
            } else if let sample {
                answer = Datebook.local(notes: Array(sample.notes.values), tasks: sample.brief(today: today).queue, from: span.from, to: span.to)
            } else { return }
            datebook.take(answer)
            calendarProblem = nil
        } catch is CancellationError {
        } catch {
            if Task.isCancelled { return }
            calendarProblem = error.localizedDescription
        }
    }

    /// Reads the notes again and then the calendar, saying what went wrong in the calendar's own place.
    func refreshCalendar() async {
        let (vault, day, month) = (server?.vaultID, calendarDay, calendarMonth)
        if server != nil, let problem = await attempt({ try await refresh() }) {
            calendarProblem = problem
            return
        }
        // A computer started again opens on Home. This was asked for from the
        // calendar, so the calendar is what it returns to, on the same month.
        if server?.vaultID != vault, !atCalendar {
            showCalendar(on: day)
            calendarMonth = month
        }
        await loadCalendar()
    }

    /// Opens a thing from the day it is on.
    func visit(_ item: DayItem) async throws { try await open(item.path, fromCalendar: true) }

    // MARK: What the assistant did

    /// The requests the assistant has finished with, and the taking back of them.
    let ledger = Ledger()
    /// The record has the page's place. The note behind it stays loaded.
    private(set) var atHistory = false
    /// The note showing was opened from the record, so Back returns to it.
    private var underHistory = false

    /// A conversation has the record's place.
    var atTalk: Bool { atHistory && ledger.thread != nil }

    /// The open conversation was opened from Home, so Back returns there.
    private var talkFromHome = false

    /// Opens one conversation in the record's place, whole.
    func showTalk(_ thread: String, fromHome: Bool = false) {
        showHistory()
        ledger.open(thread)
        talkFromHome = fromHome
    }

    /// Reads the open conversation again.
    func loadTalk(quiet: Bool = false) async { await ledger.loadTalk(from: server, quiet: quiet) }

    func showHistory(keeping talk: Bool = false) {
        if !talk {
            ledger.close()
            ledger.arrived()
            talkFromHome = false
        }
        atHistory = true
        underHistory = false
        atHome = false
        underHome = false
        atCalendar = false
        underCalendar = false
        allTasks = false
        history = []
        reading = true
    }
    func loadHistory(older: Bool = false) async { await ledger.load(from: server, older: older) }
    func visitPast(_ path: String) async throws { try await open(path, fromHistory: true) }
    /// Opens a note Claude named in what it said, by its title or its path.
    func visitPast(named target: String) async throws {
        guard let entry = entries.first(where: { $0.title.caseInsensitiveCompare(target) == .orderedSame || $0.path == target }) else {
            throw Problem("No note matches “\(target)”.")
        }
        try await visitPast(entry.path)
    }
    /// Takes back what a request changed, then reads the notes again: some of them have just changed.
    func takeBack(_ entry: Past) async {
        guard await ledger.takeBack(entry, on: server) else { return }
        await run { try await refresh() }
    }

    // MARK: Home

    func showHome() {
        allTasks = false
        atHome = true
        underHome = false
        atCalendar = false
        underCalendar = false
        atHistory = false
        underHistory = false
        history = []
        reading = true
    }

    /// Reads the open tasks again. Home shows what it had until they arrive.
    func loadAgenda() async {
        let today = Journal.day()
        let vault = server?.vaultID
        // The copy's tasks are on show, and asking again would only fail.
        if offline {
            agendaProblem = agenda == nil ? Self.unreachable : nil
            return
        }
        do {
            let next: Brief
            var key: String?
            if let server {
                async let seen: [String]? = try? server.call("get_recent_notes")
                let path = try await server.vaultPath()
                next = try await server.call("read_brief", ["vault": path, "at": today], timeout: 30)
                key = path
                let opened = await seen ?? []
                guard self.server?.vaultID == vault else { return }
                visited = opened
            } else if let sample {
                next = sample.brief(today: today)
            } else { return }
            if agenda == nil || key != choicesKey { choices = .saved(for: key, today: today) }
            choicesKey = key
            brief = next
            agenda = Agenda(next, choices: choices)
            agendaAsOf = revision
            agendaProblem = nil
            if server != nil { remember() }
        } catch is CancellationError {
        } catch {
            if Task.isCancelled { return }
            // Away, with tasks already on show: they stay, as part of the copy.
            if error.away, stale(), agenda != nil { return }
            agendaProblem = error.localizedDescription
        }
    }

    private func choose(_ change: (inout HomeChoices) -> Void) {
        change(&choices)
        choices.remember(for: choicesKey)
        if let brief { agenda = Agenda(brief, choices: choices) }
    }

    /// Makes this the task Home shows first, or lets Home choose again.
    func pin(_ item: Commitment) { choose { $0.focus = $0.focus == item.key ? nil : item.key } }

    /// Moves a task to another day where it is written, or leaves it without
    /// one. The note is read first and saved through the check every edit
    /// goes through, so a task changed since is refused, not overwritten.
    func move(_ item: Commitment, to day: String?) async throws {
        guard day != item.date else { return }
        try reachable()
        let note = try await read(item.path)
        guard let moved = Due.move(item.title, from: item.date, to: day, in: note) else {
            throw Problem("That task has changed since. Open its note to move it.")
        }
        if let server {
            try await server.save(moved, original: note)
            if place != nil { keep.keep(moved) }
        } else {
            try updateSample { $0.put(moved) }
        }
        if selected?.path == moved.path { selected = moved }
        try await tasksChanged()
    }

    /// Not today: off Home until tomorrow. The task and its due date are untouched.
    func postpone(_ item: Commitment) {
        guard let today = agenda?.today else { return }
        choose { $0.hidden[item.id] = Agenda.day(today, offset: 1) }
    }

    func bringBack(_ item: Commitment) { choose { $0.hidden[item.id] = nil } }

    /// Shows the task's note, with Back leading home again.
    func visit(_ item: Commitment) async throws { try await open(item.path, fromHome: true) }

    private func tasksChanged() async throws {
        if server != nil { return try await refresh() }
        guard let sample else { return }
        entries = sample.entries
        if let path = selected?.path { selected = sample.notes[path] }
    }

    /// Ticks the task where it is written. `checkpoint` is the answer to a
    /// question the computer asked first: the note has edits not yet saved to
    /// its history, and marking the task done would save them too.
    func finish(_ item: Commitment, checkpoint: Bool = false) async throws {
        guard let today = agenda?.today else { return }
        let done: Completion
        if let server {
            guard canFinish, item.actionable == true, let revision = item.revision else {
                return try await visit(item)
            }
            var job: [String: Any] = ["vault": try await server.vaultPath(), "date": today, "id": item.id, "revision": revision]
            if checkpoint { job["checkpoint"] = true }
            do { done = try await server.call("finish_commitment", job, timeout: 30) }
            catch let problem as Problem where !checkpoint && problem.message.hasPrefix("Checkpoint required:") {
                consent = Consent(step: .done(item), path: item.path)
                return
            }
        } else {
            var result: Completion?
            try updateSample { result = try $0.finish(item, today: today) }
            guard let result else { return }
            done = result
        }
        undo = done
        // The task leaves Home at once. The notes follow when they have been read again.
        if var brief {
            brief.queue.removeAll { $0.id == item.id }
            brief.upcoming?.removeAll { $0.id == item.id }
            brief.remaining.removeAll { $0.id == item.id }
            self.brief = brief
            agenda = Agenda(brief, choices: choices)
        }
        try await tasksChanged()
    }

    /// Opens the last finished task again.
    func takeBack(revision: String? = nil) async throws {
        guard let done = undo else { return }
        try reachable()
        if let server {
            var job: [String: Any] = ["vault": try await server.vaultPath(), "undo": done.tip]
            if let revision { job["checkpointRevision"] = revision }
            do { let _: Completion = try await server.call("finish_commitment", job, timeout: 30) }
            catch let problem as Problem where revision == nil {
                guard let asked = problem.message.firstMatch(of: #/^Checkpoint required: ([a-f0-9]{64}) (.+)$/#) else { throw problem }
                consent = Consent(step: .undo(revision: String(asked.1)), path: String(asked.2))
                return
            }
        } else {
            try updateSample { try $0.reopen(done) }
        }
        undo = nil
        try await tasksChanged()
    }

    func forgetUndo() { undo = nil }

    /// Writes a dated task into today's note.
    func addTask(_ text: String, due: String) async throws {
        let line = text.trimmed
        guard !line.isEmpty else { return }
        guard !line.contains(where: \.isNewline), !line.contains("@due("), !line.contains("@completed(") else {
            throw Problem("Write the task as one line, and choose its day below.")
        }
        day = Journal.day()
        try reachable()
        if let server {
            let capture = Capture(line)
            try await server.send("append_capture", [
                "vault": try await server.vaultPath(), "id": capture.id, "user": journal.user.slug,
                "date": capture.date, "time": capture.time, "text": capture.text, "folder": false, "due": due
            ])
        } else {
            try updateSample { $0.add(task: line, due: due, to: todayPath, day: day) }
        }
        try await tasksChanged()
    }

    func favorite(_ path: String) async throws {
        try reachable()
        var paths: [String] = favorites
        if let server { paths = try await server.call("get_favorites") }
        if paths.contains(path) { paths.removeAll { $0 == path } } else { paths.append(path) }
        if let server { try await server.send("set_favorites", ["paths": paths]) }
        else { try updateSample { $0.favorites = paths } }
        favorites = paths
    }

    func save(_ note: Note, original: Note?) async throws {
        try reachable()
        if let server {
            try await server.save(note, original: original)
            if place != nil { keep.keep(note) }
            if let original, original.title != note.title {
                do {
                    try await server.send("title_changed", ["path": note.path, "oldTitle": original.title, "newTitle": note.title])
                } catch { self.error = "Note saved. Some links may still use the old title." }
            }
        } else {
            try updateSample { $0.put(note) }
        }
        if let draft { readingAnchors[note.path] = draft.readingAnchor }
        if original == nil { history = []; query = "" }
        showSaved(note)
    }

    private func showSaved(_ note: Note) {
        entries.removeAll { $0.path == note.path }
        entries.append(note.entry(at: .now))
        // A note opened from a day and saved is still under that day.
        underCalendar = underCalendar && !atCalendar && selected?.path == note.path
        underHistory = underHistory && !atHistory && selected?.path == note.path
        selected = note
        atHome = false
        atCalendar = false
        atHistory = false
        underHome = false
        revealSelection()
        reading = true
    }

    /// Puts a note from the trash back where it was.
    func restore(_ item: Trashed) async throws {
        guard let server else { return }
        try reachable()
        try await server.send("restore_trashed", ["id": item.id])
        try await refresh()
    }

    func trash(_ note: Note) async throws {
        try reachable()
        keep.forget(note.path)
        if let server {
            guard try await server.read(note.path) == note else {
                throw Problem("This note changed on the desktop. Refresh and review it first.")
            }
            try await server.send("delete_note", ["path": note.path])
            if let binned: [Trashed] = try? await server.call("list_trash") { trashed = Trashed.newestFirst(binned) }
        } else {
            try updateSample {
                $0.notes.removeValue(forKey: note.path)
                $0.entries.removeAll { $0.path == note.path }
                $0.favorites.removeAll { $0 == note.path }
            }
        }
        entries.removeAll { $0.path == note.path }
        favorites.removeAll { $0 == note.path }
        history = []
        underCalendar = false
        underHistory = false
        reading = false
        selected = nil
        recent.removeAll { $0 == note.path }
        if let next = ordered.first {
            do {
                selected = try await read(next.path)
                revealSelection()
            } catch {
                hideSidebar = false
                self.error = "Note removed. Couldn’t open “\(next.title)”. " + error.localizedDescription
            }
        } else { hideSidebar = false }
    }
}
