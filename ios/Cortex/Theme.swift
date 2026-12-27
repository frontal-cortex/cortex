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

    init(_ settings: Preferences, appearance: Appearance, scheme: ColorScheme) {
        let custom = appearance == .vault ? settings.palette?.colors : nil
        let dark = scheme == .dark
        let fg = Color(hex: custom?["foreground"])
        panel = Color(hex: custom?["background"]) ?? Color(rgb: dark ? 0x1f1e1c : 0xffffff)
        sidebar = custom != nil ? panel.mix(with: dark ? .black : .white, by: 0.12) : Color(rgb: dark ? 0x1d1d1b : 0xf6f7f9)
        ink = fg?.mix(with: dark ? .white : .black, by: 0.35) ?? Color(rgb: dark ? 0xe8e6e0 : 0x17181a)
        prose = fg?.mix(with: ink, by: 0.25) ?? ink
        muted = fg?.mix(with: panel, by: 0.20) ?? Color(rgb: dark ? 0xaba89f : 0x62666f)
        border = custom != nil ? panel.mix(with: prose, by: 0.18) : Color(rgb: dark ? 0x393834 : 0xd3d7dd)
        active = custom != nil ? panel.mix(with: ink, by: 0.14) : Color(rgb: dark ? 0x32312d : 0xe3e6eb)
        let requested = appearance == .vault ? Color(hex: settings.accentHex) : nil
        accent = requested ?? Color(rgb: dark ? 0x65a5ef : 0x1f66c1)
        link = Color(hex: custom?["blue"])?.mix(with: ink, by: 0.30) ?? Color(rgb: dark ? 0x8eaee0 : 0x3f6db0)
        tag = Color(hex: custom?["green"]) ?? Color(rgb: dark ? 0xb5cdab : 0x315e37)
        late = Color(hex: custom?["red"]) ?? Color(rgb: dark ? 0xe58a6f : 0xa3401c)
        let rgb = accent.resolve(in: EnvironmentValues())
        onAccent = 0.2126 * rgb.linearRed + 0.7152 * rgb.linearGreen + 0.0722 * rgb.linearBlue > 0.18 ? .black : .white
        face = settings.prose_font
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
