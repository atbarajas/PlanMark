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
    typealias Form = OpaquePointer
    typealias Annot = OpaquePointer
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
    // Form fields (signatures among them), which PDFium draws in a step of their own.
    let initForm: @convention(c) (Doc?, UnsafeMutableRawPointer?) -> Form?
    let exitForm: @convention(c) (Form?) -> Void
    let formPageLoaded: @convention(c) (Page?, Form?) -> Void
    let formPageClosing: @convention(c) (Page?, Form?) -> Void
    let drawForm: @convention(c) (Form?, Bitmap?, Page?, Int32, Int32, Int32, Int32, Int32, Int32) -> Void
    let annotCount: @convention(c) (Page?) -> Int32
    let getAnnot: @convention(c) (Page?, Int32) -> Annot?
    let closeAnnot: @convention(c) (Annot?) -> Void
    let removeAnnot: @convention(c) (Page?, Int32) -> Int32
    let annotSubtype: @convention(c) (Annot?) -> Int32
    let annotFlags: @convention(c) (Annot?) -> Int32
    let fieldType: @convention(c) (Form?, Annot?) -> Int32
    let fieldFlags: @convention(c) (Form?, Annot?) -> Int32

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
              let n: @convention(c) (Bitmap?, Page?, Int32, Int32, Int32, Int32, Int32, Int32) -> Void = f("FPDF_RenderPageBitmap"),
              let o: @convention(c) (Doc?, UnsafeMutableRawPointer?) -> Form? = f("FPDFDOC_InitFormFillEnvironment"),
              let q: @convention(c) (Form?) -> Void = f("FPDFDOC_ExitFormFillEnvironment"),
              let r: @convention(c) (Page?, Form?) -> Void = f("FORM_OnAfterLoadPage"),
              let s: @convention(c) (Page?, Form?) -> Void = f("FORM_OnBeforeClosePage"),
              let t: @convention(c) (Form?, Bitmap?, Page?, Int32, Int32, Int32, Int32, Int32, Int32) -> Void = f("FPDF_FFLDraw"),
              let u: @convention(c) (Page?) -> Int32 = f("FPDFPage_GetAnnotCount"),
              let v: @convention(c) (Page?, Int32) -> Annot? = f("FPDFPage_GetAnnot"),
              let w: @convention(c) (Annot?) -> Void = f("FPDFPage_CloseAnnot"),
              let x: @convention(c) (Page?, Int32) -> Int32 = f("FPDFPage_RemoveAnnot"),
              let y: @convention(c) (Annot?) -> Int32 = f("FPDFAnnot_GetSubtype"),
              let af: @convention(c) (Annot?) -> Int32 = f("FPDFAnnot_GetFlags"),
              let z: @convention(c) (Form?, Annot?) -> Int32 = f("FPDFAnnot_GetFormFieldType"),
              let ff: @convention(c) (Form?, Annot?) -> Int32 = f("FPDFAnnot_GetFormFieldFlags")
        else { return nil }
        initLibrary = a; loadDocument = b; closeDocument = c; pageCount = d; loadPage = e; closePage = g
        bitmapCreate = i; bitmapFill = j; bitmapBuffer = k; bitmapStride = l; bitmapDestroy = m; renderPageBitmap = n
        initForm = o; exitForm = q; formPageLoaded = r; formPageClosing = s; drawForm = t; annotCount = u; getAnnot = v
        closeAnnot = w; removeAnnot = x; annotSubtype = y; annotFlags = af; fieldType = z; fieldFlags = ff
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
        // A form environment per document, made when a page has form fields: tells which ones to keep, and draws them.
        var forms: [String: OpaquePointer] = [:]
        // FPDF_FORMFILLINFO version 1 with no callbacks: zeroed memory, version first.
        let formInfo = UnsafeMutableRawPointer.allocate(byteCount: 1024, alignment: 16)
        formInfo.initializeMemory(as: UInt8.self, repeating: 0, count: 1024)
        formInfo.storeBytes(of: 1, as: Int32.self)
        // A few pages kept open, newest last. `form`: set when the page has form fields to draw.
        var pages: [(key: String, page: OpaquePointer, form: OpaquePointer?)] = []
        // PDFium's form part is told first: it keeps its own record of a page, by where the page is in
        // memory, and the next page may land in the same spot.
        func close(_ p: (key: String, page: OpaquePointer, form: OpaquePointer?)) {
            if let form = p.form { lib.formPageClosing(p.page, form) }
            lib.closePage(p.page)
        }
        // As the web engine shows them, and PlanMark for Windows: no form fields (PlanMark lays its own over
        // the page) except signatures, push buttons and read-only ones. Returns the form if any are left.
        // (Fields that have to do with layers come drawn into the page: see fieldsIntoPages in src/pdfio.js.)
        func prepare(_ id: String, _ doc: OpaquePointer, _ page: OpaquePointer) -> OpaquePointer? {
            let WIDGET: Int32 = 20, PUSHBUTTON: Int32 = 1, SIGNATURE: Int32 = 7
            let HIDDEN: Int32 = 2, NOVIEW: Int32 = 32
            var form: OpaquePointer?
            var keep = false
            var i = lib.annotCount(page) - 1
            while i >= 0 {
                if let a = lib.getAnnot(page, i) {
                    var remove = false
                    if lib.annotSubtype(a) == WIDGET {
                        if form == nil { form = forms[id] ?? lib.initForm(doc, formInfo); forms[id] = form }
                        if let form {
                            let type = lib.fieldType(form, a)
                            // (hidden, or for paper only: PDFium's form step draws a No View field all the same;
                            // "Invisible" is only about kinds of annotation a reader doesn't know, so not about these)
                            let unseen = lib.annotFlags(a) & (HIDDEN | NOVIEW) != 0
                            remove = unseen || !(type == SIGNATURE || type == PUSHBUTTON || (lib.fieldFlags(form, a) & 1) != 0)
                            if !remove { keep = true }
                        }
                    }
                    lib.closeAnnot(a)
                    if remove { _ = lib.removeAnnot(page, i) }
                }
                i -= 1
            }
            guard keep, let form else { return nil }
            lib.formPageLoaded(page, form) // (once the others are off the page)
            return form
        }
        func page(_ id: String, _ index: Int32) -> (page: OpaquePointer, form: OpaquePointer?)? {
            let key = "\(id)#\(index)"
            if let i = pages.firstIndex(where: { $0.key == key }) { let p = pages.remove(at: i); pages.append(p); return (p.page, p.form) }
            guard let doc = docs[id], let p = lib.loadPage(doc, index) else { return nil }
            let form = prepare(id, doc, p)
            pages.append((key, p, form))
            if pages.count > 6 { close(pages.removeFirst()) }
            return (p, form)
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
                for p in pages where p.key.hasPrefix("\(id)#") { close(p) }
                pages.removeAll { $0.key.hasPrefix("\(id)#") }
                if let form = forms.removeValue(forKey: id) { lib.exitForm(form) }
                if let doc = docs.removeValue(forKey: id) { lib.closeDocument(doc) }
                answer(["ok": true])
            case "page":
                let w = Int32(num("w")), h = Int32(num("h"))
                guard w > 0, h > 0, Int(w) * Int(h) <= 80_000_000, let pg = page(id, Int32(num("p"))),
                      let bmp = lib.bitmapCreate(w, h, 1) else { answer(["ok": false]); continue }
                lib.bitmapFill(bmp, 0, 0, w, h, 0xFFFFFFFF)
                // As PlanMark for Windows: annotations' own looks drawn (ANNOT), bytes in RGBA order.
                let ANNOT: Int32 = 0x01, REVERSE_BYTE_ORDER: Int32 = 0x10
                let left = Int32((-num("x")).rounded()), top = Int32((-num("y")).rounded())
                let W = Int32(num("W").rounded()), H = Int32(num("H").rounded())
                lib.renderPageBitmap(bmp, pg.page, left, top, W, H, 0, ANNOT | REVERSE_BYTE_ORDER)
                // Form fields aren't in that picture, whatever the flags: PDFium draws them in a step of their own.
                // Without it a signature doesn't show on the page. (No ANNOT here: it would add pop-up notes.)
                if let form = pg.form { lib.drawForm(form, bmp, pg.page, left, top, W, H, 0, REVERSE_BYTE_ORDER) }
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
// A helper that quits, answers nonsense or doesn't answer in time is ended and isn't asked again. Whatever
// still waits for it then goes on without it, so a frozen helper can't hold up its queue for good.
final class PdfiumPool {
    private static var started: PdfiumPool? // `shared` once it's in use (main thread only)
    static let shared: PdfiumPool? = { started = PdfiumPool(); return started }()

    final class Helper {
        // For one request, from the first byte sent to the last one answered. Generous: a busy sheet takes
        // seconds, and more on a slow Mac. (As long as in PlanMark for Windows.)
        static let limit: TimeInterval = 120
        // The biggest picture a helper draws (see "page" above).
        private static let mostBytes = 80_000_000 * 4

        let proc = Process()
        let queue: DispatchQueue
        let priority: Bool
        var pending = 0 // main thread only
        private let input: FileHandle
        private let output: FileHandle
        private let limit: TimeInterval
        private let lock = NSLock()
        private var stopped = false // under `lock`: read on the main thread, set on the queue too

        init?(n: Int, priority: Bool, exe: URL, limit: TimeInterval) {
            let inPipe = Pipe(), outPipe = Pipe()
            proc.executableURL = exe
            proc.arguments = ["--render-worker"]
            proc.standardInput = inPipe
            proc.standardOutput = outPipe
            proc.standardError = FileHandle.nullDevice
            do { try proc.run() } catch { return nil }
            input = inPipe.fileHandleForWriting
            output = outPipe.fileHandleForReading
            // Writing never waits by itself: a helper that stopped reading would hold it for good (see `ready`).
            let fd = input.fileDescriptor
            _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
            queue = DispatchQueue(label: "planmark.pdfium.\(n)", qos: priority ? .userInteractive : .userInitiated)
            self.priority = priority
            self.limit = limit
        }

        var alive: Bool { lock.lock(); defer { lock.unlock() }; return !stopped }

        // Any thread: ends the helper, and it isn't asked again. SIGKILL, as a frozen one doesn't act on a
        // polite request to quit. (A helper only reads copies of documents, so there's nothing to lose.)
        func end() {
            lock.lock()
            defer { lock.unlock() }
            stopped = true
            if proc.isRunning { kill(proc.processIdentifier, SIGKILL) }
        }

        // On its queue: one request, its answer (nil if the helper failed, and then it's ended).
        func ask(_ req: [String: Any]) -> (head: [String: Any], body: Data)? {
            guard alive, let line = try? JSONSerialization.data(withJSONObject: req) else { return nil }
            // (this clock stands still while the Mac sleeps, as the helper does)
            let deadline = DispatchTime.now().uptimeNanoseconds + UInt64(limit * 1e9)
            if send(line + Data([10]), by: deadline), let answer = receive(by: deadline) { return answer }
            // What comes next on these pipes can't be trusted.
            end()
            try? input.close()
            try? output.close()
            return nil
        }

        private func send(_ data: Data, by deadline: UInt64) -> Bool {
            data.withUnsafeBytes { bytes in
                var sent = 0
                while sent < bytes.count {
                    guard ready(input, POLLOUT, by: deadline) else { return false }
                    let n = write(input.fileDescriptor, bytes.baseAddress! + sent, bytes.count - sent)
                    if n > 0 { sent += n } else if n < 0, errno != EAGAIN, errno != EINTR { return false }
                }
                return true
            }
        }

        private func receive(by deadline: UInt64) -> (head: [String: Any], body: Data)? {
            var head = Data()
            while true {
                var c: UInt8 = 0
                guard head.count < 65_536, fill(&c, 1, by: deadline) else { return nil }
                if c == 10 { break }
                head.append(c)
            }
            guard let h = (try? JSONSerialization.jsonObject(with: head)) as? [String: Any],
                  let len = (h["len"] as? NSNumber)?.intValue, len >= 0, len <= Self.mostBytes else { return nil }
            var body = Data(count: len)
            guard len == 0 || body.withUnsafeMutableBytes({ fill($0.baseAddress!, len, by: deadline) }) else { return nil }
            return (h, body)
        }

        // Reads exactly `count` bytes (false: it quit, or ran out of time).
        private func fill(_ to: UnsafeMutableRawPointer, _ count: Int, by deadline: UInt64) -> Bool {
            var got = 0
            while got < count {
                guard ready(output, POLLIN, by: deadline) else { return false }
                let n = read(output.fileDescriptor, to + got, count - got)
                if n > 0 { got += n } else if n == 0 || errno != EINTR { return false }
            }
            return true
        }

        // Waits until the pipe can be read or written, or has closed. False once the time is up.
        private func ready(_ pipe: FileHandle, _ what: Int32, by deadline: UInt64) -> Bool {
            while true {
                let now = DispatchTime.now().uptimeNanoseconds
                guard now < deadline else { return false }
                var p = pollfd(fd: pipe.fileDescriptor, events: Int16(what), revents: 0)
                let n = poll(&p, 1, Int32(clamping: (deadline - now) / 1_000_000 + 1))
                if n > 0 { return true }
                if n < 0, errno != EINTR { return false }
            }
        }
    }

    private(set) var helpers: [Helper] = []
    private var files: [String: URL] = [:] // document id → its copy on disk, which the helpers open
    private let dir: URL

    private convenience init?() {
        // PLANMARK_PDFIUM=0 (testing): draw with macOS, to compare.
        if ProcessInfo.processInfo.environment["PLANMARK_PDFIUM"] == "0" { return nil }
        guard let path = PdfiumLib.path, FileManager.default.fileExists(atPath: path), let exe = Bundle.main.executableURL else { return nil }
        let cores = ProcessInfo.processInfo.activeProcessorCount
        self.init(exe: exe, count: max(2, min(8, cores / 2)),
                  dir: FileManager.default.temporaryDirectory.appendingPathComponent("PlanMark-render", isDirectory: true))
    }

    // (On its own for mac/tests/render-helpers.swift, which brings helpers that freeze and a shorter limit.)
    init?(exe: URL, count k: Int, dir: URL, limit: TimeInterval = Helper.limit) {
        self.dir = dir
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let pri = max(1, k - max(1, k / 4)) // most for the part on screen, at least one for whole pages
        for i in 0..<k { if let h = Helper(n: i, priority: i < pri, exe: exe, limit: limit) { helpers.append(h) } }
        if helpers.isEmpty { return nil }
    }

    // Main thread, as PlanMark quits. A helper notices by itself that PlanMark is gone, but not while it's frozen.
    static func quit() { started?.end() }
    func end() { helpers.forEach { $0.end() } }

    var lanes: Int { max(1, helpers.filter { $0.priority && $0.alive }.count) }
    func has(_ id: String) -> Bool { files[id] != nil }

    // Main thread. Each helper opens its own copy of the document (from one file on disk). False if there's no
    // helper left: macOS then gets as many copies of the document as it needs to draw on its own.
    func open(_ id: String, data: Data) -> Bool {
        guard helpers.contains(where: \.alive) else { return false }
        let url = dir.appendingPathComponent("\(id).pdf")
        do { try data.write(to: url) } catch { return false }
        files[id] = url
        for h in helpers {
            h.pending += 1
            h.queue.async {
                // A helper whose PDFium didn't load says so and quits: stop asking it. (One file it
                // can't open is just that file.)
                if let r = h.ask(["op": "open", "id": id, "path": url.path]), (r.head["ok"] as? Bool) == false, r.head["err"] != nil { h.end() }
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
    // A drawing whose helper stopped before its turn came goes to another one. The drawing a helper stopped on
    // doesn't: it could stop them all.
    func page(_ id: String, req: [String: Any], priority: Bool, skip: @escaping () -> Bool, done: @escaping (Data?) -> Void) {
        let alive = helpers.filter(\.alive)
        guard let h = (alive.filter { $0.priority == priority }.isEmpty ? alive : alive.filter { $0.priority == priority })
            .min(by: { $0.pending < $1.pending }) else { return done(nil) }
        h.pending += 1
        var r = req
        r["op"] = "page"
        r["id"] = id
        h.queue.async {
            let unwanted = skip(), ask = !unwanted && h.alive
            let res = ask ? h.ask(r) : nil
            DispatchQueue.main.async {
                h.pending -= 1
                if !unwanted, !ask { return self.page(id, req: req, priority: priority, skip: skip, done: done) }
                done(res.flatMap { ($0.head["ok"] as? Bool) == true ? $0.body : nil })
            }
        }
    }
}
