// Draws the GBox app icon at 1024px. Usage: swift scripts/make_icon.swift <out.png>
import AppKit
import CoreGraphics

let size: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon-1024.png"

func rgb(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
}

let space = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(data: nil, width: Int(size), height: Int(size), bitsPerComponent: 8, bytesPerRow: 0,
                    space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
// Work in a y-down coordinate space.
ctx.translateBy(x: 0, y: size)
ctx.scaleBy(x: 1, y: -1)

func gradient(_ colors: [CGColor], _ stops: [CGFloat]) -> CGGradient {
    CGGradient(colorsSpace: space, colors: colors as CFArray, locations: stops)!
}

// Tile, on the macOS icon grid (824pt square inside 1024).
let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
let tilePath = CGPath(roundedRect: tile, cornerWidth: 186, cornerHeight: 186, transform: nil)

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 34, color: rgb(0x000000, 0.42))
ctx.addPath(tilePath)
ctx.setFillColor(rgb(0x12151A))
ctx.fillPath()
ctx.restoreGState()

ctx.saveGState()
ctx.addPath(tilePath)
ctx.clip()
// Graphite, lit from above, with no colour of its own.
ctx.drawLinearGradient(gradient([rgb(0x2E2E33), rgb(0x1A1A1D), rgb(0x0E0E10)], [0, 0.55, 1]),
                       start: CGPoint(x: 512, y: tile.minY), end: CGPoint(x: 512, y: tile.maxY), options: [])
ctx.drawRadialGradient(gradient([rgb(0xFFFFFF, 0.07), rgb(0xFFFFFF, 0)], [0, 1]),
                       startCenter: CGPoint(x: 512, y: 150), startRadius: 0,
                       endCenter: CGPoint(x: 512, y: 150), endRadius: 560, options: [])
ctx.restoreGState()

// Inner edge highlight.
ctx.saveGState()
ctx.addPath(CGPath(roundedRect: tile.insetBy(dx: 3, dy: 3), cornerWidth: 183, cornerHeight: 183, transform: nil))
ctx.replacePathWithStrokedPath()
ctx.clip()
ctx.drawLinearGradient(gradient([rgb(0xFFFFFF, 0.2), rgb(0xFFFFFF, 0.03)], [0, 1]),
                       start: CGPoint(x: 512, y: tile.minY), end: CGPoint(x: 512, y: tile.maxY), options: [])
ctx.restoreGState()

// The mark: a G drawn in one line around a rounded box, centred on the tile.
let side: CGFloat = 0.46 * tile.width
let box = CGRect(x: 512 - side / 2, y: 512 - side / 2, width: side, height: side)
let radius = 0.326 * side
let stroke = 0.239 * side
let line = CGMutablePath()
line.move(to: CGPoint(x: box.minX + 0.717 * side, y: box.minY))
line.addLine(to: CGPoint(x: box.minX + radius, y: box.minY))
line.addArc(tangent1End: CGPoint(x: box.minX, y: box.minY), tangent2End: CGPoint(x: box.minX, y: box.minY + radius), radius: radius)
line.addLine(to: CGPoint(x: box.minX, y: box.maxY - radius))
line.addArc(tangent1End: CGPoint(x: box.minX, y: box.maxY), tangent2End: CGPoint(x: box.minX + radius, y: box.maxY), radius: radius)
line.addLine(to: CGPoint(x: box.maxX - radius, y: box.maxY))
line.addArc(tangent1End: CGPoint(x: box.maxX, y: box.maxY), tangent2End: CGPoint(x: box.maxX, y: box.maxY - radius), radius: radius)
line.addLine(to: CGPoint(x: box.maxX, y: box.midY))
line.addLine(to: CGPoint(x: box.minX + 0.543 * side, y: box.midY))
let mark = line.copy(strokingWithWidth: stroke, lineCap: .round, lineJoin: .round, miterLimit: 10)

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 30, color: rgb(0x000000, 0.55))
ctx.addPath(mark)
ctx.setFillColor(rgb(0xFFFFFF))
ctx.fillPath()
ctx.restoreGState()
ctx.saveGState()
ctx.addPath(mark)
ctx.clip()
ctx.drawLinearGradient(gradient([rgb(0xFFFFFF), rgb(0xB9B9C2)], [0, 1]), start: CGPoint(x: 512, y: box.minY - stroke / 2),
                       end: CGPoint(x: 512, y: box.maxY + stroke / 2), options: [])
ctx.restoreGState()

let image = ctx.makeImage()!
let rep = NSBitmapImageRep(cgImage: image)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
