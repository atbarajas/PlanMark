// Draws the PlanMark app icon as a PNG, for the build: the .icns, logo.png and the Windows .ico.
// Usage (from the repository's folder): icon out.png [mac|win] [pixels] [#RRGGBB]
//   mac: the padded tile with a soft shadow; win: the nearly full-bleed tile (the wider gap at small sizes).
//   The color defaults to the app's default accent, so a closed PlanMark shows what a new one does.
// The drawing is mac/appicon.swift's (the Mac part) and the shape is src/appicon-shape.json; the Windows
// tile follows win/AppIcon.cs. The build compiles this file as main.swift, together with appicon.swift.
import AppKit

let args = CommandLine.arguments
let out = args[1]
let kind = args.count > 2 ? args[2] : "mac"
let px = args.count > 3 ? Int(args[3])! : 1024
guard let data = try? Data(contentsOf: URL(fileURLWithPath: "src/appicon-shape.json")),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let shape = try? JSONDecoder().decode(AppIcon.Shape.self, from: data) else { fatalError("can't read src/appicon-shape.json") }
let accent = AppIcon.hex(args.count > 4 ? args[4] : shape.default)!

if kind == "mac" {
    guard let rep = AppIcon.bitmap(shape, accent: accent, px: px) else { fatalError("can't draw") }
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
    exit(0)
}
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext
ctx.translateBy(x: 0, y: CGFloat(px)); ctx.scaleBy(x: CGFloat(px) / 1024, y: -CGFloat(px) / 1024) // the grid, y down
do {
    // Windows: no shadow, the tile nearly to the edge, and at small sizes the wider gaps.
    let small = px <= shape.small
    let t = (json[small ? "winSmall" : "win"] as! [String: Any])
    let r = (t["rect"] as! [Double]).map { CGFloat($0) }, rad = CGFloat(t["radius"] as! Double), sc = CGFloat(t["scale"] as! Double)
    ctx.addPath(CGPath(roundedRect: CGRect(x: r[0], y: r[1], width: r[2], height: r[3]), cornerWidth: rad, cornerHeight: rad, transform: nil))
    ctx.setFillColor(AppIcon.color(AppIcon.hex(shape.tile) ?? 0xFFFFFF)); ctx.fillPath()
    ctx.translateBy(x: 512, y: 512); ctx.scaleBy(x: sc, y: sc); ctx.translateBy(x: -512, y: -512)
    AppIcon.fillPieces(ctx, small ? shape.smallPieces : shape.pieces, stem: AppIcon.hex(shape.stem) ?? 0x1A222D, accent: accent)
}
NSGraphicsContext.current = nil
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
