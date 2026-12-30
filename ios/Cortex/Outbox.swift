import Foundation
import Observation

// The outbox: captures made while the computer could not be reached. Each is
// kept on the phone and sent, in the order they were made, once it can be.
//
// ON DISK. One flat directory, given at init: in the app it is in the folder
// the app shares with its widgets and its share sheet (Shared.swift). Other
// processes add a capture by writing files here (the share sheet does, with
// `Parcel`), so this is a contract and not a private format:
//
//   <id>.json       The item. Its appearing is what adds the capture, so it is
//                   written last, and whole: to a temporary name, then renamed.
//   <id>.pcm        What was said: 16 kHz, 16-bit little-endian mono samples,
//                   no header. Only for a spoken capture.
//   <id>.<n>.<ext>  The nth thing attached (n from 0), as it is to be sent.
//
// <id> is 32 lowercase hexadecimal digits, made up by whoever adds the item.
// It is the id the computer knows the capture by (`append_capture`), which
// writes an id once however often it is sent. Payload files are written before
// the JSON and named in it; every payload's name starts with "<id>.".
//
//   {
//     "version": 1,
//     "id": "0f3c…",                       the file's own name, again
//     "made": "2026-12-28T14:02:11Z",      when it was captured (ISO 8601)
//     "date": "2026-12-28",                optional: the day and the time of
//     "time": "14:02",                       day it was captured, on the phone's clock
//     "text": "Water the garden",          optional: the words, typed, or the
//                                            recording's once it has been heard
//     "audio": "0f3c….pcm",                optional
//     "files": [{ "name": "Photo.jpg",     optional: the name a note shows,
//                 "file": "0f3c….0.jpg",     the payload beside this file,
//                 "path": "assets/…" }],     and where the computer put it, once sent
//     "route": "assistant" | "line",       optional: where it was going when it
//                                            was made. Absent, the assistant's
//                                            switch decides when it is sent.
//     "model": "opus",                     optional: the assistant's model
//     "session": "…", "answer": true,      optional: the conversation it goes on with
//     "follows": "r1766934000000",         optional: the request in the record it goes on with
//     "place": "https://…|/home/…/Vault",  optional: the vault it is for. Absent,
//                                            the vault connected when it is sent.
//     "vault": "Fieldnotes",               optional: that vault's name, to show
//
//     Written only by the app, as the item moves along:
//     "sending": "2026-12-28T15:10:02Z",   the assistant was asked and no answer
//                                            came back: it may have the request
//     "request": "a3-4120",                the assistant took it under this name
//     "stuck": "…"                         the computer refused it, and why
//   }
//
// Only the app sends, changes or removes an item. Anyone may add one at any
// time, so the directory is read again whenever the app comes forward and
// before each sending. A JSON that does not read, names another version, or
// names a payload that is not there is passed over and left alone: it may be
// half written, or written by something newer. A payload whose JSON never
// came is removed after a day.
//
// Files are protected while the phone is locked, except that a new one can be
// written then (by a widget on the Lock Screen) and one already open stays open.

/// A capture that could not be sent when it was made, as it is handed over.
struct Held {
    /// The line's id, when it was already sent as a line and the answer was
    /// lost: sent again under the same id, the computer writes it once.
    var id: String?
    var text = ""
    /// What was said, at 16 kHz, when it has not been turned into words.
    var samples: [Float] = []
    var attachments: [Attachment] = []
    /// Only ever saved as a line. Otherwise it is the assistant's while that is on.
    var plain = false
    /// The assistant's model, or nil when the assistant is switched off.
    var model: String?
    /// The conversation it goes on with, and whether it answers a question.
    var session: String?
    var answer = false
    /// A request in the computer's record that it goes on with.
    var follows: String?
    var made = Date.now
    /// The assistant was being asked when the connection failed. It may have
    /// the request, so it is not asked again until someone says so.
    var unsure = false
}

extension Capture {
    /// A capture made earlier, under the id and the time it was made with.
    init(id: String, date: String, time: String, text: String, attached: [Attached]) {
        self.id = id
        self.date = date
        self.time = time
        self.text = Capture(text).text
        self.attached = attached
    }

    static func freshID() -> String { Shared.freshID() }
}

extension Audio {
    /// Samples as the outbox keeps them: 16-bit, little-endian.
    static func pcm(_ samples: [Float]) -> Data { Data(base64Encoded: encode(samples)) ?? Data() }

    static func samples(pcm data: Data) -> [Float] {
        data.withUnsafeBytes { raw in
            raw.bindMemory(to: Int16.self).map { Float(Int16(littleEndian: $0)) / 32768 }
        }
    }
}

@MainActor @Observable
final class Outbox {
    struct Item: Codable, Equatable, Identifiable {
        struct File: Codable, Equatable {
            var name: String
            var file: String
            var path: String?
        }
        var version = 1
        let id: String
        var made: Date
        var date: String?
        var time: String?
        var text: String?
        var audio: String?
        var files: [File]?
        var route: String?
        var model: String?
        var session: String?
        var answer: Bool?
        var follows: String?
        var place: String?
        var vault: String?
        var sending: Date?
        var request: String?
        var stuck: String?

        /// Spoken, and not yet turned into words.
        var unheard: Bool { audio != nil && text == nil }
        /// The assistant may or may not have it: it waits for someone to say.
        var unsure: Bool { sending != nil && request == nil }
        /// The assistant has it and is working on it, or was when last seen.
        var taken: Bool { request != nil }
        /// It waits for the person, not for the computer.
        var held: Bool { stuck != nil || unsure }

        /// One line to know it by in a list.
        var title: String {
            let words = (text ?? "").trimmed
            if !words.isEmpty { return words }
            let count = files?.count ?? 0
            if audio != nil { return count == 0 ? "A recording" : "A recording with \(count == 1 ? "an attachment" : "\(count) attachments")" }
            if count == 1, let name = files?.first?.name { return Attached.pictures.contains((name as NSString).pathExtension.lowercased()) ? "A photo" : name }
            return count == 0 ? "A capture" : "\(count) attachments"
        }

        /// How it stands, in a few words.
        var standing: String {
            if taken { return "Claude is working on it" }
            if unsure { return "Sent, but your computer did not answer. It may already have it." }
            if let stuck { return stuck }
            return "Waiting for your computer"
        }

        fileprivate var payloads: [String] { (audio.map { [$0] } ?? []) + (files ?? []).map(\.file) }
    }

    /// A request the assistant has taken, for whoever follows it and shows what comes of it.
    struct Taken {
        let item: Item
        let request: String
        /// The words as the person gave them.
        let words: String
        /// The same capture as a line, should the assistant not see it through.
        let line: Capture
        let host: VoiceHost
    }

    /// Where it is kept: in the folder the app shares with its widgets and its
    /// share sheet, so that they can add to it.
    static var home: URL { Shared.outbox ?? former }
    /// Where it was kept before there was such a folder, in the app's own storage.
    static var former: URL { Storage.root.appending(path: "Outbox", directoryHint: .isDirectory) }

    /// The app's one outbox. The app on screen and a capture asked for from
    /// outside it (a shortcut) send through the same one, so nothing goes twice.
    static let shared: Outbox = {
        gather(from: former, into: home)
        return Outbox(directory: home)
    }()

    /// Moves across what an earlier build kept in the app's own storage.
    /// Nothing is ever removed that has not arrived: a file that cannot be
    /// moved now stays where it is and is tried again the next time. An item
    /// is moved before what goes with it. Arrived without it, an item is only
    /// passed over until the rest comes; a recording or an attachment that
    /// arrived without its item would be taken for one whose writer stopped
    /// half way, and cleared away after a day. Says how many were left behind.
    @discardableResult
    static func gather(from old: URL, into home: URL) -> Int {
        let files = FileManager.default
        guard old.standardizedFileURL != home.standardizedFileURL,
              let names = try? files.contentsOfDirectory(atPath: old.path) else { return 0 }
        if !names.isEmpty {
            try? files.createDirectory(at: home, withIntermediateDirectories: true)
            Shared.protect(home)
        }
        var left = 0
        for name in names.filter({ $0.hasSuffix(".json") }) + names.filter({ !$0.hasSuffix(".json") }) {
            let from = old.appending(path: name, directoryHint: .notDirectory), to = home.appending(path: name, directoryHint: .notDirectory)
            if files.fileExists(atPath: to.path) {
                // Across already, by a move that was cut short. Anything else under that name is not written over.
                if files.contentsEqual(atPath: from.path, andPath: to.path) { try? files.removeItem(at: from) } else { left += 1 }
            } else if (try? files.moveItem(at: from, to: to)) == nil { left += 1 }
        }
        if left == 0 { try? files.removeItem(at: old) }
        return left
    }

    @ObservationIgnored let directory: URL
    /// What is waiting, in the order it was made.
    private(set) var items: [Item] = []
    /// Something is being sent now.
    private(set) var sending = false
    @ObservationIgnored var now: () -> Date = { .now }
    /// The assistant's model as the phone is set now, for an item that does not say where it goes.
    @ObservationIgnored var assistant: () -> String? = { Assistant.model() }
    /// Whether a request can be handed to the assistant now: nothing else is
    /// being asked, and no answer is waiting to be read.
    @ObservationIgnored var free: () -> Bool = { true }
    /// The assistant took a request: it is followed from here on.
    @ObservationIgnored var taken: (Taken) -> Void = { _ in }
    /// Something landed in the vault: what is on screen may be out of date.
    @ObservationIgnored var landed: () async -> Void = {}
    @ObservationIgnored private var again = false
    /// Items the computer was too busy for, and when each is tried again.
    @ObservationIgnored private var resting: [String: Date] = [:]

    /// A request said this long ago or longer is sent with when it was said.
    static let late = 600.0
    /// What Claude is told before words that waited: when they were said.
    nonisolated static func belated(at time: String, on date: String) -> String {
        "(This was said at \(time) on \(date), and is only being sent now.) "
    }
    /// The words without that note, as the person said them.
    nonisolated static func unbelated(_ words: String) -> String {
        guard words.hasPrefix("(This was said at "), let end = words.range(of: ", and is only being sent now.) ") else { return words }
        return String(words[end.upperBound...])
    }

    init(directory: URL) {
        self.directory = directory
        scan()
    }

    var count: Int { items.count }

    // ── On disk ─────────────────────────────────────────────────────────────

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()

    static func valid(_ id: String) -> Bool { Shared.valid(id) }

    private func url(_ name: String) -> URL { directory.appending(path: name, directoryHint: .notDirectory) }

    /// A payload is a file of this item's, in this directory and nowhere else.
    private func own(_ name: String, of id: String) -> Bool {
        name.hasPrefix(id + ".") && !name.contains("/") && !name.hasSuffix(".json")
    }

    /// Reads the directory again. An item added by something else is picked
    /// up here, and one that does not read yet is passed over until it does.
    func scan() {
        let files = FileManager.default
        guard let names = try? files.contentsOfDirectory(atPath: directory.path) else {
            if !items.isEmpty { items = [] }
            return
        }
        var found: [Item] = []
        var known = Set<String>()
        for name in names where name.hasSuffix(".json") {
            let id = String(name.dropLast(5))
            guard Self.valid(id) else { continue }
            // Whatever it turns out to be, its payloads are somebody's.
            known.insert(id)
            guard let data = try? Data(contentsOf: url(name)),
                  let item = try? Self.decoder.decode(Item.self, from: data), item.id == id, item.version == 1,
                  item.payloads.allSatisfy({ own($0, of: id) && files.fileExists(atPath: url($0).path) }) else { continue }
            found.append(item)
        }
        found.sort { $0.made != $1.made ? $0.made < $1.made : $0.id < $1.id }
        if found != items { items = found }
        // A payload whose item never came: its writer stopped half way.
        for name in names where !name.hasSuffix(".json") {
            guard let id = name.split(separator: ".").first.map(String.init), Self.valid(id), !known.contains(id),
                  let changed = (try? files.attributesOfItem(atPath: url(name).path))?[.modificationDate] as? Date,
                  now().timeIntervalSince(changed) > 86_400 else { continue }
            try? files.removeItem(at: url(name))
        }
    }

    private func put(_ data: Data, as name: String) throws {
        try data.write(to: url(name), options: [.atomic, .completeFileProtectionUnlessOpen])
    }

    /// Writes an item as it now stands. One that has been discarded meanwhile
    /// is not brought back.
    private func save(_ item: Item) throws {
        guard FileManager.default.fileExists(atPath: url(item.id + ".json").path) else { throw CancellationError() }
        try put(try Self.encoder.encode(item), as: item.id + ".json")
        if let at = items.firstIndex(where: { $0.id == item.id }) { items[at] = item }
    }

    private func remove(_ id: String) {
        let files = FileManager.default
        // The item first: without it the rest is nothing, whatever happens next.
        try? files.removeItem(at: url(id + ".json"))
        for name in (try? files.contentsOfDirectory(atPath: directory.path)) ?? [] where own(name, of: id) {
            try? files.removeItem(at: url(name))
        }
        items.removeAll { $0.id == id }
    }

    // ── Keeping ─────────────────────────────────────────────────────────────

    /// Keeps a capture to send later. `place` is the vault it is for, and
    /// `vault` that vault's name.
    @discardableResult
    func add(_ held: Held, place: String?, vault: String?) throws -> Item {
        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        Shared.protect(directory)
        let id = held.id.flatMap { Self.valid($0) ? $0 : nil } ?? Capture.freshID()
        let stamp = Capture("", now: held.made)
        let words = Capture(held.text).text
        var item = Item(id: id, made: held.made, date: stamp.date, time: stamp.time)
        item.text = held.samples.isEmpty || !words.isEmpty ? words : nil
        item.route = held.plain || held.model == nil ? "line" : "assistant"
        item.model = held.plain ? nil : held.model
        item.session = held.session
        item.answer = held.answer ? true : nil
        item.follows = held.follows
        item.place = place
        item.vault = vault
        item.sending = held.unsure ? now() : nil
        do {
            if !held.samples.isEmpty {
                try put(Audio.pcm(held.samples), as: id + ".pcm")
                item.audio = id + ".pcm"
            }
            var kept: [Item.File] = []
            for (index, attachment) in held.attachments.enumerated() {
                let kind = (attachment.name as NSString).pathExtension
                let file = "\(id).\(index)." + (kind.isEmpty ? "bin" : kind)
                // One the computer already has is not kept twice.
                if attachment.path == nil { try put(attachment.data, as: file) } else { try put(Data(), as: file) }
                kept.append(Item.File(name: attachment.name, file: file, path: attachment.path))
            }
            item.files = kept.isEmpty ? nil : kept
            try put(try Self.encoder.encode(item), as: id + ".json")
        } catch {
            remove(id)
            throw Problem("That couldn’t be kept on this phone. " + error.localizedDescription)
        }
        scan()
        return item
    }

    /// Throws a waiting capture away. One the assistant already has is not its to throw away.
    func discard(_ id: String) {
        guard items.first(where: { $0.id == id })?.taken != true else { return }
        remove(id)
    }

    /// Sends again something that was refused, or that the computer may already have.
    func retry(_ id: String) {
        guard var item = items.first(where: { $0.id == id }), item.held else { return }
        item.stuck = nil
        item.sending = nil
        // A recording nothing was heard in is listened to again.
        if item.audio != nil, item.text?.isEmpty == true, (item.files ?? []).isEmpty { item.text = nil }
        try? save(item)
    }

    /// What can be taken further for this vault now. Something that waits
    /// for the person, for the assistant to be free or for a busy computer is
    /// not in it, so that asking again and again costs nothing.
    func ready(for place: String?) -> [Item] {
        let free = free(), now = now()
        return items.filter { item in
            guard !item.held, item.place == nil || item.place == place, (resting[item.id] ?? .distantPast) <= now else { return false }
            if item.taken { return free }
            if item.unheard || (item.files ?? []).contains(where: { $0.path == nil }) { return true }
            return free || !bound(item)
        }
    }

    /// The assistant is where this one goes, as far as the phone can tell.
    private func bound(_ item: Item) -> Bool {
        item.route == "assistant" || (item.route == nil && assistant() != nil)
    }

    // ── Sending ─────────────────────────────────────────────────────────────

    /// Sends what is waiting for this vault, oldest first. It stops at the
    /// first thing the computer could not be reached for, so nothing overtakes
    /// it; something the computer refuses is set aside with its reason and the
    /// rest goes on.
    func flush(to host: VoiceHost, place: String?) async {
        guard !sending else {
            again = true
            return
        }
        sending = true
        defer { sending = false }
        var wrote = false
        repeat {
            again = false
            scan()
            for id in ready(for: place).map(\.id) {
                guard let item = items.first(where: { $0.id == id }), !item.held else { continue }
                do {
                    if try await deliver(item, to: host) { wrote = true }
                } catch is CancellationError {
                    continue // Discarded while it was being sent.
                } catch let error where error.away || error.localizedDescription.localizedCaseInsensitiveContains("switched vaults") {
                    // Away, or started again since the vault was read: not a
                    // refusal of this capture. It waits, and so does the rest.
                    again = false
                    break
                } catch {
                    guard var refused = items.first(where: { $0.id == id }) else { continue }
                    refused.stuck = error.localizedDescription
                    try? save(refused)
                }
            }
        } while again
        if wrote { await landed() }
    }

    /// The same, for someone who has to say how one capture fared (a shortcut,
    /// answering in a sentence): it comes back only when this sending is over,
    /// and not when another one already under way was left to do it.
    func carry(to host: VoiceHost, place: String?) async {
        while sending {
            try? await Task.sleep(for: .milliseconds(50))
            if Task.isCancelled { return }
        }
        await flush(to: host, place: place)
    }

    /// Takes one item as far as it can go now. True when it landed in the vault.
    private func deliver(_ given: Item, to host: VoiceHost) async throws -> Bool {
        var item = given
        // Taken before, and nobody is following it (the app was closed meanwhile).
        if let request = item.request {
            if free() { taken(Taken(item: item, request: request, words: item.text ?? "", line: line(item), host: host)) }
            return false
        }
        if item.unheard, let audio = item.audio {
            let heard = try await host.transcribe(Audio.samples(pcm: try Data(contentsOf: url(audio), options: .mappedIfSafe)))
            let said = heard.speech ? Capture(heard.text).text : ""
            // "Note that …" is kept as it was said, as it is when the computer is there.
            if Capture.noted(said), item.answer != true, item.follows == nil {
                item.text = Capture.words(of: said)
                item.route = "line"
            } else { item.text = said }
            try save(item)
        }
        if (item.text ?? "").isEmpty, (item.files ?? []).isEmpty {
            throw Problem(item.audio == nil ? "There is nothing in it to send." : "No words were heard in the recording.")
        }
        for index in (item.files ?? []).indices where item.files?[index].path == nil {
            guard let file = item.files?[index] else { continue }
            let data = try Data(contentsOf: url(file.file), options: .mappedIfSafe)
            item.files?[index].path = try await host.attach(name: file.name, data: data)
            try save(item)
        }
        if bound(item) {
            let model = item.model ?? assistant() ?? Assistant.standard
            // One request at a time, and never over an answer nobody has read.
            guard free() else { return false }
            if try await ask(&item, model: model, of: host) { return false }
        }
        try await host.append(line(item))
        // The computer has it: only now is it gone from here.
        remove(item.id)
        return true
    }

    /// Hands a request to the assistant. False when it is to be saved as a line instead.
    private func ask(_ item: inout Item, model: String, of host: VoiceHost) async throws -> Bool {
        guard try await host.helper() else {
            // More of a conversation is no line for the journal: it waits, and says why.
            if item.follows != nil {
                item.stuck = "The assistant is not on that computer."
                try save(item)
                return true
            }
            // No assistant there, or not for this phone: it is kept as a line.
            item.route = "line"
            try save(item)
            return false
        }
        // A reply is said to Claude already: a sentence that begins with its name keeps it.
        var words = item.follows == nil ? Capture.asked(item.text ?? "") : (item.text ?? "").trimmed
        if now().timeIntervalSince(item.made) >= Self.late {
            words = Self.belated(at: item.time ?? "", on: item.date ?? "") + words
        }
        let attached = (item.files ?? []).compactMap(\.path)
        // Marked before it is sent: if the app dies in the middle, it is not sent twice.
        item.sending = now()
        try save(item)
        let request: String
        do {
            request = try await host.ask(Assistant.Request(text: words, attached: attached, session: item.session, follows: item.follows,
                                                           today: Journal.day(now()), model: model))
        } catch let error as Unreached {
            // Never left the phone: it waits as before. Otherwise the computer may
            // have it, and it stays marked until someone says to send it again.
            if error.unsent {
                item.sending = nil
                try save(item)
            }
            throw error
        } catch {
            item.sending = nil
            // Busy with another request: this one waits its turn.
            if error.localizedDescription.localizedCaseInsensitiveContains("still working") {
                resting[item.id] = now().addingTimeInterval(20)
                try save(item)
                return true
            }
            if item.follows != nil {
                item.stuck = error.localizedDescription
                try save(item)
                return true
            }
            // It will not take this one at all: the words are kept as a line.
            item.route = "line"
            try save(item)
            return false
        }
        item.request = request
        item.sending = nil
        try save(item)
        taken(Taken(item: item, request: request, words: item.follows == nil ? Capture.asked(item.text ?? "") : (item.text ?? "").trimmed,
                    line: line(item), host: host))
        return true
    }

    /// The item as one line of the note of the day it was made.
    private func line(_ item: Item) -> Capture {
        let attached = (item.files ?? []).compactMap { file in file.path.map { Attached(path: $0, name: file.name) } }
        return Capture(id: item.id, date: item.date ?? Journal.day(item.made), time: item.time ?? Capture("", now: item.made).time,
                       text: item.text ?? "", attached: attached)
    }

    /// A request that was being followed has ended. Seen through, it is gone
    /// from here. Not seen through, its words are kept as a line, or, when
    /// they went on with a conversation, wait on its page to be sent again.
    func settle(_ id: String, done: Bool) {
        guard var item = items.first(where: { $0.id == id }), item.taken else { return }
        if done { return remove(id) }
        item.request = nil
        // More of a conversation is no line for the journal: it waits to be sent again.
        if item.follows != nil {
            item.stuck = "Your computer lost track of this. If no answer to it is above, send it again."
        } else { item.route = "line" }
        try? save(item)
    }
}
