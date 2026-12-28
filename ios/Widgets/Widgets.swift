import AppIntents
import SwiftUI
import WidgetKit

// Capture from the Home Screen, the Lock Screen and Control Center. Nothing
// is captured here: each of these opens the app straight into a capture, the
// microphone, the text field or the camera, with a link (Door, in
// Cortex/Shared.swift).
// The only thing read is how many captures are waiting to be sent, counted
// from the names of the files in the folder shared with the app.

@main
struct CortexWidgets: WidgetBundle {
    var body: some Widget {
        CaptureWidget()
        TypeWidget()
        TalkControl()
        TypeControl()
    }
}

/// How many captures are kept on the phone, waiting for the computer.
struct Waiting: TimelineEntry {
    let date: Date
    let count: Int

    var line: String? { count == 0 ? nil : "\(count) waiting to send" }
}

/// The app says when the number changes, and so does the share sheet: there
/// is nothing to look at again by the clock.
struct Counting: TimelineProvider {
    func placeholder(in context: Context) -> Waiting { Waiting(date: .now, count: 0) }

    func getSnapshot(in context: Context, completion: @escaping (Waiting) -> Void) {
        completion(Waiting(date: .now, count: context.isPreview ? 0 : Shared.waiting()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Waiting>) -> Void) {
        completion(Timeline(entries: [Waiting(date: .now, count: Shared.waiting())], policy: .never))
    }
}

/// Capture, across one row of the Home Screen: a wide tile for the
/// microphone, and beside it one for typing over one for a photo. On the Lock Screen it
/// is a circle or a line that opens the microphone.
struct CaptureWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cortex.duo.capture", provider: Counting()) { entry in
            CaptureFace(entry: entry, mode: .talk)
        }
        .configurationDisplayName("Capture")
        .description("Talk, type or take a photo: each opens Cortex straight into the capture.")
        .supportedFamilies([.systemMedium, .accessoryCircular, .accessoryRectangular])
        // The tiles are the widget: they go to its edge, with their own gap.
        .contentMarginsDisabled()
    }
}

/// Type to Cortex, on the Lock Screen.
struct TypeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cortex.duo.type", provider: Counting()) { entry in
            CaptureFace(entry: entry, mode: .type)
        }
        .configurationDisplayName("Type a capture")
        .description("Opens Cortex ready for a capture to be typed.")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular])
    }
}

/// The app's own colours (Cortex/Theme.swift), for a widget that sits on the
/// Home Screen beside it. A vault's palette is not followed here.
private struct Ink {
    let dark: Bool

    private func tone(_ light: UInt32, _ night: UInt32) -> Color {
        let hex = dark ? night : light
        return Color(red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }

    var page: Color { tone(0xfdfbf6, 0x1a1815) }
    var tile: Color { tone(0xeee9dd, 0x292621) }
    var text: Color { tone(0x211d18, 0xece7dc) }
    var muted: Color { tone(0x6a6255, 0xaea698) }
    var accent: Color { tone(0x44509a, 0xa3aeea) }
    /// Behind white words.
    var fill: Color { tone(0x44509a, 0x4f5cae) }
}

struct CaptureFace: View {
    let entry: Waiting
    let mode: Door.Mode
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var rendering

    private var symbol: String { mode == .talk ? "mic.badge.plus" : "keyboard" }
    private var title: String { mode == .talk ? "Talk to Cortex" : "Type to Cortex" }
    private var hint: String { mode == .talk ? "Say a thought" : "Type a thought" }
    private var ink: Ink { Ink(dark: scheme == .dark) }
    /// The Home Screen is showing widgets in one tint, or clear: colours of
    /// the widget's own would be flattened, so the tiles are left to the system.
    private var plain: Bool { rendering != .fullColor }

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: symbol).font(.title2).widgetAccentable()
            }
            .accessibilityLabel(title)
            .widgetURL(Door.url(mode))
            .containerBackground(.fill.tertiary, for: .widget)
        case .accessoryRectangular:
            HStack(spacing: 8) {
                Image(systemName: symbol).font(.title2).widgetAccentable()
                VStack(alignment: .leading, spacing: 1) {
                    Text("Cortex").font(.headline).widgetAccentable()
                    Text(entry.line ?? hint).font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(title)
            .accessibilityValue(entry.line ?? "")
            .widgetURL(Door.url(mode))
            .containerBackground(.fill.tertiary, for: .widget)
        default:
            row
                // A touch between the tiles opens the microphone, as the wide tile does.
                .widgetURL(Door.url(.talk))
                .containerBackground(for: .widget) { plain ? Color.clear : ink.page }
        }
    }

    /// One row of the Home Screen: the microphone, and beside it typing over a photo.
    private var row: some View {
        HStack(spacing: 8) {
            Link(destination: Door.url(.talk)) {
                VStack(alignment: .leading, spacing: 3) {
                    Image(systemName: "mic.badge.plus").font(.system(size: 30, weight: .medium))
                        .accessibilityHidden(true)
                    Spacer(minLength: 4)
                    Text("Talk to Cortex").font(.custom("Ysabeau-Bold", size: 22, relativeTo: .title3))
                        .lineLimit(1).minimumScaleFactor(0.75)
                    Text(entry.line ?? "A thought, a question, something to do")
                        .font(.footnote).opacity(0.85).lineLimit(2).minimumScaleFactor(0.85)
                }
                .foregroundStyle(plain ? AnyShapeStyle(.primary) : AnyShapeStyle(.white))
                .padding(14)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .background { tile(lead: true) }
            }
            .accessibilityLabel("Talk to Cortex")
            .accessibilityValue(entry.line ?? "")
            VStack(spacing: 8) {
                side("keyboard", "Type", .type)
                side("camera", "Photo", .photo)
            }
            .frame(width: 132)
        }
        .padding(8)
    }

    private func side(_ symbol: String, _ name: String, _ mode: Door.Mode) -> some View {
        Link(destination: Door.url(mode)) {
            HStack(spacing: 10) {
                Image(systemName: symbol).font(.system(size: 20, weight: .medium))
                    .foregroundStyle(plain ? AnyShapeStyle(.primary) : AnyShapeStyle(ink.accent))
                    .frame(width: 30).accessibilityHidden(true)
                Text(name).font(.custom("Ysabeau-Bold", size: 18, relativeTo: .headline))
                    .foregroundStyle(plain ? AnyShapeStyle(.primary) : AnyShapeStyle(ink.text))
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { tile(lead: false) }
        }
        .accessibilityLabel(mode == .photo ? "Take a photo for Cortex" : "Type to Cortex")
    }

    /// A tile's ground. The widget's own corner is about 22 points; a tile
    /// set 8 in from it turns the same way.
    @ViewBuilder private func tile(lead: Bool) -> some View {
        let shape = ContainerRelativeShape()
        if plain {
            shape.fill(.fill.tertiary).widgetAccentable(lead)
        } else {
            shape.fill(lead ? ink.fill : ink.tile)
        }
    }
}

/// In Control Center, on the Lock Screen and on the Action Button.
struct TalkControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.cortex.duo.control.talk") {
            ControlWidgetButton(action: TalkIntent()) {
                Label("Talk to Cortex", systemImage: "mic.badge.plus")
            }
        }
        .displayName("Talk to Cortex")
        .description("Opens Cortex with the microphone listening.")
    }
}

struct TypeControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.cortex.duo.control.type") {
            ControlWidgetButton(action: TypeIntent()) {
                Label("Type to Cortex", systemImage: "keyboard")
            }
        }
        .displayName("Type to Cortex")
        .description("Opens Cortex ready for a capture to be typed.")
    }
}
