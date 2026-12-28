import Cocoa
import PDFKit

// Printers and their papers for PlanMark's own Print window, and printing a print-ready PDF (one page
// per sheet, already the paper's size) straight to a printer at 100%, without macOS's print panel.
enum Printers {
    // The printers, for the length of `body` only: the list owns them.
    private static func withPrinters<T>(_ body: ([PMPrinter]) -> T) -> T {
        var list: Unmanaged<CFArray>?
        guard PMServerCreatePrinterList(nil, &list) == noErr, let arr = list?.takeRetainedValue() else { return body([]) }
        let ps: [PMPrinter] = (0..<CFArrayGetCount(arr)).compactMap { i in
            guard let raw = CFArrayGetValueAtIndex(arr, i) else { return nil }
            return OpaquePointer(raw)
        }
        return withExtendedLifetime(arr) { body(ps) }
    }

    static func name(_ p: PMPrinter) -> String { text(PMPrinterGetName(p)) }
    // (The macOS 26 SDK hands PMPrinterGetName's name back as Unmanaged<CFString>, older ones as
    // CFString: whichever this SDK has, the matching one is used. "Get": not ours to release.)
    private static func text(_ s: CFString?) -> String { (s as String?) ?? "" }
    private static func text(_ s: Unmanaged<CFString>?) -> String { (s?.takeUnretainedValue() as String?) ?? "" }

    // [{ name, default }]
    static func list() -> [[String: Any]] {
        withPrinters { $0.map { ["name": name($0), "default": PMPrinterIsDefault($0)] } }
    }

    // The papers a printer takes: [{ id (PPD name), name, w, h (points, portrait), margins [l, t, r, b] }]
    static func papers(_ printerName: String) -> [[String: Any]] {
        withPrinters { ps in ps.first(where: { name($0) == printerName }).map(papers) ?? [] }
    }

    private static func papers(_ p: PMPrinter) -> [[String: Any]] {
        var list: Unmanaged<CFArray>?
        guard PMPrinterGetPaperList(p, &list) == noErr, let arr = list?.takeUnretainedValue() else { return [] }
        var out: [[String: Any]] = []
        for i in 0..<CFArrayGetCount(arr) {
            guard let raw = CFArrayGetValueAtIndex(arr, i) else { continue }
            let paper = OpaquePointer(raw) as PMPaper
            var w = 0.0, h = 0.0
            PMPaperGetWidth(paper, &w); PMPaperGetHeight(paper, &h)
            var ppd: Unmanaged<CFString>?
            PMPaperGetPPDPaperName(paper, &ppd)
            var loc: Unmanaged<CFString>?
            PMPaperCreateLocalizedName(paper, p, &loc)
            var m = PMPaperMargins(top: 0, left: 0, bottom: 0, right: 0)
            PMPaperGetMargins(paper, &m)
            let id = (ppd?.takeUnretainedValue() as String?) ?? ""
            let label = (loc?.takeRetainedValue() as String?) ?? id
            if w <= 0 || h <= 0 || id.isEmpty { continue }
            out.append(["id": id, "name": label, "w": min(w, h), "h": max(w, h), "margins": [m.left, m.top, m.right, m.bottom]])
        }
        return out
    }

    // Prints `doc` (each page already the paper's size) on `printer`, `paper` (PPD name, size in
    // points), `copies`, collated or not. Each page is turned to suit the paper; nothing is scaled.
    static func printDirect(_ doc: PDFDocument, printer: String, paper: String, size: NSSize, copies: Int, collate: Bool, title: String, window: NSWindow?) -> Bool {
        guard let pr = NSPrinter(name: printer) else { return false }
        let info = (NSPrintInfo.shared.copy() as? NSPrintInfo) ?? NSPrintInfo()
        info.printer = pr
        if !paper.isEmpty { info.paperName = NSPrinter.PaperName(paper) }
        if size.width > 0 && size.height > 0 { info.paperSize = size }
        info.orientation = .portrait
        info.leftMargin = 0; info.rightMargin = 0; info.topMargin = 0; info.bottomMargin = 0
        info.isHorizontallyCentered = true
        info.isVerticallyCentered = true
        info.horizontalPagination = .clip
        info.verticalPagination = .clip
        info.dictionary()[NSPrintInfo.AttributeKey.copies] = max(1, copies)
        info.dictionary()[NSPrintInfo.AttributeKey.mustCollate] = collate
        guard let op = doc.printOperation(for: info, scalingMode: .pageScaleNone, autoRotate: true) else { return false }
        op.jobTitle = title
        op.showsPrintPanel = false
        op.showsProgressPanel = true
        if let w = window { op.runModal(for: w, delegate: nil, didRun: nil, contextInfo: nil) } else { op.run() }
        return true
    }
}
