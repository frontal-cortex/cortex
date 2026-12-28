import Foundation
import ImageIO
import Observation
import UniformTypeIdentifiers

// What the app shares with the things around it: the widgets, the control and
// the share sheet. They are other programs, so everything here is a file in
// one folder all of them may open (an app-group container), or a link the app
// is opened with. This file is compiled into each of them, and needs nothing
// else of the app.
//
//   Outbox/            the captures waiting to be sent (Outbox.swift). The share
//                      sheet adds one by writing files; only the app sends.
//   Destination.json   the vault a capture made outside the app is for: its
//                      place and its name. No pairing code, nothing of a note.
//
// Nothing here is ever logged.

enum Shared {
    static let group = "group.com.cortex.duo"

    /// The folder the app, its widgets and its share sheet all read and write.
    /// Nil in a build that was not given one.
    static var container: URL? {
        #if SWIFT_PACKAGE
        // The model's own tests keep theirs out of the way of anything real.
        FileManager.default.temporaryDirectory.appending(path: "cortex-tests-\(ProcessInfo.processInfo.processIdentifier)/Group", directoryHint: .isDirectory)
        #else
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        #endif
    }

    static var outbox: URL? { container?.appending(path: "Outbox", directoryHint: .isDirectory) }

    /// A capture's id: 32 lowercase hexadecimal digits.
    static func valid(_ id: String) -> Bool {
        id.count == 32 && id.allSatisfy { $0.isASCII && ($0.isNumber || ("a"..."f").contains($0)) }
    }

    static func freshID() -> String { UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased() }

    /// How many captures are waiting to be sent, going by their names alone:
    /// it can be asked while the phone is locked, and reads nothing of them.
    static func waiting(in directory: URL? = outbox) -> Int {
        guard let directory, let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return 0 }
        return names.filter { $0.hasSuffix(".json") && valid(String($0.dropLast(5))) }.count
    }

    /// A name the computer keeps as it is given: letters, digits, - and _,
    /// with a plain extension, so the line that refers to it stays readable.
    static func tidy(_ name: String) -> String {
        let file = name as NSString
        let plain: (String) -> String = { part in
            String(part.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "-" })
        }
        let stem = plain(file.deletingPathExtension).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        let kind = plain(file.pathExtension.lowercased()).replacingOccurrences(of: "-", with: "")
        return (stem.isEmpty ? "file" : String(stem.prefix(60))) + "." + (kind.isEmpty ? "bin" : kind)
    }

    /// Files in the outbox can be added while the phone is locked and are
    /// unreadable then, whoever wrote them.
    static func protect(_ url: URL) {
        #if os(iOS)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: url.path)
        #endif
    }
}

/// The vault a capture made outside the app is for. The app leaves it in the
/// shared folder whenever it knows, so that the share sheet can say where a
/// capture is going, and a capture made on a locked phone still names its vault.
struct Destination: Codable, Equatable {
    var version = 1
    /// The computer's address and the vault's folder there, as the outbox names a vault.
    var place: String
    /// The vault's name, to show.
    var vault: String

    static var home: URL? { Shared.container?.appending(path: "Destination.json", directoryHint: .notDirectory) }

    static func read(at url: URL? = home) -> Destination? {
        guard let url, let data = try? Data(contentsOf: url),
              let found = try? JSONDecoder().decode(Destination.self, from: data), found.version == 1, !found.place.isEmpty else { return nil }
        return found
    }

    /// Readable once the phone has been unlocked since it was turned on: a
    /// capture asked for from the Lock Screen needs it.
    func leave(at url: URL? = home) {
        guard let url, Self.read(at: url) != self, let data = try? JSONEncoder().encode(self) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// No vault is connected any more.
    static func forget(at url: URL? = home) {
        guard let url else { return }
        try? FileManager.default.removeItem(at: url)
    }
}

/// The way in from outside: a widget, a control or a shortcut opens the app
/// with a link that says how the capture is to be given, and the app goes
/// straight to it.
///
///   cortex://capture?mode=talk    the microphone, as the capture button opens it
///   cortex://capture?mode=type    the text field
///   cortex://capture?mode=photo   the text field, with the camera up to attach a photo
@MainActor @Observable
final class Door {
    enum Mode: String, CaseIterable {
        case talk, type, photo
    }

    static let shared = Door()

    /// What was asked for from outside and has not been opened yet.
    var wanted: Mode?

    nonisolated static func url(_ mode: Mode) -> URL { URL(string: "cortex://capture?mode=" + mode.rawValue)! }

    /// What a link asks for. Nil when it is not one of ours; a capture link
    /// that does not say how is spoken.
    nonisolated static func mode(of url: URL) -> Mode? {
        guard url.scheme?.lowercased() == "cortex", url.host()?.lowercased() == "capture",
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), ["", "/"].contains(parts.path) else { return nil }
        guard let asked = parts.queryItems?.first(where: { $0.name == "mode" })?.value else { return .talk }
        return Mode(rawValue: asked.lowercased())
    }

    func open(_ url: URL) {
        if let mode = Self.mode(of: url) { wanted = mode }
    }
}

/// A capture put together outside the app (by the share sheet) and left in
/// the outbox for the app to send. It writes what Outbox.swift sets out, and
/// nothing else: each thing attached is copied on disk under the capture's id,
/// and the item itself is written last, whole. Until then nothing has been
/// added, and `discard` leaves no trace.
struct Parcel {
    /// As many as a capture takes, and as large (Voice.mostAttachments, Attachment.largest).
    static let most = 6
    static let largest = 25 * 1024 * 1024
    /// A photograph's long side, as the app sends one (Picture.shrunk).
    static let longSide = 2560
    /// Pictures a note shows as they are. Any other picture is sent as a JPEG.
    static let shown: Set<String> = ["png", "gif", "webp"]

    struct TooLarge: Error {}
    struct Unreadable: Error {}

    struct File: Codable, Equatable {
        var name: String
        var file: String
    }

    let directory: URL
    let id: String

    init(directory: URL, id: String = Shared.freshID()) throws {
        self.directory = directory
        self.id = id
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        Shared.protect(directory)
    }

    private func url(_ name: String) -> URL { directory.appending(path: name, directoryHint: .notDirectory) }

    /// Copies a file in as the nth thing attached, on disk and never through memory.
    func attach(_ source: URL, as index: Int, named name: String) throws -> File {
        guard let size = (try? source.resourceValues(forKeys: [.fileSizeKey]))?.fileSize else { throw Unreadable() }
        guard size <= Self.largest else { throw TooLarge() }
        let name = Shared.tidy(name)
        let file = "\(id).\(index)." + (name as NSString).pathExtension
        try? FileManager.default.removeItem(at: url(file))
        try FileManager.default.copyItem(at: source, to: url(file))
        Shared.protect(url(file))
        // A copy keeps the date of what it was copied from. Here the date says
        // when this was put here: the app clears away what has waited a day for its item.
        try? FileManager.default.setAttributes([.modificationDate: Date.now], ofItemAtPath: url(file).path)
        return File(name: name, file: file)
    }

    /// A photograph, as any note can show it and a phone's network can send
    /// it: a JPEG no longer than 2,560 points on its long side. It is read
    /// from disk at that size, so the whole photograph is never in memory.
    func attach(picture source: URL, as index: Int, named name: String) throws -> File {
        let name = Shared.tidy(((name as NSString).deletingPathExtension) + ".jpg")
        let file = "\(id).\(index).jpg"
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: Self.longSide]
        guard let image = CGImageSourceCreateWithURL(source as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
                .flatMap({ CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }),
              let out = CGImageDestinationCreateWithURL(url(file) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { throw Unreadable() }
        CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(out) else {
            try? FileManager.default.removeItem(at: url(file))
            throw Unreadable()
        }
        Shared.protect(url(file))
        return File(name: name, file: file)
    }

    /// Whether a picture of this kind is sent as a JPEG, and not as it is.
    static func photograph(_ type: UTType) -> Bool {
        type.conforms(to: .image) && !shown.contains(type.preferredFilenameExtension?.lowercased() ?? "")
    }

    /// The day and the time of day on the phone's clock, as a capture records them.
    static func stamp(_ now: Date, calendar: Calendar = .current) -> (date: String, time: String) {
        let parts = calendar.dateComponents([.hour, .minute], from: now)
        return (now.formatted(Date.ISO8601FormatStyle(timeZone: calendar.timeZone).year().month().day()),
                String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0))
    }

    /// The words of a capture: one line, as a note keeps it.
    static func line(_ parts: [String]) -> String {
        parts.flatMap { $0.split(whereSeparator: \.isNewline) }
            .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
    }

    private struct Item: Encodable {
        var version = 1
        let id: String
        let made: Date
        let date: String
        let time: String
        var text: String?
        var files: [File]?
        var place: String?
        var vault: String?
    }

    /// Adds the capture: the item is written last, to another name, and
    /// renamed, so the app never reads half of one. Where it goes (to Claude
    /// or into today's note) is left to the app, as it is set when this is sent.
    func seal(text: String, files: [File], for destination: Destination?, now: Date = .now) throws {
        let stamp = Self.stamp(now)
        let words = Self.line([text])
        guard !words.isEmpty || !files.isEmpty else { throw Unreadable() }
        let item = Item(id: id, made: now, date: stamp.date, time: stamp.time, text: words.isEmpty ? nil : words,
                        files: files.isEmpty ? nil : files, place: destination?.place, vault: destination?.vault)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.sortedKeys]
        try encoder.encode(item).write(to: url(id + ".json"), options: [.atomic, .completeFileProtectionUnlessOpen])
    }

    /// Given up before it was added: what was copied for it is removed.
    func discard() {
        let files = FileManager.default
        for name in (try? files.contentsOfDirectory(atPath: directory.path)) ?? [] where name.hasPrefix(id + ".") && !name.hasSuffix(".json") {
            try? files.removeItem(at: url(name))
        }
    }
}
