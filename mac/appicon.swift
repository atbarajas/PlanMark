// The PlanMark app icon, the Angular Split P, in any accent color, drawn with Core Graphics from
// src/appicon-shape.json (the same shape src/appicon.js and win/AppIcon.cs draw). The app uses it for
// the Dock icon while it runs (it never changes the app on disk, so its signature stays intact), and
// the build uses it for the .icns, logo.png and the Windows .ico (mac/icon.swift).
import AppKit

enum AppIcon {
    struct Tile: Decodable {
        struct Shadow: Decodable { let y: Double; let blur: Double; let alpha: Double }
        let rect: [Double]; let radius: Double; let scale: Double
        let shadow: Shadow?; let edge: Double?
    }
    struct Pieces: Decodable { let stem: [[[Double]]]; let accent: [[[Double]]] }
    struct Shape: Decodable {
        let stem: String; let tile: String; let `default`: String
        let pieces: Pieces; let smallPieces: Pieces; let small: Int
        let mac: Tile
    }

    static func loadShape(_ url: URL) -> Shape? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Shape.self, from: data)
    }
    // The shape inside the app (the web folder), read once.
    static let bundled: Shape? = Bundle.main.resourceURL.flatMap { loadShape($0.appendingPathComponent("web/src/appicon-shape.json")) }

    // "#RRGGBB" (any case, # optional) as 0xRRGGBB; nil for anything else.
    static func hex(_ s: String) -> UInt32? {
        var t = s.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("#") { t.removeFirst() }
        guard t.count == 6, t.allSatisfy({ $0.isHexDigit }) else { return nil }
        return UInt32(t, radix: 16)
    }
    static func color(_ h: UInt32, _ a: CGFloat = 1) -> CGColor {
        CGColor(srgbRed: CGFloat((h >> 16) & 255) / 255, green: CGFloat((h >> 8) & 255) / 255, blue: CGFloat(h & 255) / 255, alpha: a)
    }

    // Fills the P's two pieces; ctx's user space is the 1024 grid (scaled about the centre as the tile says).
    static func fillPieces(_ ctx: CGContext, _ p: Pieces, stem: UInt32, accent: UInt32) {
        for (polys, col) in [(p.stem, stem), (p.accent, accent)] {
            let path = CGMutablePath()
            for poly in polys { path.addLines(between: poly.map { CGPoint(x: CGFloat($0[0]), y: CGFloat($0[1])) }); path.closeSubpath() }
            ctx.addPath(path); ctx.setFillColor(color(col)); ctx.fillPath()
        }
    }

    // Draws the Mac icon into ctx, whose user space is the 1024 × 1024 grid with y growing downward.
    static func draw(_ ctx: CGContext, shape s: Shape, accent: UInt32) {
        let t = s.mac
        let r = CGRect(x: CGFloat(t.rect[0]), y: CGFloat(t.rect[1]), width: CGFloat(t.rect[2]), height: CGFloat(t.rect[3]))
        let rad = CGFloat(t.radius)
        let tile = CGPath(roundedRect: r, cornerWidth: rad, cornerHeight: rad, transform: nil)
        // Shadows are measured in the bitmap's pixels, not the grid, and aren't flipped with it: "down" is negative.
        let k = abs(ctx.ctm.d)
        ctx.saveGState()
        if let sh = t.shadow { ctx.setShadow(offset: CGSize(width: 0, height: -CGFloat(sh.y) * k), blur: CGFloat(sh.blur) * k, color: color(0, CGFloat(sh.alpha))) }
        ctx.addPath(tile); ctx.setFillColor(color(hex(s.tile) ?? 0xFFFFFF)); ctx.fillPath()
        ctx.restoreGState()
        if let e = t.edge {
            ctx.addPath(CGPath(roundedRect: r.insetBy(dx: 1, dy: 1), cornerWidth: rad - 1, cornerHeight: rad - 1, transform: nil))
            ctx.setStrokeColor(color(0, CGFloat(e))); ctx.setLineWidth(2); ctx.strokePath()
        }
        ctx.saveGState()
        ctx.translateBy(x: 512, y: 512); ctx.scaleBy(x: CGFloat(t.scale), y: CGFloat(t.scale)); ctx.translateBy(x: -512, y: -512)
        fillPieces(ctx, s.pieces, stem: hex(s.stem) ?? 0x1A222D, accent: accent)
        ctx.restoreGState()
    }

    // The Mac icon drawn into a px × px bitmap (the build's .icns and logo.png use this too).
    static func bitmap(_ s: Shape, accent: UInt32, px: Int) -> NSBitmapImageRep? {
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let g = NSGraphicsContext(bitmapImageRep: rep) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = g
        let ctx = g.cgContext
        ctx.translateBy(x: 0, y: CGFloat(px)); ctx.scaleBy(x: CGFloat(px) / 1024, y: -CGFloat(px) / 1024) // the grid, y down
        draw(ctx, shape: s, accent: accent)
        NSGraphicsContext.restoreGraphicsState()
        return rep
    }

    // The icon in a color ("#RRGGBB") for the Dock: drawn once, 1024 pixels, as the .icns's largest size
    // is (so the shadow matches it); nil if the color or shape is wrong.
    static func image(hex h: String, shape: Shape? = bundled) -> NSImage? {
        guard let s = shape, let accent = hex(h), let rep = bitmap(s, accent: accent, px: 1024) else { return nil }
        let img = NSImage(size: NSSize(width: 512, height: 512))
        rep.size = NSSize(width: 512, height: 512) // a @2x picture
        img.addRepresentation(rep)
        return img
    }
}
