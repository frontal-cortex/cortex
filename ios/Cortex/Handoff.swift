import Foundation

// A capture made without opening the app: typed or said to a shortcut, to
// Siri, or from the Action Button. It is added to the outbox first, so that
// whatever happens next it is on the phone, and then sent the way the app
// would send it. How it fared is said in one sentence.

@MainActor
enum Handoff {
    enum Outcome: Equatable {
        /// There were no words.
        case empty
        /// No computer is connected: there is nowhere for it to go.
        case unconnected
        /// It is a line of the note, and where that is in the computer's words.
        case saved(String)
        /// Claude has it. The answer is read in the app.
        case asked
        /// On the phone, to be sent when the computer can be reached.
        case kept
        /// The computer answered and would not take it. It is still on the phone.
        case refused(String)
        /// Sent to Claude, and no answer came back: it may have it.
        case unsure
        /// It could not be written to the phone at all.
        case lost(String)

        var sentence: String {
            switch self {
            case .empty: "There was nothing to capture."
            case .unconnected: "Cortex is not connected to a computer yet. Open Cortex and connect one first."
            case .saved(let place): "Saved to \(place)."
            case .asked: "Handed to Claude. The answer is in Cortex when it is ready."
            case .kept: "Kept on this phone until your computer can be reached."
            case .refused(let why): "Your computer did not take it, so it is kept on this phone. " + why
            case .unsure: "Sent, but your computer did not answer. It is kept on this phone. Look under More in Cortex."
            case .lost(let why): why
            }
        }
    }

    /// Keeps the words, then sends them if the computer can be found.
    /// `destination` is the vault the app last had open, if it left word.
    /// `paired` is whether a connection is saved, or nil when that cannot be
    /// told (the phone is locked): then the capture is kept, never refused.
    /// `reach` finds the computer, and throws when it cannot.
    static func capture(_ text: String, into outbox: Outbox, for destination: Destination?, paired: Bool?,
                        model: String?, now: Date = .now,
                        reach: () async throws -> (host: VoiceHost, place: String)) async -> Outcome {
        let said = Capture(text).text
        guard !said.isEmpty else { return .empty }
        guard paired != false else { return .unconnected }
        // "Note that …" is only ever a line, kept without the words that asked for it.
        let plain = Capture.noted(said)
        let item: Outbox.Item
        do {
            item = try outbox.add(Held(text: plain ? Capture.words(of: said) : said, plain: plain, model: model, made: now),
                                  place: destination?.place, vault: destination?.vault)
        } catch { return .lost(error.localizedDescription) }
        guard let found = try? await reach() else { return .kept }
        // Another vault is open there now: this one waits for its own.
        if let destination, destination.place != found.place { return .kept }
        await outbox.carry(to: found.host, place: found.place)
        guard let left = outbox.items.first(where: { $0.id == item.id }) else { return .saved(found.host.place) }
        if left.taken { return .asked }
        if left.unsure { return .unsure }
        if let why = left.stuck { return .refused(why) }
        return .kept
    }

    /// The computer the phone is paired with and the vault open there, asked
    /// for with nothing of the app on screen. It is not waited on for long.
    static func reach(_ connection: Connection) async throws -> (host: VoiceHost, place: String) {
        let (server, _) = try await Server(connection: connection).activeVault(timeout: 6)
        async let folder = server.vaultPath()
        let (journal, _) = try await server.configuration()
        return (ServerVoice(server: server, user: journal.user.slug, collection: journal.isCollection),
                connection.base.absoluteString + "|" + (try await folder))
    }
}
