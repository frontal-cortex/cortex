// swift-tools-version: 5.10
import PackageDescription

// The transport and model can be exercised against cortex serve on a Mac
// with no simulator, signing identity, or access to a user's vault.
let package = Package(
    name: "Cortex",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "Cortex", path: "Cortex",
                exclude: ["Assets.xcassets", "CortexApp.swift", "Home.swift", "Library.swift", "Reader.swift", "Sheets.swift", "Theme.swift", "VoiceCard.swift"]),
        .testTarget(name: "CortexTests", dependencies: ["Cortex"], path: "Tests")
    ]
)
