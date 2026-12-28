import Foundation

// Cortex frontmatter can include nested collection properties. Keep every
// field when editing Markdown, even when the phone has no UI for it.
enum Value: Codable, Equatable {
    case text(String), number(Decimal), floating(Double), flag(Bool), list([Value]), map([String: Value]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let s = try? c.decode(String.self) { self = .text(s) }
        else if let b = try? c.decode(Bool.self) { self = .flag(b) }
        else if let n = try? c.decode(Decimal.self) { self = .number(n) }
        else if let n = try? c.decode(Double.self), n.isFinite { self = .floating(n) }
        else if let a = try? c.decode([Value].self) { self = .list(a) }
        else { self = .map(try c.decode([String: Value].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .text(let s): try c.encode(s)
        case .flag(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .floating(let n): try c.encode(n)
        case .list(let a): try c.encode(a)
        case .map(let m): try c.encode(m)
        }
    }

    var string: String? { if case let .text(s) = self { return s }; return nil }
}

struct Entry: Codable, Identifiable {
    var path: String
    var title: String
    var modified: TimeInterval
    var tags: [String]
    var snippet: String?
    var icon: String?
    /// Frontmatter `parent:`. A collection's page names the collection it sits under.
    var parent: String?

    static func ancestors(of path: String) -> [String] {
        let parts = path.split(separator: "/").dropLast()
        return parts.indices.compactMap { i in
            let folder = parts[...i].joined(separator: "/")
            return folder == "notes" ? nil : folder
        }
    }

    var directories: [String] { Self.ancestors(of: path) }
    var id: String { path }
    var folder: String {
        let components = path.split(separator: "/").dropLast()
        return components.last.map { $0.replacingOccurrences(of: "-", with: " ").capitalized } ?? "Vault"
    }
}

struct Note: Codable, Equatable, Identifiable {
    var path: String
    var frontmatter: [String: Value]
    var body: String
    var id: String { path }
    var title: String {
        get { frontmatter["title"]?.string ?? URL(filePath: path).deletingPathExtension().lastPathComponent }
        set { frontmatter["title"] = .text(newValue) }
    }
    var tags: [String] {
        guard case .list(let tags) = frontmatter["tags"] else { return [] }
        return tags.compactMap(\.string)
    }

    static func new(_ name: String, body: String = "", folder: String = "notes", tags: [String] = []) -> Note {
        let slug = name.slug
        let stem = String(slug.prefix(65)) + "-" + UUID().uuidString.prefix(8).lowercased()
        return Note(path: "\(folder)/\(stem).md",
                    frontmatter: ["title": .text(name), "tags": .list(tags.map(Value.text)),
                                  "type": .text("note"), "created": .text(Journal.day())], body: body)
    }

    func entry(at date: Date) -> Entry {
        Entry(path: path, title: title, modified: date.timeIntervalSince1970, tags: tags, icon: frontmatter["icon"]?.string)
    }
}

extension String {
    var slug: String {
        lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    }
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct Journal {
    var template = "daily.md"
    var user = ""
    var isCollection: Bool { template.hasPrefix("collections/") }
    var folder: String {
        if isCollection { return template.trimmingCharacters(in: CharacterSet(charactersIn: "/")) }
        return "notes/journal" + (user.slug.isEmpty ? "" : "/" + user.slug)
    }
    func path(_ date: String) -> String { "\(folder)/\(date).md" }

    static func day(_ date: Date = .now) -> String {
        date.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day())
    }
}

struct Sample: Codable {
    var notes: [String: Note] = [:]
    var entries: [Entry] = []
    var favorites: [String] = []

    static var file: URL { URL.applicationSupportDirectory.appending(path: "Sample.json") }

    static func load() throws -> Self {
        if FileManager.default.fileExists(atPath: file.path) {
            return try JSONDecoder().decode(Self.self, from: Data(contentsOf: file))
        }
        var book = Sample()
        func add(_ title: String, _ folder: String, _ tags: [String], _ hours: Double, _ body: String, star: Bool = false) {
            var note = Note.new(title, body: body, folder: "notes/" + folder, tags: tags)
            if folder == "journal" { note.path = Journal().path(Journal.day()) }
            book.put(note, date: .now.addingTimeInterval(-hours * 3600))
            if star { book.favorites.append(note.path) }
        }
        add(Journal.day(), "journal", ["journal"], 0.1, """
        ## Morning pages
        I took the long way down to the lake this morning. The water was so still I could see the pines twice.

        ## Today’s focus
        - [x] Walk before breakfast
        - [ ] Finish the route for [[A weekend in the Alps]] @due(\(Journal.day()))
        - [ ] Pick up film from the lab @due(\(Journal.day(.now.addingTimeInterval(86400))))

        ## A thought to keep
        > Leave a little room in the plan for the unexpected.
        """)
        add("A weekend in the Alps", "travel", ["hiking", "travel"], 0.5, """
        ## Day one · Lake Oeschinen
        Catch the early train to Kandersteg. Take the trail through the forest and stop for lunch by the water.

        ## In the daypack
        - [x] Paper map and compass
        - [ ] Film camera and spare rolls
        - [ ] Windbreaker

        Bring a book from the [[Reading list]] for the train home.
        """, star: true)
        add("Studio ideas", "ideas", ["design"], 2, """
        ## A small space for slow work
        A long oak desk facing the window. Shelves just deep enough for sketchbooks, and a wall to pin up unfinished work.

        - Adjustable lamp with a warm bulb
        - Cork rail above the desk
        - A plant that likes the shade
        """)
        add("Reading list", "books", ["books"], 6, """
        ## On the nightstand
        - [x] **The Living Mountain** — Nan Shepherd
        - [ ] **A Field Guide to Getting Lost** — Rebecca Solnit
        - [ ] **The Peregrine** — J. A. Baker
        """, star: true)
        add("Film photography", "projects", ["photography"], 26, """
        Photograph the same stretch of shore every Sunday. Use one lens and let the weather do the rest.

        Start with the light just before sunrise on [[A weekend in the Alps]].
        """)
        add("Sunday sourdough", "recipes", ["kitchen"], 51, """
        ## One loaf
        - 450 g bread flour
        - 325 g water
        - 90 g active starter
        - 9 g salt

        Rest the dough for half an hour before the first fold.
        """)
        add("Garden notes", "home", ["plants"], 75, "The rosemary needs a larger pot. Save a few cuttings for the kitchen window.")
        return book
    }

    mutating func put(_ note: Note, date: Date = .now) {
        notes[note.path] = note
        entries.removeAll { $0.path == note.path }
        entries.append(note.entry(at: date))
    }

    func persist() throws {
        try FileManager.default.createDirectory(at: Self.file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(self).write(to: Self.file, options: [.atomic, .completeFileProtection])
    }
}

// Group by the entire vault-relative path. Separate folders may share a name.
struct Outline {
    enum Item {
        case folder(String), note(Entry)

        /// Whether this is the note at `path`, or a folder it is somewhere inside.
        func holds(_ path: String) -> Bool {
            switch self {
            case .folder(let folder): path.hasPrefix(folder + "/")
            case .note(let entry): entry.path == path
            }
        }
    }

    /// What each folder lists, in the order it lists it. The top level is "".
    private(set) var items: [String: [Item]] = [:]
    private(set) var count: [String: Int] = [:]

    /// `newestFirst` lists a level by when each thing in it last changed, a
    /// folder counting as its newest note. Otherwise folders come first and
    /// everything is by name.
    init(_ entries: [Entry], newestFirst: Bool = false) {
        var children: [String: [String]] = [:], notes: [String: [Entry]] = [:], latest: [String: TimeInterval] = [:]
        for entry in entries {
            var parent = ""
            for folder in entry.directories {
                if count[folder] == nil { children[parent, default: []].append(folder) }
                count[folder, default: 0] += 1
                latest[folder] = max(latest[folder] ?? 0, entry.modified)
                parent = folder
            }
            notes[parent, default: []].append(entry)
        }
        func before(_ a: String, _ b: String) -> Bool { a.localizedStandardCompare(b) == .orderedAscending }
        for parent in Set(children.keys).union(notes.keys) {
            let folders = (children[parent] ?? []).sorted(by: before)
            let files = (notes[parent] ?? []).sorted { before($0.title, $1.title) }
            let listed = folders.map { (Item.folder($0), latest[$0] ?? 0) } + files.map { (Item.note($0), $0.modified) }
            guard newestFirst else { items[parent] = listed.map(\.0); continue }
            // Two things changed at the same moment keep the order above.
            items[parent] = listed.enumerated()
                .sorted { $0.element.1 != $1.element.1 ? $0.element.1 > $1.element.1 : $0.offset < $1.offset }
                .map(\.element.0)
        }
    }

    /// Whether the note at `path` is somewhere in here, shown or not.
    func lists(_ path: String) -> Bool {
        let folder = Entry.ancestors(of: path).last ?? ""
        return items[folder]?.contains { if case .note(let entry) = $0 { entry.path == path } else { false } } ?? false
    }

    enum Row: Identifiable {
        case folder(String, Int, Int)
        case note(Entry, Int)
        /// The rest of a long folder is held back: how many, and at what depth.
        case more(String, Int, Int)
        /// A long folder is showing everything and can be cut short again.
        case fewer(String, Int)
        var id: String {
            switch self {
            case .folder(let path, _, _): "folder-" + path
            case .note(let entry, _): "note-" + entry.path
            case .more(let parent, _, _), .fewer(let parent, _): "more-" + parent
            }
        }
    }

    /// The rows on show. With a `limit`, a folder lists that many and says how
    /// many it holds back, unless it is in `whole`. A list one over the limit is
    /// shown whole: a row saying one more would take the room of the one. The
    /// thing at `keep` is listed even past the limit, so the note being read
    /// can always be found.
    func rows(expanded: Set<String>, whole: Set<String> = [], limit: Int? = nil, keep: String? = nil,
              parent: String = "", depth: Int = 0) -> [Row] {
        let all = items[parent] ?? []
        var listed = all
        let long = limit.map { all.count > $0 + 1 } ?? false
        if long, let limit, !whole.contains(parent) {
            listed = Array(all.prefix(limit))
            if let keep, let kept = all.dropFirst(limit).first(where: { $0.holds(keep) }) { listed.append(kept) }
        }
        var result: [Row] = []
        for item in listed {
            switch item {
            case .folder(let child):
                result.append(.folder(child, depth, count[child] ?? 0))
                if expanded.contains(child) {
                    result += rows(expanded: expanded, whole: whole, limit: limit, keep: keep, parent: child, depth: depth + 1)
                }
            case .note(let entry):
                result.append(.note(entry, depth))
            }
        }
        if listed.count < all.count { result.append(.more(parent, all.count - listed.count, depth)) }
        else if long { result.append(.fewer(parent, depth)) }
        return result
    }
}
