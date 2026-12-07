// Draws the 1200 × 630 picture shown when a link to the site is shared.
//   swift scripts/make_card.swift website/assets
import AppKit

let folder = URL(fileURLWithPath: CommandLine.arguments.dropFirst().first ?? "website/assets")
let size = NSSize(width: 1200, height: 630)
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1200, pixelsHigh: 630, bitsPerSample: 8, samplesPerPixel: 4,
                           hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
rep.size = size
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext

func rgb(_ hex: Int, _ a: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: a)
}
rgb(0x08080A).setFill(); NSRect(origin: .zero, size: size).fill()
let glow = NSGradient(colors: [rgb(0x4C8DFF, 0.50), rgb(0x4C8DFF, 0.14), rgb(0x4C8DFF, 0)])!
glow.draw(fromCenter: NSPoint(x: 900, y: 250), radius: 0, toCenter: NSPoint(x: 900, y: 250), radius: 620, options: [])

// The app, running off the right and bottom edges.
if let shot = NSImage(contentsOf: folder.appendingPathComponent("shot-preview.jpg")) {
    let frame = NSRect(x: 600, y: -92, width: 760, height: 760 * 1344 / 2000)
    let edge = NSBezierPath(roundedRect: frame, xRadius: 16, yRadius: 16)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -24), blur: 70, color: NSColor.black.withAlphaComponent(0.85).cgColor)
    rgb(0x0E0E11).setFill(); edge.fill()
    ctx.restoreGState()
    ctx.saveGState(); edge.addClip(); shot.draw(in: frame); ctx.restoreGState()
    rgb(0xFFFFFF, 0.2).setStroke(); edge.lineWidth = 1.5; edge.stroke()
}
// Fade under the words so they stay readable over the picture's edge.
NSGradient(colors: [rgb(0x08080A, 1), rgb(0x08080A, 0)])!.draw(in: NSRect(x: 420, y: 0, width: 260, height: 630), angle: 0)

if let icon = NSImage(contentsOf: folder.appendingPathComponent("icon-512.png")) {
    icon.draw(in: NSRect(x: 62, y: 500, width: 78, height: 78))
}
func write(_ words: String, _ at: NSPoint, _ font: NSFont, _ colour: NSColor, kern: CGFloat = 0) {
    NSAttributedString(string: words, attributes: [.font: font, .foregroundColor: colour, .kern: kern]).draw(at: at)
}
write("GBox", NSPoint(x: 152, y: 518), .systemFont(ofSize: 34, weight: .semibold), .white, kern: -0.6)
write("Every AI account", NSPoint(x: 70, y: 332), .systemFont(ofSize: 62, weight: .semibold), .white, kern: -2.4)
write("in its own box.", NSPoint(x: 70, y: 258), .systemFont(ofSize: 62, weight: .semibold), rgb(0x7FAEFF), kern: -2.4)
write("Multiple Claude and Codex accounts,", NSPoint(x: 72, y: 188), .systemFont(ofSize: 25, weight: .regular), rgb(0xA1A1A6))
write("side by side on one Mac.", NSPoint(x: 72, y: 154), .systemFont(ofSize: 25, weight: .regular), rgb(0xA1A1A6))

let pill = NSRect(x: 70, y: 64, width: 214, height: 46)
NSColor.white.setFill(); NSBezierPath(roundedRect: pill, xRadius: 23, yRadius: 23).fill()
write("Free for Mac", NSPoint(x: 106, y: 75), .systemFont(ofSize: 22, weight: .semibold), rgb(0x08080A))

NSGraphicsContext.current!.flushGraphics()
let out = folder.appendingPathComponent("social-card.jpg")
try! rep.representation(using: .jpeg, properties: [.compressionFactor: 0.88])!.write(to: out)
print("wrote", out.path)
