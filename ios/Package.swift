// swift-tools-version: 5.10
import PackageDescription

// The transport and model can be exercised against cortex serve on a Mac
// with no simulator, signing identity, or access to a user's vault.
let package = Package(
    name: "Cortex",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "Cortex", path: "Cortex",
                exclude: ["Assets.xcassets", "Blocks.swift", "Charts.swift", "Conversation.swift", "CortexApp.swift", "Errands.swift", "History.swift", "Home.swift", "Intents.swift", "Library.swift", "Notices.swift", "Openers.swift", "Reader.swift",
                          "RowProperties.swift", "Sheets.swift", "Theme.swift", "VaultCalendar.swift", "Views.swift", "VoiceCard.swift", "Waiting.swift"]),
        .testTarget(name: "CortexTests", dependencies: ["Cortex"], path: "Tests")
    ]
)
