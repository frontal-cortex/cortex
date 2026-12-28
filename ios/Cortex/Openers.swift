import AppIntents

// The two ways to open the app straight into a capture. They are the app's
// (they run in it, once it is in front), and the widgets carry them too: a
// control or a widget's button is given one to press. Each goes through the
// same link a widget is tapped with (Door, in Shared.swift).

/// Opens the app with the microphone open, as the capture button does.
struct TalkIntent: AppIntent {
    static let title: LocalizedStringResource = "Talk to Cortex"
    static let description = IntentDescription("Opens Cortex with the microphone listening, as its capture button does.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Door.shared.open(Door.url(.talk))
        return .result()
    }
}

/// Opens the app on the text field of a capture.
struct TypeIntent: AppIntent {
    static let title: LocalizedStringResource = "Type to Cortex"
    static let description = IntentDescription("Opens Cortex ready for a capture to be typed.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Door.shared.open(Door.url(.type))
        return .result()
    }
}

/// Opens the app on the text field of a capture, with the camera up.
struct PhotoIntent: AppIntent {
    static let title: LocalizedStringResource = "Photo to Cortex"
    static let description = IntentDescription("Opens Cortex with the camera up, ready for a photo and a line to go with it.")
    static let supportedModes: IntentModes = .foreground

    @MainActor func perform() async throws -> some IntentResult {
        Door.shared.open(Door.url(.photo))
        return .result()
    }
}
