import Foundation
import Security

struct Problem: LocalizedError {
    let message: String
    let status: Int?
    init(_ message: String, status: Int? = nil) { self.message = message; self.status = status }
    var errorDescription: String? { message }
}

/// The computer was not reached, or what it answered did not arrive. Never a
/// refusal: a computer that says no says it in a `Problem`.
struct Unreached: LocalizedError {
    let cause: Error
    /// The request never left the phone whole, so the computer cannot have
    /// acted on it. Otherwise it may have, and only its answer was lost.
    let unsent: Bool
    var errorDescription: String? { cause.localizedDescription }
}

extension Error {
    /// The computer is away, as opposed to refusing.
    var away: Bool { self is Unreached }
}

extension Notification.Name {
    /// The computer has just answered a request: it is in reach.
    static let cortexAnswered = Notification.Name("cortex.answered")
}

struct Connection: Codable, Equatable {
    let base: URL
    let token: String

    init(address: String, code: String) throws {
        let input = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = URLComponents(string: input.contains("://") ? input : "https://" + input)
        guard let url, let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, ["", "/"].contains(url.path),
              let base = url.url else {
            throw Problem("Enter the server address without a path, for example https://mac.example.ts.net.")
        }
        var allowed = url.scheme == "https"
        #if targetEnvironment(simulator) || SWIFT_PACKAGE
        allowed = allowed || (url.scheme == "http" && host == "127.0.0.1")
        #endif
        guard allowed else { throw Problem("Use the HTTPS address shown in Serve to my devices.") }
        self.base = base
        token = code.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static let key: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.cortex.duo",
        kSecAttrAccount as String: "server"
    ]

    static func saved() throws -> Self? {
        var query = key
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            throw Problem("Unlock your phone to access the saved connection.")
        }
        return try JSONDecoder().decode(Self.self, from: data)
    }

    func remember() throws {
        let values: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(self),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(Self.key as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(Self.key.merging(values) { _, v in v } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Problem("Unable to save the connection in Keychain.") }
    }

    static func forget() throws {
        let status = SecItemDelete(key as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw Problem("Unable to remove the connection from Keychain.")
        }
    }
}

// A pairing code belongs only to the exact server the user chose.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// Watches one request for whether all of it was sent. When the connection
/// fails, that is the difference between a request the computer never had and
/// one whose answer was lost.
private final class Sending: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var whole: Bool?

    /// Nil when the system never said.
    var sent: Bool? { lock.withLock { whole } }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        let sent = metrics.transactionMetrics.contains { $0.requestEndDate != nil }
        lock.withLock { whole = sent }
    }

    // A task's own delegate is asked first, so the rule above is kept here too.
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct VaultPalette: Codable, Equatable {
    let mode: String
    let name: String?
    let colors: [String: String]
}

struct Preferences: Codable, Equatable {
    var journal_template = "daily.md"
    var theme: String?
    var accent: String?
    var animations: Bool?
    var prose_font: String?
    var palette: VaultPalette?

    // Sample the same Gruvbox palette as docs/screenshots/editor.png.
    static let sample = Preferences(palette: VaultPalette(mode: "dark", name: "gruvbox", colors: [
        "background": "#282828", "foreground": "#d5c4a1", "orange": "#e78a4e",
        "green": "#a9b665", "blue": "#7daea3", "accent": "#89b482"
    ]))

    var accentHex: String? {
        let choice = accent?.trimmed.lowercased() ?? ""
        if choice.hasPrefix("#") { return choice }
        let colors = palette?.colors ?? [:]
        if !choice.isEmpty {
            return colors[choice] ?? colors["bright_" + choice] ?? [
                "blue": "#1f66c1", "orange": "#ba571a", "purple": "#8555ab",
                "red": "#b42318", "green": "#23845a", "yellow": "#ad7819"
            ][choice]
        }
        if palette?.name?.lowercased().hasPrefix("gruvbox") == true, let orange = colors["orange"] { return orange }
        return colors["accent"] ?? colors["blue"]
    }
}

struct Server {
    let connection: Connection
    let vaultID: String?
    /// The computer knows who is asking, not only that the phone was paired.
    /// It marks a task done only for a person it can name.
    let person: Bool

    /// How a request reaches the computer. A test answers it itself.
    var transport: @Sendable (URLRequest) async throws -> (Data, URLResponse) = { try await Server.send($0) }

    init(connection: Connection, vaultID: String? = nil, person: Bool = false) {
        self.connection = connection
        self.vaultID = vaultID
        self.person = person
    }
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    /// Over the network, noting whether all of the request left the phone.
    private static func send(_ req: URLRequest) async throws -> (Data, URLResponse) {
        let watch = Sending()
        do { return try await session.data(for: req, delegate: watch) }
        catch let error as URLError where error.code != .cancelled {
            // Sent again freely only when it is known that nothing whole was sent.
            throw Unreached(cause: error, unsent: watch.sent == false)
        }
    }

    private func request(_ path: String, _ body: [String: Any]? = nil, timeout: TimeInterval? = nil) async throws -> Data {
        var req = URLRequest(url: connection.base.appending(path: "api/" + path))
        if let timeout { req.timeoutInterval = timeout }
        if !connection.token.isEmpty {
            req.setValue(connection.token, forHTTPHeaderField: "X-Cortex-Token")
        }
        if let body {
            // Opened from the copy on the phone: the computer has not said which vault it has.
            guard let vaultID else { throw Unreached(cause: Problem("Refresh to load the desktop vault first."), unsent: true) }
            req.setValue(vaultID, forHTTPHeaderField: "X-Cortex-Vault")
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let data: Data, response: URLResponse
        do { (data, response) = try await transport(req) }
        catch let error as URLError where error.code != .cancelled {
            // A stand-in for the network that fails: nothing says how much was sent.
            throw Unreached(cause: error, unsent: false)
        }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            let message = try? JSONDecoder().decode(String.self, from: data)
            let status = (response as? HTTPURLResponse)?.statusCode
            let problem = Problem(message ?? "Check your Cortex address and sign-in, then try again.", status: status)
            // Cortex never answers with these. They are whatever stands in front
            // of it (Tailscale Serve) saying it is not there, or did not answer.
            if let status, [502, 503, 504].contains(status) {
                throw Unreached(cause: Problem(message ?? "Your computer isn’t answering.", status: status), unsent: status != 504)
            }
            throw problem
        }
        NotificationCenter.default.post(name: .cortexAnswered, object: nil)
        return data
    }

    func activeVault(timeout: TimeInterval? = nil) async throws -> (server: Server, name: String) {
        struct Capabilities: Decodable {
            let authenticated, needsToken: Bool
            let vault, vaultId, login: String?
        }
        let data = try await request("capabilities", timeout: timeout)
        guard let info = try? JSONDecoder().decode(Capabilities.self, from: data) else {
            throw Problem("This address didn’t return a Cortex server. Check Serve to my devices.")
        }
        guard info.authenticated else {
            throw Problem(info.needsToken ? "Check the pairing code and your access to this server."
                          : "Connect to Tailscale with an account allowed by the desktop.")
        }
        guard let name = info.vault else { throw Problem("Open a vault on the desktop first.") }
        guard let id = info.vaultId, !id.isEmpty else {
            throw Problem("Update Cortex on the desktop to connect this iPhone to a specific vault.")
        }
        var server = Server(connection: connection, vaultID: id, person: info.login != nil)
        server.transport = transport
        return (server, name)
    }

    /// Where the open vault is on the computer. Tasks and captures name it,
    /// so neither lands in a vault opened since.
    func vaultPath() async throws -> String {
        struct Vault: Decodable { let path: String }
        let vault: Vault? = try await call("get_vault_info")
        guard let vault else { throw Problem("Open a vault on the desktop first.") }
        return vault.path
    }

    func call<T: Decodable>(_ name: String, _ args: [String: Any] = [:], timeout: TimeInterval? = nil) async throws -> T {
        let data = try await request("invoke/" + name, args, timeout: timeout)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func send(_ name: String, _ args: [String: Any]) async throws {
        _ = try await request("invoke/" + name, args)
    }

    func read(_ path: String) async throws -> Note {
        try await call("read_note", ["path": path])
    }

    static let changed = "This note changed on the desktop. Copy your draft or save it as a new note, then refresh."

    /// Saves an edit only onto the note it was made from. The note is read
    /// again and must still be `original`; the computer then writes only if
    /// the file is still the one that read came from (its `version`), checking
    /// and writing as one step. So an edit made on the desktop is never
    /// written over, whenever it lands. A computer that sends no version
    /// writes as it used to.
    func save(_ note: Note, original: Note?) async throws {
        var args: [String: Any] = ["path": note.path, "note": try JSONSerialization.jsonObject(with: JSONEncoder().encode(note))]
        if let original {
            struct Version: Decodable { let version: String? }
            let data = try await request("invoke/read_note", ["path": original.path])
            let current = try JSONDecoder().decode(Note.self, from: data)
            if current == note { return } // A previous response may have been lost.
            guard current == original else { throw Problem(Self.changed) }
            if original.path == note.path, let version = try JSONDecoder().decode(Version.self, from: data).version {
                args["baseVersion"] = version
            }
        }
        do { try await send("write_note", args) }
        catch let problem as Problem where problem.status == 409 { throw Problem(Self.changed, status: 409) }
    }

    func configuration() async throws -> (Journal, Preferences) {
        struct User: Decodable { let name: String }
        async let user: User = call("current_user")
        async let palette: VaultPalette? = try? call("watch_theme_file", ["path": ""])
        var settings: Preferences = try await call("get_settings")
        settings.palette = await palette
        return try await (Journal(template: settings.journal_template, user: user.name), settings)
    }

    func openDay(_ journal: Journal, date: String) async throws -> (note: Note, created: Bool) {
        let path = journal.path(date)
        do { return (try await read(path), false) }
        catch let problem as Problem where problem.status == 404 {
            // Only a missing file permits creation. A malformed note must never be replaced.
        }
        do { return (try await createDay(journal, date: date), true) }
        catch {
            // Another device may have created it, or the response may have been lost.
            if let existing = try? await read(path) { return (existing, false) }
            throw error
        }
    }

    private func createDay(_ journal: Journal, date: String) async throws -> Note {
        let path = journal.path(date)
        if journal.isCollection {
            let created: String = try await call("ensure_row", ["source": journal.folder, "id": date,
                "fields": ["title": date, "date": date, "created": date]])
            return try await read(created)
        }
        let templates: [String] = try await call("list_templates")
        if templates.contains(journal.template) {
            let parts = Calendar.current.dateComponents([.hour, .minute], from: .now)
            let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
            let vars = ["date": date, "title": date, "time": time, "uuid": UUID().uuidString]
            return try await call("create_note_from_template", ["path": path, "template": journal.template, "vars": vars])
        }
        return try await call("create_note", ["path": path, "title": date, "created": date])
    }
}
