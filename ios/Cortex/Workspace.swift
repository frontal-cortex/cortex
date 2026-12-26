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
            outline = Outline(entries)
            revision += 1
        }
    }
    private(set) var outline = Outline([])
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
    func edit(_ note: Note?) {
        let draft = Draft(note)
        if let note, let index = readingAnchors[note.path], index > 0 {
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
    var collapsed: Set<String> = ["recent"]
    var expandedFolders = Set<String>()
    var searchRequested = false
    var hideSidebar = false
    var query = ""
    var day = Journal.day()
    var todayPath: String { journal.path(day) }
    var canGoBack: Bool { !history.isEmpty }
    /// The computer serving this vault, as voice reaches it; nil in the sample vault.
    var voiceHost: VoiceHost? { server.map { ServerVoice(server: $0, user: journal.user.slug, collection: journal.isCollection) } }
    var ordered: [Entry] { entries.sorted { $0.modified > $1.modified } }
    var current: Entry? { entries.first { $0.path == selected?.path } }

    func run(_ action: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { try await action() }
        catch is CancellationError {}
        catch { self.error = error.localizedDescription }
    }

    func start() async {
        await run {
            if let connection = try Connection.saved() {
                try await restore(connection)
            } else {
                try useSample()
            }
        }
    }

    func restore(_ connection: Connection) async throws {
        // Keep the address available for foreground retries after an offline launch.
        server = Server(connection: connection)
        try await refresh()
    }

    func useSample() throws {
        let book = try Sample.load()
        try Connection.forget()
        server = nil
        sample = book
        preferences = .sample
        name = "Sample vault"
        journal = Journal()
        entries = book.entries
        favorites = book.favorites
        reset()
        selected = book.notes[todayPath] ?? ordered.first.flatMap { book.notes[$0.path] }
        reading = selected != nil
        revealSelection()
    }

    private func reset() {
        reading = false
        selected = nil
        history = []
        readingAnchors = [:]
        libraryAnchor = nil
        expandedFolders = []
        collapsed = ["recent"]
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
        let (host, vault) = try await server.activeVault()
        try await load(host, vault: vault, connecting: false)
    }

    private func load(_ host: Server, vault: String, connecting: Bool) async throws {
        async let list: [Entry] = host.call("list_notes")
        async let stars: [String] = host.call("get_favorites")
        async let settings = host.configuration()
        let (notes, paths, (daily, prefs)) = try await (list, stars, settings)
        let switching = connecting || server?.vaultID != host.vaultID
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
        if switching { reset() }
        server = host
        sample = nil
        name = vault
        entries = notes
        favorites = paths
        preferences = prefs
        journal = daily
        selected = detail
        if switching { reading = detail != nil }
        if switching || path != detail?.path { revealSelection() }
        if detail == nil { reading = false; hideSidebar = false }
        if let readFailure { error = readFailure }
    }

    private func revealSelection() {
        guard let path = selected?.path else { return }
        recent.removeAll { $0 == path }
        recent.insert(path, at: 0)
        recent = Array(recent.prefix(10))
        if path != todayPath { expandedFolders.formUnion(Entry.ancestors(of: path)) }
    }

    func search(_ text: String) async throws -> [Entry] {
        if let server { return try await server.call("search_notes", ["query": text]) }
        return ordered.filter { entry in
            [entry.title, entry.tags.joined(separator: " "), sample?.notes[entry.path]?.body ?? ""]
                .contains { $0.localizedStandardContains(text) }
        }
    }

    private func read(_ path: String) async throws -> Note {
        if let server { return try await server.read(path) }
        guard let note = sample?.notes[path] else { throw Problem("This note couldn’t be found.") }
        return note
    }

    func open(_ path: String, linked: Bool = false) async throws {
        let note = try await read(path)
        if linked, let previous = selected?.path, previous != path { history.append(previous) }
        if !linked { history = [] }
        selected = note
        revealSelection()
        reading = true
    }

    func follow(_ target: String) async throws {
        let entry: Entry?
        if let server {
            entry = try await server.call("resolve_note", ["target": target])
        } else {
            entry = entries.first { $0.title.caseInsensitiveCompare(target) == .orderedSame || $0.path == target }
        }
        guard let entry else { throw Problem("No note matches “\(target)”.") }
        try await open(entry.path, linked: true)
    }

    func back() async throws {
        guard let previous = history.last else { reading = false; return }
        selected = try await read(previous)
        history.removeLast()
        revealSelection()
    }

    func links(to note: Note) async throws -> [Entry] {
        if let server { return try await server.call("get_backlinks", ["path": note.path]) }
        return ordered.filter { sample?.notes[$0.path]?.body.contains("[[\(note.title)]]") == true }
    }

    func today() async throws {
        day = Journal.day()
        if entries.contains(where: { $0.path == todayPath }) { return try await open(todayPath) }
        let note: Note
        if let server {
            let result = try await server.openDay(journal, date: day)
            note = result.note
            if !result.created {
                showSaved(note)
                history = []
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
        edit(note)
    }

    private func updateSample(_ edit: (inout Sample) -> Void) throws {
        guard var book = sample else { throw Problem("Open a vault first.") }
        edit(&book)
        try book.persist()
        sample = book
    }

    func favorite(_ path: String) async throws {
        var paths: [String] = favorites
        if let server { paths = try await server.call("get_favorites") }
        if paths.contains(path) { paths.removeAll { $0 == path } } else { paths.append(path) }
        if let server { try await server.send("set_favorites", ["paths": paths]) }
        else { try updateSample { $0.favorites = paths } }
        favorites = paths
    }

    func save(_ note: Note, original: Note?) async throws {
        if let server {
            try await server.save(note, original: original)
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
        selected = note
        revealSelection()
        reading = true
    }

    func trash(_ note: Note) async throws {
        if let server {
            guard try await server.read(note.path) == note else {
                throw Problem("This note changed on the desktop. Refresh and review it first.")
            }
            try await server.send("delete_note", ["path": note.path])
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
