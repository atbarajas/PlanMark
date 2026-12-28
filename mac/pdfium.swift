import Foundation

// Drawing pages with PDFium (the PDF engine in Chrome, and in PlanMark for Windows).
//
// On busy CAD sheets PDFium is many times faster than macOS's own engine: a stitched plan-and-
// profile overlay's road strip took the Mac 10–15 s a screenful and PDFium about 1 s (2026-11-26). PDFium
// can only do one thing at a time in a program, so, as on Windows, several helper copies of PlanMark
// ("PlanMark --render-worker", no window) each draw a piece of the view at once. The page talks to
// them through NativeRenderer (main.swift) exactly as before; if PDFium or the helpers can't start,
// NativeRenderer draws with macOS instead.
//
// Helper protocol, one request per line on stdin (JSON), each answered on stdout by one line of JSON
// and then that many bytes:
//   {"op":"open","id":…,"path":…}                → {"ok":true,"pages":n,"len":0}
//   {"op":"page","id":…,"p":…,"W":…,"H":…,"x":…,"y":…,"w":…,"h":…}
//                                                 → {"ok":true,"len":w*h*4} + RGBA pixels
//   {"op":"close","id":…}                         → {"ok":true,"len":0}

// The PDFium C functions PlanMark uses, looked up in the bundled libpdfium.dylib.
private struct PdfiumLib {
    typealias Doc = OpaquePointer
    typealias Page = OpaquePointer
    typealias Bitmap = OpaquePointer
    let initLibrary: @convention(c) () -> Void
    let loadDocument: @convention(c) (UnsafePointer<CChar>?, UnsafePointer<CChar>?) -> Doc?
    let closeDocument: @convention(c) (Doc?) -> Void
    let pageCount: @convention(c) (Doc?) -> Int32
    let loadPage: @convention(c) (Doc?, Int32) -> Page?
    let closePage: @convention(c) (Page?) -> Void
    let bitmapCreate: @convention(c) (Int32, Int32, Int32) -> Bitmap?
    let bitmapFill: @convention(c) (Bitmap?, Int32, Int32, Int32, Int32, UInt) -> Int32
    let bitmapBuffer: @convention(c) (Bitmap?) -> UnsafeMutableRawPointer?
    let bitmapStride: @convention(c) (Bitmap?) -> Int32
    let bitmapDestroy: @convention(c) (Bitmap?) -> Void
    let renderPageBitmap: @convention(c) (Bitmap?, Page?, Int32, Int32, Int32, Int32, Int32, Int32) -> Void

    static var path: String? {
        Bundle.main.privateFrameworksURL.map { $0.appendingPathComponent("libpdfium.dylib").path }
    }

    init?() {
        guard let path = Self.path, let h = dlopen(path, RTLD_NOW) else { return nil }
        func f<T>(_ name: String) -> T? { dlsym(h, name).map { unsafeBitCast($0, to: T.self) } }
        guard let a: @convention(c) () -> Void = f("FPDF_InitLibrary"),
              let b: @convention(c) (UnsafePointer<CChar>?, UnsafePointer<CChar>?) -> Doc? = f("FPDF_LoadDocument"),
              let c: @convention(c) (Doc?) -> Void = f("FPDF_CloseDocument"),
              let d: @convention(c) (Doc?) -> Int32 = f("FPDF_GetPageCount"),
              let e: @convention(c) (Doc?, Int32) -> Page? = f("FPDF_LoadPage"),
              let g: @convention(c) (Page?) -> Void = f("FPDF_ClosePage"),
              let i: @convention(c) (Int32, Int32, Int32) -> Bitmap? = f("FPDFBitmap_Create"),
              let j: @convention(c) (Bitmap?, Int32, Int32, Int32, Int32, UInt) -> Int32 = f("FPDFBitmap_FillRect"),
              let k: @convention(c) (Bitmap?) -> UnsafeMutableRawPointer? = f("FPDFBitmap_GetBuffer"),
              let l: @convention(c) (Bitmap?) -> Int32 = f("FPDFBitmap_GetStride"),
              let m: @convention(c) (Bitmap?) -> Void = f("FPDFBitmap_Destroy"),
              let n: @convention(c) (Bitmap?, Page?, Int32, Int32, Int32, Int32, Int32, Int32) -> Void = f("FPDF_RenderPageBitmap")
        else { return nil }
        initLibrary = a; loadDocument = b; closeDocument = c; pageCount = d; loadPage = e; closePage = g
        bitmapCreate = i; bitmapFill = j; bitmapBuffer = k; bitmapStride = l; bitmapDestroy = m; renderPageBitmap = n
    }
}

// "PlanMark --render-worker": one helper. Reads requests until its parent closes the pipe.
enum RenderWorker {
    static func run() -> Never {
        let out = FileHandle.standardOutput
        func answer(_ head: [String: Any], _ body: Data? = nil) {
            var h = head
            h["len"] = body?.count ?? 0
            let line = (try? JSONSerialization.data(withJSONObject: h)) ?? Data("{\"ok\":false,\"len\":0}".utf8)
            out.write(line + Data([10]))
            if let body { out.write(body) }
        }
        guard let lib = PdfiumLib() else { answer(["ok": false, "err": "PDFium didn't load"]); exit(1) }
        lib.initLibrary()
        var docs: [String: OpaquePointer] = [:]
        var pages: [(key: String, page: OpaquePointer)] = [] // a few pages kept open, newest last
        func page(_ id: String, _ index: Int32) -> OpaquePointer? {
            let key = "\(id)#\(index)"
            if let i = pages.firstIndex(where: { $0.key == key }) { let p = pages.remove(at: i); pages.append(p); return p.page }
            guard let doc = docs[id], let p = lib.loadPage(doc, index) else { return nil }
            pages.append((key, p))
            if pages.count > 6 { lib.closePage(pages.removeFirst().page) }
            return p
        }
        while let line = readLine(strippingNewline: true) {
            guard let req = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
                  let op = req["op"] as? String, let id = req["id"] as? String else { answer(["ok": false]); continue }
            let num = { (k: String) in (req[k] as? NSNumber)?.doubleValue ?? 0 }
            switch op {
            case "open":
                guard let path = req["path"] as? String, let doc = lib.loadDocument(path, nil) else { answer(["ok": false]); continue }
                docs[id] = doc
                answer(["ok": true, "pages": Int(lib.pageCount(doc))])
            case "close":
                for p in pages where p.key.hasPrefix("\(id)#") { lib.closePage(p.page) }
                pages.removeAll { $0.key.hasPrefix("\(id)#") }
                if let doc = docs.removeValue(forKey: id) { lib.closeDocument(doc) }
                answer(["ok": true])
            case "page":
                let w = Int32(num("w")), h = Int32(num("h"))
                guard w > 0, h > 0, Int(w) * Int(h) <= 80_000_000, let pg = page(id, Int32(num("p"))),
                      let bmp = lib.bitmapCreate(w, h, 1) else { answer(["ok": false]); continue }
                lib.bitmapFill(bmp, 0, 0, w, h, 0xFFFFFFFF)
                // As PlanMark for Windows: annotations' own looks drawn (ANNOT), bytes in RGBA order.
                let ANNOT: Int32 = 0x01, REVERSE_BYTE_ORDER: Int32 = 0x10
                lib.renderPageBitmap(bmp, pg, Int32((-num("x")).rounded()), Int32((-num("y")).rounded()),
                                     Int32(num("W").rounded()), Int32(num("H").rounded()), 0, ANNOT | REVERSE_BYTE_ORDER)
                let stride = Int(lib.bitmapStride(bmp)), rowBytes = Int(w) * 4
                var data = Data(count: rowBytes * Int(h))
                if let src = lib.bitmapBuffer(bmp) {
                    data.withUnsafeMutableBytes { dst in
                        for row in 0..<Int(h) { memcpy(dst.baseAddress! + row * rowBytes, src + row * stride, rowBytes) }
                    }
                }
                lib.bitmapDestroy(bmp)
                answer(["ok": true], data)
            default:
                answer(["ok": false])
            }
        }
        exit(0)
    }
}

// The helpers, in the app. Each has its own queue: one request at a time, written then answered.
final class PdfiumPool {
    static let shared: PdfiumPool? = PdfiumPool()

    final class Helper {
        let proc = Process()
        let input: FileHandle
        let output: FileHandle
        let queue: DispatchQueue
        let priority: Bool
        var pending = 0 // main thread only
        var dead = false // set on its queue

        init?(n: Int, priority: Bool) {
            guard let exe = Bundle.main.executableURL else { return nil }
            let inPipe = Pipe(), outPipe = Pipe()
            proc.executableURL = exe
            proc.arguments = ["--render-worker"]
            proc.standardInput = inPipe
            proc.standardOutput = outPipe
            proc.standardError = FileHandle.nullDevice
            do { try proc.run() } catch { return nil }
            input = inPipe.fileHandleForWriting
            output = outPipe.fileHandleForReading
            queue = DispatchQueue(label: "planmark.pdfium.\(n)", qos: priority ? .userInteractive : .userInitiated)
            self.priority = priority
        }

        // On its queue: one request, its answer (nil if the helper failed).
        func ask(_ req: [String: Any]) -> (head: [String: Any], body: Data)? {
            if dead { return nil }
            guard let line = try? JSONSerialization.data(withJSONObject: req) else { return nil }
            do { try input.write(contentsOf: line + Data([10])) } catch { dead = true; return nil }
            var head = Data()
            while true {
                guard let b = try? output.read(upToCount: 1), let c = b.first else { dead = true; return nil }
                if c == 10 { break }
                head.append(c)
            }
            guard let h = (try? JSONSerialization.jsonObject(with: head)) as? [String: Any] else { dead = true; return nil }
            let len = (h["len"] as? NSNumber)?.intValue ?? 0
            var body = Data(capacity: len)
            while body.count < len {
                guard let chunk = try? output.read(upToCount: len - body.count), !chunk.isEmpty else { dead = true; return nil }
                body.append(chunk)
            }
            return (h, body)
        }
    }

    private(set) var helpers: [Helper] = []
    private var files: [String: URL] = [:] // document id → its copy on disk, which the helpers open
    private let dir = FileManager.default.temporaryDirectory.appendingPathComponent("PlanMark-render", isDirectory: true)

    private init?() {
        // PLANMARK_PDFIUM=0 (testing): draw with macOS, to compare.
        if ProcessInfo.processInfo.environment["PLANMARK_PDFIUM"] == "0" { return nil }
        guard let path = PdfiumLib.path, FileManager.default.fileExists(atPath: path) else { return nil }
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let cores = ProcessInfo.processInfo.activeProcessorCount
        let k = max(2, min(8, cores / 2))
        let pri = max(1, k - max(1, k / 4)) // most for the part on screen, at least one for whole pages
        for i in 0..<k { if let h = Helper(n: i, priority: i < pri) { helpers.append(h) } }
        if helpers.isEmpty { return nil }
    }

    var lanes: Int { max(1, helpers.filter { $0.priority && !$0.dead }.count) }
    func has(_ id: String) -> Bool { files[id] != nil }

    // Main thread. Each helper opens its own copy of the document (from one file on disk).
    func open(_ id: String, data: Data) -> Bool {
        let url = dir.appendingPathComponent("\(id).pdf")
        do { try data.write(to: url) } catch { return false }
        files[id] = url
        for h in helpers {
            h.pending += 1
            h.queue.async {
                // A helper whose PDFium didn't load says so and quits: stop asking it. (One file it
                // can't open is just that file.)
                if let r = h.ask(["op": "open", "id": id, "path": url.path]), (r.head["ok"] as? Bool) == false, r.head["err"] != nil { h.dead = true }
                DispatchQueue.main.async { h.pending -= 1 }
            }
        }
        return true
    }

    func close(_ id: String) {
        guard let url = files.removeValue(forKey: id) else { return }
        let group = DispatchGroup()
        for h in helpers { group.enter(); h.queue.async { _ = h.ask(["op": "close", "id": id]); group.leave() } }
        group.notify(queue: .main) { try? FileManager.default.removeItem(at: url) }
    }

    // Main thread. Draws a part of a page; `done` on the main thread with the pixels (nil: draw another way).
    func page(_ id: String, req: [String: Any], priority: Bool, skip: @escaping () -> Bool, done: @escaping (Data?) -> Void) {
        let alive = helpers.filter { !$0.dead }
        guard let h = (alive.filter { $0.priority == priority }.isEmpty ? alive : alive.filter { $0.priority == priority })
            .min(by: { $0.pending < $1.pending }) else { return done(nil) }
        h.pending += 1
        var r = req
        r["op"] = "page"
        r["id"] = id
        h.queue.async {
            let res = skip() ? nil : h.ask(r)
            DispatchQueue.main.async {
                h.pending -= 1
                done(res.flatMap { ($0.head["ok"] as? Bool) == true ? $0.body : nil })
            }
        }
    }
}
