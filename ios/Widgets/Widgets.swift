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
        TodayWidget()
        TrioWidget()
        TalkWidget()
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

/// The app says when the number changes, and so does the share sheet. The
/// clock is looked at once a day, for the widget that names the day.
struct Counting: TimelineProvider {
    func placeholder(in context: Context) -> Waiting { Waiting(date: .now, count: 0) }

    func getSnapshot(in context: Context, completion: @escaping (Waiting) -> Void) {
        completion(Waiting(date: .now, count: context.isPreview ? 0 : Shared.waiting()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Waiting>) -> Void) {
        let now = Date.now
        let tomorrow = Calendar.current.nextDate(after: now, matching: DateComponents(hour: 0, minute: 0, second: 5), matchingPolicy: .nextTime)
        completion(Timeline(entries: [Waiting(date: now, count: Shared.waiting())],
                            policy: tomorrow.map { .after($0) } ?? .never))
    }
}

// ── The Home Screen ─────────────────────────────────────────────────────────
//
// Five to choose between: Capture in two sizes, Today, Three buttons and
// Talk. Each opens the app straight into a capture. A widget cannot make
// itself see-through: iOS draws a solid plate behind one unless the Home
// Screen itself is set to Clear or Tinted (hold the Home Screen, Edit,
// Customize), and then it draws every widget on glass. So each
// of these is drawn twice: in the app's colours, and plainly for glass, where
// Today, Three buttons and Talk put nothing behind their words at all.

/// Three tiles across one row: a wide one for the microphone, and beside it
/// one for typing over one for a photo. As a square it is the microphone with
/// typing and a photo under it. On the Lock Screen it is a circle or a line
/// that opens the microphone.
///
/// A kind keeps every size it was ever offered in. A widget already on
/// someone's Home Screen asks for its own kind and size for good, and if that
/// size is gone it is left with nothing on it and the phone's request fails
/// (this kind began as a square, and dropping the square did exactly that).
struct CaptureWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cortex.duo.capture", provider: Counting()) { entry in
            CaptureFace(entry: entry, mode: .talk)
        }
        .configurationDisplayName("Capture")
        .description("Talk, type or take a photo: each opens Cortex straight into the capture. A square, or a row wide.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
        // The tiles are the widget: they go to its edge, with their own gap.
        .contentMarginsDisabled()
    }
}

/// The day, and under it a line to write on with the microphone and the camera beside it.
struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cortex.duo.today", provider: Counting()) { entry in
            Face(entry: entry) { TodayFace(entry: entry) }
        }
        .configurationDisplayName("Today")
        .description("The day, and a line to capture on: type, talk or take a photo.")
        .supportedFamilies([.systemMedium])
        .contentMarginsDisabled()
    }
}

/// Talk, Type and Photo as three round buttons, and nothing else.
struct TrioWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cortex.duo.trio", provider: Counting()) { entry in
            Face(entry: entry) { TrioFace(entry: entry) }
        }
        .configurationDisplayName("Three buttons")
        .description("Talk, Type and Photo, side by side. The quietest of the row-wide ones.")
        .supportedFamilies([.systemMedium])
        .contentMarginsDisabled()
    }
}

/// A square that is only the microphone.
struct TalkWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.cortex.duo.talk", provider: Counting()) { entry in
            TalkFace(entry: entry)
        }
        .configurationDisplayName("Talk")
        .description("A square that opens Cortex with the microphone listening.")
        .supportedFamilies([.systemSmall])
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
/// Home Screen beside it. A vault's palette is not followed here. On glass
/// (`plain`) the colours would be flattened, so everything is the system's.
struct Ink {
    let dark: Bool
    /// The Home Screen is showing widgets on glass, clear or in one tint.
    let plain: Bool

    private func tone(_ light: UInt32, _ night: UInt32) -> Color {
        let hex = dark ? night : light
        return Color(red: Double((hex >> 16) & 0xff) / 255, green: Double((hex >> 8) & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }

    var page: Color { plain ? .clear : tone(0xfdfbf6, 0x1a1815) }
    var tile: AnyShapeStyle { plain ? AnyShapeStyle(.fill.tertiary) : AnyShapeStyle(tone(0xeee9dd, 0x292621)) }
    var text: AnyShapeStyle { plain ? AnyShapeStyle(.primary) : AnyShapeStyle(tone(0x211d18, 0xece7dc)) }
    var muted: AnyShapeStyle { plain ? AnyShapeStyle(.secondary) : AnyShapeStyle(tone(0x6a6255, 0xaea698)) }
    var accent: AnyShapeStyle { plain ? AnyShapeStyle(.primary) : AnyShapeStyle(tone(0x44509a, 0xa3aeea)) }
    /// Behind white words.
    var fill: AnyShapeStyle { plain ? AnyShapeStyle(.fill.secondary) : AnyShapeStyle(tone(0x44509a, 0x4f5cae)) }
    /// The words on `fill`.
    var onFill: AnyShapeStyle { plain ? AnyShapeStyle(.primary) : AnyShapeStyle(.white) }

    static func title(_ size: CGFloat, _ style: Font.TextStyle = .title3) -> Font { .custom("Ysabeau-Bold", size: size, relativeTo: style) }
}

private struct InkKey: EnvironmentKey {
    static let defaultValue = Ink(dark: false, plain: false)
}

extension EnvironmentValues {
    var ink: Ink {
        get { self[InkKey.self] }
        set { self[InkKey.self] = newValue }
    }
}

/// What every Home Screen widget here shares: the colours for how it is being
/// shown, the page behind it, and the microphone for a press that lands on
/// nothing in particular.
struct Face<Content: View>: View {
    let entry: Waiting
    @ViewBuilder var content: Content
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var rendering

    var body: some View {
        let ink = Ink(dark: scheme == .dark, plain: rendering != .fullColor)
        content
            .environment(\.ink, ink)
            .widgetURL(Door.url(.talk))
            .containerBackground(for: .widget) { ink.page }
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
        case .systemSmall:
            Face(entry: entry) { PocketFace(entry: entry) }
        default:
            Face(entry: entry) { Tiles(entry: entry) }
        }
    }
}

/// Capture: the microphone, and beside it typing over a photo.
private struct Tiles: View {
    let entry: Waiting
    @Environment(\.ink) private var ink

    var body: some View {
        HStack(spacing: 8) {
            Link(destination: Door.url(.talk)) {
                VStack(alignment: .leading, spacing: 3) {
                    Image(systemName: "mic.badge.plus").font(.system(size: 30, weight: .medium))
                        .widgetAccentable().accessibilityHidden(true)
                    Spacer(minLength: 4)
                    Text("Talk to Cortex").font(Ink.title(22)).lineLimit(1).minimumScaleFactor(0.75)
                    Text(entry.line ?? "A thought, a question, something to do")
                        .font(.footnote).opacity(0.85).lineLimit(2).minimumScaleFactor(0.85)
                }
                .foregroundStyle(ink.onFill)
                .padding(14)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .background { ContainerRelativeShape().fill(ink.fill) }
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
                    .foregroundStyle(ink.accent).frame(width: 30).accessibilityHidden(true)
                Text(name).font(Ink.title(18, .headline)).foregroundStyle(ink.text)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { ContainerRelativeShape().fill(ink.tile) }
        }
        .accessibilityLabel(mode == .photo ? "Take a photo for Cortex" : "Type to Cortex")
    }
}

/// Today: the day, and a line to write on with two round buttons beside it.
/// On glass there is nothing behind the day, and only a hairline round the line.
private struct TodayFace: View {
    let entry: Waiting
    @Environment(\.ink) private var ink

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(entry.date, format: .dateTime.weekday(.wide))
                    .font(.caption.weight(.semibold)).textCase(.uppercase).kerning(0.6)
                    .foregroundStyle(ink.muted)
                Spacer(minLength: 8)
                if let line = entry.line {
                    Text(line).font(.caption).foregroundStyle(ink.muted).lineLimit(1)
                }
            }
            Text(entry.date, format: .dateTime.day().month(.wide))
                .font(Ink.title(30, .title)).foregroundStyle(ink.text)
                .lineLimit(1).minimumScaleFactor(0.7).widgetAccentable()
            Spacer(minLength: 8)
            HStack(spacing: 8) {
                Link(destination: Door.url(.type)) {
                    HStack(spacing: 8) {
                        Image(systemName: "square.and.pencil").font(.system(size: 17, weight: .medium))
                            .foregroundStyle(ink.accent).accessibilityHidden(true)
                        Text("Write it down").font(.subheadline).foregroundStyle(ink.muted).lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .frame(maxWidth: .infinity).frame(height: 46)
                    .background {
                        if ink.plain { Capsule().strokeBorder(.tertiary, lineWidth: 1) } else { Capsule().fill(ink.tile) }
                    }
                }
                .accessibilityLabel("Type to Cortex")
                Round(symbol: "mic.badge.plus", name: "Talk to Cortex", mode: .talk, lead: true, size: 46)
                Round(symbol: "camera", name: "Take a photo for Cortex", mode: .photo, lead: false, size: 46)
            }
        }
        .padding(EdgeInsets(top: 16, leading: 16, bottom: 14, trailing: 14))
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

/// A round button that opens one kind of capture, for a widget a row wide.
private struct Round: View {
    let symbol: String
    let name: String
    let mode: Door.Mode
    /// The microphone: filled in the app's colour.
    let lead: Bool
    let size: CGFloat
    @Environment(\.ink) private var ink

    var body: some View {
        Link(destination: Door.url(mode)) {
            Image(systemName: symbol).font(.system(size: size * 0.42, weight: .medium))
                .foregroundStyle(lead ? ink.onFill : ink.accent)
                .frame(width: size, height: size)
                .background {
                    if ink.plain {
                        Circle().strokeBorder(.tertiary, lineWidth: 1)
                    } else {
                        Circle().fill(lead ? ink.fill : ink.tile)
                    }
                }
                .widgetAccentable(lead)
        }
        .accessibilityLabel(name)
    }
}

/// Three buttons: Talk, Type and Photo, each a third of the row.
private struct TrioFace: View {
    let entry: Waiting
    @Environment(\.ink) private var ink

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text("Cortex").font(Ink.title(17, .headline)).foregroundStyle(ink.text)
                Spacer(minLength: 8)
                Text(entry.line ?? "Capture").font(.caption).foregroundStyle(ink.muted).lineLimit(1)
            }
            Spacer(minLength: 6)
            HStack(spacing: 0) {
                one("mic.badge.plus", "Talk", "Talk to Cortex", .talk, lead: true)
                one("keyboard", "Type", "Type to Cortex", .type, lead: false)
                one("camera", "Photo", "Take a photo for Cortex", .photo, lead: false)
            }
            Spacer(minLength: 0)
        }
        .padding(EdgeInsets(top: 14, leading: 16, bottom: 12, trailing: 16))
    }

    private func one(_ symbol: String, _ word: String, _ name: String, _ mode: Door.Mode, lead: Bool) -> some View {
        VStack(spacing: 6) {
            Round(symbol: symbol, name: name, mode: mode, lead: lead, size: 58)
            Text(word).font(.footnote.weight(.semibold)).foregroundStyle(ink.text).accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity)
    }
}

/// Capture as a square: the square opens the microphone, and two buttons
/// under its name type or take a photo. A square takes buttons, not links.
private struct PocketFace: View {
    let entry: Waiting
    @Environment(\.ink) private var ink

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Image(systemName: "mic.badge.plus").font(.system(size: 30, weight: .medium))
                .foregroundStyle(ink.accent).widgetAccentable().accessibilityHidden(true)
            Spacer(minLength: 4)
            Text("Capture").font(Ink.title(21)).foregroundStyle(ink.text)
            Text(entry.line ?? "Press to talk").font(.caption).foregroundStyle(ink.muted)
                .lineLimit(1).minimumScaleFactor(0.8)
            Spacer(minLength: 8)
            HStack(spacing: 8) {
                Button(intent: TypeIntent()) { pill("keyboard") }.accessibilityLabel("Type to Cortex")
                Button(intent: PhotoIntent()) { pill("camera") }.accessibilityLabel("Take a photo for Cortex")
            }
            .buttonStyle(.plain)
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Talk to Cortex")
    }

    private func pill(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.system(size: 17, weight: .medium))
            .foregroundStyle(ink.accent)
            .frame(maxWidth: .infinity).frame(height: 38)
            .background {
                if ink.plain { Capsule().strokeBorder(.tertiary, lineWidth: 1) } else { Capsule().fill(ink.tile) }
            }
    }
}

/// Talk: the whole square is the microphone, in the app's colour.
private struct TalkFace: View {
    let entry: Waiting
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var rendering

    var body: some View {
        let ink = Ink(dark: scheme == .dark, plain: rendering != .fullColor)
        VStack(alignment: .leading, spacing: 2) {
            Image(systemName: "mic.badge.plus").font(.system(size: 38, weight: .medium))
                .widgetAccentable().accessibilityHidden(true)
            Spacer(minLength: 4)
            Text("Talk").font(Ink.title(26, .title2))
            Text(entry.line ?? "to Cortex").font(.footnote).opacity(0.85).lineLimit(1).minimumScaleFactor(0.8)
        }
        .foregroundStyle(ink.onFill)
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Talk to Cortex")
        .accessibilityValue(entry.line ?? "")
        .widgetURL(Door.url(.talk))
        .containerBackground(for: .widget) { if ink.plain { Color.clear } else { Rectangle().fill(ink.fill) } }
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
