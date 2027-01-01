import Foundation

// Page-drawing helpers that freeze, quit or answer nonsense (mac/pdfium.swift): every request still gets one
// answer, within the time limit, and nothing is left behind. Opens no window and needs no PDFium: this
// program is its own stand-in for the helpers. About 25 seconds.
//   xcrun swiftc -parse-as-library -swift-version 5 mac/pdfium.swift mac/tests/render-helpers.swift -o /tmp/t && /tmp/t

// The stand-in: does what the request's id says ("page:half picture" goes wrong at "page"), otherwise answers.
private func standIn() -> Never {
    let out = FileHandle.standardOutput
    func say(_ s: String) { out.write(Data(s.utf8)) }
    func freeze() -> Never { while true { sleep(1000) } }
    while let line = readLine(strippingNewline: true) {
        guard let q = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
              let op = q["op"] as? String, let id = q["id"] as? String else { say("{\"ok\":false,\"len\":0}\n"); continue }
        switch id.hasPrefix("\(op):") ? String(id.dropFirst(op.count + 1)) : "" {
        case "freezes": freeze()
        case "half a header": say("{\"ok\":tr"); freeze()
        case "half a picture": say("{\"ok\":true,\"len\":4000}\n"); out.write(Data(count: 2000)); freeze()
        case "trickles": say("{\"ok\":true,\"len\":4000}\n"); while true { out.write(Data(count: 1)); usleep(50_000) }
        case "quits": exit(0)
        case "quits halfway": say("{\"ok\":true,\"len\":4000}\n"); out.write(Data(count: 2000)); exit(0)
        case "nonsense": say("hello\n")
        case "endless header": while true { out.write(Data(repeating: 65, count: 4096)) }
        case "length below zero": say("{\"ok\":true,\"len\":-5}\n")
        case "length far too big": say("{\"ok\":true,\"len\":9000000000000}\n")
        case "can't": say("{\"ok\":false,\"len\":0}\n")
        case "slow": usleep(600_000); say("{\"ok\":true,\"len\":0}\n")
        default:
            let n = op == "page" ? (q["w"] as! NSNumber).intValue * (q["h"] as! NSNumber).intValue * 4 : 0
            say("{\"ok\":true,\"len\":\(n)}\n")
            if n > 0 { out.write(Data((0..<n).map { UInt8(truncatingIfNeeded: $0 / 1000) })) }
        }
    }
    exit(0)
}

@main
struct RenderHelpersTest {
    static let exe = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
    static let dir = FileManager.default.temporaryDirectory.appendingPathComponent("PlanMark-render-test-\(getpid())", isDirectory: true)
    static let limit = 1.0
    static var failed = 0, checks = 0

    static func check(_ ok: Bool, _ what: String) {
        checks += 1
        if !ok { failed += 1 }
        print("\(ok ? "ok  " : "FAIL") \(what)")
    }
    // Lets the main queue work until it's so, or gives up.
    static func until(_ seconds: Double, _ so: () -> Bool) -> Bool {
        let end = Date() + seconds
        while !so() { if Date() > end { return false }; RunLoop.main.run(until: Date() + 0.01) }
        return true
    }
    static func gone(_ h: PdfiumPool.Helper) -> Bool { kill(h.proc.processIdentifier, 0) != 0 } // (also cleared away: no zombie)
    static func pool(limit: Double = limit) -> PdfiumPool { PdfiumPool(exe: exe, count: 4, dir: dir, limit: limit)! } // 3 for the part on screen, 1 for whole pages

    static func main() {
        if CommandLine.arguments.contains("--render-worker") { standIn() }
        setvbuf(stdout, nil, _IOLBF, 0)
        signal(SIGPIPE, SIG_IGN) // as main.swift does
        oneHelper()
        severalHelpers()
        try? FileManager.default.removeItem(at: dir)
        print(failed == 0 ? "All \(checks) passed" : "\(failed) of \(checks) failed")
        exit(failed == 0 ? 0 : 1)
    }

    // One request to one helper, on its queue: the answer's size (-1: none), and how long it took. Nil: never answered.
    static func ask(_ h: PdfiumPool.Helper, _ req: [String: Any]) -> (size: Int, ok: Bool, body: Data, took: Double)? {
        var got: (size: Int, ok: Bool, body: Data, took: Double)?
        let from = Date()
        h.queue.async {
            let r = h.ask(req)
            DispatchQueue.main.async { got = (r?.body.count ?? -1, (r?.head["ok"] as? Bool) ?? false, r?.body ?? Data(), Date().timeIntervalSince(from)) }
        }
        _ = until(limit + 3) { got != nil }
        return got
    }

    static func oneHelper() {
        func helper() -> PdfiumPool.Helper { PdfiumPool.Helper(n: 0, priority: true, exe: exe, limit: limit)! }
        func page(_ id: String, _ w: Int = 10, _ h: Int = 10) -> [String: Any] { ["op": "page", "id": id, "w": w, "h": h] }
        let h = helper()
        check(ask(h, ["op": "open", "id": "a", "path": "/x"])?.ok == true, "opens")
        let big = ask(h, page("a", 2000, 1000))
        check(big?.body == Data((0..<8_000_000).map { UInt8(truncatingIfNeeded: $0 / 1000) }), "a big picture comes whole")
        check(ask(h, page("page:can't"))?.ok == false && h.alive, "one that couldn't draw something is asked again")
        check(ask(h, page("page:slow"))?.ok == true && ask(h, page("page:slow"))?.ok == true, "the time limit is for each request by itself")
        check(ask(h, page("a"))?.size == 400 && h.alive, "and still draws")
        h.end()
        check(until(2) { gone(h) } && ask(h, page("a"))?.size == -1, "ended: gone, and not asked again")

        // In time: it says nothing for the whole limit, or goes wrong at once.
        let bad: [(String, [String: Any], Bool)] = [
            ("freezes while opening", ["op": "open", "id": "open:freezes", "path": "/x"], true),
            ("freezes while drawing", page("page:freezes"), true),
            ("freezes while closing", ["op": "close", "id": "close:freezes"], true),
            ("half a header, then nothing", page("page:half a header"), true),
            ("half a picture, then nothing", page("page:half a picture"), true),
            ("a picture that trickles in", page("page:trickles"), true),
            ("quits", page("page:quits"), false),
            ("quits halfway through a picture", page("page:quits halfway"), false),
            ("nonsense", page("page:nonsense"), false),
            ("a header without an end", page("page:endless header"), false),
            ("a length below zero", page("page:length below zero"), false),
            ("a length far too big", page("page:length far too big"), false),
        ]
        for (what, req, waits) in bad {
            let h = helper()
            let r = ask(h, req)
            check(r?.size == -1 && (waits ? r!.took > limit * 0.9 && r!.took < limit + 1 : r!.took < limit * 0.9) && !h.alive && until(2) { gone(h) },
                  "\(what): no picture, ended (\(r.map { String(format: "%.1f s", $0.took) } ?? "never answered"))")
        }
        let deaf = helper()
        kill(deaf.proc.processIdentifier, SIGSTOP)
        let r = ask(deaf, ["op": "open", "id": "a", "path": String(repeating: "x", count: 1_000_000)])
        check(r?.size == -1 && until(2) { gone(deaf) }, "frozen before it read a long request: ended")
    }

    static func severalHelpers() {
        let draw: [String: Any] = ["w": 10, "h": 10]
        func freeze(_ hs: [PdfiumPool.Helper]) { for h in hs { kill(h.proc.processIdentifier, SIGSTOP) } }
        func copy(_ id: String) -> Bool { FileManager.default.fileExists(atPath: dir.appendingPathComponent("\(id).pdf").path) }
        func idle(_ p: PdfiumPool) -> Bool { until(5) { p.helpers.allSatisfy { $0.pending == 0 } } }

        // All frozen: every drawing is told no, once, so that macOS draws it.
        var p = pool()
        _ = p.open("a", data: Data("x".utf8))
        check(idle(p) && p.lanes == 3, "four helpers, three for the part on screen")
        freeze(p.helpers)
        var answers = [Int](repeating: 0, count: 20), pictures = 0
        for i in 0..<20 { p.page("a", req: draw, priority: i % 4 != 0, skip: { false }) { answers[i] += 1; if $0 != nil { pictures += 1 } } }
        p.close("a")
        check(copy("a"), "all frozen: the copy of the PDF is still there")
        check(until(limit + 3) { !answers.contains(0) } && pictures == 0, "all frozen: every drawing is told no")
        check(until(2) { !copy("a") }, "all frozen: the copy of the PDF is cleared away after closing")
        check(until(2) { p.helpers.allSatisfy(gone) }, "all frozen: none is left running")
        check(!p.open("b", data: Data("x".utf8)) && !p.has("b") && p.lanes == 1, "the next PDF is left to macOS")
        _ = until(0.3) { false }
        check(answers.allSatisfy { $0 == 1 }, "all frozen: each was answered once")

        // One frozen: the others draw, also what was waiting for it.
        p = pool()
        _ = p.open("a", data: Data("x".utf8)); _ = idle(p)
        freeze([p.helpers[0]])
        answers = [Int](repeating: 0, count: 12); pictures = 0
        for i in 0..<12 { p.page("a", req: draw, priority: true, skip: { false }) { answers[i] += 1; if $0 != nil { pictures += 1 } } }
        check(until(limit * 0.8) { pictures >= 8 }, "one frozen: the others go on meanwhile")
        check(until(limit + 3) { !answers.contains(0) } && pictures == 11, "one frozen: another one draws what was waiting for it")
        check(answers.allSatisfy { $0 == 1 } && p.lanes == 2, "one frozen: each was answered once")
        p.end()

        // The one for whole pages frozen: the part on screen doesn't wait for it, and another takes over.
        p = pool()
        _ = p.open("a", data: Data("x".utf8)); _ = idle(p)
        freeze([p.helpers[3]])
        var whole = 0, screen = 0, skipped = 0
        p.page("a", req: draw, priority: false, skip: { false }) { _ in }
        for _ in 0..<3 { p.page("a", req: draw, priority: false, skip: { false }) { if $0 != nil { whole += 1 } } }
        p.page("a", req: draw, priority: false, skip: { true }) { if $0 == nil { skipped += 1 } }
        for _ in 0..<6 { p.page("a", req: draw, priority: true, skip: { false }) { if $0 != nil { screen += 1 } } }
        check(until(limit * 0.8) { screen == 6 } && whole == 0, "whole pages frozen: the part on screen doesn't wait")
        check(until(limit + 3) { whole == 3 }, "whole pages frozen: the others take them over")
        check(skipped == 1, "whole pages frozen: one nobody wants any more isn't drawn")
        p.end()

        // Quitting PlanMark while they're frozen, long before the time limit.
        p = pool(limit: 120)
        _ = p.open("a", data: Data("x".utf8)); _ = idle(p)
        // (stuck in their own code: macOS clears away paused ones by itself when the app quits)
        for i in 0..<4 { p.page("page:freezes", req: draw, priority: i < 3, skip: { false }) { _ in } }
        _ = until(0.2) { false }
        check(!p.helpers.contains(where: gone), "quitting: they're running until then")
        p.end()
        check(until(2) { p.helpers.allSatisfy(gone) }, "quitting: no frozen helper is left running")

        // Helpers that freeze or quit at any moment, while drawings are asked for and given up.
        var rounds = 0
        for _ in 0..<15 {
            p = pool(limit: 0.3)
            _ = p.open("a", data: Data("x".utf8))
            answers = [Int](repeating: 0, count: 60)
            for h in p.helpers { DispatchQueue.global().asyncAfter(deadline: .now() + .random(in: 0...0.03)) { kill(h.proc.processIdentifier, Bool.random() ? SIGSTOP : SIGKILL) } }
            for i in 0..<60 {
                let off = Int.random(in: 0..<5) == 0
                p.page("a", req: draw, priority: i % 3 != 0, skip: { off }) { _ in answers[i] += 1 }
                if i % 10 == 0 { _ = until(0.005) { false } }
            }
            p.close("a")
            let all = until(6) { !answers.contains(0) && !copy("a") }
            _ = until(0.02) { false }
            p.end()
            if all, answers.allSatisfy({ $0 == 1 }), until(2, { p.helpers.allSatisfy(gone) }) { rounds += 1 }
        }
        check(rounds == 15, "stopping at any moment: each drawing answered once, copy cleared away, none left running (\(rounds) of 15)")
    }
}
