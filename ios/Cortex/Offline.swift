import CryptoKit
import Foundation

// The copy: what the app last showed of the vault, kept on the phone so that
// it opens to something when the computer cannot be reached. The list of
// notes, the favorites, Home's tasks, and the text of the notes read most
// recently, today's among them. It is only ever read from, never edited, and
// it is thrown away when another vault is connected or the phone is unpaired.
//
// It is the vault's contents, so it is written with complete file protection
// (unreadable while the phone is locked), left out of backups, and nothing in
// it is ever logged.
//
//   vault.json          what was listed (`Listing`). When it was last written
//                       is when the copy is from.
//   notes/<hash>.json   one note, under the SHA-256 of its path.

enum Storage {
    /// Where the app keeps what is the user's on this phone. The model's own
    /// tests keep theirs out of the way of anything real.
    static var root: URL {
        #if SWIFT_PACKAGE
        FileManager.default.temporaryDirectory.appending(path: "cortex-tests-\(ProcessInfo.processInfo.processIdentifier)", directoryHint: .isDirectory)
        #else
        URL.applicationSupportDirectory
        #endif
    }
}

struct OfflineCopy {
    /// What the app lists of a vault, without the text of its notes.
    struct Listing: Codable {
        var version = 1
        /// The vault this is a copy of: the computer's address and the folder there.
        var place: String
        var name: String
        var entries: [Entry]
        var favorites: [String]
        var preferences: Preferences
        var template: String
        var user: String
        var brief: Brief?
        /// Notes opened on any device, as the computer remembers them.
        var visited: [String] = []
    }

    /// The text of this many notes is kept: the ones read last.
    static let most = 60

    static var home: URL { Storage.root.appending(path: "Offline", directoryHint: .isDirectory) }

    let directory: URL
    private var list: URL { directory.appending(path: "vault.json", directoryHint: .notDirectory) }
    private var notes: URL { directory.appending(path: "notes", directoryHint: .isDirectory) }

    init(directory: URL = OfflineCopy.home) { self.directory = directory }

    /// The same bytes for the same thing, so that nothing is written twice.
    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }()

    /// When a copy is from, as the line over it says: the time today, and the day as well before that.
    static func when(_ taken: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let time = taken.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(taken, inSameDayAs: now) { return time }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(taken, inSameDayAs: yesterday) {
            return "yesterday, " + time
        }
        return taken.formatted(.dateTime.day().month(.abbreviated)) + ", " + time
    }

    private func file(_ path: String) -> URL {
        let name = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
        return notes.appending(path: name + ".json", directoryHint: .notDirectory)
    }

    private func write(_ data: Data, to url: URL) throws {
        let files = FileManager.default
        if !files.fileExists(atPath: notes.path) {
            try files.createDirectory(at: notes, withIntermediateDirectories: true)
            var kept = directory
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? kept.setResourceValues(values)
            #if os(iOS)
            try? files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: directory.path)
            try? files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: notes.path)
            #endif
        }
        try data.write(to: url, options: [.atomic, .completeFileProtection])
    }

    /// The copy, and when it is from. Nil when there is none, or it is of another vault's computer.
    func listing(at address: String? = nil) -> (listing: Listing, taken: Date)? {
        guard let data = try? Data(contentsOf: list), let listing = try? JSONDecoder().decode(Listing.self, from: data),
              listing.version == 1, address == nil || listing.place.hasPrefix(address! + "|"),
              let taken = (try? FileManager.default.attributesOfItem(atPath: list.path))?[.modificationDate] as? Date else { return nil }
        return (listing, taken)
    }

    /// Keeps what is listed now. A copy of another vault is thrown away first.
    func keep(_ listing: Listing, at date: Date = .now) {
        if let old = self.listing()?.listing, old.place != listing.place { clear() }
        guard let data = try? Self.encoder.encode(listing) else { return }
        // Read again and found the same: only when it is from changes.
        if (try? Data(contentsOf: list)) != data {
            guard (try? write(data, to: list)) != nil else { return }
        }
        try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: list.path)
    }

    /// Changes what is kept of the list, when there is a copy of this vault.
    func update(place: String, _ change: (inout Listing) -> Void) {
        guard let kept = listing(), kept.listing.place == place else { return }
        var listing = kept.listing
        change(&listing)
        guard let data = try? Self.encoder.encode(listing), (try? write(data, to: list)) != nil else { return }
        try? FileManager.default.setAttributes([.modificationDate: kept.taken], ofItemAtPath: list.path)
    }

    /// Keeps a note that was just read. The ones read longest ago make room.
    func keep(_ note: Note, at date: Date = .now) {
        let url = file(note.path)
        guard let data = try? Self.encoder.encode(note) else { return }
        if (try? Data(contentsOf: url)) != data {
            guard (try? write(data, to: url)) != nil else { return }
        }
        let files = FileManager.default
        try? files.setAttributes([.modificationDate: date], ofItemAtPath: url.path)
        guard let all = try? files.contentsOfDirectory(at: notes, includingPropertiesForKeys: [.contentModificationDateKey]),
              all.count > Self.most else { return }
        let oldestFirst = all.sorted {
            let a = (try? $0.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            let b = (try? $1.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
            return a < b
        }
        for url in oldestFirst.prefix(all.count - Self.most) { try? files.removeItem(at: url) }
    }

    func note(_ path: String) -> Note? {
        guard let data = try? Data(contentsOf: file(path)), let note = try? JSONDecoder().decode(Note.self, from: data),
              note.path == path else { return nil }
        return note
    }

    /// Which of these notes can be read from the copy.
    func kept(among paths: [String]) -> Set<String> {
        let names = Set((try? FileManager.default.contentsOfDirectory(atPath: notes.path)) ?? [])
        return Set(paths.filter { names.contains(file($0).lastPathComponent) })
    }

    func forget(_ path: String) { try? FileManager.default.removeItem(at: file(path)) }

    func clear() { try? FileManager.default.removeItem(at: directory) }
}
