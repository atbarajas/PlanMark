// PlanMark for AI apps (Claude): the Model Context Protocol link. See src/mcp.js.
//
// Two halves:
//  - McpBridge, inside the running app: listens on 127.0.0.1 (a random port, written with a secret
//    token to Application Support/PlanMark/mcp.json, readable only by you) and hands each message to
//    the PlanMark page in front, which answers it.
//  - McpRelay, "PlanMark --mcp": what the Claude app starts. It speaks MCP over stdin/stdout and passes
//    each line to the bridge, starting PlanMark first if it isn't running. No window, no Dock icon.
// Nothing leaves this computer.

import Cocoa
import Network
import WebKit

enum McpFiles {
    static var dir: URL { FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PlanMark", isDirectory: true) }
    static var info: URL { dir.appendingPathComponent("mcp.json") }
    static var home: URL { FileManager.default.homeDirectoryForCurrentUser }
    static var claudeConfig: URL { FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Claude/claude_desktop_config.json") }
}

final class McpBridge {
    private var listener: NWListener?
    private let token = (0..<4).map { _ in String(UInt64.random(in: 0...UInt64.max), radix: 36) }.joined()
    private var conns: [ObjectIdentifier: NWConnection] = [:]
    /// The page that answers: the PlanMark window in front, once its page is ready.
    var target: () -> DocWindow? = { nil }
    var version = "0"
    private(set) var port: UInt16 = 0
    var clients: Int { conns.count }

    func start() {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        params.allowLocalEndpointReuse = true
        guard let l = try? NWListener(using: params) else { return }
        listener = l
        l.stateUpdateHandler = { [weak self] st in
            guard let self, case .ready = st, let p = l.port?.rawValue else { return }
            self.port = p
            self.writeInfo()
        }
        l.newConnectionHandler = { [weak self] c in self?.accept(c) }
        l.start(queue: .main)
    }

    func stop() {
        listener?.cancel()
        conns.values.forEach { $0.cancel() }
        // Only our own file: another PlanMark (a second copy) may have written its own since.
        if let d = try? Data(contentsOf: McpFiles.info), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
           (j["pid"] as? Int) == Int(getpid()) {
            try? FileManager.default.removeItem(at: McpFiles.info)
        }
    }

    // Written to a new file only this user can read (created that way, not changed after), then
    // renamed into place, so it's never readable by others nor half written.
    private func writeInfo() {
        try? FileManager.default.createDirectory(at: McpFiles.dir, withIntermediateDirectories: true)
        let j: [String: Any] = ["port": Int(port), "token": token, "pid": Int(getpid()), "version": version]
        guard let d = try? JSONSerialization.data(withJSONObject: j) else { return }
        let tmp = McpFiles.info.path + ".\(UUID().uuidString).tmp"
        let fd = open(tmp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { return }
        let ok = d.withUnsafeBytes { Darwin.write(fd, $0.baseAddress!, d.count) } == d.count
        close(fd)
        if !ok || rename(tmp, McpFiles.info.path) != 0 { unlink(tmp) }
    }

    // Comparing secrets takes as long whatever they hold.
    static func sameSecret(_ a: String, _ b: String) -> Bool {
        let x = Array(a.utf8), y = Array(b.utf8)
        var diff = UInt8(x.count == y.count ? 0 : 1)
        for i in 0..<max(x.count, y.count) { diff |= (i < x.count ? x[i] : 0) ^ (i < y.count ? y[i] : 0) }
        return diff == 0
    }
    static let maxClients = 16
    static let maxLine = 32 << 20 // a request: big takeoffs can send many points

    private func accept(_ c: NWConnection) {
        guard conns.count < Self.maxClients else { c.cancel(); return }
        let id = ObjectIdentifier(c)
        conns[id] = c
        var buf = Data()
        var scanned = 0       // bytes of buf already looked through for a line end
        var used = 0          // bytes of buf already taken as lines
        var authed = false
        var ended = false     // the other end closed (lines already here are still answered)
        var busy = false      // a request is being answered: the next waits (and nothing more is read)
        var firstMessage = true
        var needsNotify = false // owed a "tools changed" once PlanMark's page has really answered
        c.stateUpdateHandler = { [weak self] st in
            switch st {
            case .failed, .cancelled: self?.conns[id] = nil
            default: break
            }
        }
        func receive() {
            c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, done, err in
                if let data { buf.append(data) }
                if done || err != nil { ended = true }
                drain()
            }
        }
        // The complete lines received, one at a time: each request is answered before the next is
        // looked at, and more is read only once the lines here are done (a link can't queue thousands).
        // A line can't use up memory: the proof line is short, requests have a limit, checked as bytes
        // come in, and each byte is looked through for a line end once.
        func drain() {
            while !busy {
                let limit = authed ? Self.maxLine : 4096
                let base = buf.startIndex
                guard let nl = buf[(base + scanned)...].firstIndex(of: 0x0A) else {
                    // No whole line left: drop what's been used (once per read, not per line), read more.
                    buf.removeSubrange(base..<(base + used))
                    scanned = buf.count
                    used = 0
                    if buf.count > limit { c.cancel(); return }
                    if ended {
                        // The other end is done sending: close once the answers already sent have gone
                        // out (cancelling at once could drop the last one).
                        c.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in c.cancel() })
                        return
                    }
                    receive(); return
                }
                if nl - (base + used) > limit { c.cancel(); return }
                let line = String(decoding: buf[(base + used)..<nl], as: UTF8.self)
                used = nl + 1 - base
                scanned = used
                if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
                if !authed {
                    // The first line proves the relay read our token file.
                    let j = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
                    if let a = j?["auth"] as? String, Self.sameSecret(a, token) { authed = true; continue }
                    c.cancel(); return
                }
                // A link that reconnects mid-session (its first message isn't "initialize") is one
                // whose AI app started with an earlier PlanMark: tell it the tools may have changed.
                if firstMessage && !Self.isInitialize(line) { needsNotify = true }
                firstMessage = false
                busy = true
                answer(line, on: c) { pageAnswered in
                    // (all on the main queue: the answer is sent first, then this once)
                    if pageAnswered && needsNotify { needsNotify = false; self.send(Self.toolsChanged, on: c) }
                    busy = false
                    drain()
                }
            }
        }
        c.start(queue: .main)
        receive()
        // A link that doesn't prove itself within a few seconds is closed.
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if !authed { c.cancel() } }
    }

    /// Answers one request; `finished` is called once whatever happens (true when the page answered).
    private func answer(_ line: String, on c: NWConnection, tries: Int = 0, finished: @escaping (Bool) -> Void) {
        guard let d = target(), d.ready else {
            // PlanMark is still starting: wait for its page (up to half a minute).
            if tries < 150 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { self.answer(line, on: c, tries: tries + 1, finished: finished) } }
            else { send(Self.error(for: line, "PlanMark's window isn't ready."), on: c); finished(false) }
            return
        }
        d.web.callAsyncJavaScript("return await window.planmarkMCP.handle(line, version)", arguments: ["line": line, "version": version], in: nil, in: .page) { [weak self] result in
            switch result {
            case .success(let v):
                if let s = v as? String { self?.send(s, on: c) }
                finished(true) // the page answered: a "tools changed" owed to this link can go now
            case .failure(let e):
                self?.send(Self.error(for: line, "PlanMark couldn't answer: \(e.localizedDescription)"), on: c)
                finished(false)
            }
        }
    }

    static let toolsChanged = #"{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}"#
    static func isInitialize(_ line: String) -> Bool {
        ((try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any])?["method"] as? String == "initialize"
    }

    private func send(_ s: String, on c: NWConnection) {
        c.send(content: Data((s + "\n").utf8), completion: .contentProcessed { _ in })
    }

    /// A JSON-RPC error for a request line (nothing for a notification).
    static func error(for line: String, _ message: String) -> String {
        guard let j = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any], let id = j["id"], !(id is NSNull) else { return "" }
        let r: [String: Any] = ["jsonrpc": "2.0", "id": id, "error": ["code": -32000, "message": message]]
        return (try? JSONSerialization.data(withJSONObject: r)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    // MARK: Settings › AI apps

    /// What the page needs to connect the AI apps: how they start PlanMark, and their settings files.
    func info() -> [String: Any] {
        let fm = FileManager.default
        let claudeText = try? String(contentsOf: McpFiles.claudeConfig, encoding: .utf8)
        let ws = NSWorkspace.shared
        return [
            "command": Bundle.main.executablePath ?? "/Applications/PlanMark.app/Contents/MacOS/PlanMark",
            "args": ["--mcp"],
            "running": port != 0, "clients": clients,
            "claude": ["path": McpFiles.claudeConfig.path, "text": claudeText as Any,
                       "exists": fm.fileExists(atPath: McpFiles.claudeConfig.path),
                       "installed": ws.urlForApplication(withBundleIdentifier: "com.anthropic.claudefordesktop") != nil || fm.fileExists(atPath: McpFiles.claudeConfig.deletingLastPathComponent().path)],
        ]
    }

    /// Settings › AI apps › Test: starts "PlanMark --mcp" as the AI apps do and asks it for its tools.
    func selfTest(_ done: @escaping ([String: Any]) -> Void) {
        guard let exe = Bundle.main.executablePath else { return done(["error": "can't find PlanMark"]) }
        DispatchQueue.global(qos: .userInitiated).async {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: exe)
            p.arguments = ["--mcp"]
            let inp = Pipe(); let out = Pipe()
            p.standardInput = inp; p.standardOutput = out; p.standardError = FileHandle.nullDevice
            var result: [String: Any] = ["error": "no reply within 20 seconds"]
            do { try p.run() } catch { return DispatchQueue.main.async { done(["error": error.localizedDescription]) } }
            let msgs = [#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"PlanMark test","version":"1"}}}"#,
                        #"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
                        #"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#]
            inp.fileHandleForWriting.write(Data((msgs.joined(separator: "\n") + "\n").utf8))
            let sem = DispatchSemaphore(value: 0)
            DispatchQueue.global().async {
                var buf = Data()
                while true {
                    let d = out.fileHandleForReading.availableData
                    if d.isEmpty { break }
                    buf.append(d)
                    for line in String(decoding: buf, as: UTF8.self).split(separator: "\n") {
                        if let j = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any], (j["id"] as? Int) == 2 {
                            let tools = ((j["result"] as? [String: Any])?["tools"] as? [Any])?.count ?? 0
                            result = tools > 0 ? ["tools": tools] : ["error": "it answered without tools"]
                            sem.signal(); return
                        }
                    }
                }
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + 20)
            try? inp.fileHandleForWriting.close()
            p.terminate()
            DispatchQueue.main.async { done(result) }
        }
    }

    /// Writes one AI app's settings file (only those two files), keeping the old one as .planmark-backup.
    func write(app: String, text: String) throws {
        let url = app == "claude" ? McpFiles.claudeConfig : nil
        guard let url else { throw NSError(domain: "PlanMark", code: 1, userInfo: [NSLocalizedDescriptionKey: "Unknown app"]) }
        // The page hands over the whole new settings file, but only PlanMark's own entry may differ from
        // what's there now, and it must start this PlanMark with --mcp: nothing else can be put in it.
        let fail = { (m: String) in NSError(domain: "PlanMark", code: 2, userInfo: [NSLocalizedDescriptionKey: m]) }
        func obj(_ d: Data?) -> NSDictionary? {
            guard let d, !d.isEmpty else { return [:] }
            return (try? JSONSerialization.jsonObject(with: d)) as? NSDictionary
        }
        // Settings already there that can't be read, or aren't valid, are never replaced (that would
        // lose the AI app's other settings): the user fixes the file first.
        var before: NSDictionary = [:]
        if FileManager.default.fileExists(atPath: url.path) {
            guard let d = try? Data(contentsOf: url), let b = obj(d) else { throw fail("Claude's settings file (\(url.path)) couldn't be read as settings, so it wasn't changed. Fix or move it, then try again.") }
            before = b
        }
        guard let after = obj(Data(text.utf8)) else { throw fail("The new settings aren't valid.") }
        for k in Set(before.allKeys.compactMap { $0 as? String }).union(after.allKeys.compactMap { $0 as? String }) where k != "mcpServers" {
            if !((before[k] as AnyObject?)?.isEqual(after[k]) ?? (after[k] == nil)) { throw fail("Only PlanMark's own entry can be changed.") }
        }
        if after["mcpServers"] != nil && !(after["mcpServers"] is NSDictionary) { throw fail("The new settings aren't valid.") }
        let bs = before["mcpServers"] as? NSDictionary ?? [:], as_ = after["mcpServers"] as? NSDictionary ?? [:]
        for k in Set(bs.allKeys.compactMap { $0 as? String }).union(as_.allKeys.compactMap { $0 as? String }) where k != "planmark" {
            if !((bs[k] as AnyObject?)?.isEqual(as_[k]) ?? (as_[k] == nil)) { throw fail("Only PlanMark's own entry can be changed.") }
        }
        if let entry = as_["planmark"] {
            guard let pm = entry as? NSDictionary, let exe = Bundle.main.executablePath,
                  pm.count <= 2, (pm["command"] as? String) == exe, (pm["args"] as? [String]) == ["--mcp"] else { throw fail("PlanMark's entry must start this PlanMark.") }
        }
        // What's written is the settings as checked (written out again), not the text handed over.
        let out = try JSONSerialization.data(withJSONObject: after, options: [.prettyPrinted, .withoutEscapingSlashes])
        let fm = FileManager.default
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if fm.fileExists(atPath: url.path) {
            let bak = url.appendingPathExtension("planmark-backup")
            try? fm.removeItem(at: bak)
            try? fm.copyItem(at: url, to: bak)
        }
        try out.write(to: url, options: .atomic)
    }
}

// MARK: - The relay ("PlanMark --mcp")

enum McpRelay {
    // The link to PlanMark. Only the reading thread (pump) closes a socket it's reading, and only while
    // no write is going on (writeLock), so a socket number is never reused under a read or a write.
    private static var sock: Int32 = -1
    private static var reading: Int32 = -1 // the socket pump is reading
    private static let lock = NSLock()
    private static let writeLock = NSLock()

    static func run() -> Never {
        signal(SIGPIPE, SIG_IGN)
        guard connect(launching: true) else {
            FileHandle.standardError.write(Data("PlanMark: couldn't start PlanMark or reach it.\n".utf8))
            exit(1)
        }
        // PlanMark -> the AI app.
        Thread.detachNewThread { pump() }
        // The AI app -> PlanMark, a line at a time.
        var buf = Data()
        let input = FileHandle.standardInput
        while true {
            let chunk = input.availableData
            if chunk.isEmpty { exit(0) } // the AI app closed us
            buf.append(chunk)
            while let nl = buf.firstIndex(of: 0x0A) {
                let line = buf[buf.startIndex...nl]
                buf.removeSubrange(buf.startIndex...nl)
                if line.count <= 1 { continue }
                if !sendAll(Data(line)) {
                    // PlanMark quit since: start it again and carry on (the tools keep no state).
                    if connect(launching: true), sendAll(Data(line)) { continue }
                    let s = McpBridge.error(for: String(decoding: line, as: UTF8.self), "PlanMark isn't running and couldn't be started.")
                    if !s.isEmpty { writeOut(Data((s + "\n").utf8)) }
                }
            }
        }
    }

    private static func writeOut(_ d: Data) {
        lock.lock(); defer { lock.unlock() }
        FileHandle.standardOutput.write(d)
    }

    private static func pump() {
        var b = [UInt8](repeating: 0, count: 1 << 16)
        var s: Int32 = -1 // the socket being read: kept until it ends (then closed), only then the next
        while true {
            if s < 0 {
                lock.lock(); s = sock; reading = s; lock.unlock()
                if s < 0 { usleep(100_000); continue }
            }
            let n = read(s, &b, b.count)
            if n > 0 { writeOut(Data(b[0..<n])) } else {
                // PlanMark went away (or the link was replaced and shut): close it once no write is
                // using it, and wait for the next request to reconnect.
                writeLock.lock(); lock.lock()
                if sock == s { sock = -1 }
                reading = -1
                close(s)
                lock.unlock(); writeLock.unlock()
                s = -1
                usleep(200_000)
            }
        }
    }

    private static func sendAll(_ d: Data) -> Bool {
        writeLock.lock(); defer { writeLock.unlock() }
        lock.lock(); let s = sock; lock.unlock()
        if s < 0 { return false }
        return d.withUnsafeBytes { p -> Bool in
            var off = 0
            while off < d.count {
                let n = write(s, p.baseAddress! + off, d.count - off)
                if n <= 0 { return false }
                off += n
            }
            return true
        }
    }

    private static func readInfo() -> (port: UInt16, token: String)? {
        guard let d = try? Data(contentsOf: McpFiles.info), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
              let p = j["port"] as? Int, (1...65535).contains(p), let t = j["token"] as? String else { return nil }
        if let pid = j["pid"] as? Int32, kill(pid, 0) != 0 { return nil } // left behind by a PlanMark that's gone
        return (UInt16(p), t)
    }

    private static func tryConnect() -> Bool {
        guard let info = readInfo() else { return false }
        let s = socket(AF_INET, SOCK_STREAM, 0)
        if s < 0 { return false }
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = info.port.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let ok = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } } == 0
        if !ok { close(s); return false }
        guard var auth = try? JSONSerialization.data(withJSONObject: ["auth": info.token]) else { close(s); return false }
        auth.append(0x0A)
        let sent = auth.withUnsafeBytes { write(s, $0.baseAddress!, auth.count) } == auth.count
        if !sent { close(s); return false }
        // The link it replaces: closed here if nothing reads it, else shut so its reader closes it.
        writeLock.lock(); lock.lock()
        let old = sock
        sock = s
        if old >= 0 && old != s { if old == reading { shutdown(old, SHUT_RDWR) } else { close(old) } }
        lock.unlock(); writeLock.unlock()
        return true
    }

    private static func connect(launching: Bool) -> Bool {
        if tryConnect() { return true }
        guard launching else { return false }
        // Start PlanMark behind your other windows, then wait for it (up to 40 s).
        let app = Bundle.main.bundleURL
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = app.pathExtension == "app" ? ["-g", app.path] : ["-g", "-b", "local.planmark.app"]
        try? p.run()
        p.waitUntilExit()
        for _ in 0..<200 {
            usleep(200_000)
            if tryConnect() { return true }
        }
        return false
    }
}
