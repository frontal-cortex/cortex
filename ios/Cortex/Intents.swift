import AppIntents
import WidgetKit

// Capture from outside the app: Shortcuts, Siri, Spotlight and the Action
// Button. These run in the app itself, out of sight, so they have its saved
// connection and its outbox (Handoff.swift does the work).

/// Takes some words and captures them without bringing the app forward. They
/// are kept on the phone first and then sent as the app would send them; the
/// answer is one sentence saying which.
struct CaptureIntent: AppIntent {
    static let title: LocalizedStringResource = "Capture to Cortex"
    static let description = IntentDescription("Captures a thought, a question or something to do without opening Cortex. If your computer can’t be reached it is kept on this phone and sent later.")
    static let supportedModes: IntentModes = .background

    @Parameter(title: "Text", description: "What to capture.", inputOptions: String.IntentInputOptions(multiline: true),
               requestValueDialog: "What do you want to capture?")
    var text: String

    static var parameterSummary: some ParameterSummary { Summary("Capture \(\.$text) to Cortex") }

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog & ReturnsValue<String> {
        // A locked phone cannot read the saved connection: whether there is one is then not known.
        let connection: Connection?, paired: Bool?
        do {
            connection = try Connection.saved()
            paired = connection != nil
        } catch {
            connection = nil
            paired = nil
        }
        let outcome = await Handoff.capture(text, into: .shared, for: Destination.read(), paired: paired, model: Assistant.model()) {
            guard let connection else { throw Problem("Unlock your phone to access the saved connection.") }
            return try await Handoff.reach(connection)
        }
        // The count on a widget is as it now stands.
        WidgetCenter.shared.reloadAllTimelines()
        return .result(value: outcome.sentence, dialog: IntentDialog(stringLiteral: outcome.sentence))
    }
}

/// Both are in Shortcuts, Siri and Spotlight, and can be put on the Action
/// Button, without anything being set up.
struct CortexShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: CaptureIntent(),
                    phrases: ["Capture to \(.applicationName)", "Capture in \(.applicationName)", "Add to \(.applicationName)"],
                    shortTitle: "Capture to Cortex", systemImageName: "square.and.pencil")
        AppShortcut(intent: TalkIntent(),
                    phrases: ["Talk to \(.applicationName)", "Speak to \(.applicationName)"],
                    shortTitle: "Talk to Cortex", systemImageName: "mic.badge.plus")
    }
}
