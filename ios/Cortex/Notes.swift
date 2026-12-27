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
    var children: [String: [String]] = [:]
    var notes: [String: [Entry]] = [:]
    var count: [String: Int] = [:]

    init(_ entries: [Entry]) {
        for entry in entries.sorted(by: { $0.title.localizedStandardCompare($1.title) == .orderedAscending }) {
            var parent = ""
            for folder in entry.directories {
                if count[folder] == nil { children[parent, default: []].append(folder) }
                count[folder, default: 0] += 1
                parent = folder
            }
            notes[parent, default: []].append(entry)
        }
        for key in children.keys {
            children[key]?.sort { $0.localizedStandardCompare($1) == .orderedAscending }
        }
    }

    enum Row: Identifiable {
        case folder(String, Int, Int)
        case note(Entry, Int)
        var id: String {
            switch self {
            case .folder(let path, _, _): "folder-" + path
            case .note(let entry, _): "note-" + entry.path
            }
        }
    }

    func rows(expanded: Set<String>, parent: String = "", depth: Int = 0) -> [Row] {
        var result: [Row] = []
        for child in children[parent] ?? [] {
            result.append(.folder(child, depth, count[child] ?? 0))
            if expanded.contains(child) {
                result += rows(expanded: expanded, parent: child, depth: depth + 1)
            }
        }
        result += (notes[parent] ?? []).map { .note($0, depth) }
        return result
    }
}
