import SwiftUI

enum Appearance: String, CaseIterable {
    case vault = "Vault theme", system = "System", light = "Light", dark = "Dark"
}

private extension Color {
    init(rgb: Int) {
        self.init(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }
    init?(hex: String?) {
        guard let hex, hex.count == 7, hex.first == "#", let rgb = Int(hex.dropFirst(), radix: 16) else { return nil }
        self.init(rgb: rgb)
    }
}

struct Theme {
    let panel, sidebar, ink, prose, muted, border, active, accent, link, tag, onAccent, late: Color
    let face: String?
    private let dark: Bool

    /// With no palette from the desktop, the colours are the desktop's own stock
    /// themes (`src/styles/tokens.css`): warm paper and an ink indigo, in light
    /// and in dark. Change one and change the other.
    init(_ settings: Preferences, appearance: Appearance, scheme: ColorScheme) {
        let custom = appearance == .vault ? settings.palette?.colors : nil
        dark = scheme == .dark
        let fg = Color(hex: custom?["foreground"])
        panel = Color(hex: custom?["background"]) ?? Color(rgb: dark ? 0x211f1c : 0xfdfbf6)
        sidebar = custom != nil ? panel.mix(with: dark ? .black : .white, by: 0.12) : Color(rgb: dark ? 0x1c1a17 : 0xf5f1e8)
        ink = fg?.mix(with: dark ? .white : .black, by: 0.35) ?? Color(rgb: dark ? 0xece7dc : 0x211d18)
        prose = fg?.mix(with: ink, by: 0.25) ?? ink
        muted = fg?.mix(with: panel, by: 0.20) ?? Color(rgb: dark ? 0xaea698 : 0x6a6255)
        border = custom != nil ? panel.mix(with: prose, by: 0.18) : Color(rgb: dark ? 0x3a362f : 0xdbd4c4)
        active = custom != nil ? panel.mix(with: ink, by: 0.14) : Color(rgb: dark ? 0x35312b : 0xe6dfd0)
        let requested = appearance == .vault ? Color(hex: settings.accentHex) : nil
        accent = requested ?? Color(rgb: dark ? 0xa3aeea : 0x44509a)
        link = Color(hex: custom?["blue"])?.mix(with: ink, by: 0.30) ?? Color(rgb: dark ? 0xa9c3d9 : 0x42627f)
        tag = Color(hex: custom?["green"]) ?? Color(rgb: dark ? 0xb5cdab : 0x315e37)
        late = Color(hex: custom?["red"]) ?? Color(rgb: dark ? 0xe58a6f : 0xa3401c)
        let rgb = accent.resolve(in: EnvironmentValues())
        onAccent = 0.2126 * rgb.linearRed + 0.7152 * rgb.linearGreen + 0.0722 * rgb.linearBlue > 0.18 ? .black : .white
        face = settings.prose_font
    }

    // The colours a collection's views are drawn in are the desktop's own,
    // so a status is the same blue and a chart's first series the same hue
    // on both.

    private static let tags: [String: (light: (Int, Int), dark: (Int, Int))] = [
        "gray": ((0xe9e9e7, 0x44423d), (0x3a3a37, 0xcdcbc4)), "brown": ((0xeee0da, 0x543b2c), (0x4a3526, 0xe0c3af)),
        "orange": ((0xfbecdd, 0x6b3e11), (0x5c3b23, 0xf4c896)), "yellow": ((0xfaefcc, 0x5c4416), (0x564a2b, 0xf3df9b)),
        "green": ((0xdbeddb, 0x1c3d2a), (0x2a3d30, 0xa4d6b4)), "blue": ((0xddebf1, 0x183347), (0x233a4d, 0x9fcbe8)),
        "purple": ((0xeae4f2, 0x3c2b59), (0x3a2f4d, 0xc8b4e8)), "pink": ((0xf4dfeb, 0x4f2741), (0x4d2b3f, 0xe8b4d2)),
        "red": ((0xfbe4e4, 0x5d1715), (0x4d2626, 0xe8a4a4))
    ]
    private static let series: [(Int, Int)] = [
        (0x5c83b0, 0x7aa6d9), (0xc38147, 0xf5a45b), (0x569154, 0x7cc47a), (0xb96364, 0xef7f80), (0x9370a5, 0xc49bd8), (0xa7913d, 0xe6cc62),
        (0x3c9089, 0x74cfc6), (0xb06681, 0xf19ab9), (0x99785f, 0xc9a386), (0x738294, 0xa9b7c8), (0x8d9a47, 0xc3d65f), (0x7378c0, 0x9aa0ff)
    ]

    /// A pill's wash and its text, by colour name. An unknown name is gray.
    func pill(_ name: String?) -> (fill: Color, ink: Color) {
        let pair = Self.tags[name ?? ""] ?? Self.tags["gray"]!
        let (fill, ink) = dark ? pair.dark : pair.light
        return (Color(rgb: fill), Color(rgb: ink))
    }

    /// The colour of a chart's nth series, round again past the twelfth.
    func series(_ index: Int) -> Color {
        let pair = Self.series[((index % 12) + 12) % 12]
        return Color(rgb: dark ? pair.1 : pair.0)
    }

    /// A solid mark in a pill colour's hue: the chart series of that hue,
    /// since a pill's own colours are a pale wash and a text tone. Nothing
    /// for a name that is not a colour.
    func mark(_ name: String?) -> Color? {
        Habits.palette[name ?? ""].map(series)
    }

    func font(_ size: CGFloat, _ style: Font.TextStyle = .body, bold: Bool = false) -> Font {
        let font: Font
        switch face {
        case "system": font = .system(style)
        case "mono": font = .system(style, design: .monospaced)
        case "serif": font = .system(style, design: .serif)
        default: return .custom(bold ? "Ysabeau-Bold" : "Ysabeau-Bold_Regular", size: size, relativeTo: style)
        }
        return bold ? font.bold() : font
    }
}

extension EnvironmentValues {
    @Entry var cortex = Theme(.sample, appearance: .vault, scheme: .dark)
}

/// A list or a page runs to the top and the foot of the display, through the
/// bands the system keeps clear there. Lines fade out inside those bands, so
/// none ends hard against the glass or in a rounded corner.
private struct EdgeFade: ViewModifier {
    let color: Color

    func body(content: Content) -> some View {
        content.overlay {
            GeometryReader { area in
                VStack(spacing: 0) {
                    LinearGradient(colors: [color, color.opacity(0)], startPoint: .top, endPoint: .bottom)
                        .frame(height: min(area.safeAreaInsets.top, 40))
                    Spacer(minLength: 0)
                    LinearGradient(colors: [color.opacity(0), color], startPoint: .top, endPoint: .bottom)
                        .frame(height: min(area.safeAreaInsets.bottom, 40))
                }
                .ignoresSafeArea(edges: .vertical)
            }
            .allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

extension View {
    func edgeFade(_ color: Color) -> some View { modifier(EdgeFade(color: color)) }
}
