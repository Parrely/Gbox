import AppKit
import SwiftUI

extension Color {
    init(hex: String) {
        var value: UInt64 = 0
        Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&value)
        self.init(.sRGB,
                  red: Double((value >> 16) & 0xFF) / 255,
                  green: Double((value >> 8) & 0xFF) / 255,
                  blue: Double(value & 0xFF) / 255)
    }
}

enum Theme {
    // Graphite, with no colour of its own: the only colour on screen is the box you are in.
    // Three levels: glass (the window), the stage (the workspace floating on it), raised (cards, menus, sheets).
    static let bg = Color(hex: "141416")
    static let sidebar = Color(hex: "19191C")
    /// What the window's glass reads as, for rings cut out of it.
    static let rail = Color(hex: "0E0E10")
    static let raised = Color(hex: "242427")
    static let line = Color.white.opacity(0.07)
    static let text = Color(hex: "F5F5F7")
    static let dim = Color(hex: "A1A1A6")
    static let faint = Color(hex: "6E6E73")

    static let mint = Color(hex: "35E0A1")
    static let azure = Color(hex: "4C8DFF")
    static let ok = Color(hex: "32D74B")
    static let warn = Color(hex: "FFB340")
    static let danger = Color(hex: "FF5A52")

    static let brand = LinearGradient(colors: [mint, azure], startPoint: .topLeading, endPoint: .bottomTrailing)

    struct Swatch: Identifiable {
        let name: String
        let hex: String
        var id: String { hex }
    }

    static let palette: [Swatch] = [
        Swatch(name: "Azure", hex: "4C8DFF"),
        Swatch(name: "Mint", hex: "2FD3A0"),
        Swatch(name: "Amber", hex: "F5A524"),
        Swatch(name: "Coral", hex: "FF6B5E"),
        Swatch(name: "Violet", hex: "9B7BFF"),
        Swatch(name: "Pink", hex: "F062A6"),
        Swatch(name: "Lime", hex: "A3D94F"),
        Swatch(name: "Slate", hex: "8A94A6"),
        Swatch(name: "Sky", hex: "38BDF8"),
        Swatch(name: "Teal", hex: "1FB8A6"),
        Swatch(name: "Orange", hex: "FF8A3D"),
        Swatch(name: "Red", hex: "F0484E"),
        Swatch(name: "Indigo", hex: "6C6CF5"),
        Swatch(name: "Purple", hex: "B667F1"),
        Swatch(name: "Magenta", hex: "E052D0"),
        Swatch(name: "Rose", hex: "FB7185"),
        Swatch(name: "Gold", hex: "E8C547"),
        Swatch(name: "Green", hex: "4CC96B"),
        Swatch(name: "Cyan", hex: "22D3EE"),
        Swatch(name: "Sand", hex: "C9A27A"),
        Swatch(name: "Copper", hex: "D4845A"),
        Swatch(name: "Lavender", hex: "B8A9F5"),
        Swatch(name: "Silver", hex: "C4C4CC"),
    ]

    /// Symbols a box's tile can carry in place of a letter.
    static let glyphs: [(symbol: String, name: String)] = [
        ("briefcase.fill", "Work"), ("house.fill", "Home"), ("person.fill", "Personal"), ("person.2.fill", "Team"),
        ("building.2.fill", "Company"), ("graduationcap.fill", "Study"), ("gamecontroller.fill", "Games"),
        ("chevron.left.forwardslash.chevron.right", "Code"), ("terminal.fill", "Terminal"), ("paintbrush.fill", "Design"),
        ("camera.fill", "Photo"), ("music.note", "Music"), ("book.fill", "Reading"), ("cart.fill", "Shop"),
        ("creditcard.fill", "Money"), ("heart.fill", "Favourite"), ("star.fill", "Star"), ("bolt.fill", "Fast"),
        ("flame.fill", "Hot"), ("leaf.fill", "Leaf"), ("moon.fill", "Night"), ("globe", "Web"), ("flask.fill", "Lab"),
    ]

    /// Any colour, as a hex that still reads on graphite: one that is too dark is lifted.
    static func legible(_ color: NSColor) -> String {
        let plain = color.usingColorSpace(.sRGB) ?? color
        var hue: CGFloat = 0, saturation: CGFloat = 0, brightness: CGFloat = 0, alpha: CGFloat = 0
        plain.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha)
        let lifted = NSColor(colorSpace: .sRGB, hue: hue, saturation: saturation, brightness: max(brightness, 0.5), alpha: 1)
        let red = Int((lifted.redComponent * 255).rounded())
        let green = Int((lifted.greenComponent * 255).rounded())
        let blue = Int((lifted.blueComponent * 255).rounded())
        return String(format: "%02X%02X%02X", red, green, blue)
    }

    /// Dark ink on light swatches, white on the rest.
    static func ink(on hex: String) -> Color {
        var value: UInt64 = 0
        Scanner(string: hex).scanHexInt64(&value)
        let r = Double((value >> 16) & 0xFF) / 255
        let g = Double((value >> 8) & 0xFF) / 255
        let b = Double(value & 0xFF) / 255
        let luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
        return luminance > 0.55 ? Color(hex: "101012") : .white
    }

    /// A colour pushed toward white (amount above 0) or black (below 0).
    static func shade(_ hex: String, _ amount: Double) -> Color {
        var value: UInt64 = 0
        Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&value)
        let target = amount > 0 ? 1.0 : 0.0
        let mix = min(1, abs(amount))
        func channel(_ shift: UInt64) -> Double {
            let own = Double((value >> shift) & 0xFF) / 255
            return own + (target - own) * mix
        }
        return Color(.sRGB, red: channel(16), green: channel(8), blue: channel(0))
    }
}

// MARK: Shape, depth and motion

/// One scale for corners. Shapes nested inside another use the outer radius minus the gap between them.
enum Radius {
    static let s: CGFloat = 6     // chips and small controls
    static let row: CGFloat = 8   // rows in a list
    static let m: CGFloat = 10    // buttons, fields
    static let l: CGFloat = 14    // cards, the stage
    static let xl: CGFloat = 20   // the message box, sheets
}

enum Motion {
    /// Selections and things that slide into place.
    static let snap = Animation.spring(duration: 0.3, bounce: 0.2)
    /// Larger moves: a pane changing, light shifting.
    static let glide = Animation.spring(duration: 0.5, bounce: 0.1)
    /// Hover and press.
    static let quick = Animation.easeOut(duration: 0.14)
}

/// The window itself: real macOS glass, blurred from whatever is behind the window.
struct Glass: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .hudWindow

    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.blendingMode = .behindWindow
        view.state = .active
        view.appearance = NSAppearance(named: .vibrantDark)
        view.material = material
        return view
    }

    func updateNSView(_ view: NSVisualEffectView, context: Context) { view.material = material }
}

/// The light a box casts on the glass: its own colour, from the corner its tile sits in.
struct Aura: View {
    let hex: String?
    var strength = 1.0

    var body: some View {
        let color = hex.map { Color(hex: $0) } ?? Theme.mint
        ZStack {
            RadialGradient(colors: [color.opacity(0.24 * strength), color.opacity(0.05 * strength), .clear],
                           center: UnitPoint(x: 0.0, y: 0.08), startRadius: 0, endRadius: 520)
            RadialGradient(colors: [color.opacity(0.09 * strength), .clear],
                           center: UnitPoint(x: 1.0, y: 1.0), startRadius: 0, endRadius: 460)
        }
        .blendMode(.plusLighter)
        .allowsHitTesting(false)
    }
}

/// A one-pixel edge lit from above: brighter along the top, fading down the sides.
struct EdgeLight: View {
    var radius: CGFloat = Radius.l
    var strength = 1.0

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .strokeBorder(LinearGradient(colors: [Color.white.opacity(0.17 * strength), Color.white.opacity(0.045 * strength)],
                                         startPoint: .top, endPoint: .bottom), lineWidth: 1)
            .allowsHitTesting(false)
    }
}

extension View {
    /// A raised surface: a faint fill, an edge lit from above, and optionally a shadow that lifts it off the stage.
    func surface(_ radius: CGFloat = Radius.l, fill: Double = 0.04, lift: Bool = false) -> some View {
        background(Color.white.opacity(fill), in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(EdgeLight(radius: radius))
            .shadow(color: .black.opacity(lift ? 0.32 : 0), radius: lift ? 14 : 0, y: lift ? 6 : 0)
    }

    /// The back of a sheet or menu: frosted glass over whatever is behind it.
    func frosted() -> some View {
        background {
            ZStack {
                Glass(material: .hudWindow)
                Color(hex: "17171A").opacity(0.74)
            }
            .ignoresSafeArea()
        }
    }

    /// Small capitals for a label that names a group.
    func eyebrow() -> some View {
        font(.system(size: 10.5, weight: .semibold))
            .tracking(0.9)
            .textCase(.uppercase)
            .foregroundStyle(Theme.faint)
    }
}

/// Text and fill colours for chrome that sits on a dark or a light page.
struct Ink: Equatable {
    let primary: Color
    let secondary: Color
    let faint: Color
    let fill: Color

    static let onDark = Ink(primary: Theme.text, secondary: Theme.dim, faint: Theme.faint, fill: .white)
    static let onLight = Ink(primary: Color(hex: "1B1D21"), secondary: Color(hex: "5A6170"),
                             faint: Color(hex: "9AA1AD"), fill: .black)
}

/// `GMark` is the logo: a G drawn in one line, stroked at `GMark.weight` of its size.
struct GMark: Shape {
    /// Stroke width as a share of the mark's side.
    static let weight: CGFloat = 0.239

    /// A G drawn in one line around a rounded box. `rect` is the box the line's centre follows,
    /// so the drawn mark is the same distance from every side of it.
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height)
        let x = rect.midX - s / 2, y = rect.midY - s / 2
        let r = 0.326 * s
        var path = Path()
        path.move(to: CGPoint(x: x + 0.717 * s, y: y))
        path.addLine(to: CGPoint(x: x + r, y: y))
        path.addArc(tangent1End: CGPoint(x: x, y: y), tangent2End: CGPoint(x: x, y: y + r), radius: r)
        path.addLine(to: CGPoint(x: x, y: y + s - r))
        path.addArc(tangent1End: CGPoint(x: x, y: y + s), tangent2End: CGPoint(x: x + r, y: y + s), radius: r)
        path.addLine(to: CGPoint(x: x + s - r, y: y + s))
        path.addArc(tangent1End: CGPoint(x: x + s, y: y + s), tangent2End: CGPoint(x: x + s, y: y + s - r), radius: r)
        path.addLine(to: CGPoint(x: x + s, y: y + 0.5 * s))
        path.addLine(to: CGPoint(x: x + 0.543 * s, y: y + 0.5 * s))
        return path
    }

    static func line(_ side: CGFloat) -> StrokeStyle {
        StrokeStyle(lineWidth: side * weight, lineCap: .round, lineJoin: .round)
    }

    static let ink = LinearGradient(colors: [Color.white, Color(hex: "B9B9C2")], startPoint: .top, endPoint: .bottom)
}

/// The mark in white, shading to silver.
struct GLogo: View {
    var body: some View {
        GeometryReader { space in
            GMark().stroke(GMark.ink, style: GMark.line(min(space.size.width, space.size.height)))
        }
    }
}

struct LogoTile: View {
    var size: CGFloat = 28
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: "2C2C30"), Color(hex: "131315")],
                                     startPoint: .top, endPoint: .bottom))
            EdgeLight(radius: size * 0.26, strength: 1.1)
            GLogo().padding(size * 0.27)
        }
        .frame(width: size, height: size)
    }
}

struct BoxAvatar: View {
    let box: BoxProfile
    var size: CGFloat = 30
    /// Graphite with only the letter in the box's colour: how a box looks while you are in another one.
    var quiet = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.29, style: .continuous)
        if quiet {
            ZStack {
                shape.fill(LinearGradient(colors: [Color(hex: "2C2C30"), Color(hex: "19191C")], startPoint: .top, endPoint: .bottom))
                shape.fill(LinearGradient(colors: [Color(hex: box.colorHex).opacity(0.16), Color(hex: box.colorHex).opacity(0.04)],
                                          startPoint: .top, endPoint: .bottom))
                shape.strokeBorder(LinearGradient(colors: [Color.white.opacity(0.22), Color.white.opacity(0.05)],
                                                  startPoint: .top, endPoint: .bottom), lineWidth: max(0.5, size * 0.016))
                face(0.46)
                    .foregroundStyle(Theme.shade(box.colorHex, 0.3))
            }
            .frame(width: size, height: size)
        } else {
            lit(shape)
        }
    }

    /// The picked symbol, the typed letters, or the name's first letter.
    @ViewBuilder private func face(_ scale: CGFloat) -> some View {
        if let symbol = box.symbol, NSImage(systemSymbolName: symbol, accessibilityDescription: nil) != nil {
            Image(systemName: symbol)
                .font(.system(size: size * scale * 0.9, weight: .semibold))
        } else {
            let letters = box.letters
            Text(letters)
                .font(.system(size: size * scale * (letters.count > 1 ? 0.78 : 1), weight: .semibold))
                .minimumScaleFactor(0.6)
                .lineLimit(1)
        }
    }

    private func lit(_ shape: RoundedRectangle) -> some View {
        ZStack {
            // Lit from above: lighter at the top, deeper at the foot, with a soft sheen across the upper half.
            shape.fill(LinearGradient(colors: [Theme.shade(box.colorHex, 0.16), Color(hex: box.colorHex), Theme.shade(box.colorHex, -0.22)],
                                      startPoint: .top, endPoint: .bottom))
            shape.fill(LinearGradient(colors: [Color.white.opacity(0.22), .clear], startPoint: .top, endPoint: .center))
                .blendMode(.plusLighter)
            shape.strokeBorder(LinearGradient(colors: [Color.white.opacity(0.42), Color.white.opacity(0.06)],
                                              startPoint: .top, endPoint: .bottom), lineWidth: max(0.5, size * 0.016))
            face(0.48)
                .foregroundStyle(Theme.ink(on: box.colorHex))
                .shadow(color: .black.opacity(0.18), radius: size * 0.03, y: size * 0.02)
        }
        .frame(width: size, height: size)
    }
}

struct Hairline: View {
    var vertical = false
    var body: some View {
        Rectangle()
            .fill(Theme.line)
            .frame(width: vertical ? 1 : nil, height: vertical ? nil : 1)
    }
}

// MARK: Buttons

struct PrimaryButtonStyle: ButtonStyle {
    let hex: String
    var compact = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        let radius = compact ? Radius.row : Radius.m
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return configuration.label
            .font(.system(size: compact ? 12.5 : 13.5, weight: .semibold))
            .foregroundStyle(Theme.ink(on: hex))
            .padding(.horizontal, compact ? 12 : 18)
            .frame(height: compact ? 28 : 36)
            .background(LinearGradient(colors: [Theme.shade(hex, 0.12), Color(hex: hex), Theme.shade(hex, -0.14)],
                                       startPoint: .top, endPoint: .bottom), in: shape)
            .overlay(shape.strokeBorder(LinearGradient(colors: [Color.white.opacity(0.38), Color.white.opacity(0.04)],
                                                       startPoint: .top, endPoint: .bottom), lineWidth: 1))
            .shadow(color: Color(hex: hex).opacity(enabled ? 0.32 : 0), radius: compact ? 6 : 10, y: compact ? 2 : 4)
            .brightness(configuration.isPressed ? -0.06 : 0)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .opacity(enabled ? 1 : 0.38)
            .animation(Motion.quick, value: configuration.isPressed)
    }
}

/// The quiet button: a pane of glass rather than an outline.
struct OutlineButtonStyle: ButtonStyle {
    var compact = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        let radius = compact ? Radius.row : Radius.m
        return configuration.label
            .font(.system(size: compact ? 12.5 : 13.5, weight: .medium))
            .foregroundStyle(Theme.text)
            .padding(.horizontal, compact ? 11 : 16)
            .frame(height: compact ? 28 : 36)
            .background(Color.white.opacity(configuration.isPressed ? 0.13 : 0.075),
                        in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(EdgeLight(radius: radius, strength: 1.1))
            .shadow(color: .black.opacity(0.22), radius: 5, y: 2)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .opacity(enabled ? 1 : 0.38)
            .animation(Motion.quick, value: configuration.isPressed)
    }
}

struct TextLinkStyle: ButtonStyle {
    var color: Color = Theme.dim
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(color.opacity(configuration.isPressed ? 0.6 : 1))
            .opacity(enabled ? 1 : 0.4)
            .contentShape(Rectangle())
    }
}

struct KeyHint: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(Theme.faint)
    }
}
