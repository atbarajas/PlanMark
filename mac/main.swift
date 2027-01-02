// PlanMark for Mac: a native window hosting the PlanMark web app (WKWebView), with real
// file dialogs, save-in-place, a standard menu bar, Finder "Open With", and unsaved-change prompts.
//
// Build with mac/build.sh (needs only the Xcode Command Line Tools).

import Cocoa
import CryptoKit
import PDFKit
import UniformTypeIdentifiers
import Vision
import WebKit


// Recent files. macOS's own list (File › Open Recent, the Dock menu) belongs to the app's signature, and
// each new version is signed afresh, so macOS forgets it after an update. PlanMark keeps its own copy
// of the paths in its settings, which stay, and lists both.
let recentsKey = "recentFiles"
func noteRecent(_ url: URL) {
    FileAccess.pick(url)
    NSDocumentController.shared.noteNewRecentDocumentURL(url)
    let path = url.standardizedFileURL.path
    var list = UserDefaults.standard.stringArray(forKey: recentsKey) ?? []
    list.removeAll { $0 == path }
    list.insert(path, at: 0)
    UserDefaults.standard.set(Array(list.prefix(20)), forKey: recentsKey)
}
// What the page may name by path. The page (PlanMark's own web app) asks the app to read and write
// files by path: a sheet of a drawing set, a batch job's files, a save over the open file. Script that
// isn't PlanMark's (text from a hostile file that got into the page) must not reach anything else, so:
//  • only document types are read (PDFs, pictures, drawing sets, markup files, spreadsheets, PlanMark's
//    own files), and only PDFs and drawing sets are written by path (anything else is saved where the
//    user picks in a Save panel);
//  • never in a hidden folder (~/.ssh…), the Library's settings (cloud folders, which live there, are
//    fine) or the system's folders, and never by a path with "..": the path's real place (symlinks
//    followed) is what's checked;
//  • a file or folder the user picked (Open and Save panels, Finder, Open Recent, folder pickers) is
//    always fine, and so is anything in a folder they picked.
enum FileAccess {
    private static var picked = Set<String>()
    // Folders picked with a folder picker are remembered (a batch job's or the Search panel's folder
    // is used again next time); the files picked, for this run.
    private static let foldersKey = "pickedFolders"
    private static var recentFolders = UserDefaults.standard.stringArray(forKey: foldersKey) ?? [] // newest first, as saved
    private static var pickedFolders = Set(recentFolders)
    /// The real place of a path: symlinks followed in every folder on the way (the deepest one that
    /// exists is resolved, then the rest added back), so a link anywhere can't lead somewhere else.
    static func canon(_ u: URL) -> URL {
        var head = u.standardizedFileURL
        var tail: [String] = []
        let fm = FileManager.default
        while !fm.fileExists(atPath: head.path) && head.path != "/" {
            tail.insert(head.lastPathComponent, at: 0)
            head = head.deletingLastPathComponent()
        }
        var r = head.resolvingSymlinksInPath()
        for t in tail { r.appendPathComponent(t) }
        return r
    }
    static func pick(_ u: URL, folder: Bool = false) {
        // Both the path as picked (what the page is given, e.g. ~/OneDrive/…, /var/folders/…) and its
        // real place (~/Library/CloudStorage/…, /private/var/…): either one passes as the user's choice.
        let forms = Array(Set([canon(u).path.lowercased(), u.standardizedFileURL.path.lowercased()]))
        forms.forEach { picked.insert($0) }
        if folder {
            for l in forms {
                pickedFolders.insert(l)
                recentFolders.removeAll { $0 == l }
                recentFolders.insert(l, at: 0)
            }
            UserDefaults.standard.set(Array(recentFolders.prefix(50)), forKey: foldersKey) // the 50 most recent
        }
    }
    // Workbooks the user linked to a PDF (Excel link): saved where they picked in a Save dialog, then
    // written again by path as the markups change. Remembered between launches; no other workbook is
    // written by path.
    private static let linkedKey = "linkedWorkbooks"
    private static var linked = UserDefaults.standard.stringArray(forKey: linkedKey) ?? [] // newest first
    static func link(_ u: URL) {
        guard u.pathExtension.lowercased() == "xlsx" else { return }
        for l in Set([canon(u).path.lowercased(), u.standardizedFileURL.path.lowercased()]) {
            linked.removeAll { $0 == l }
            linked.insert(l, at: 0)
        }
        UserDefaults.standard.set(Array(linked.prefix(500)), forKey: linkedKey)
    }
    /// Excel has the workbook open: its lock file ("~$Takeoff.xlsx", or with the name's first one or
    /// two letters left out, as Office does for some names) is beside it.
    static func excelHasOpen(_ u: URL) -> Bool {
        let n = u.lastPathComponent
        let dir = u.deletingLastPathComponent()
        return Set(["~$" + n, "~$" + String(n.dropFirst(1)), "~$" + String(n.dropFirst(2))]).contains { FileManager.default.fileExists(atPath: dir.appendingPathComponent($0).path) }
    }
    static let readable: Set<String> = ["pdf", "png", "jpg", "jpeg", "tif", "tiff", "planmarkset", "bex", "bax", "fdf", "xml", "xlsx", "csv", "json",
                                        "planmarkassemblies", "planmarktools", "planmarksetup", "txt"]
    static let writable: Set<String> = ["pdf", "planmarkset", "bex"]
    // (paths compared without regard to case: the Mac's disks ignore it)
    private static func under(_ p: String, _ dir: String) -> Bool { p == dir || p.hasPrefix(dir.hasSuffix("/") ? dir : dir + "/") }
    /// The file (or folder) a page-supplied path names, if PlanMark may read (or write) it. A folder
    /// to list must be one the user picked (or inside one).
    static func allowed(_ path: String, write: Bool = false, folder: Bool = false) -> URL? {
        guard path.hasPrefix("/"), !path.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }) else { return nil }
        // Judged by its real place (links followed) and by the path as asked, which is what's handed
        // back (so lists and recents keep the folder the user knows): a link in a blocked folder, or
        // with another kind of name, can't be used to reach an allowed file (or to be written over).
        let asked = URL(fileURLWithPath: path).standardizedFileURL
        let u = canon(asked)
        if folder { return [u, asked].allSatisfy { p in pickedFolders.contains(where: { under(p.path.lowercased(), $0) }) } ? asked : nil }
        return judge(u, write: write) && judge(asked, write: write) ? asked : nil
    }
    private static func judge(_ u: URL, write: Bool) -> Bool {
        let l = u.path.lowercased()
        // (a workbook is written by path only where it was linked)
        if write && u.pathExtension.lowercased() == "xlsx" { return linked.contains(l) }
        if !(write ? writable : readable).contains(u.pathExtension.lowercased()) { return false }
        if picked.contains(l) || pickedFolders.contains(where: { under(l, $0) }) { return true }
        let home = canon(FileManager.default.homeDirectoryForCurrentUser).path.lowercased()
        let homeAsIs = FileManager.default.homeDirectoryForCurrentUser.standardizedFileURL.path.lowercased()
        let temp = canon(FileManager.default.temporaryDirectory).path.lowercased()
        if under(l, temp + "/planmark moved") || under(l, FileManager.default.temporaryDirectory.standardizedFileURL.path.lowercased() + "/planmark moved") { return true } // a tab moved between windows
        if u.pathComponents.contains(where: { $0.hasPrefix(".") }) { return false }
        for h in Set([home, homeAsIs]) where under(l, h + "/library") && !["/library/cloudstorage", "/library/mobile documents"].contains(where: { under(l, h + $0) }) { return false }
        if ["/system", "/library", "/usr", "/bin", "/sbin", "/private/etc", "/private/var", "/etc", "/var"].contains(where: { under(l, $0) }) { return false }
        return true
    }
    static let refused = "PlanMark doesn't open or save that kind of file, or in that folder, by itself. Choose it with File › Open (or Save As)."

    // Web pages opened from PlanMark (a link in a markup, a word looked up): a site not opened before
    // is asked about first, by the app, so a script in the page can't send things out in an address.
    private static let sitesKey = "openedSites"
    static func mayOpen(_ url: URL, in window: NSWindow?) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "dict" { return true } // the Mac's own dictionary
        guard ["http", "https", "mailto"].contains(scheme) else { return false }
        let site = scheme == "mailto" ? "mail" : (url.host ?? "").lowercased()
        guard !site.isEmpty else { return false } // a web address with no site in it
        var known = Set(UserDefaults.standard.stringArray(forKey: sitesKey) ?? [])
        if known.contains(site) { return true }
        let a = NSAlert()
        a.messageText = scheme == "mailto" ? "Write an email to \(url.absoluteString.dropFirst(7).prefix(80))?" : "Open \(site) in your browser?"
        a.informativeText = scheme == "mailto" ? "PlanMark will open your mail app." : "\(url.absoluteString.prefix(200))"
        a.addButton(withTitle: "Open")
        a.addButton(withTitle: "Cancel")
        a.showsSuppressionButton = true
        a.suppressionButton?.title = scheme == "mailto" ? "Don't ask again for email" : "Don't ask again for \(site)"
        guard a.runModal() == .alertFirstButtonReturn else { return false }
        if a.suppressionButton?.state == .on { known.insert(site); UserDefaults.standard.set(Array(known), forKey: sitesKey) }
        return true
    }
}

func savedRecents() -> [URL] {
    (UserDefaults.standard.stringArray(forKey: recentsKey) ?? []).map { URL(fileURLWithPath: $0) }
}

// Serves the bundled web app at planmark://app/… and user-chosen files at planmark://app/__file/<token>.
final class SchemeHandler: NSObject, WKURLSchemeHandler {
    let root: URL
    private var files: [String: URL] = [:]

    init(root: URL) { self.root = root.standardizedFileURL }

    func register(_ url: URL) -> String {
        let token = UUID().uuidString
        files[token] = url
        return token
    }

    private static let mimeTypes = [
        "html": "text/html", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css",
        "json": "application/json", "pdf": "application/pdf", "png": "image/png", "svg": "image/svg+xml",
    ]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        if url.path.hasPrefix("/__render/") { return NativeRenderer.shared.handle(task) }
        var path = url.path
        if path.isEmpty || path == "/" { path = "/index.html" }
        let fileURL: URL
        if path.hasPrefix("/__file/") {
            guard let f = files[String(path.dropFirst("/__file/".count))] else { return notFound(task, url) }
            fileURL = f
        } else {
            fileURL = root.appendingPathComponent(String(path.dropFirst())).standardizedFileURL
            guard fileURL.path.hasPrefix(root.path + "/") else { return notFound(task, url) }
        }
        guard let data = try? Data(contentsOf: fileURL) else { return notFound(task, url) }
        let type = Self.mimeTypes[fileURL.pathExtension.lowercased()] ?? "application/octet-stream"
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store",
        ])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        NativeRenderer.shared.stopped(task)
    }

    private func notFound(_ task: WKURLSchemeTask, _ url: URL) {
        task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: nil)!)
        task.didFinish()
    }
}

// Draws PDF pages with macOS's own PDF engine (PDFKit), which is much faster than drawing them in
// the web view, especially busy CAD sheets. The web app sends the PDF it has open
// (POST /__render/open?id=…), then asks for pixels:
//   /__render/page?id=…&p=<page index>&W=&H=<whole page in pixels>&x=&y=&w=&h=<the part wanted>
// and gets back raw RGBA pixels (w × h × 4 bytes) to put straight onto its canvas.
// Several copies of each document draw different pages at the same time (PDFKit isn't
// thread-safe within one document). Markups and form fields are drawn by PlanMark itself, so
// form fields, links and pop-ups are left out here, as in the web engine.
final class NativeRenderer {
    static let shared = NativeRenderer()
    private final class Worker {
        let doc: PDFDocument
        let queue: DispatchQueue
        var pending = 0
        var priority = false
        init(doc: PDFDocument, n: Int) { self.doc = doc; queue = DispatchQueue(label: "planmark.render.\(n)", qos: .userInitiated) }
    }
    private var docs: [String: [Worker]] = [:]   // main thread only
    private var spares: [String: Data] = [:]      // PDFs the helpers draw, with one Worker as a spare (main thread only)
    private var live = Set<ObjectIdentifier>()    // tasks not stopped by WebKit (main thread only)
    // Set when the page gives up on a drawing (zoomed again, scrolled away): a drawing still waiting
    // its turn is then skipped, so a quick run of zooms doesn't leave a queue of whole-sheet drawings
    // that keeps the sharp one waiting for minutes.
    final class Cancel {
        private let lock = NSLock()
        private var on = false
        func set() { lock.lock(); on = true; lock.unlock() }
        var isSet: Bool { lock.lock(); defer { lock.unlock() }; return on }
    }
    private var cancels: [ObjectIdentifier: Cancel] = [:] // main thread only

    func stopped(_ task: WKURLSchemeTask) {
        live.remove(ObjectIdentifier(task))
        cancels.removeValue(forKey: ObjectIdentifier(task))?.set()
    }

    func handle(_ task: WKURLSchemeTask) {
        let url = task.request.url!
        let q = Dictionary(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.map { ($0.name, $0.value ?? "") } ?? [], uniquingKeysWith: { a, _ in a })
        let id = q["id"] ?? ""
        live.insert(ObjectIdentifier(task))
        switch url.path {
        case "/__render/open":
            guard let data = task.request.httpBody, let first = PDFDocument(data: data) else { return fail(task, "Couldn't open") }
            if first.isLocked { return fail(task, "Locked") }
            // PDFium helpers draw when they're there (pdfium.swift); macOS's engine is then only a spare,
            // so one copy of the document is enough for it.
            let worker = Worker(doc: first, n: 0)
            worker.queue.async { Self.prepare(first) }
            docs[id] = [worker]
            if let pool = PdfiumPool.shared, pool.open(id, data: data) {
                spares[id] = data
                reply(task, Data("{\"pages\":\(first.pageCount),\"lanes\":\(pool.lanes)}".utf8), type: "application/json")
                return
            }
            addWorkers(id, data)
            reply(task, Data("{\"pages\":\(first.pageCount),\"lanes\":\(max(1, docs[id]!.filter { $0.priority }.count))}".utf8), type: "application/json")
        case "/__render/close":
            docs[id] = nil
            spares[id] = nil
            PdfiumPool.shared?.close(id)
            reply(task, Data("{}".utf8), type: "application/json")
        case "/__render/page":
            let pri = q["pri"] == "1"
            guard docs[id] != nil else { return fail(task, "Not open") }
            // (numbers checked before they become whole numbers: NaN or a huge one would stop the app)
            let num = { (k: String) -> Double in let v = Double(q[k] ?? "") ?? 0; return v.isFinite ? v : 0 }
            let whole = { (v: Double) -> Int in v >= 0 && v <= 100_000 ? Int(v) : -1 }
            let p = whole(num("p")), W = num("W"), H = num("H"), x = num("x"), y = num("y")
            let pw = whole(num("w")), ph = whole(num("h"))
            guard p >= 0, pw > 0, ph > 0, pw * ph <= 80_000_000 else { return fail(task, "Bad size") }
            let cancel = Cancel()
            let key = ObjectIdentifier(task)
            cancels[key] = cancel
            // PDFium first (much faster on busy sheets); macOS if it couldn't, or as well if it's taking very
            // long: the first picture is shown.
            let engines = TwoEngines(cancelled: { cancel.isSet }, mac: { done in
                // No helper left to draw, or its one copy is drawing already (say a whole page, and now the part on
                // screen is wanted): macOS gets its full set of copies for this document too.
                if PdfiumPool.shared?.available == false || self.docs[id]?.contains(where: { $0.pending == 0 }) == false, let data = self.spares.removeValue(forKey: id) { self.addWorkers(id, data) }
                // The part on screen goes to its own copy; whole pages share the others.
                guard let workers = self.docs[id], let w = workers.filter({ $0.priority == pri }).min(by: { $0.pending < $1.pending }) ?? workers.first else { return done(nil) }
                w.pending += 1
                w.queue.async {
                    let pixels = cancel.isSet ? nil : Self.draw(w.doc, page: p, W: W, H: H, x: x, y: y, w: pw, h: ph)
                    DispatchQueue.main.async { w.pending -= 1; done(pixels) }
                }
            }) { pixels in
                self.cancels[key] = nil
                cancel.set() // (the other one needn't start on it any more)
                if let pixels { self.reply(task, pixels, type: "application/octet-stream") } else { self.fail(task, "Couldn't draw") }
            }
            if let pool = PdfiumPool.shared, pool.has(id) {
                let req: [String: Any] = ["p": p, "W": W, "H": H, "x": x, "y": y, "w": pw, "h": ph]
                pool.page(id, req: req, priority: pri, skip: { cancel.isSet }, late: engines.late, done: engines.helper)
            } else {
                engines.helper(nil)
            }
        default:
            fail(task, "Unknown")
        }
    }

    // The rest of the copies for macOS's engine, when it does the drawing. (Main thread.)
    private func addWorkers(_ id: String, _ data: Data) {
        guard docs[id] != nil else { return }
        // PLANMARK_RENDER_WORKERS (testing): pretend to be a Mac with fewer cores.
        let n = Int(ProcessInfo.processInfo.environment["PLANMARK_RENDER_WORKERS"] ?? "") ?? max(1, min(4, ProcessInfo.processInfo.activeProcessorCount / 2))
        var more: [Worker] = []
        for k in 1..<max(1, n) { if let d = PDFDocument(data: data) { more.append(Worker(doc: d, n: k)) } }
        // More copies only for the part on screen (pri=1), so it never waits behind a whole-page
        // drawing. The page cuts it into strips ("lanes") that these draw side by side: dense hatching
        // and dot patterns take the Mac seconds per screenful, much less in pieces at once.
        let p = max(2, min(8, ProcessInfo.processInfo.activeProcessorCount / 2))
        for k in 0..<p { if let d = PDFDocument(data: data) { let w = Worker(doc: d, n: n + k); w.priority = true; more.append(w) } }
        for w in more { w.queue.async { Self.prepare(w.doc) } }
        docs[id]! += more
    }

    // As the web engine shows them: no form fields (PlanMark lays its own over the page) except
    // signatures, push buttons and read-only ones; no links or pop-up notes.
    private static func prepare(_ doc: PDFDocument) {
        for i in 0..<doc.pageCount {
            guard let page = doc.page(at: i) else { continue }
            for a in page.annotations {
                let t = a.type ?? ""
                if t == "Link" || t == "Popup" { page.removeAnnotation(a); continue }
                if t == "Widget" {
                    let keep = a.widgetFieldType == .signature || (a.widgetFieldType == .button && a.widgetControlType == .pushButtonControl) || a.isReadOnly
                    if !keep { page.removeAnnotation(a) }
                }
            }
        }
    }

    private static func draw(_ doc: PDFDocument, page index: Int, W: Double, H: Double, x: Double, y: Double, w: Int, h: Int) -> Data? {
        guard let page = doc.page(at: index), W > 0, H > 0 else { return nil }
        let box = page.bounds(for: .cropBox)
        let turned = (page.rotation / 90) % 2 != 0
        let pw = turned ? box.height : box.width, ph = turned ? box.width : box.height
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        // (x, y) is the top-left of the wanted part, from the page's top-left; CG counts from the bottom.
        ctx.translateBy(x: -x, y: -(H - y - Double(h)))
        ctx.scaleBy(x: W / pw, y: H / ph)
        ctx.interpolationQuality = .high
        page.draw(with: .cropBox, to: ctx)
        guard let raw = ctx.data else { return nil }
        return Data(bytes: raw, count: w * h * 4)
    }

    private func reply(_ task: WKURLSchemeTask, _ data: Data, type: String) {
        guard live.remove(ObjectIdentifier(task)) != nil else { return } // WebKit gave up on it
        task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                        headerFields: ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store"])!)
        task.didReceive(data)
        task.didFinish()
    }

    private func fail(_ task: WKURLSchemeTask, _ why: String) {
        guard live.remove(ObjectIdentifier(task)) != nil else { return }
        task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: 500, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!)
        task.didReceive(Data(why.utf8))
        task.didFinish()
    }
}

// One PlanMark window: its own web page with its own document tabs.
final class DocWindow {
    private static var count = 0
    let id: Int
    let window: NSWindow
    let web: WKWebView
    var ready = false
    var dirty = false
    var opens: [[String: Any]] = [] // documents to open once the page is ready (a tab dragged out)
    var moves: [String: (Bool) -> Void] = [:] // tabs on their way here: told whether this window opened them
    var checks: [String: Bool] = [:] // menu commands shown with a check mark (Sync Split View, …)
    var wheelPad: Bool? // what this page was last told about the scrolling device (nil: not told yet)
    init(window: NSWindow, web: WKWebView) {
        Self.count += 1
        id = Self.count
        self.window = window
        self.web = web
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply, NSMenuDelegate, NSMenuItemValidation {
    var docs: [DocWindow] = []
    private var handlerDoc: DocWindow? // the window whose page sent the message being handled
    private var lastKey: DocWindow?    // the window most recently in front
    var front: DocWindow { handlerDoc ?? lastKey ?? docs[0] }
    // Dialogs and sheets go on the window that asked; menu commands go to the window in front.
    var window: NSWindow! { front.window }
    var web: WKWebView! { front.web }
    var scheme: SchemeHandler!
    var ready = false
    var pendingOpens: [URL] = []
    let files = FileSafety()
    let mcp = McpBridge() // the link for AI apps (mac/mcp.swift)
    let updater = Updater() // newer versions from the shared folder (mac/update.swift)

    // MARK: Launch

    // Tells the pages whether scrolling comes from a trackpad (or Magic Mouse: gestures with phases)
    // or a mouse wheel, smooth-scrolling Logitech wheels included, which the page can't tell apart
    // from a trackpad by itself. Single page view: a trackpad moves the page, a wheel zooms.
    // Each window's page is told on its own: a window opened later (a tab dragged out) or a page that
    // loaded again hasn't heard yet, and without it a smooth-scrolling wheel looks like a trackpad there
    // (it scrolled instead of zooming in a dragged-out window).
    // (A page that has just loaded is told the device seen last, so its very first scroll is right too.)
    private var lastWheelPad: Bool?
    private func watchScrollDevice() {
        NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] e in
            let pad = !e.phase.isEmpty || !e.momentumPhase.isEmpty
            self?.lastWheelPad = pad
            for d in self?.docs ?? [] where d.wheelPad != pad {
                d.wheelPad = pad
                d.web.evaluateJavaScript("window.__wheelPad = \(pad)", completionHandler: nil)
            }
            return e
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false // PlanMark has its own document tabs
        // Typing in comment and reply boxes: the Mac's red underlines on, but no automatic corrections
        // (they turn plan abbreviations like TYP into TYPE). Text boxes and callouts use PlanMark's own
        // spell check (src/spell.js). Only defaults: a choice made in a text box's Spelling menu wins.
        UserDefaults.standard.register(defaults: ["WebContinuousSpellCheckingEnabled": true, "WebAutomaticSpellingCorrectionEnabled": false])
        // The Dock icon in the accent color picked last time, from the start (the page sends it again).
        if let h = UserDefaults.standard.string(forKey: "AppIconColor"), let img = AppIcon.image(hex: h) { NSApp.applicationIconImage = img }
        // The theme picked last time, from the start (the page sends it again once it has loaded).
        applyAppearance(UserDefaults.standard.string(forKey: "Theme"))
        scheme = SchemeHandler(root: Bundle.main.resourceURL!.appendingPathComponent("web"))
        buildMenu()
        _ = makeDoc()
        files.pruneAllBackups()
        mcp.version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        mcp.target = { [weak self] in self?.lastKey ?? self?.docs.first }
        mcp.start()
        warmUpTextRecognition()
        watchScrollDevice()
        updater.checkSoon()
        NSApp.activate(ignoringOtherApps: true)
    }

    // A new window. The first one keeps its size and place between launches; one made from a tab
    // dragged out of another window opens where the tab was let go (`at`: screen point, top-left origin).
    @discardableResult
    func makeDoc(at point: NSPoint? = nil) -> DocWindow {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(scheme, forURLScheme: "planmark")
        if #available(macOS 12.3, *) { config.preferences.isElementFullscreenEnabled = true } // Present
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "host")
        let web = WKWebView(frame: .zero, configuration: config)
        // No white page while it loads: the window's own background (the theme's, below) shows through
        // until the page draws.
        web.setValue(false, forKey: "drawsBackground")
        web.uiDelegate = self
        web.navigationDelegate = self
        // The Web Inspector only for PlanMark's own testing (a debug build, or PLANMARK_DEVTOOLS=1).
        #if DEBUG
        if #available(macOS 13.3, *) { web.isInspectable = true }
        #else
        if #available(macOS 13.3, *) { web.isInspectable = ProcessInfo.processInfo.environment["PLANMARK_DEVTOOLS"] == "1" }
        #endif

        // The page runs to the top of the window (PlanMark's own bar is the title bar), with the window
        // buttons set in it; see placeWindowButtons.
        let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                           styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                           backing: .buffered, defer: false)
        win.title = "PlanMark"
        if let bg = UserDefaults.standard.string(forKey: "WindowBackground"), let c = Self.color(hex: bg) { win.backgroundColor = c }
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.contentView = web
        win.delegate = self
        win.isReleasedWhenClosed = false
        win.minSize = NSSize(width: 900, height: 560)
        let first = docs.isEmpty
        let fromWin = docs.isEmpty ? nil : front.window
        let from = fromWin?.frame
        let doc = DocWindow(window: win, web: web)
        docs.append(doc)
        if first {
            if !win.setFrameUsingName("PlanMarkMain") { win.center() }
            win.setFrameAutosaveName("PlanMarkMain")
        } else if let from {
            var f = from
            if let point, let top = NSScreen.screens.first?.frame.maxY {
                f.origin = NSPoint(x: point.x - 120, y: top - point.y - f.height + 12) // title bar under the pointer
            } else {
                f.origin = NSPoint(x: from.minX + 30, y: from.minY - 30)
            }
            let screen = NSScreen.screens.first { $0.frame.contains(NSPoint(x: f.minX + 120, y: f.maxY - 12)) } ?? fromWin?.screen
            win.setFrame(screen.map { win.constrainFrameRect(f, to: $0) } ?? f, display: false)
        }
        win.makeKeyAndOrderFront(nil)
        placeWindowButtons(win)
        lastKey = doc
        let ver = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        let build = (Bundle.main.infoDictionary?["PlanMarkBuild"] as? String ?? "").addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        web.load(URLRequest(url: URL(string: "planmark://app/index.html?v=\(ver)&b=\(build)" + (first ? "" : "&win=1"))!))
        return doc
    }

    private func doc(for window: NSWindow?) -> DocWindow? { docs.first { $0.window === window } }

    // PlanMark's theme for the whole app (title bars, menus): "dark", "light", or anything else to match the system.
    func applyAppearance(_ t: String?) {
        NSApp.appearance = t == "dark" ? NSAppearance(named: .darkAqua) : t == "light" ? NSAppearance(named: .aqua) : nil
    }

    // "#RRGGBB" as a color (nil if it isn't one).
    static func color(hex: String) -> NSColor? {
        let h = hex.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "#", with: "")
        guard h.count == 6, let v = UInt32(h, radix: 16) else { return nil }
        return NSColor(srgbRed: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
    }

    // The close / minimize / zoom buttons, centred in PlanMark's top bar (titleBarHeight tall) rather
    // than in the usual 28-point title bar. The title bar's own view is made as tall, so the buttons
    // aren't cut off; it's see-through, and the page under it still gets its clicks.
    static let titleBarHeight: CGFloat = 46
    func placeWindowButtons(_ win: NSWindow) {
        guard let close = win.standardWindowButton(.closeButton), let mini = win.standardWindowButton(.miniaturizeButton),
              let zoom = win.standardWindowButton(.zoomButton), let bar = close.superview?.superview else { return }
        if win.styleMask.contains(.fullScreen) { return }
        let h = Self.titleBarHeight
        var f = bar.frame
        f.size.height = h
        f.origin.y = win.frame.height - h
        bar.frame = f
        let gap = mini.frame.minX - close.frame.minX
        for (i, b) in [close, mini, zoom].enumerated() {
            b.setFrameOrigin(NSPoint(x: 16 + CGFloat(i) * gap, y: (h - b.frame.height) / 2))
        }
    }
    func windowDidResize(_ notification: Notification) {
        if let w = notification.object as? NSWindow { placeWindowButtons(w) }
    }
    func windowDidEnterFullScreen(_ notification: Notification) { fullScreenChanged(notification, true) }
    func windowDidExitFullScreen(_ notification: Notification) {
        fullScreenChanged(notification, false)
        if let w = notification.object as? NSWindow { placeWindowButtons(w) }
    }
    // In full screen the window buttons are hidden: the page drops the room it keeps for them.
    private func fullScreenChanged(_ n: Notification, _ on: Bool) {
        guard let d = doc(for: n.object as? NSWindow) else { return }
        d.web.evaluateJavaScript("document.body.classList.toggle('fullscreen', \(on))", completionHandler: nil)
    }

    func windowDidBecomeKey(_ notification: Notification) {
        if let d = doc(for: notification.object as? NSWindow) { lastKey = d }
    }

    // Opens a document handed over from another window (a dragged tab) in window `d`.
    private func deliver(_ f: [String: Any], to d: DocWindow) {
        guard d.ready else { d.opens.append(f); return }
        d.web.callAsyncJavaScript("return await planmarkHost.open(f)", arguments: ["f": f], in: nil, in: .page) { [weak self] r in
            self?.handedOver(f, to: d, opened: (try? r.get()) as? Bool ?? false)
        }
    }

    // The window it came from keeps the document until it hears that it's open here.
    private func handedOver(_ f: [String: Any], to d: DocWindow, opened: Bool) {
        if let t = f["temp"] as? String { try? FileManager.default.removeItem(atPath: t) }
        if let id = f["move"] as? String, let done = d.moves.removeValue(forKey: id) { done(opened) }
    }

    // The PlanMark window (other than `from`) under a screen point given with a top-left origin, as
    // the page reports it. Only outside `from`: a tab let go inside its own window makes a new one.
    private func docAt(_ body: [String: Any], from: DocWindow) -> DocWindow? {
        guard let x = body["x"] as? Double, let y = body["y"] as? Double, let top = NSScreen.screens.first?.frame.maxY else { return nil }
        let p = NSPoint(x: x, y: top - y)
        if from.window.frame.contains(p) { return nil }
        for w in NSApp.orderedWindows where w.isVisible && w.frame.contains(p) { // front to back
            if let d = doc(for: w), d !== from { return d }
        }
        return nil
    }

    @objc func mergeWindows(_ sender: Any?) {
        guard docs.count > 1 else { return }
        let dest = lastKey ?? docs[0]
        for d in docs where d !== dest {
            d.web.callAsyncJavaScript("await planmarkHost.moveAllTo(id)", arguments: ["id": dest.id], in: nil, in: .page, completionHandler: nil)
        }
    }

    private func closeDoc(_ d: DocWindow) {
        docs.removeAll { $0 === d }
        if lastKey === d { lastKey = docs.first }
        // (tabs moved here that it hadn't opened yet stay where they came from)
        d.opens.forEach { handedOver($0, to: d, opened: false) }
        d.opens = []
        let moves = d.moves.values
        d.moves = [:]
        moves.forEach { $0(false) }
        d.web.configuration.userContentController.removeAllScriptMessageHandlers()
        d.window.close()
    }

    // Files opened from Finder (double-click, Open With, or dropped on the Dock icon).
    func application(_ application: NSApplication, open urls: [URL]) {
        let pdfs = urls.filter { ["pdf", "png", "jpg", "jpeg", "tif", "tiff", "planmarkset", "bex"].contains($0.pathExtension.lowercased()) }
        if ready { pdfs.forEach(sendOpen) } else { pendingOpens.append(contentsOf: pdfs) }
    }

    func sendOpen(_ url: URL) {
        noteRecent(url) // File › Open Recent
        let token = scheme.register(url)
        web.callAsyncJavaScript("await planmarkHost.open({ token, name, path })",
                                arguments: ["token": token, "name": url.lastPathComponent, "path": url.path],
                                in: nil, in: .page, completionHandler: nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) { mcp.stop(); PdfiumPool.quit(); MSAuth.finishSaving() }

    // MARK: Unsaved changes

    // Closing the last window quits (as before). Closing one of several asks about its own unsaved changes.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard let d = doc(for: sender), docs.count > 1 else { NSApp.terminate(nil); return false }
        guard d.dirty else { closeDoc(d); return false }
        let alert = NSAlert()
        alert.messageText = "Do you want to save the changes you made in this window?"
        alert.informativeText = "Your changes will be lost if you don't save them."
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Don't Save")
        alert.beginSheetModal(for: sender) { r in
            switch r {
            case .alertSecondButtonReturn: return
            case .alertThirdButtonReturn:
                d.web.callAsyncJavaScript("planmarkHost.discardAll()", arguments: [:], in: nil, in: .page) { _ in self.closeDoc(d) }
            default:
                d.web.callAsyncJavaScript("return await planmarkHost.saveNow()", arguments: [:], in: nil, in: .page) { result in
                    if (try? result.get()) as? Bool ?? false { self.closeDoc(d) }
                }
            }
        }
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let unsaved = docs.filter(\.dirty)
        guard !unsaved.isEmpty else { files.discardRecoveryFromThisRun(); return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "Do you want to save the changes you made?"
        alert.informativeText = "Your changes will be lost if you don't save them."
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Don't Save")
        switch alert.runModal() {
        case .alertSecondButtonReturn: return .terminateCancel
        case .alertThirdButtonReturn:
            files.discardRecoveryFromThisRun() // "Don't Save": the recovery copies go too
            return .terminateNow
        default:
            // Each window saves its documents in turn; a cancelled save stops the quit.
            func next(_ list: ArraySlice<DocWindow>) {
                guard let d = list.first else { return NSApp.reply(toApplicationShouldTerminate: true) }
                d.window.makeKeyAndOrderFront(nil)
                d.web.callAsyncJavaScript("return await planmarkHost.saveNow()", arguments: [:], in: nil, in: .page) { result in
                    if (try? result.get()) as? Bool ?? false { next(list.dropFirst()) } else { NSApp.reply(toApplicationShouldTerminate: false) }
                }
            }
            next(unsaved[...])
            return .terminateLater
        }
    }

    // MARK: Messages from the web app

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == "planmark", message.frameInfo.securityOrigin.host == "app",
              let body = message.body as? [String: Any], let cmd = body["cmd"] as? String,
              let doc = docs.first(where: { $0.web === message.webView }) else {
            return replyHandler(nil, "Bad message")
        }
        handlerDoc = doc
        defer { handlerDoc = nil }
        switch cmd {
        case "ready":
            doc.ready = true
            if doc === docs.first && !ready {
                ready = true
                pendingOpens.forEach(sendOpen)
                pendingOpens = []
            }
            let opens = doc.opens
            doc.opens = []
            opens.forEach { deliver($0, to: doc) }
            replyHandler(true, nil)

        case "menuChecks":
            var c: [String: Bool] = [:]
            for (k, v) in body["checks"] as? [String: Any] ?? [:] { c[k] = (v as? Bool) ?? ((v as? NSNumber)?.boolValue ?? false) }
            doc.checks = c
            replyHandler(true, nil)

        case "windowAt": // while a tab is dragged: is another PlanMark window under the pointer?
            replyHandler(docAt(body, from: doc)?.id as Any?, nil)

        case "moveTab":
            // A tab dragged out of a window: its document opens in the window it was let go over, or
            // (newOk) in a new window there. One with unsaved changes comes as data (markups and
            // all) and stays marked unsaved, still saving to its file. `to` names the window outright.
            var f: [String: Any] = ["name": body["name"] as? String ?? "Untitled.pdf"]
            let path = body["path"] as? String
            if let path, !path.isEmpty { f["path"] = path }
            let target: DocWindow? = (body["to"] as? Int).flatMap { id in docs.first { $0.id == id } } ?? docAt(body, from: doc)
            guard target != nil || body["newOk"] as? Bool == true else { return replyHandler(nil, nil) }
            if let b64 = body["data"] as? String, let data = Data(base64Encoded: b64) {
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent("PlanMark Moved", isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let url = dir.appendingPathComponent("\(UUID().uuidString).pdf")
                do { try data.write(to: url) } catch { return replyHandler(nil, error.localizedDescription) }
                f["token"] = scheme.register(url)
                f["temp"] = url.path
            } else if let path, let u = FileAccess.allowed(path), FileManager.default.isReadableFile(atPath: u.path) {
                f["token"] = scheme.register(u)
            } else {
                return replyHandler(nil, "Couldn't find the document to move.")
            }
            if let d = body["dirty"] as? Bool { f["dirty"] = d }
            if let st = body["stamp"] as? [String: Any] { f["stamp"] = st }
            if let no = body["notAllowed"] as? [String] { f["notAllowed"] = no } // (what its signature doesn't allow)
            if let no = body["notOver"] as? [String] { f["notOver"] = no } // (the files it mustn't be saved over)
            // Answered once it's open there, or couldn't be: until then the page keeps it.
            let move = UUID().uuidString
            f["move"] = move
            if let target {
                target.moves[move] = { replyHandler($0 ? "moved" : "stayed", nil) }
                deliver(f, to: target)
                target.window.makeKeyAndOrderFront(nil)
            } else {
                var point: NSPoint?
                if let x = body["x"] as? Double, let y = body["y"] as? Double { point = NSPoint(x: x, y: y) }
                let new = makeDoc(at: point)
                new.moves[move] = { replyHandler($0 ? "new" : "stayed", nil) }
                new.opens.append(f)
            }

        case "menuTools": // the Tools menu's submenus (Markup, Measure, Content…), built by the page from its toolbar
            fillToolsMenu(body["cats"] as? [[String: Any]] ?? [])
            replyHandler(true, nil)

        case "closeWindow": // its last tab was moved to another window
            if docs.count > 1 { DispatchQueue.main.async { self.closeDoc(doc) } }
            replyHandler(true, nil)

        case "dirty":
            doc.dirty = body["value"] as? Bool ?? false
            window.isDocumentEdited = doc.dirty
            window.title = body["title"] as? String ?? "PlanMark"
            if let path = body["path"] as? String { window.representedURL = URL(fileURLWithPath: path) } else { window.representedURL = nil }
            replyHandler(true, nil)

        case "open":
            let multiple = body["multiple"] as? Bool ?? false
            let panel = NSOpenPanel()
            let exts = body["types"] as? [String] ?? ["pdf"]
            panel.allowedContentTypes = exts.map { $0 == "pdf" ? .pdf : (UTType(filenameExtension: $0) ?? .data) }
            panel.allowsMultipleSelection = multiple
            let link = (body["link"] as? Bool) == true // a workbook for an Excel link: written by path from now on
            panel.beginSheetModal(for: window) { response in
                guard response == .OK, !panel.urls.isEmpty else { return replyHandler(nil, nil) }
                let files = panel.urls.map { url -> [String: String] in
                    noteRecent(url) // (and picked: see FileAccess)
                    if link { FileAccess.link(url) }
                    return ["token": self.scheme.register(url), "name": url.lastPathComponent, "path": url.path]
                }
                replyHandler(multiple ? files : files[0], nil)
            }

        case "save":
            guard let data = Data(base64Encoded: body["data"] as? String ?? "") else { return replyHandler(nil, "No data to save") }
            if let path = body["path"] as? String, !path.isEmpty {
                guard let url = FileAccess.allowed(path, write: true) else { return replyHandler(nil, FileAccess.refused) }
                // The version the page expects to replace: if the file changed since (a sync landed just
                // now), nothing is written. (Looked at again in write, right before the swap.)
                if let no = FileSafety.changed(url, since: body["expect"]) { return replyHandler(nil, no) }
                files.backUp(url, force: body["forceBackup"] as? Bool ?? false)
                noteRecent(url)
                write(data, to: url, expect: body["expect"], replyHandler)
            } else {
                askWhereToSave(name: body["name"] as? String ?? "Untitled.pdf", type: .pdf, in: body["dir"] as? String) { url in
                    guard let url else { return replyHandler(nil, nil) }
                    // keep: the signed PDF this is a copy of, which mustn't be replaced by it (also picked by
                    // another way to the same file: a link, or other capitals).
                    // keepToo: others it came from before that one.
                    let keep = ([body["keep"] as? String].compactMap { $0 } + (body["keepToo"] as? [String] ?? [])).filter { !$0.isEmpty }
                    // What it may replace, looked at before the names are compared: the file there now, or nothing. One that
                    // turns up after that (the PDF itself, back on its server) stays as it is.
                    let may: Any? = keep.isEmpty ? nil : FileSafety.stamp(url) ?? ["absent": true]
                    let same = keep.map { FileSafety.sameFile(url, URL(fileURLWithPath: $0)) }
                    if same.contains(.yes) {
                        return replyHandler(nil, "“\(url.lastPathComponent)” is the signed PDF itself, so the copy wasn't saved over it. Give the copy another name.")
                    }
                    if same.contains(.unsure) {
                        return replyHandler(nil, "PlanMark can't tell if “\(url.lastPathComponent)” is the PDF this copy was made from, so it wasn't replaced. Give the copy another name.")
                    }
                    noteRecent(url)
                    self.write(data, to: url, expect: may, replyHandler)
                }
            }

        case "recents": // the start screen's list of recent files
            replyHandler(recentFiles().prefix(50).map { ["name": $0.lastPathComponent, "path": $0.path, "folder": $0.deletingLastPathComponent().lastPathComponent] }, nil)

        case "openRecent": // a file on the recent list, or a pinned one (by the same rule as any path the page names)
            // (a pinned file can drop off macOS's recent list, and one moved or deleted isn't on it any
            // more: those were clicked and nothing happened. Now it opens, or says it can't be found.)
            guard let path = body["path"] as? String else { replyHandler(false, nil); break }
            // true: it's being opened (the page hears back through planmarkHost.open); "missing": it isn't
            // there any more (said so here too); false: not a file the page may name.
            if let u = recentFiles().first(where: { $0.standardizedFileURL.path == URL(fileURLWithPath: path).standardizedFileURL.path }) ?? FileAccess.allowed(path) {
                // (the answer is what the open itself did: one look at the file, made as it's opened)
                replyHandler(openRecentURL(u) ? true : "missing", nil)
            } else { replyHandler(false, nil) }

        case "reveal": // File › Show in Finder: the open PDF's file, selected in its folder
            // (by the same rule as any path the page names; false if it isn't there any more)
            guard let path = body["path"] as? String,
                  let u = recentFiles().first(where: { $0.standardizedFileURL.path == URL(fileURLWithPath: path).standardizedFileURL.path }) ?? FileAccess.allowed(path),
                  FileManager.default.fileExists(atPath: u.path) else { replyHandler(false, nil); break }
            NSWorkspace.shared.activateFileViewerSelecting([u])
            replyHandler(true, nil)

        case "saveFile":
            guard let data = Data(base64Encoded: body["data"] as? String ?? "") else { return replyHandler(nil, "No data to save") }
            if let path = body["path"] as? String, !path.isEmpty {
                guard let url = FileAccess.allowed(path, write: true) else { return replyHandler(nil, FileAccess.refused) }
                if url.pathExtension.lowercased() == "xlsx" {
                    // A linked workbook: not while Excel has it open, and only if it's still the version
                    // the page read (saved in Excel or synced just now: the page reads it again first).
                    if FileAccess.excelHasOpen(url) { return replyHandler(nil, "“\(url.lastPathComponent)” is open in Excel.") }
                    if let no = FileSafety.changed(url, since: body["expect"]) { return replyHandler(nil, no) }
                    return write(data, to: url, expect: body["expect"], replyHandler)
                }
                return write(data, to: url, expect: body["expect"], replyHandler) // (a drawing set says which version it may replace)
            }
            let ext = body["ext"] as? String ?? "csv"
            let link = (body["link"] as? Bool) == true
            askWhereToSave(name: body["name"] as? String ?? "export.\(ext)", type: UTType(filenameExtension: ext) ?? .data, in: body["dir"] as? String) { url in
                guard let url else { return replyHandler(nil, nil) }
                if link { FileAccess.link(url) } // an Excel link's workbook: written by path from now on
                self.write(data, to: url, replyHandler)
            }

        case "exportImages":
            // A print-ready PDF (markups already drawn in) becomes PNG/JPEG files or one multi-page TIFF.
            guard let data = Data(base64Encoded: body["data"] as? String ?? ""), let doc = PDFDocument(data: data) else {
                return replyHandler(nil, "Couldn't read the pages")
            }
            let format = ["png", "jpg", "tiff"].contains(body["format"] as? String ?? "") ? body["format"] as! String : "png"
            // A page label like "S/101" is a name, not a folder: no separators or dots-only parts.
            let clean = { (t: String) -> String in
                let c = t.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-").replacingOccurrences(of: "\\", with: "-")
                return c.trimmingCharacters(in: CharacterSet(charactersIn: ". ")).isEmpty ? "page" : c
            }
            let base = clean(body["base"] as? String ?? "Untitled")
            let labels = (body["labels"] as? [String] ?? []).map(clean)
            let sizes = (body["sizes"] as? [[String: Any]] ?? []).map { ($0["w"] as? Int ?? 0, $0["h"] as? Int ?? 0, $0["dpi"] as? Int ?? 72) }
            let dir = body["dir"] as? String
            let type: UTType = format == "jpg" ? .jpeg : format == "tiff" ? .tiff : .png
            let finish = { (urls: [URL]) in
                DispatchQueue.global(qos: .userInitiated).async {
                    let err = ImageExport.write(doc, sizes: sizes, format: format, to: urls)
                    DispatchQueue.main.async {
                        if let err { return replyHandler(nil, err) }
                        replyHandler(["count": urls.count, "name": urls.first?.lastPathComponent ?? "", "folder": urls.first?.deletingLastPathComponent().lastPathComponent ?? ""], nil)
                    }
                }
            }
            if format == "tiff" || doc.pageCount == 1 {
                askWhereToSave(name: "\(base).\(format)", type: type, in: dir) { url in
                    guard let url else { return replyHandler(nil, nil) }
                    finish([url])
                }
            } else {
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.canCreateDirectories = true
                panel.prompt = "Save Here"
                panel.message = "Choose a folder for the \(doc.pageCount) images (“\(base) - \(labels.first ?? "p1").\(format)” and so on)."
                if let dir, !dir.isEmpty { panel.directoryURL = URL(fileURLWithPath: dir, isDirectory: true) }
                panel.beginSheetModal(for: window) { response in
                    guard response == .OK, let folder = panel.url else { return replyHandler(nil, nil) }
                    var used = Set<String>()
                    let urls = (0..<doc.pageCount).map { i -> URL in
                        let stem = "\(base) - \(i < labels.count ? labels[i] : "p\(i + 1)")"
                        var url = folder.appendingPathComponent("\(stem).\(format)")
                        var n = 2 // never overwrite: add (2), (3)…
                        while FileManager.default.fileExists(atPath: url.path) || used.contains(url.path) {
                            url = folder.appendingPathComponent("\(stem) (\(n)).\(format)"); n += 1
                        }
                        used.insert(url.path)
                        return url
                    }
                    finish(urls)
                }
            }

        case "aiInfo": // Settings › AI apps: how Claude starts PlanMark, and its settings file
            replyHandler(mcp.info(), nil)

        case "aiTest":
            mcp.selfTest { replyHandler($0, nil) }

        case "aiWrite":
            // Changing another app's settings is asked here, by the app, not by the page.
            let ask = NSAlert()
            ask.messageText = "Connect PlanMark to Claude?"
            ask.informativeText = "PlanMark will change Claude's settings file so Claude can start PlanMark's AI connection (\(McpFiles.claudeConfig.path)). Nothing else in it changes, and the old one is kept beside it."
            ask.addButton(withTitle: "Change Settings")
            ask.addButton(withTitle: "Cancel")
            ask.beginSheetModal(for: window) { r in
                guard r == .alertFirstButtonReturn else { return replyHandler(nil, "Cancelled") }
                do { try self.mcp.write(app: body["app"] as? String ?? "", text: body["text"] as? String ?? ""); replyHandler(true, nil) }
                catch { replyHandler(nil, error.localizedDescription) }
            }

        case "fileInfo":
            guard let u = FileAccess.allowed(body["path"] as? String ?? "") else { return replyHandler(nil, nil) }
            guard var st = FileSafety.stamp(u) else { return replyHandler(nil, nil) }
            // (a linked workbook: whether Excel has it open, so PlanMark waits before writing it)
            if u.pathExtension.lowercased() == "xlsx" { st["excelOpen"] = FileAccess.excelHasOpen(u) }
            replyHandler(st, nil)

        case "fileWhy": // fileInfo had nothing to say: "missing", "unreachable", "refused" (or "there", by now)
            guard let u = FileAccess.allowed(body["path"] as? String ?? "") else { return replyHandler("refused", nil) }
            replyHandler(FileSafety.look(u), nil)

        case "sessionIO": // live sessions: list, read, append or write files in a "<file>.planmark-session" folder
            let path = body["path"] as? String ?? ""
            // The path's real place (no "..", symlinks followed) must be in a "<file>.planmark-session"
            // folder, holding only the session's own files.
            let real = FileAccess.canon(URL(fileURLWithPath: path))
            let parts = real.pathComponents
            guard path.hasPrefix("/"), !path.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }),
                  let at = parts.firstIndex(where: { $0.hasSuffix(".planmark-session") }), at < parts.count - 1 || (body["op"] as? String) == "list",
                  !parts.contains(where: { $0.hasPrefix(".") }),
                  parts.count - 1 == at || ["json", "jsonl"].contains(real.pathExtension.lowercased()) || (body["op"] as? String) == "list" else {
                return replyHandler(nil, "Live sessions only use their own .planmark-session folder.")
            }
            // The PDF the session folder belongs to must be one PlanMark may open (by the same rules as any
            // file), and the path as asked must be as fine as its real place; nothing is written or read
            // through a link (one left dangling included).
            let folder = parts[at]
            let pdfPath = NSString.path(withComponents: Array(parts[..<at]) + [String(folder.dropLast(".planmark-session".count))])
            let askedParts = URL(fileURLWithPath: path).standardizedFileURL.pathComponents
            guard FileAccess.allowed(pdfPath) != nil, !askedParts.contains(where: { $0.hasPrefix(".") }),
                  !(at..<parts.count).contains(where: { (try? FileManager.default.destinationOfSymbolicLink(atPath: NSString.path(withComponents: Array(parts[...$0])))) != nil }) else {
                return replyHandler(nil, "Live sessions only use their own .planmark-session folder, next to a PDF PlanMark can open.")
            }
            let url = real
            let op = body["op"] as? String ?? ""
            let text = body["text"] as? String ?? ""
            let from = max(0, (body["from"] as? NSNumber)?.int64Value ?? 0)
            DispatchQueue.global(qos: .userInitiated).async {
                let fm = FileManager.default
                var result: Any? = nil
                var failure: String? = nil
                switch op {
                case "list":
                    if let names = try? fm.contentsOfDirectory(atPath: url.path) {
                        result = names.sorted().map { n -> [String: Any] in
                            let f = url.appendingPathComponent(n)
                            let a = (try? fm.attributesOfItem(atPath: f.path)) ?? [:]
                            let isDir = (a[.type] as? FileAttributeType) == .typeDirectory
                            return ["name": n, "dir": isDir, "size": (a[.size] as? NSNumber)?.intValue ?? 0, "mtime": (a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0]
                        }
                    }
                case "read":
                    // A piece of at most 2 MB from `from`, ending at its last line end: the text, and the
                    // exact byte offset reached (next), whether there's more, or that the file is now
                    // shorter than `from` (reset: read it again from the start).
                    if url.pathExtension.lowercased() == "json", let h = try? FileHandle(forReadingFrom: url) {
                        // session.json: read whole (it's small, and needn't end with a line end).
                        let data = (try? h.read(upToCount: 2 << 20)) ?? Data()
                        try? h.close()
                        result = ["text": String(decoding: data, as: UTF8.self), "size": data.count]
                    } else if let h = try? FileHandle(forReadingFrom: url) {
                        let size = Int64((try? h.seekToEnd()) ?? 0)
                        if from > size { result = ["reset": true, "size": size]; try? h.close(); break }
                        try? h.seek(toOffset: UInt64(from))
                        let piece = 2 << 20
                        let data = (try? h.read(upToCount: piece)) ?? Data()
                        try? h.close()
                        if let nl = data.lastIndex(of: 0x0A) {
                            let used = data.distance(from: data.startIndex, to: nl) + 1
                            result = ["text": String(decoding: data.prefix(used), as: UTF8.self), "next": from + Int64(used), "more": from + Int64(used) < size, "size": size]
                        } else if data.count >= piece {
                            // 2 MB without a line end: no line is that long (it's damaged), so it's skipped.
                            result = ["text": "", "next": from + Int64(data.count), "more": true, "size": size]
                        } else {
                            result = ["text": "", "next": from, "more": false, "size": size] // a line still being written
                        }
                    }
                case "append", "write":
                    do {
                        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                        let data = Data(text.utf8)
                        if op == "append", fm.fileExists(atPath: url.path) {
                            let h = try FileHandle(forWritingTo: url)
                            try h.seekToEnd()
                            try h.write(contentsOf: data)
                            try h.close()
                        } else {
                            try data.write(to: url, options: .atomic)
                        }
                        let size = ((try? fm.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.intValue ?? 0
                        result = ["size": size]
                    } catch { failure = error.localizedDescription }
                default:
                    failure = "Unknown session operation"
                }
                DispatchQueue.main.async { replyHandler(result, failure) }
            }

        case "pickFolder": // a folder for batch jobs
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.prompt = "Choose"
            panel.message = body["message"] as? String ?? "Choose a folder"
            panel.beginSheetModal(for: window) { response in
                guard response == .OK, let url = panel.url else { return replyHandler(nil, nil) }
                FileAccess.pick(url, folder: true)
                replyHandler(["path": url.path, "name": url.lastPathComponent], nil)
            }

        case "listFolder": // the PDFs in a folder (and its subfolders, if asked)
            guard let root = FileAccess.allowed(body["path"] as? String ?? "", folder: true) else { return replyHandler([], nil) }
            let deep = body["recursive"] as? Bool ?? false
            DispatchQueue.global(qos: .userInitiated).async {
                var out: [[String: Any]] = []
                let keys: [URLResourceKey] = [.isRegularFileKey, .fileSizeKey]
                let opts: FileManager.DirectoryEnumerationOptions = deep ? [.skipsHiddenFiles, .skipsPackageDescendants] : [.skipsHiddenFiles, .skipsSubdirectoryDescendants]
                if let e = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys, options: opts) {
                    for case let url as URL in e where url.pathExtension.lowercased() == "pdf" {
                        if out.count >= 20_000 { break } // a sane limit for one batch
                        let v = try? url.resourceValues(forKeys: Set(keys))
                        guard v?.isRegularFile == true else { continue }
                        out.append(["path": url.path, "name": url.lastPathComponent, "size": v?.fileSize ?? 0])
                    }
                }
                DispatchQueue.main.async { replyHandler(out, nil) }
            }

        case "warpCursor": // a snap caught the pointer: move the real pointer onto the snap point
            if let x = body["x"] as? Double, let y = body["y"] as? Double, let win = doc.web.window {
                let r = doc.web.convert(doc.web.bounds, to: nil)          // the page's area in the window
                let wp = NSPoint(x: r.minX + x, y: r.maxY - y)            // page coordinates run down from the top
                let sp = win.convertPoint(toScreen: wp)
                let top = NSScreen.screens.first?.frame.maxY ?? 0           // the pointer's coordinates run down from the main screen's top
                CGEventSource(stateID: .combinedSessionState)?.localEventsSuppressionInterval = 0 // the mouse keeps moving straight after
                CGWarpMouseCursorPosition(CGPoint(x: sp.x, y: top - sp.y))
                CGAssociateMouseAndMouseCursorPosition(1)                  // no pause after the move
            }
            replyHandler(true, nil)

        case "haptic": // a snap caught the pointer: a small click on a Force Touch trackpad
            NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
            replyHandler(true, nil)

        case "openLog": // how long each open took (newest last), for checking speed: Application Support/PlanMark/open-times.log
            let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PlanMark")
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let log = dir.appendingPathComponent("open-times.log")
            let line = ((body["line"] as? String ?? "") + "\n").data(using: .utf8)!
            if let h = try? FileHandle(forWritingTo: log) { h.seekToEndOfFile(); h.write(line); try? h.close() } else { try? line.write(to: log) }
            replyHandler(true, nil)

        case "recoverySave":
            // (written in the background: a big drawing set's copy took long enough to make a zoom
            // or scroll going on at the time stop for a moment)
            guard let b64 = body["data"] as? String, let id = body["id"] as? String else { return replyHandler(nil, "No data") }
            files.saveRecovery(id: id, base64: b64, meta: body["meta"] as? [String: Any] ?? [:]) { error in
                replyHandler(error == nil ? true : nil, error)
            }

        case "recoveryDelete":
            files.deleteRecovery(id: body["id"] as? String ?? "")
            replyHandler(true, nil)

        case "recoveryList":
            replyHandler(files.recoveryList().map { item -> [String: Any] in
                var r = item.meta
                r["id"] = item.id
                r["token"] = scheme.register(item.url)
                return r
            }, nil)

        case "backupList":
            guard let bu = FileAccess.allowed(body["path"] as? String ?? "") else { return replyHandler([], nil) }
            let list = files.backups(for: bu)
            replyHandler(list.map { b -> [String: Any] in
                ["token": scheme.register(b.url), "date": b.date.timeIntervalSince1970 * 1000, "size": b.size]
            }, nil)

        case "fonts":
            // Installed fonts that can be embedded: .ttf/.otf files, and the fonts inside .ttc
            // collections (the web app copies the one it needs out of the collection).
            DispatchQueue.global(qos: .userInitiated).async {
                var list: [[String: String]] = []
                for name in NSFontManager.shared.availableFonts {
                    let font = CTFontCreateWithName(name as CFString, 12, nil)
                    guard let url = CTFontCopyAttribute(font, kCTFontURLAttribute) as? URL,
                          ["ttf", "otf", "ttc"].contains(url.pathExtension.lowercased()) else { continue }
                    let family = CTFontCopyFamilyName(font) as String
                    let style = (CTFontCopyName(font, kCTFontStyleNameKey) as String?) ?? ""
                    list.append(["ps": name, "family": family, "style": style])
                }
                DispatchQueue.main.async { replyHandler(list, nil) }
            }

        case "fileToken":
            // Lets the web app read a file it knows by path (e.g. a sheet listed in a drawing set).
            let path = body["path"] as? String ?? ""
            guard let url = FileAccess.allowed(path), FileManager.default.isReadableFile(atPath: url.path) else { return replyHandler(nil, nil) }
            replyHandler(["token": scheme.register(url), "name": url.lastPathComponent, "path": path], nil)

        case "printers":
            replyHandler(Printers.list(), nil)

        case "printerPapers":
            replyHandler(Printers.papers(body["printer"] as? String ?? ""), nil)

        case "print":
            // The web app sends a print-ready PDF; macOS's print panel does the rest.
            guard let data = Data(base64Encoded: body["data"] as? String ?? ""), let doc = PDFDocument(data: data) else {
                return replyHandler(false, nil)
            }
            // PlanMark's own Print window chose the printer and paper and laid out the sheets: print as is.
            if let printer = body["printer"] as? String, !printer.isEmpty {
                let sz = NSSize(width: body["paperW"] as? Double ?? 0, height: body["paperH"] as? Double ?? 0)
                let ok = Printers.printDirect(doc, printer: printer, paper: body["paper"] as? String ?? "", size: sz,
                                              copies: body["copies"] as? Int ?? 1, collate: body["collate"] as? Bool ?? true,
                                              title: body["title"] as? String ?? "PlanMark", window: window)
                return replyHandler(ok, nil)
            }
            let info = (NSPrintInfo.shared.copy() as? NSPrintInfo) ?? NSPrintInfo()
            info.isHorizontallyCentered = true
            info.isVerticallyCentered = true
            let scaling = body["scaling"] as? String ?? "fit"
            let mode: PDFPrintScalingMode = scaling == "actual" ? .pageScaleNone : scaling == "shrink" ? .pageScaleDownToFit : .pageScaleToFit
            guard let op = doc.printOperation(for: info, scalingMode: mode, autoRotate: true) else { return replyHandler(false, nil) }
            op.jobTitle = body["title"] as? String ?? "PlanMark"
            op.showsPrintPanel = true
            op.showsProgressPanel = true
            op.printPanel.options.insert([.showsPaperSize, .showsOrientation, .showsScaling, .showsPreview, .showsCopies, .showsPageRange])
            op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
            replyHandler(true, nil)

        case "openURL":
            // (asked on the next turn of the main loop, not inside the page's message; the page is told
            // whether it opened, so a report's draft is kept if it didn't)
            guard let str = body["url"] as? String, let url = URL(string: str) else { replyHandler(false, nil); break }
            DispatchQueue.main.async {
                let ok = FileAccess.mayOpen(url, in: self.window) && NSWorkspace.shared.open(url)
                replyHandler(ok, nil)
            }

        // Microsoft sign-in and Graph (mac/msauth.swift): live sessions and Projects in OneDrive.
        case "msStatus":
            MSAuth.status { replyHandler($0, nil) }

        case "msSignIn":
            MSAuth.signIn(clientId: body["clientId"] as? String ?? "", tenant: body["tenant"] as? String ?? "",
                          level: (body["level"] as? NSNumber)?.intValue ?? 0) { r in
                switch r {
                case .success(let st): replyHandler(st, nil)
                case .failure(let e): replyHandler(nil, e.localizedDescription)
                }
            }

        case "msSignOut":
            MSAuth.signOut(everywhere: body["everywhere"] as? Bool ?? false)
            replyHandler(true, nil)

        case "graph":
            MSAuth.graph(body, reply: replyHandler)

        case "userName":
            replyHandler(NSFullUserName(), nil)

        case "updateFolder": // Preferences › Updates: the folder PlanMark checks
            replyHandler(UserDefaults.standard.string(forKey: "UpdateFolder") ?? "", nil)

        case "checkUpdates": // Preferences › Updates › Check now
            updater.checkNow(nil)
            replyHandler(true, nil)

        case "dragWindow": // a press on an empty part of PlanMark's top bar moves the window, as a title bar does
            if let e = NSApp.currentEvent, e.type == .leftMouseDown || e.type == .leftMouseDragged { doc.window.performDrag(with: e) }
            replyHandler(true, nil)

        case "titleDoubleClick": // what a double-click on a title bar does, as set in System Settings › Desktop & Dock
            let act = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize"
            if act == "Minimize" { doc.window.miniaturize(nil) } else if act != "None" { doc.window.zoom(nil) }
            replyHandler(true, nil)

        case "theme": // PlanMark's Light / Dark / Match system setting: the window's title bar follows it
            let t = body["theme"] as? String
            applyAppearance(t)
            // Kept for next time: the title bar and the window's background are right from the start,
            // before the page has loaded (no white flash).
            UserDefaults.standard.set(t, forKey: "Theme")
            if let bg = body["bg"] as? String, let c = Self.color(hex: bg) {
                UserDefaults.standard.set(bg, forKey: "WindowBackground")
                for d in docs { d.window.backgroundColor = c }
            }
            replyHandler(true, nil)

        case "appIcon": // the Dock icon in the accent color (Preferences › Colors › Accent color), only while PlanMark
            // runs: drawn in memory, never written into the app, so its signature stays intact. The About window follows.
            guard let h = body["color"] as? String, AppIcon.hex(h) != nil, let img = AppIcon.image(hex: h) else { replyHandler(false, nil); break }
            NSApp.applicationIconImage = img
            UserDefaults.standard.set(h, forKey: "AppIconColor")
            replyHandler(true, nil)

        // Digital signatures: IDs live in the Keychain; signing and checking use Apple's CMS functions.
        case "idList":
            replyHandler(Signing.list(), nil)

        case "idCreate":
            let name = body["name"] as? String ?? NSFullUserName(), email = body["email"] as? String ?? "", org = body["org"] as? String ?? ""
            let years = body["years"] as? Int ?? 5
            DispatchQueue.global(qos: .userInitiated).async {
                let r = Result { try Signing.create(name: name, email: email, org: org, years: years) }
                DispatchQueue.main.async {
                    switch r { case .success(let id): replyHandler(["id": id], nil); case .failure(let e): replyHandler(nil, e.localizedDescription) }
                }
            }

        case "idImport":
            let panel = NSOpenPanel()
            panel.allowedContentTypes = ["p12", "pfx"].compactMap { UTType(filenameExtension: $0) }
            panel.message = "Choose a digital ID file (.p12 or .pfx)"
            panel.beginSheetModal(for: window) { response in
                guard response == .OK, let url = panel.url, let data = try? Data(contentsOf: url) else { return replyHandler(nil, nil) }
                self.askPassword("Password for the digital ID “\(url.lastPathComponent)”:") { pw in
                    guard let pw else { return replyHandler(nil, nil) }
                    do { replyHandler(["id": try Signing.importP12(data, password: pw)], nil) } catch { replyHandler(nil, error.localizedDescription) }
                }
            }

        case "sign":
            guard let data = Data(base64Encoded: body["data"] as? String ?? ""), let id = body["id"] as? String else { return replyHandler(nil, "Nothing to sign") }
            // Signing with the user's digital ID is confirmed here, by the app, not by the page.
            let who = (Signing.list().first { ($0["id"] as? String) == id }?["name"] as? String) ?? "your digital ID"
            let ask = NSAlert()
            ask.messageText = "Sign “\(window.title)” as \(who)?"
            ask.informativeText = "PlanMark will sign this document with your digital ID."
            ask.addButton(withTitle: "Sign")
            ask.addButton(withTitle: "Cancel")
            ask.beginSheetModal(for: window) { answer in
            guard answer == .alertFirstButtonReturn else { return replyHandler(nil, "Cancelled") }
            DispatchQueue.global(qos: .userInitiated).async {
                let r = Result { try Signing.sign(data, id: id) }
                DispatchQueue.main.async {
                    switch r { case .success(let cms): replyHandler(["cms": cms.base64EncodedString()], nil); case .failure(let e): replyHandler(nil, e.localizedDescription) }
                }
            }
            }

        case "idCerts": // the ID's certificate and chain, and its key type (for a signature PlanMark builds)
            guard let id = body["id"] as? String else { return replyHandler(nil, "No digital ID") }
            do { replyHandler(try Signing.certs(id: id), nil) } catch { replyHandler(nil, error.localizedDescription) }

        case "signRaw": // a signature over these bytes with the ID's key (PlanMark builds the PAdES signature around it)
            guard let data = Data(base64Encoded: body["data"] as? String ?? ""), let id = body["id"] as? String else { return replyHandler(nil, "Nothing to sign") }
            // Signing with the user's digital ID is confirmed here, by the app, not by the page.
            let whoRaw = (Signing.list().first { ($0["id"] as? String) == id }?["name"] as? String) ?? "your digital ID"
            let askRaw = NSAlert()
            askRaw.messageText = "Sign “\(window.title)” as \(whoRaw)?"
            askRaw.informativeText = "PlanMark will sign this document with your digital ID."
            askRaw.addButton(withTitle: "Sign")
            askRaw.addButton(withTitle: "Cancel")
            askRaw.beginSheetModal(for: window) { answer in
                guard answer == .alertFirstButtonReturn else { return replyHandler(nil, "Cancelled") }
                DispatchQueue.global(qos: .userInitiated).async {
                    let r = Result { try Signing.signRaw(data, id: id) }
                    DispatchQueue.main.async {
                        switch r { case .success(let sig): replyHandler(["sig": sig.base64EncodedString()], nil); case .failure(let e): replyHandler(nil, e.localizedDescription) }
                    }
                }
            }

        case "verifySig":
            guard let data = Data(base64Encoded: body["data"] as? String ?? ""), let cms = Data(base64Encoded: body["cms"] as? String ?? "") else { return replyHandler(nil, "Nothing to check") }
            DispatchQueue.global(qos: .userInitiated).async {
                let r = Signing.verify(data: data, cms: cms)
                DispatchQueue.main.async { replyHandler(r, nil) }
            }

        case "tsa": // a time stamp from a time stamp server (the page can't reach one itself)
            guard let data = Data(base64Encoded: body["data"] as? String ?? "") else { return replyHandler(nil, "No time stamp request") }
            let url = body["url"] as? String ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                let r = Result { try Signing.timestamp(url: url, request: data) }
                DispatchQueue.main.async {
                    switch r { case .success(let d): replyHandler(["data": d.base64EncodedString()], nil); case .failure(let e): replyHandler(nil, e.localizedDescription) }
                }
            }

        case "certTrust": // does this certificate (with the others given) chain to a root this Mac trusts?
            let certs = (body["certs"] as? [String] ?? []).compactMap { Data(base64Encoded: $0) }
            DispatchQueue.global(qos: .userInitiated).async {
                let ok = Signing.trusted(certs)
                DispatchQueue.main.async { replyHandler(["trusted": ok], nil) }
            }

        case "copyImage": // a Snapshot, for pasting into other apps
            guard let data = Data(base64Encoded: body["b64"] as? String ?? "") else { return replyHandler(nil, "No image") }
            let pb = NSPasteboard.general
            pb.clearContents()
            pb.setData(data, forType: .png)
            if let img = NSImage(data: data), let tiff = img.tiffRepresentation { pb.setData(tiff, forType: .tiff) }
            replyHandler(pb.changeCount, nil)

        case "copyPdf": // copied pages: a PDF, and a file, for pasting into other apps or Finder
            guard let data = Data(base64Encoded: body["data"] as? String ?? "") else { return replyHandler(nil, "No PDF") }
            let name = (body["name"] as? String ?? "Pages.pdf").replacingOccurrences(of: "/", with: "-")
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("PlanMark Pages", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(name)
            try? data.write(to: url)
            let pb = NSPasteboard.general
            pb.clearContents()
            let item = NSPasteboardItem()
            item.setData(data, forType: .pdf)
            item.setString(url.absoluteString, forType: .fileURL)
            pb.writeObjects([item])
            replyHandler(pb.changeCount, nil)

        case "copyTable": // a legend as a table: tab-separated text and HTML, for Excel or Numbers
            let pb = NSPasteboard.general
            pb.clearContents()
            pb.setString(body["text"] as? String ?? "", forType: .string)
            if let html = body["html"] as? String { pb.setString(html, forType: .html) }
            replyHandler(pb.changeCount, nil)

        case "pasteboardCount": // to tell PlanMark's own copy from a newer one by another app
            replyHandler(NSPasteboard.general.changeCount, nil)

        case "pasteboardImage": // what Paste (in the right-click menu) would paste from another app
            replyHandler(Self.pasteboardInfo(), nil)

        case "fontData":
            let name = body["ps"] as? String ?? ""
            let font = CTFontCreateWithName(name as CFString, 12, nil)
            guard (CTFontCopyPostScriptName(font) as String) == name,
                  let url = CTFontCopyAttribute(font, kCTFontURLAttribute) as? URL,
                  let data = try? Data(contentsOf: url) else { return replyHandler(nil, "Font not available") }
            replyHandler(data.base64EncodedString(), nil)

        case "ocr":
            guard let data = Data(base64Encoded: body["image"] as? String ?? ""),
                  let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
                return replyHandler(nil, "Couldn't read the page image")
            }
            DispatchQueue.global(qos: .userInitiated).async {
                let result = Self.recognizeText(in: image)
                DispatchQueue.main.async { replyHandler(result.lines, result.error) }
            }

        default:
            replyHandler(nil, "Unknown command \(cmd)")
        }
    }

    // The first Vision request in a while can take a long time while macOS loads the text model,
    // so run a tiny one in the background at launch; the user's first OCR is then fast.
    private func warmUpTextRecognition() {
        DispatchQueue.global(qos: .utility).async {
            guard let ctx = CGContext(data: nil, width: 64, height: 32, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
            ctx.setFillColor(gray: 1, alpha: 1)
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 32))
            if let image = ctx.makeImage() { _ = Self.recognizeText(in: image) }
        }
    }

    // Apple Vision text recognition. Returns lines with corner points normalized to 0…1,
    // origin top-left: [{ text, conf, quad: [[x,y] bottom-left, bottom-right, top-right, top-left] }].
    static func recognizeText(in image: CGImage) -> (lines: [[String: Any]], error: String?) {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false            // drawings are full of codes and dimensions
        do {
            try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        } catch {
            return ([], error.localizedDescription)
        }
        let flip = { (p: CGPoint) -> [Double] in [Double(p.x), 1 - Double(p.y)] }
        let lines: [[String: Any]] = (request.results ?? []).compactMap { obs in
            guard let top = obs.topCandidates(1).first else { return nil }
            return ["text": top.string, "conf": top.confidence,
                    "quad": [flip(obs.bottomLeft), flip(obs.bottomRight), flip(obs.topRight), flip(obs.topLeft)]]
        }
        return (lines, nil)
    }

    private func askPassword(_ message: String, _ done: @escaping (String?) -> Void) {
        let alert = makeAlert(message)
        let field = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 340, height: 24))
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for: window) { done($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    private func askWhereToSave(name: String, type: UTType, in dir: String? = nil, _ done: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.nameFieldStringValue = name
        if let dir, !dir.isEmpty { panel.directoryURL = URL(fileURLWithPath: dir, isDirectory: true) }
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { response in
            if response == .OK, let u = panel.url { FileAccess.pick(u) }
            done(response == .OK ? panel.url : nil)
        }
    }

    // expect: the version it may replace. The file is looked at again once the new one is whole on the
    // disk, right before the swap: a coworker's save or a sync can land while it's being written.
    private func write(_ data: Data, to url: URL, expect: Any? = nil, _ reply: (Any?, String?) -> Void) {
        do {
            let fm = FileManager.default
            try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true) // e.g. a batch job's output folder
            // A read-only file (an issued drawing) isn't written over: the atomic write would swap it out
            // anyway. Otherwise the file keeps its permissions (coworkers keep their access).
            let old = try? fm.attributesOfItem(atPath: url.path)
            if old != nil, !fm.isWritableFile(atPath: url.path) {
                return reply(nil, "“\(url.lastPathComponent)” is read-only, so PlanMark didn't save over it. Use Save As for a copy.")
            }
            // Written whole to a temporary file beside it and flushed to the disk, then swapped in: a
            // power cut can't leave half a file in place of the old one.
            let tmp = url.deletingLastPathComponent().appendingPathComponent(".~\(url.lastPathComponent).\(UUID().uuidString).tmp")
            guard fm.createFile(atPath: tmp.path, contents: nil), let h = try? FileHandle(forWritingTo: tmp) else {
                return reply(nil, "PlanMark couldn't write in that folder.")
            }
            do {
                try h.write(contentsOf: data)
                try h.synchronize()
                try h.close()
                let (no, gone) = FileSafety.check(url, since: expect)
                if let no {
                    try? fm.removeItem(at: tmp)
                    return reply(nil, no)
                }
                if gone {
                    if let no = try FileSafety.putNew(tmp, at: url, or: FileSafety.absent(expect) ? FileSafety.taken(url) : FileSafety.changedText(url)) {
                        try? fm.removeItem(at: tmp)
                        return reply(nil, no)
                    }
                } else if old != nil { _ = try fm.replaceItemAt(url, withItemAt: tmp) } else { try fm.moveItem(at: tmp, to: url) }
            } catch {
                try? h.close()
                try? fm.removeItem(at: tmp)
                throw error
            }
            if let perms = old?[.posixPermissions] { try? fm.setAttributes([.posixPermissions: perms], ofItemAtPath: url.path) }
            files.noteWritten(url)
            var r: [String: Any] = ["path": url.path, "name": url.lastPathComponent]
            if let st = FileSafety.stamp(url) { r.merge(st) { a, _ in a } }
            reply(r, nil)
        } catch {
            reply(nil, error.localizedDescription)
        }
    }

    // MARK: Navigation: PlanMark's window only ever shows PlanMark (planmark://app/). A web or mail link
    // clicked in it opens in the browser or mail app; anything else goes nowhere.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == "planmark" && url.host == "app" { return decisionHandler(.allow) }
        if ["about", "blob", "data"].contains(url.scheme ?? "") && action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
        let clicked = ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") && action.navigationType == .linkActivated
        decisionHandler(.cancel)
        // (asked after WebKit has its answer: it isn't kept waiting on a dialog)
        if clicked { DispatchQueue.main.async { if FileAccess.mayOpen(url, in: webView.window) { NSWorkspace.shared.open(url) } } }
    }

    // A page that loads again starts without being told about the scrolling device (watchScrollDevice).
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        docs.first(where: { $0.web === webView })?.wheelPad = nil
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let pad = lastWheelPad, let d = docs.first(where: { $0.web === webView }), d.wheelPad == nil else { return }
        d.wheelPad = pad
        webView.evaluateJavaScript("window.__wheelPad = \(pad)", completionHandler: nil)
    }

    // MARK: alert() / confirm() / prompt() / <input type=file> from the web app

    private func makeAlert(_ message: String) -> NSAlert {
        let alert = NSAlert()
        let parts = message.components(separatedBy: "\n\n")
        alert.messageText = parts[0]
        alert.informativeText = parts.dropFirst().joined(separator: "\n\n")
        return alert
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        makeAlert(message).beginSheetModal(for: webView.window ?? window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = makeAlert(message)
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: webView.window ?? window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = makeAlert(prompt)
        // Password prompts get a secure field (dots instead of the typed text).
        let secret = prompt.range(of: "password", options: .caseInsensitive) != nil
        let field: NSTextField = secret ? NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 340, height: 24))
                                        : NSTextField(frame: NSRect(x: 0, y: 0, width: 340, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for: webView.window ?? window) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        // File inputs in the page: PDFs, pictures, markups (.bax, .fdf), spreadsheets, and PlanMark's own files
        // (tool sets, setups and toolbars, assemblies). The page checks what it gets.
        panel.allowedContentTypes = [.pdf, .png, .jpeg, .tiff, .heic, .heif, .image, .json, .xml, .commaSeparatedText]
            + ["planmarktools", "planmarksetup", "planmarkassemblies", "bax", "fdf", "xlsx"].compactMap { UTType(filenameExtension: $0) }
        panel.beginSheetModal(for: webView.window ?? window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    // MARK: Menu bar

    // The clipboard's change count, and a PDF or picture on it from another app (PNG; TIFF converted).
    static func pasteboardInfo() -> [String: Any] {
        let pb = NSPasteboard.general
        var info: [String: Any] = ["count": pb.changeCount]
        if let pdf = pb.data(forType: .pdf) { info["kind"] = "pdf"; info["b64"] = pdf.base64EncodedString() }
        else if let png = pb.data(forType: .png) { info["kind"] = "png"; info["b64"] = png.base64EncodedString() }
        else if let tiff = pb.data(forType: .tiff), let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
            info["kind"] = "png"; info["b64"] = png.base64EncodedString()
        }
        return info
    }

    // A typing box outside the page (the title box of a prompt, say) gets the usual text commands:
    // Select All, Cut, Copy, Paste, Undo and Redo work on its text instead of on the drawing.
    private func nativeTextAction(_ name: String) -> Bool {
        let map = ["selectAll": "selectAll:", "cut": "cut:", "copy": "copy:", "paste": "paste:", "undo": "undo:", "redo": "redo:"]
        // Any window that isn't a document (Save and Open panels, dialogs) gets the standard action.
        // Save panels draw their name field in another process, so it isn't an NSText here: the
        // action still reaches it through the panel.
        guard let sel = map[name], let key = NSApp.keyWindow, doc(for: key) == nil else { return false }
        NSApp.sendAction(Selector(sel), to: nil, from: nil)
        return true
    }

    @objc func editCommand(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String else { return }
        if nativeTextAction(name) { return }
        // The page decides what to paste: PlanMark's own copy, or a picture / PDF another app put on
        // the clipboard (whichever is newer; the clipboard's change count tells).
        let info: [String: Any] = name == "paste" || name == "pasteInPlace" ? Self.pasteboardInfo() : ["count": NSPasteboard.general.changeCount]
        let json = (try? JSONSerialization.data(withJSONObject: info)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        web.evaluateJavaScript("planmarkHost.edit('\(name)', \(json))") { result, _ in
            if (result as? Bool) == true { return }
            NSApp.sendAction(Selector(("\(name):")), to: nil, from: sender)
        }
    }

    // Check marks beside on/off commands, from the window in front (the page sends them as they change).
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(menuCommand(_:)), let name = item.representedObject as? String {
            item.state = (lastKey ?? docs.first)?.checks[name] == true ? .on : .off
        }
        return true
    }

    @objc func menuCommand(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String else { return }
        if nativeTextAction(name) { return }
        web.evaluateJavaScript("planmarkHost.command('\(name)')", completionHandler: nil)
    }

    private let toolsMenu = NSMenu(title: "Tools")
    private let recentMenu = NSMenu(title: "Open Recent")

    // MARK: Open Recent

    // Recent files (macOS keeps the list: files opened, and saved, in PlanMark) that are still there.
    func recentFiles() -> [URL] {
        var seen = Set<String>()
        return (savedRecents() + NSDocumentController.shared.recentDocumentURLs).filter { seen.insert($0.standardizedFileURL.path).inserted }.filter {
            ["pdf", "png", "jpg", "jpeg", "tif", "tiff", "planmarkset", "bex"].contains($0.pathExtension.lowercased()) && FileManager.default.fileExists(atPath: $0.path)
        }
    }

    // File › Open Recent is filled in each time it opens. Two files with the same name show their folder.
    func menuNeedsUpdate(_ menu: NSMenu) {
        guard menu === recentMenu else { return }
        menu.removeAllItems()
        let urls = recentFiles()
        let names = urls.map(\.lastPathComponent)
        for url in urls {
            let dup = names.filter { $0 == url.lastPathComponent }.count > 1
            let title = dup ? "\(url.lastPathComponent) — \(url.deletingLastPathComponent().lastPathComponent)" : url.lastPathComponent
            let item = NSMenuItem(title: title, action: #selector(openRecent(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = url
            item.toolTip = url.path
            let icon = NSWorkspace.shared.icon(forFile: url.path)
            icon.size = NSSize(width: 16, height: 16)
            item.image = icon
            menu.addItem(item)
        }
        if urls.isEmpty {
            let none = NSMenuItem(title: "No Recent Files", action: nil, keyEquivalent: "")
            none.isEnabled = false
            menu.addItem(none)
        }
        menu.addItem(.separator())
        let clear = NSMenuItem(title: "Clear Menu", action: #selector(clearRecent(_:)), keyEquivalent: "")
        clear.target = self
        clear.isEnabled = !urls.isEmpty
        menu.addItem(clear)
    }

    @objc func openRecent(_ sender: NSMenuItem) {
        if let url = sender.representedObject as? URL { openRecentURL(url) }
    }

    // True if it was handed to a window to open; false (and said so) if it isn't there.
    @discardableResult
    func openRecentURL(_ url: URL) -> Bool {
        guard FileManager.default.fileExists(atPath: url.path) else {
            let alert = NSAlert()
            alert.messageText = "“\(url.lastPathComponent)” can't be found."
            alert.informativeText = "It may have been moved, renamed or deleted."
            alert.runModal()
            return false
        }
        application(NSApp, open: [url])
        return true
    }

    @objc func clearRecent(_ sender: Any?) {
        UserDefaults.standard.removeObject(forKey: recentsKey)
        NSDocumentController.shared.clearRecentDocuments(sender)
    }

    // The Tools menu: every tool by category (sent by the page, so it matches the toolbar), then the rest.
    // A tool's single-letter key is shown at the right but not bound here, so typing in a box still works.
    func fillToolsMenu(_ cats: [[String: Any]]) {
        toolsMenu.removeAllItems()
        let style = NSMutableParagraphStyle()
        style.tabStops = [NSTextTab(textAlignment: .right, location: 190)]
        func tool(_ t: [String: Any]) -> NSMenuItem? {
            guard let id = t["id"] as? String, let name = t["name"] as? String else { return nil }
            let item = NSMenuItem(title: name, action: #selector(menuCommand(_:)), keyEquivalent: "")
            item.representedObject = "tool:\(id)"
            item.target = self
            if let key = t["key"] as? String, !key.isEmpty {
                item.attributedTitle = NSAttributedString(string: "\(name)\t\(key)", attributes: [
                    .font: NSFont.menuFont(ofSize: 0), .paragraphStyle: style])
            }
            return item
        }
        for cat in cats {
            let tools = (cat["tools"] as? [[String: Any]] ?? []).compactMap(tool)
            let name = cat["name"] as? String ?? ""
            if name.isEmpty { tools.forEach(toolsMenu.addItem); toolsMenu.addItem(.separator()); continue }
            let item = NSMenuItem(title: name, action: nil, keyEquivalent: "")
            let sub = NSMenu(title: name)
            tools.forEach(sub.addItem)
            item.submenu = sub
            toolsMenu.addItem(item)
        }
        if !cats.isEmpty { toolsMenu.addItem(.separator()) }
        // What was in the Document and Batch menus and isn't a page command (those are in Page).
        func cmd(_ title: String, _ name: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command, .shift]) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: #selector(menuCommand(_:)), keyEquivalent: key)
            item.keyEquivalentModifierMask = mods
            item.representedObject = name
            item.target = self
            return item
        }
        func group(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let sub = NSMenu(title: title)
            items.forEach(sub.addItem)
            item.submenu = sub
            return item
        }
        toolsMenu.addItem(cmd("Recognize Text (OCR)…", "ocr", "o"))
        toolsMenu.addItem(cmd("Flatten Markups…", "flatten", "m"))
        toolsMenu.addItem(cmd("Flatten Layers…", "flattenLayers"))
        toolsMenu.addItem(cmd("Unflatten Markups…", "unflatten", "u"))
        toolsMenu.addItem(group("Batch", [
            cmd("Batch Link…", "batchLink"),
            cmd("Batch Stamp…", "batchStamp"),
            cmd("Batch Folder…", "tool:act:insert:batch"),
            .separator(),
            cmd("Merge Markups from Copies…", "mergeMarkups"),
        ]))
        toolsMenu.addItem(.separator())
        for (title, name, key) in [("Snap to PDF", "snapPdf", NSF8FunctionKey), ("Snap to Markups", "snapMarkups", NSF7FunctionKey), ("Snap Settings…", "snapSettings", 0)] {
            let item = NSMenuItem(title: title, action: #selector(menuCommand(_:)), keyEquivalent: key == 0 ? "" : String(UnicodeScalar(key)!))
            item.keyEquivalentModifierMask = [.command, .shift]
            item.representedObject = name
            item.target = self
            toolsMenu.addItem(item)
        }
    }

    private func buildMenu() {
        let main = NSMenu()
        func submenu(_ title: String, _ items: [NSMenuItem]) {
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            item.submenu = menu
            main.addItem(item)
        }
        func cmd(_ title: String, _ name: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: #selector(menuCommand(_:)), keyEquivalent: key)
            item.keyEquivalentModifierMask = mods
            item.representedObject = name
            item.target = self
            return item
        }
        // Cut/Copy/Paste go to PlanMark first (for markups); text fields get the normal ones.
        func edit(_ title: String, _ name: String, _ key: String) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: #selector(editCommand(_:)), keyEquivalent: key)
            item.representedObject = name
            item.target = self
            return item
        }
        // A key shown at the right but handled by the page (so typing in a box keeps it): ⌥ panel keys, ⌘↩…
        func shown(_ title: String, _ name: String, _ key: String) -> NSMenuItem {
            let item = cmd(title, name)
            let style = NSMutableParagraphStyle()
            style.tabStops = [NSTextTab(textAlignment: .right, location: 230)]
            item.attributedTitle = NSAttributedString(string: "\(title)\t\(key)", attributes: [.font: NSFont.menuFont(ofSize: 0), .paragraphStyle: style])
            return item
        }
        func std(_ title: String, _ action: Selector, _ key: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = mods
            return item
        }

        submenu("PlanMark", [
            std("About PlanMark", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
            {
                let item = NSMenuItem(title: "Check for Updates…", action: #selector(Updater.checkNow(_:)), keyEquivalent: "")
                item.target = updater
                return item
            }(),
            .separator(),
            cmd("Settings…", "settings", ","),
            .separator(),
            std("Hide PlanMark", #selector(NSApplication.hide(_:)), "h"),
            std("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            std("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""),
            .separator(),
            std("Quit PlanMark", #selector(NSApplication.terminate(_:)), "q"),
        ])
        func group(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let menu = NSMenu(title: title)
            items.forEach(menu.addItem)
            item.submenu = menu
            return item
        }
        submenu("File", [
            cmd("New Blank PDF…", "newPdf", "n"),
            cmd("Open…", "open", "o"),
            {
                let item = NSMenuItem(title: "Open Recent", action: nil, keyEquivalent: "")
                recentMenu.delegate = self
                recentMenu.autoenablesItems = false
                item.submenu = recentMenu
                return item
            }(),
            cmd("Show in Finder", "reveal"),
            .separator(),
            cmd("Save", "save", "s"),
            cmd("Save As…", "saveAs", "s", [.command, .shift]),
            cmd("Previous Versions…", "versions"),
            cmd("Reduce File Size…", "reduceSize"),
            cmd("Security…", "security"),
            .separator(),
            group("Drawing Sets", [
                cmd("New Drawing Set…", "newSet"),
                cmd("Open Drawing Set…", "openSet"),
                cmd("Add Drawings to Set…", "addDrawings"),
            ]),
            group("Export", [
                cmd("Markups to CSV…", "exportCsv"),
                cmd("Excel Link (Takeoff)…", "excelLink"),
                cmd("Summary Report…", "summary"),
                cmd("Points for Survey or CAD…", "tool:act:review:points"),
                cmd("Issues…", "issues"),
                cmd("Export Set as One PDF…", "exportSet"),
                cmd("Markups File (.bax)…", "exportBax"),
                cmd("Markups as FDF (.fdf)…", "exportFdf"),
            ]),
            cmd("Import Markups (.bax, .fdf)…", "importBax"),
            .separator(),
            group("Live Session", [
                cmd("Start or Join…", "liveSession"),
                cmd("Join a Session…", "liveJoinLink"),
                cmd("Session Records…", "sessionRecords"),
            ]),
            .separator(),
            cmd("Print…", "print", "p"),
            .separator(),
            cmd("Close Tab", "closeTab", "w"),
            cmd("Reopen Closed Tab", "reopenTab", "t", [.command, .shift]),
            std("Close Window", #selector(NSWindow.performClose(_:)), "w", [.command, .shift]),
        ])
        submenu("Edit", [
            cmd("Undo", "undo", "z"),
            cmd("Redo", "redo", "z", [.command, .shift]),
            .separator(),
            edit("Cut", "cut", "x"),
            edit("Copy", "copy", "c"),
            cmd("Copy with Base Point", "copyBase", "c", [.command, .option]),
            edit("Paste", "paste", "v"),
            cmd("Paste in Place", "pasteInPlace", "v", [.command, .shift]),
            cmd("Duplicate", "duplicate", "d"),
            cmd("Multiply…", "multiply"),
            cmd("Select All", "selectAll", "a"),
            cmd("Delete", "deleteSel"),
            .separator(),
            cmd("Group", "group"),
            cmd("Ungroup", "ungroup"),
            cmd("Lock or Unlock", "lockSel"),
            cmd("Hide", "hideSel"),
            cmd("Format Painter", "formatPainter"),
            group("Markup", [
                cmd("Add to Library", "addToLibrary"),
                cmd("Set as Default Style", "setDefaultStyle"),
                cmd("Flatten Selected", "flattenSel"),
                cmd("Properties", "panel:props"),
            ]),
            .separator(),
            group("Arrange", [
                cmd("Bring to Front", "bringFront", "j", [.command, .shift]),
                cmd("Bring Forward", "bringForward", "j"),
                cmd("Send Backward", "sendBackward", "["),
                cmd("Send to Back", "sendBack", "{", [.command, .shift]),
            ]),
            group("Align", [
                cmd("Align Left", "alignLeft", "l", [.command, .option]),
                cmd("Align Center", "alignCenter", "e", [.command, .option]),
                cmd("Align Right", "alignRight", "r", [.command, .option]),
                .separator(),
                cmd("Align Top", "alignTop", "t", [.command, .option]),
                cmd("Align Middle", "alignMiddle", "m", [.command, .option]),
                cmd("Align Bottom", "alignBottom", "b", [.command, .option]),
                .separator(),
                cmd("Space Across", "distH"),
                cmd("Space Down", "distV"),
            ]),
            .separator(),
            cmd("Find…", "find", "f"),
            cmd("Find Next", "findNext", String(UnicodeScalar(NSF3FunctionKey)!), []),
            cmd("Find Previous", "findPrev", String(UnicodeScalar(NSF3FunctionKey)!), [.shift]),
            cmd("Check Spelling…", "checkSpelling", String(UnicodeScalar(NSF7FunctionKey)!), []),
            .separator(),
            cmd("Command Search…", "palette", "k"),
        ])
        submenu("View", [
            cmd("Zoom In", "zoomIn", "="),
            cmd("Zoom Out", "zoomOut", "-"),
            cmd("Fit Page", "fitPage", "9"),
            cmd("Fit Width", "fit", "0"),
            cmd("Actual Size", "actualSize", "8"),
            cmd("Zoom Box", "tool:zoombox"),
            .separator(),
            cmd("Single Page", "singlePage", "4"),
            cmd("Continuous", "continuous", "5"),
            cmd("Split View", "split", "2"),
            cmd("Sync Split View", "toggleSync"),
            shown("Present", "present", "⌘↩"),
            shown("Present from First Page", "presentStart", "⇧⌘↩"),
            .separator(),
            cmd("Fade Drawing", "fadeDrawing"),
            cmd("Markups Only", "hideDrawing"),
            cmd("Thin Lines", "thinLines"),
            cmd("Count Labels", "countLabels"),
            cmd("Draw Pages with macOS", "nativeDraw"),
            .separator(),
            cmd("Rulers", "rulers", "r"),
            cmd("Viewport Outlines", "showViewports"),
            group("Toolbar", [
                cmd("Ribbon", "layout:ribbon"),
                cmd("Mac Toolbar", "layout:mac"),
                cmd("Toolbars", "layout:bars"),
                .separator(),
                cmd("Customize Toolbars…", "customizeBars"),
                cmd("Export Toolbars…", "exportBars"),
                cmd("Import Toolbars…", "importBars"),
            ]),
            shown("Markups Table", "markupsTable", "⌥L"),
            group("Panels", [
                shown("Pages", "panel:pages", "⌥T"),
                shown("Library", "panel:tools", "⌥X"),
                cmd("Symbols", "panel:symbols"),
                shown("Bookmarks", "bookmarks", "⌥B"),
                shown("Layers", "panel:layers", "⌥Y"),
                shown("Drawing Sets", "panel:sets", "⌥2"),
                .separator(),
                shown("Details", "panel:props", "⌥P"),
                cmd("Markups", "panel:markups"),
                shown("Scales", "panel:scales", "⌥U"),
                cmd("Compare", "panel:compare"),
                shown("Form Fields", "panel:fields", "⌥Q"),
                shown("Links", "panel:links", "⌥N"),
                shown("Signatures", "panel:sigs", "⌥4"),
                shown("Search", "panel:search", "⌥1"),
                cmd("Flags", "panel:flags"),
                cmd("Stitch", "panel:stitch"),
                .separator(),
                shown("Recent Files", "panel:recent", "⌥A"),
                cmd("Sessions and Projects", "panel:projects"),
            ]),
            group("Side Bar Buttons", [
                cmd("Pages", "railBtn:pages"),
                cmd("Library", "railBtn:tools"),
                cmd("Bookmarks", "railBtn:bookmarks"),
                cmd("Symbols", "railBtn:symbols"),
                cmd("Layers", "railBtn:layers"),
                cmd("Drawing Sets", "railBtn:sets"),
                .separator(),
                cmd("Details", "railBtn:props"),
                cmd("Markups", "railBtn:markups"),
                cmd("Scales", "railBtn:scales"),
                cmd("Compare", "railBtn:compare"),
                cmd("Form Fields", "railBtn:fields"),
                cmd("Links", "railBtn:links"),
                cmd("Signatures", "railBtn:sigs"),
                cmd("Search", "railBtn:search"),
            ]),
            group("Side Bars", [
                cmd("Icons and Names", "rails:names"),
                cmd("Icons Only", "rails:icons"),
                cmd("Hidden", "rails:hidden"),
            ]),
            group("Ribbon Buttons", [
                cmd("Icons and Names", "ribbon:names"),
                cmd("Icons Only", "ribbon:icons"),
            ]),
            .separator(),
            std("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        // Everything about pages in one place (PlanDiFy's Page menu): moving between them, then adding,
        // taking out, turning, sizing, labeling and linking them.
        submenu("Page", [
            cmd("Previous Page", "prevPage", String(UnicodeScalar(NSPageUpFunctionKey)!), []),
            cmd("Next Page", "nextPage", String(UnicodeScalar(NSPageDownFunctionKey)!), []),
            cmd("Go to Page…", "goToPage", "l"),
            cmd("Back", "goBack", String(UnicodeScalar(NSLeftArrowFunctionKey)!), [.command, .option]),
            cmd("Previous Sheet in Set", "prevSheet", "[", [.command, .option]),
            cmd("Next Sheet in Set", "nextSheet", "]", [.command, .option]),
            .separator(),
            cmd("Add Pages…", "insertPage", "n", [.command, .shift]),
            cmd("Insert Pages from PDF…", "insertPdf", "i", [.command, .shift]),
            cmd("Slip Sheet…", "slipSheet"),
            cmd("Extract Pages…", "extractPages", "x", [.command, .shift]),
            cmd("Delete Pages…", "deletePages", "d", [.command, .shift]),
            cmd("Rotate Pages", "rotatePages", "r", [.command, .shift]),
            cmd("Stitch Sheets…", "tool:act:insert:stitch"),
            .separator(),
            cmd("Page Size…", "pageSize"),
            cmd("Crop with a Preset…", "cropPreset"),
            cmd("Uncrop Pages", "uncrop"),
            .separator(),
            cmd("Page Labels…", "pageLabels"),
            cmd("Headers & Footers…", "headerFooter"),
            cmd("Bates Numbering…", "batesNumbers"),
            cmd("Add Bookmark…", "addBookmark", "b"),
            cmd("Auto-link Sheet References…", "autoLink"),
            .separator(),
            cmd("Compare with Previous Revision…", "compare", "k", [.command, .shift]),
        ])
        let toolsItem = NSMenuItem(title: "Tools", action: nil, keyEquivalent: "")
        toolsItem.submenu = toolsMenu
        main.addItem(toolsItem)
        fillToolsMenu([]) // until the page sends its tool list
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(std("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
        windowMenu.addItem(std("Zoom", #selector(NSWindow.performZoom(_:)), ""))
        windowMenu.addItem(.separator())
        windowMenu.addItem(cmd("Next Document Tab", "nextTab", "\t", [.control]))
        windowMenu.addItem(cmd("Previous Document Tab", "prevTab", "\t", [.control, .shift]))
        let merge = NSMenuItem(title: "Merge All Windows", action: #selector(mergeWindows(_:)), keyEquivalent: "")
        merge.target = self
        windowMenu.addItem(merge)
        let windowItem = NSMenuItem(title: "Window", action: nil, keyEquivalent: "")
        windowItem.submenu = windowMenu
        main.addItem(windowItem)
        NSApp.windowsMenu = windowMenu

        let helpMenu = NSMenu(title: "Help")
        helpMenu.addItem(cmd("Keyboard Shortcuts", "shortcuts", "/"))
        helpMenu.addItem(cmd("Command Search…", "palette"))
        helpMenu.addItem(cmd("What's New in PlanMark", "whatsNew"))
        helpMenu.addItem(NSMenuItem.separator())
        helpMenu.addItem(cmd("Report a Bug…", "reportBug"))
        helpMenu.addItem(cmd("Suggest a Feature…", "suggestFeature"))
        let helpItem = NSMenuItem(title: "Help", action: nil, keyEquivalent: "")
        helpItem.submenu = helpMenu
        main.addItem(helpItem)
        NSApp.helpMenu = helpMenu

        NSApp.mainMenu = main
    }
}

// MARK: Backups and recovery copies

// Keeps PlanMark's safety copies in ~/Library/Application Support/PlanMark:
//  Recovery/<id>.pdf + .json  autosaved copies of documents with unsaved changes
//  Backups/<name> - <hash>/   the file as it was before each save over it (the newest 5, plus the
//                             first of each day for 14 days; at most one per 10 minutes while
//                             only PlanMark has been saving it)
// Digital IDs (certificate + private key) from the Keychain, and CMS signatures for PDF signing.
// An ID is identified by its certificate's SHA-1 fingerprint.
enum Signing {
    struct Failure: LocalizedError { let errorDescription: String?; init(_ s: String) { errorDescription = s } }
    private static let madeHere = "planmarkDigitalIDs" // IDs PlanMark created or imported

    static func fingerprint(_ cert: SecCertificate) -> String {
        Insecure.SHA1.hash(data: SecCertificateCopyData(cert) as Data).map { String(format: "%02x", $0) }.joined()
    }

    static func identities() -> [(SecIdentity, SecCertificate)] {
        let q: [CFString: Any] = [kSecClass: kSecClassIdentity, kSecMatchLimit: kSecMatchLimitAll, kSecReturnRef: true]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [SecIdentity] else { return [] }
        return items.compactMap { id in
            var cert: SecCertificate?
            return SecIdentityCopyCertificate(id, &cert) == errSecSuccess && cert != nil ? (id, cert!) : nil
        }
    }

    private static func nameParts(_ v: Any?) -> [String: String] {
        var out: [String: String] = [:]
        for case let e as [CFString: Any] in (v as? [Any]) ?? [] {
            if let label = e[kSecPropertyKeyLabel] as? String, let value = e[kSecPropertyKeyValue] as? String, out[label] == nil { out[label] = value }
        }
        return out
    }

    static func info(_ cert: SecCertificate) -> [String: Any] {
        let keys = [kSecOIDX509V1ValidityNotAfter, kSecOIDX509V1IssuerName, kSecOIDX509V1SubjectName] as CFArray
        let vals = (SecCertificateCopyValues(cert, keys, nil) as? [CFString: [CFString: Any]]) ?? [:]
        let subject = nameParts(vals[kSecOIDX509V1SubjectName]?[kSecPropertyKeyValue])
        let issuer = nameParts(vals[kSecOIDX509V1IssuerName]?[kSecPropertyKeyValue])
        var expires: Double? = nil
        if let n = vals[kSecOIDX509V1ValidityNotAfter]?[kSecPropertyKeyValue] as? NSNumber { expires = (n.doubleValue + kCFAbsoluteTimeIntervalSince1970) * 1000 }
        var cn: CFString?
        SecCertificateCopyCommonName(cert, &cn)
        var emails: CFArray?
        SecCertificateCopyEmailAddresses(cert, &emails)
        let selfSigned = SecCertificateCopyNormalizedIssuerSequence(cert).map { $0 as Data } == SecCertificateCopyNormalizedSubjectSequence(cert).map { $0 as Data }
        let id = fingerprint(cert)
        var out: [String: Any] = ["id": id, "name": (cn as String?) ?? (SecCertificateCopySubjectSummary(cert) as String?) ?? "", "email": (emails as? [String])?.first ?? "",
                "org": subject[kSecOIDOrganizationName as String] ?? "", "issuer": issuer[kSecOIDCommonName as String] ?? issuer[kSecOIDOrganizationName as String] ?? "",
                "selfSigned": selfSigned, "planmark": (UserDefaults.standard.stringArray(forKey: madeHere) ?? []).contains(id)]
        if let expires { out["expires"] = expires }
        return out
    }

    // IDs that can sign: still valid, and not one of the system's own (Apple device and service IDs).
    static func list() -> [[String: Any]] {
        let now = Date().timeIntervalSince1970 * 1000
        var seen = Set<String>()
        return identities().map { info($0.1) }.filter { i in
            let name = i["name"] as? String ?? ""
            guard let id = i["id"] as? String, !seen.contains(id) else { return false }
            seen.insert(id)
            if let exp = i["expires"] as? Double, exp < now { return false }
            if name.hasPrefix("com.apple.") || name.hasPrefix("Apple ") || name.range(of: "^[0-9A-Fa-f-]{20,}$", options: .regularExpression) != nil { return false }
            return !name.isEmpty
        }
    }

    private static func remember(_ cert: SecCertificate) -> String {
        let id = fingerprint(cert)
        var ids = UserDefaults.standard.stringArray(forKey: madeHere) ?? []
        if !ids.contains(id) { ids.append(id); UserDefaults.standard.set(ids, forKey: madeHere) }
        return id
    }

    // Adds a .p12/.pfx (certificate and private key) to the login keychain.
    static func importP12(_ data: Data, password: String) throws -> String {
        var items: CFArray?
        let st = SecPKCS12Import(data as CFData, [kSecImportExportPassphrase: password] as CFDictionary, &items)
        if st == errSecAuthFailed || st == -25264 { throw Failure("That password isn't right for this digital ID.") }
        guard st == errSecSuccess, let first = (items as? [[CFString: Any]])?.first, let any = first[kSecImportItemIdentity] else {
            throw Failure("Couldn't add the digital ID (\(SecCopyErrorMessageString(st, nil) as String? ?? "error \(st)")).")
        }
        let identity = any as! SecIdentity
        var cert: SecCertificate?
        SecIdentityCopyCertificate(identity, &cert)
        guard let cert else { throw Failure("The digital ID has no certificate.") }
        return remember(cert)
    }

    // A new self-signed ID (made with the system's openssl), added to the login keychain.
    static func create(name: String, email: String, org: String, years: Int) throws -> String {
        // A folder only this user can open; and the key in it is written encrypted, never in the clear.
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("planmark-id-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: tmp) } // the key file never stays on disk
        let clean = { (s: String) in s.replacingOccurrences(of: "[/\\\\=,+]", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces) }
        var subj = "/CN=\(clean(name).isEmpty ? NSFullUserName() : clean(name))"
        if !clean(org).isEmpty { subj += "/O=\(clean(org))" }
        if !clean(email).isEmpty { subj += "/emailAddress=\(clean(email))" }
        let pass = UUID().uuidString
        func run(_ args: [String]) throws {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
            p.arguments = args
            p.environment = ["PMPW": pass]
            let err = Pipe()
            p.standardError = err
            p.standardOutput = FileHandle.nullDevice
            try p.run()
            p.waitUntilExit()
            if p.terminationStatus != 0 {
                throw Failure("Couldn't create the digital ID: \(String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "")")
            }
        }
        let key = tmp.appendingPathComponent("key.pem").path, crt = tmp.appendingPathComponent("cert.pem").path, p12 = tmp.appendingPathComponent("id.p12").path
        try run(["req", "-x509", "-newkey", "rsa:2048", "-passout", "env:PMPW", "-keyout", key, "-out", crt, "-days", "\(max(1, years) * 365)", "-sha256", "-subj", subj,
                 "-addext", "keyUsage=critical,digitalSignature,nonRepudiation"])
        try run(["pkcs12", "-export", "-inkey", key, "-passin", "env:PMPW", "-in", crt, "-out", p12, "-passout", "env:PMPW", "-name", clean(name)])
        return try importP12(try Data(contentsOf: URL(fileURLWithPath: p12)), password: pass)
    }

    // A detached CMS signature (SHA-256, signing time, the signer's certificate chain) over `data`.
    // macOS may ask to allow PlanMark to use the key.
    static func sign(_ data: Data, id: String) throws -> Data {
        guard let identity = identities().first(where: { fingerprint($0.1) == id })?.0 else { throw Failure("That digital ID isn't in the Keychain any more.") }
        return try sign(data, identity: identity)
    }

    static func sign(_ data: Data, identity: SecIdentity) throws -> Data {
        var encoder: CMSEncoder?
        guard CMSEncoderCreate(&encoder) == errSecSuccess, let enc = encoder else { throw Failure("Couldn't start signing.") }
        var st = CMSEncoderAddSigners(enc, identity)
        if st == errSecSuccess { st = CMSEncoderSetHasDetachedContent(enc, true) }
        if st == errSecSuccess { st = CMSEncoderSetSignerAlgorithm(enc, kCMSEncoderDigestAlgorithmSHA256) }
        if st == errSecSuccess { st = CMSEncoderAddSignedAttributes(enc, .attrSigningTime) }
        if st == errSecSuccess { st = CMSEncoderSetCertificateChainMode(enc, .chain) }
        if st == errSecSuccess { st = data.withUnsafeBytes { CMSEncoderUpdateContent(enc, $0.baseAddress!, data.count) } }
        var out: CFData?
        if st == errSecSuccess { st = CMSEncoderCopyEncodedContent(enc, &out) }
        guard st == errSecSuccess, let out else {
            if st == errSecUserCanceled || st == errSecAuthFailed { throw Failure("Signing was cancelled.") }
            throw Failure("Couldn't sign (\(SecCopyErrorMessageString(st, nil) as String? ?? "error \(st)")).")
        }
        return out as Data
    }

    // The ID's certificate, then its chain up to (not including) the root, and its key type.
    static func certs(id: String) throws -> [String: Any] {
        guard let cert = identities().first(where: { fingerprint($0.1) == id })?.1 else { throw Failure("That digital ID isn't in the Keychain any more.") }
        var chain = [cert]
        var trust: SecTrust?
        if SecTrustCreateWithCertificates(cert, SecPolicyCreateBasicX509(), &trust) == errSecSuccess, let trust {
            _ = SecTrustEvaluateWithError(trust, nil) // (builds the chain, trusted or not)
            if let all = SecTrustCopyCertificateChain(trust) as? [SecCertificate], !all.isEmpty { chain = all }
        }
        // The root (self-signed) is left out: whoever checks has it already. A chain that stops short of
        // its root (one that's in Adobe's trust list but not this Mac's) keeps every certificate it has.
        if chain.count > 1, let last = chain.last,
           let subj = SecCertificateCopyNormalizedSubjectSequence(last) as Data?, let iss = SecCertificateCopyNormalizedIssuerSequence(last) as Data?, subj == iss {
            chain.removeLast()
        }
        var ec = false
        if let key = SecCertificateCopyKey(cert), let attrs = SecKeyCopyAttributes(key) as? [CFString: Any] {
            ec = (attrs[kSecAttrKeyType] as? String) == (kSecAttrKeyTypeECSECPrimeRandom as String)
        }
        return ["certs": chain.map { (SecCertificateCopyData($0) as Data).base64EncodedString() }, "alg": ec ? "ec" : "rsa"]
    }

    // A signature (SHA-256; PKCS#1 v1.5 for RSA, DER for EC) over `data` with the ID's private key.
    // macOS may ask to allow PlanMark to use the key.
    static func signRaw(_ data: Data, id: String) throws -> Data {
        guard let pair = identities().first(where: { fingerprint($0.1) == id }) else { throw Failure("That digital ID isn't in the Keychain any more.") }
        let (identity, cert) = pair
        var key: SecKey?
        guard SecIdentityCopyPrivateKey(identity, &key) == errSecSuccess, let key else { throw Failure("Couldn't use the digital ID's key.") }
        var ec = false
        if let pub = SecCertificateCopyKey(cert), let attrs = SecKeyCopyAttributes(pub) as? [CFString: Any] {
            ec = (attrs[kSecAttrKeyType] as? String) == (kSecAttrKeyTypeECSECPrimeRandom as String)
        }
        var err: Unmanaged<CFError>?
        guard let sig = SecKeyCreateSignature(key, ec ? .ecdsaSignatureMessageX962SHA256 : .rsaSignatureMessagePKCS1v15SHA256, data as CFData, &err) as Data? else {
            let e = err?.takeRetainedValue()
            if let e, CFErrorGetCode(e) == Int(errSecUserCanceled) || CFErrorGetCode(e) == Int(errSecAuthFailed) { throw Failure("Signing was cancelled.") }
            throw Failure("Couldn't sign (\(e.map { CFErrorCopyDescription($0) as String } ?? "error")).")
        }
        return sig
    }

    // Sends a time stamp request (RFC 3161) and returns the server's answer. The answer is checked by
    // the page (it's signed by the server, so a plain http address is fine, as Acrobat uses too).
    // curl is used rather than URLSession, which refuses plain http addresses in an app.
    static func timestamp(url: String, request: Data) throws -> Data {
        guard let u = URL(string: url), ["http", "https"].contains(u.scheme?.lowercased() ?? "") else {
            throw Failure("The time stamp server's address should start with http:// or https://.")
        }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("planmark-tsq-\(UUID().uuidString)")
        try request.write(to: tmp)
        defer { try? FileManager.default.removeItem(at: tmp) }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        p.arguments = ["-sS", "-f", "-m", "30", "-H", "Content-Type: application/timestamp-query", "--data-binary", "@\(tmp.path)", u.absoluteString]
        let out = Pipe(), err = Pipe()
        p.standardOutput = out
        p.standardError = err
        try p.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        if p.terminationStatus != 0 {
            let why = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            throw Failure(p.terminationStatus == 28 ? "The time stamp server didn't answer in time." : "Couldn't reach the time stamp server (\(why.replacingOccurrences(of: "curl: ", with: ""))).")
        }
        return data
    }

    // Whether the first certificate (a time stamp authority's) chains, through the others, to a root
    // this Mac trusts.
    static func trusted(_ ders: [Data]) -> Bool {
        let certs = ders.compactMap { SecCertificateCreateWithData(nil, $0 as CFData) }
        guard !certs.isEmpty else { return false }
        var trust: SecTrust?
        guard SecTrustCreateWithCertificates(certs as CFArray, SecPolicyCreateBasicX509(), &trust) == errSecSuccess, let trust else { return false }
        return SecTrustEvaluateWithError(trust, nil)
    }

    // Is the signature intact for these bytes, and is the signer's certificate trusted by this Mac?
    static func verify(data: Data, cms: Data) -> [String: Any] {
        var decoder: CMSDecoder?
        guard CMSDecoderCreate(&decoder) == errSecSuccess, let dec = decoder else { return ["intact": false, "error": "Couldn't read the signature"] }
        var st = cms.withUnsafeBytes { CMSDecoderUpdateMessage(dec, $0.baseAddress!, cms.count) }
        if st == errSecSuccess { st = CMSDecoderSetDetachedContent(dec, data as CFData) }
        if st == errSecSuccess { st = CMSDecoderFinalizeMessage(dec) }
        guard st == errSecSuccess else { return ["intact": false, "error": "The signature is damaged"] }
        // A signature carrying its own content would be checked against that, not this PDF's bytes.
        // (Decoded on its own, without the PDF's bytes: any content it carries shows up.)
        var probe: CMSDecoder?
        if CMSDecoderCreate(&probe) == errSecSuccess, let pd = probe {
            var ps = cms.withUnsafeBytes { CMSDecoderUpdateMessage(pd, $0.baseAddress!, cms.count) }
            if ps == errSecSuccess { ps = CMSDecoderFinalizeMessage(pd) }
            var inside: CFData?
            if ps == errSecSuccess, CMSDecoderCopyContent(pd, &inside) == errSecSuccess, let inside, CFDataGetLength(inside) > 0 {
                return ["intact": false, "error": "The signature isn't over this document's content"]
            }
        }
        var status = CMSSignerStatus.unsigned
        var trust: SecTrust?
        var certResult: OSStatus = 0
        // Trust: a chain to a root this Mac trusts, and (asked online when it can be) not revoked.
        let policies = [SecPolicyCreateBasicX509(), SecPolicyCreateRevocation(kSecRevocationUseAnyAvailableMethod)!] as CFArray
        st = CMSDecoderCopySignerStatus(dec, 0, policies, false, &status, &trust, &certResult)
        var r: [String: Any] = ["intact": st == errSecSuccess && status == .valid]
        if status == .invalidSignature { r["error"] = "The document was changed after it was signed" }
        var cert: SecCertificate?
        if CMSDecoderCopySignerCert(dec, 0, &cert) == errSecSuccess, let cert {
            r.merge(info(cert).filter { ["name", "email", "org", "issuer", "expires", "selfSigned"].contains($0.key) }) { a, _ in a }
            r["signer"] = r.removeValue(forKey: "name")
            if trust == nil { SecTrustCreateWithCertificates(cert, policies, &trust) }
        }
        if let trust {
            var err: CFError?
            let ok = SecTrustEvaluateWithError(trust, &err)
            r["trusted"] = ok
            if !ok, let err, CFErrorGetCode(err) == Int(errSecCertificateRevoked) { r["revoked"] = true }
        } else { r["trusted"] = false }
        var t: CFAbsoluteTime = 0
        if CMSDecoderCopySignerSigningTime(dec, 0, &t) == errSecSuccess { r["time"] = (t + kCFAbsoluteTimeIntervalSince1970) * 1000 }
        return r
    }
}

// Draws PDF pages into bitmaps and writes them as PNG, JPEG or one multi-page TIFF, with the dpi recorded
// in the files (so a sheet reopened in PlanMark comes back at its real size).
enum ImageExport {
    static func write(_ doc: PDFDocument, sizes: [(Int, Int, Int)], format: String, to urls: [URL]) -> String? {
        let type = (format == "jpg" ? UTType.jpeg : format == "tiff" ? UTType.tiff : UTType.png).identifier as CFString
        var dest: CGImageDestination?
        for i in 0..<doc.pageCount {
            guard let page = doc.page(at: i) else { continue }
            let (w, h, dpi) = i < sizes.count ? sizes[i] : (0, 0, 72)
            guard let image = render(page, width: w, height: h) else { return "Couldn't draw page \(i + 1) (it may be too large)." }
            if format == "tiff" {
                if dest == nil { dest = CGImageDestinationCreateWithURL(urls[0] as CFURL, type, doc.pageCount, nil) }
            } else {
                dest = CGImageDestinationCreateWithURL(urls[i] as CFURL, type, 1, nil)
            }
            guard let dest else { return "Couldn't create the file." }
            var props: [CFString: Any] = [kCGImagePropertyDPIWidth: dpi, kCGImagePropertyDPIHeight: dpi]
            if format == "jpg" { props[kCGImageDestinationLossyCompressionQuality] = 0.9 }
            if format == "tiff" { props[kCGImagePropertyTIFFDictionary] = [kCGImagePropertyTIFFCompression: 5] } // LZW
            CGImageDestinationAddImage(dest, image, props as CFDictionary)
            if format != "tiff", !CGImageDestinationFinalize(dest) { return "Couldn't write \(urls[i].lastPathComponent)." }
        }
        if format == "tiff", let dest, !CGImageDestinationFinalize(dest) { return "Couldn't write \(urls[0].lastPathComponent)." }
        return nil
    }

    // The page as shown (crop box, page rotation applied) on a white background.
    static func render(_ page: PDFPage, width: Int, height: Int) -> CGImage? {
        let box = page.bounds(for: .cropBox)
        let rot = ((page.rotation % 360) + 360) % 360
        let pw = rot % 180 == 0 ? box.width : box.height
        guard width > 0, height > 0, pw > 0,
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.interpolationQuality = .high
        let s = CGFloat(width) / pw
        ctx.scaleBy(x: s, y: s)
        page.draw(with: .cropBox, to: ctx) // applies the page's rotation
        return ctx.makeImage()
    }
}

final class FileSafety {
    let root: URL
    var recovery: URL { root.appendingPathComponent("Recovery", isDirectory: true) }
    var backupRoot: URL { root.appendingPathComponent("Backups", isDirectory: true) }
    private var written: [String: Date] = [:]   // path -> modification date of our last write
    private var recoveryIds = Set<String>()     // recovery copies written by this run
    private let fm = FileManager.default

    init() {
        root = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PlanMark", isDirectory: true)
    }

    enum Same { case no, yes, unsure }
    /// Whether a file that was picked is the one named, also through a link or in other capitals. Unsure: there's a file
    /// where it was picked, and the one named can't be looked at just now.
    static func sameFile(_ a: URL, _ b: URL) -> Same {
        let (x, y) = (FileAccess.canon(a), FileAccess.canon(b))
        if x.path == y.path { return .yes }
        let (here, there) = (look(x), look(y))
        if here == "missing" || (here == "there" && there == "missing") { return .no }
        guard let i = try? x.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier,
              let j = try? y.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier else { return .unsure }
        return i.isEqual(j) ? .yes : .no
    }

    static func stamp(_ url: URL) -> [String: Any]? {
        guard let a = try? FileManager.default.attributesOfItem(atPath: url.path), let d = a[.modificationDate] as? Date else { return nil }
        return ["mtime": (d.timeIntervalSince1970 * 1000).rounded(), "size": (a[.size] as? NSNumber)?.intValue ?? 0]
    }
    /// "there"; "missing", for sure: its disk answers, and the file isn't on it; or "unreachable" (a server or drive
    /// that's off, or a folder this user may not look in).
    static func look(_ url: URL) -> String {
        do { _ = try FileManager.default.attributesOfItem(atPath: url.path); return "there" } catch let e as CocoaError where e.code == .fileReadNoSuchFile || e.code == .fileNoSuchFile {
            // (a disk or server that was let go takes its folder in /Volumes with it)
            let parts = url.pathComponents
            return parts.count > 2 && parts[1] == "Volumes" && !FileManager.default.fileExists(atPath: "/Volumes/\(parts[2])") ? "unreachable" : "missing"
        } catch { return "unreachable" }
    }

    // Why the file can't be written over, if it isn't the version the page expects to replace any more
    // (nil: it is, or the page didn't say which), or can't be looked at just now. gone: there's none for sure, and it's
    // only to be made anew, never over one that turns up.
    // expect: { mtime, size }, with sha256: also what's in it. Or { absent: true }: a new file, never over one.
    static func changed(_ url: URL, since expect: Any?) -> String? { check(url, since: expect).no }
    static func check(_ url: URL, since expect: Any?) -> (no: String?, gone: Bool) {
        guard let ex = expect as? [String: Any] else { return (nil, false) }
        let none = absent(expect)
        if !none, let want = ex["sha256"] as? String {
            let has = (try? Data(contentsOf: url)).map { SHA256.hash(data: $0).map { String(format: "%02x", $0) }.joined() }
            if has != want.lowercased() { return ("“\(url.lastPathComponent)” was changed on disk just now (by a coworker or OneDrive), so nothing was written. Save again to choose what to do.", false) }
        }
        let (mt, sz) = ((ex["mtime"] as? NSNumber)?.doubleValue, (ex["size"] as? NSNumber)?.doubleValue)
        if !none, mt == nil || sz == nil { return (nil, false) }
        guard let now = stamp(url) else {
            return look(url) == "missing" ? (nil, true) : ("PlanMark can't check “\(url.lastPathComponent)” just now, so nothing was written: its folder or drive may be out of reach. Save again in a moment, or use Save As.", false)
        }
        if none { return (taken(url), false) }
        if let mt, let sz, let nm = (now["mtime"] as? NSNumber)?.doubleValue, let ns = (now["size"] as? NSNumber)?.doubleValue,
           abs(nm - mt) <= 1, ns == sz { return (nil, false) }
        return (changedText(url), false)
    }
    static func changedText(_ url: URL) -> String {
        let what = "“\(url.lastPathComponent)” was changed on disk just now"
        if url.pathExtension.lowercased() == "xlsx" { return what + "." } // (a linked workbook: the page reads it again first)
        return what + " (by a coworker or OneDrive), so nothing was written. Save again to choose what to do."
    }
    /// Only where there's no file, as the disk itself sees to: one that came back just now (a sync) stays as it is, and
    /// then the answer is `no`. tmp is gone once it's in.
    static func putNew(_ tmp: URL, at url: URL, or no: String) throws -> String? {
        if renamex_np(tmp.path, url.path, UInt32(RENAME_EXCL)) == 0 { return nil }
        let why = errno
        if why == EEXIST { return no }
        guard why == ENOTSUP || why == EINVAL else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(why)) }
        // (a server or drive that can't do that by renaming: written under a name that must be new)
        do { try Data(contentsOf: tmp).write(to: url, options: .withoutOverwriting) } catch let e as CocoaError where e.code == .fileWriteFileExists { return no }
        try? FileManager.default.removeItem(at: tmp)
        return nil
    }
    static func absent(_ expect: Any?) -> Bool { (expect as? [String: Any])?["absent"] as? Bool == true }
    static func taken(_ url: URL) -> String { "There's a file called “\(url.lastPathComponent)” there already, so nothing was written." }
    private func modDate(_ url: URL) -> Date? { (try? fm.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date }

    func noteWritten(_ url: URL) { written[url.path] = modDate(url) }

    // MARK: backups

    private func backupDir(_ url: URL) -> URL {
        let hash = SHA256.hash(data: Data(url.path.utf8)).map { String(format: "%02x", $0) }.joined().prefix(10)
        return backupRoot.appendingPathComponent("\(url.deletingPathExtension().lastPathComponent) - \(hash)", isDirectory: true)
    }

    func backups(for url: URL) -> [(url: URL, date: Date, size: Int)] {
        let dir = backupDir(url)
        let items = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey])) ?? []
        return items.filter { $0.lastPathComponent != "source.txt" && !$0.lastPathComponent.hasPrefix(".") }.compactMap { u in
            let v = try? u.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
            guard let d = v?.contentModificationDate else { return nil }
            return (u, d, v?.fileSize ?? 0)
        }.sorted { $0.date > $1.date }
    }

    func backUp(_ url: URL, force: Bool) {
        guard fm.fileExists(atPath: url.path) else { return }
        let have = backups(for: url)
        let ours = written[url.path] != nil && written[url.path] == modDate(url)
        if let newest = have.first, ours, !force, Date().timeIntervalSince(newest.date) < 600 { return }
        let dir = backupDir(url)
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try url.path.write(to: dir.appendingPathComponent("source.txt"), atomically: true, encoding: .utf8)
            let f = DateFormatter()
            f.dateFormat = "yyyy-MM-dd HH.mm.ss"
            let stem = "\(url.deletingPathExtension().lastPathComponent) \(f.string(from: Date()))"
            var dest = dir.appendingPathComponent("\(stem).\(url.pathExtension)")
            var k = 2
            while fm.fileExists(atPath: dest.path) { dest = dir.appendingPathComponent("\(stem) (\(k)).\(url.pathExtension)"); k += 1 } // two in one second
            // Copied whole to a hidden temporary name, then renamed: a full disk or a failed copy never
            // leaves a damaged file looking like a good previous version.
            let tmp = dir.appendingPathComponent(".\(UUID().uuidString).tmp")
            do { try fm.copyItem(at: url, to: tmp); try fm.moveItem(at: tmp, to: dest) } catch { try? fm.removeItem(at: tmp); throw error }
            try fm.setAttributes([.modificationDate: Date()], ofItemAtPath: dest.path) // dated when the backup was made
            prune(have: backups(for: url))
        } catch {
            NSLog("PlanMark: backup of \(url.path) failed: \(error)")
        }
    }

    private func prune(have: [(url: URL, date: Date, size: Int)]) {
        var keep = Set(have.prefix(5).map(\.url))
        var days = Set<String>()
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        for b in have.reversed() where Date().timeIntervalSince(b.date) < 14 * 86400 {
            if days.insert(f.string(from: b.date)).inserted { keep.insert(b.url) } // first of each day
        }
        for b in have where !keep.contains(b.url) { try? fm.removeItem(at: b.url) }
    }

    func pruneAllBackups() {
        DispatchQueue.global(qos: .utility).async {
            let dirs = (try? self.fm.contentsOfDirectory(at: self.backupRoot, includingPropertiesForKeys: nil)) ?? []
            for dir in dirs {
                guard let src = try? String(contentsOf: dir.appendingPathComponent("source.txt"), encoding: .utf8) else { continue }
                self.prune(have: self.backups(for: URL(fileURLWithPath: src)))
            }
        }
    }

    // MARK: recovery copies

    private func safeId(_ id: String) -> String { String(id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }.prefix(64)) }

    // Recovery copies are written and deleted one after another on a queue of their own, off the
    // main thread (which also moves the pages on screen), in the order they were asked for.
    private let recoveryQueue = DispatchQueue(label: "PlanMark.recovery", qos: .utility)

    // done(nil) once written, or done(the reason it couldn't be), on the main thread.
    func saveRecovery(id: String, base64: String, meta: [String: Any], done: @escaping (String?) -> Void) {
        let id = safeId(id)
        guard !id.isEmpty else { return done(nil) }
        recoveryIds.insert(id) // (now: quitting while it's being written still deletes it, see discardRecoveryFromThisRun)
        var meta = meta
        meta["pid"] = Int(getpid()) // whose copy it is: a PlanMark still running isn't "crashed"
        let dir = recovery
        recoveryQueue.async { [fm] in
            var failed: String?
            if let data = Data(base64Encoded: base64) {
                do {
                    try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                    let pdf = dir.appendingPathComponent("\(id).pdf"), json = dir.appendingPathComponent("\(id).json")
                    let info = try JSONSerialization.data(withJSONObject: meta)
                    // A document's first copy: what it is goes first, so a stop between the two can't leave a
                    // PDF nobody finds. After that the PDF first: the date never says more than the PDF has.
                    if !fm.fileExists(atPath: json.path) { try info.write(to: json, options: .atomic) }
                    try data.write(to: pdf, options: .atomic)
                    try info.write(to: json, options: .atomic)
                } catch { failed = error.localizedDescription }
            } else { failed = "No data" }
            DispatchQueue.main.async { done(failed) }
        }
    }

    func deleteRecovery(id: String) {
        let id = safeId(id)
        recoveryIds.remove(id)
        let dir = recovery
        recoveryQueue.async { [fm] in
            try? fm.removeItem(at: dir.appendingPathComponent("\(id).pdf"))
            try? fm.removeItem(at: dir.appendingPathComponent("\(id).json"))
        }
    }

    // (on quitting: waits for copies still being written, and for their deletion)
    func discardRecoveryFromThisRun() {
        recoveryIds.forEach(deleteRecovery)
        recoveryQueue.sync {}
    }

    // PlanMark stopped in the middle of writing a copy: the unfinished file it leaves ("<id>.pdf.sb-…", the
    // system's name for it) is of no use and holds a drawing. (Not a new one: another PlanMark may be writing it.)
    private func clearUnfinished() {
        let dir = recovery
        recoveryQueue.async { [fm] in
            for f in (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
                let name = f.lastPathComponent
                guard name.contains(".pdf.sb-") || name.contains(".json.sb-"),
                      let at = (try? f.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate,
                      Date().timeIntervalSince(at) > 600 else { continue }
                try? fm.removeItem(at: f)
            }
        }
    }

    func recoveryList() -> [(id: String, url: URL, meta: [String: Any])] {
        clearUnfinished()
        let items = (try? fm.contentsOfDirectory(at: recovery, includingPropertiesForKeys: nil)) ?? []
        return items.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap { j in
            let id = j.deletingPathExtension().lastPathComponent
            let pdf = recovery.appendingPathComponent("\(id).pdf")
            guard fm.fileExists(atPath: pdf.path), let d = try? Data(contentsOf: j),
                  let meta = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return nil }
            // Another PlanMark's, still running (the number checked to be a PlanMark: after a restart it can
            // belong to any program).
            if let pid = meta["pid"] as? Int, pid != Int(getpid()), kill(pid_t(pid), 0) == 0,
               let mine = Bundle.main.bundleIdentifier, let other = NSRunningApplication(processIdentifier: pid_t(pid)), other.bundleIdentifier == mine { return nil }
            return (id, pdf, meta)
        }
    }
}

// "PlanMark --mcp": started by an AI app (Claude) to reach PlanMark. No window: see mcp.swift.
if CommandLine.arguments.contains("--mcp") { McpRelay.run() }
// "PlanMark --render-worker": a page-drawing helper (PDFium), started by PlanMark itself. See pdfium.swift.
if CommandLine.arguments.contains("--render-worker") { RenderWorker.run() }

// A page-drawing helper that has quit must not take PlanMark with it: writing to its pipe then
// fails with an error (handled in pdfium.swift) instead of a SIGPIPE that ends the app.
signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
