import Foundation

/// What the side panel lists, and in what order. Nothing in the vault moves:
/// this only decides which of its files the panel shows, and where.
///
/// A collection is one line, however many rows it holds. The notes are the
/// ones somebody wrote as notes, newest first. A day's journal note is left to
/// the calendar, and the vault's own files wait at the foot.
struct Shelf {
    struct Collection: Identifiable, Equatable {
        /// The folder under `collections/`.
        let name: String
        let title: String
        let icon: String?
        /// The collection's own page, when it has one.
        let page: String?
        let rows: Int
        /// How far in it sits: a collection whose page names another as its parent is listed under it.
        let depth: Int
        var id: String { name }
        var folder: String { "collections/" + name }
    }

    private(set) var collections: [Collection] = []
    /// Notes written as notes, and the folders they are kept in.
    private(set) var notes = Outline([])
    private(set) var noteCount = 0
    /// Templates and the files at the top of the vault.
    private(set) var vault = Outline([])
    private(set) var vaultCount = 0
    /// The rows of the collections that have no page to show them on.
    private(set) var rows: [String: [Entry]] = [:]

    /// How many notes a folder lists before it holds the rest back.
    static let limit = 7
    /// How many recently opened notes the panel lists.
    static let recent = 5

    init(_ entries: [Entry] = []) {
        var loose: [Entry] = [], own: [Entry] = []
        var pages: [String: Entry] = [:], members: [String: [Entry]] = [:]
        for entry in entries {
            if let name = Self.collection(of: entry.path) {
                let file = entry.path.split(separator: "/").last.map(String.init) ?? ""
                if entry.path == "collections/\(name)/_index.md" { pages[name] = entry }
                // A file with a leading underscore is a row template, not a row. Its collection is still one.
                members[name, default: []] += file.hasPrefix("_") ? [] : [entry]
            } else if entry.path.hasPrefix("templates/") || !entry.path.contains("/") {
                own.append(entry)
            } else if !Self.isJournalDay(entry.path) {
                loose.append(entry)
            }
        }
        notes = Outline(loose, newestFirst: true)
        noteCount = loose.count
        vault = Outline(own)
        vaultCount = own.count

        let names = Set(pages.keys).union(members.keys)
        func parent(_ name: String) -> String? {
            guard let above = pages[name]?.parent?.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")),
                  above != name, names.contains(above) else { return nil }
            return above
        }
        func loops(_ name: String) -> Bool {
            var seen: Set<String> = [name], at = parent(name)
            while let next = at {
                if !seen.insert(next).inserted { return true }
                at = parent(next)
            }
            return false
        }
        var under: [String: [String]] = [:], top: [String] = []
        for name in names {
            if let above = parent(name), !loops(name) { under[above, default: []].append(name) } else { top.append(name) }
        }
        func title(_ name: String) -> String {
            if let title = pages[name]?.title.trimmed, !title.isEmpty, title.lowercased() != "untitled", title != "_index" { return title }
            let words = name.replacingOccurrences(of: #"[_-]+"#, with: " ", options: .regularExpression).trimmed
            return words.isEmpty ? name : words.prefix(1).uppercased() + words.dropFirst()
        }
        func list(_ names: [String], depth: Int) {
            for name in names.sorted(by: { title($0).localizedStandardCompare(title($1)) == .orderedAscending }) {
                let held = members[name] ?? []
                collections.append(Collection(name: name, title: title(name), icon: pages[name]?.icon, page: pages[name]?.path,
                                              rows: held.count, depth: depth))
                if pages[name] == nil {
                    rows["collections/" + name] = held.sorted { $0.modified != $1.modified ? $0.modified > $1.modified : $0.path < $1.path }
                }
                list(under[name] ?? [], depth: depth + 1)
            }
        }
        list(top, depth: 0)
    }

    /// The collection a path is in: its page, one of its rows, or a file kept beside them.
    static func collection(of path: String) -> String? {
        let parts = path.split(separator: "/")
        guard parts.count > 2, parts[0] == "collections" else { return nil }
        return String(parts[1])
    }

    /// A note named for a day in a folder called `journal`, or in someone's own folder inside it.
    static func isJournalDay(_ path: String) -> Bool {
        let parts = path.split(separator: "/")
        guard let file = parts.last, parts.dropLast().contains(where: { $0.lowercased() == "journal" }) else { return false }
        return file.wholeMatch(of: #/\d{4}-\d{2}-\d{2}\.md/#) != nil
    }

    /// The recently opened notes the panel lists: the newest few that still exist.
    static func recent(_ opened: [String], among entries: [Entry]) -> [Entry] {
        var found: [Entry] = []
        for path in opened where found.count < recent {
            if let entry = entries.first(where: { $0.path == path }) { found.append(entry) }
        }
        return found
    }
}

/// A note in the trash, as the computer lists it.
struct Trashed: Decodable, Identifiable, Equatable {
    let id, original_path, title: String
    let deleted_at: Double

    static func newestFirst(_ items: [Trashed]) -> [Trashed] {
        items.sorted { $0.deleted_at != $1.deleted_at ? $0.deleted_at > $1.deleted_at : $0.id < $1.id }
    }
}
