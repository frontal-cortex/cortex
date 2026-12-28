import AppIntents
import SwiftUI
import WidgetKit

// Capture from the Home Screen, the Lock Screen and Control Center. Nothing
// is captured here: each of these opens the app straight into a capture, the
// microphone or the text field, with a link (Door, in Cortex/Shared.swift).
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

/// Talk to Cortex: on the Home Screen with a second button to type, and on
/// the Lock Screen as a circle or a line.
struct CaptureWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cortex.duo.capture", provider: Counting()) { entry in
            CaptureFace(entry: entry, mode: .talk)
        }
        .configurationDisplayName("Capture")
        .description("Opens Cortex with the microphone listening. The keyboard opens it for typing.")
        .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryRectangular])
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

struct CaptureFace: View {
    let entry: Waiting
    let mode: Door.Mode
    @Environment(\.widgetFamily) private var family

    private var symbol: String { mode == .talk ? "mic.badge.plus" : "keyboard" }
    private var title: String { mode == .talk ? "Talk to Cortex" : "Type to Cortex" }
    private var hint: String { mode == .talk ? "Say a thought" : "Type a thought" }

    var body: some View {
        Group {
            switch family {
            case .accessoryCircular:
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: symbol).font(.title2).widgetAccentable()
                }
                .accessibilityLabel(title)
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
            default:
                small
            }
        }
        .widgetURL(Door.url(mode))
        .containerBackground(.fill.tertiary, for: .widget)
    }

    /// The Home Screen: the whole of it opens the microphone, and the keyboard
    /// in the corner opens the text field.
    private var small: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top) {
                Image(systemName: "mic.badge.plus").font(.system(size: 34, weight: .medium))
                    .foregroundStyle(.tint).accessibilityHidden(true)
                Spacer(minLength: 0)
                Button(intent: TypeIntent()) {
                    Image(systemName: "keyboard").font(.body.weight(.medium)).frame(width: 30, height: 30)
                }
                .buttonStyle(.bordered).buttonBorderShape(.circle)
                .accessibilityLabel("Type to Cortex")
            }
            Spacer(minLength: 0)
            Text("Capture").font(.headline)
            Text(entry.line ?? "Say a thought").font(.footnote).foregroundStyle(.secondary)
                .lineLimit(2).minimumScaleFactor(0.85)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Talk to Cortex")
        .accessibilityValue(entry.line ?? "")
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
