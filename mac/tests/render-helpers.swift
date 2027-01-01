import Foundation

// Page-drawing helpers that freeze, quit or answer nonsense (mac/pdfium.swift): every request still gets one
// answer, within the time limit, and nothing is left behind. Opens no window and needs no PDFium: this
// program is its own stand-in for the helpers. About 20 seconds.
//   xcrun swiftc -parse-as-library -swift-version 5 mac/pdfium.swift mac/tests/render-helpers.swift -o /tmp/t && /tmp/t

// A picture of n bytes that shows if a piece of it is missing or moved. (Made from a block: byte by byte takes a
// busy computer longer than the time limit here.)
private let block = Data((0..<256_000).map { UInt8(truncatingIfNeeded: $0 / 1000) })
private func picture(_ n: Int) -> Data {
    var d = Data(capacity: n + block.count)
    while d.count < n { d.append(block) }
    return d.prefix(n)
}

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
            if n > 0 { out.write(picture(n)) }
        }
    }
    exit(0)
}

@main
struct RenderHelpersTest {
    static let exe = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
    static let dir = FileManager.default.temporaryDirectory.appendingPathComponent("PlanMark-render-test-\(getpid())", isDirectory: true)
    static let limit = 1.2, patience = 0.4 // (120 and 20 seconds in PlanMark)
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
    static func pool(limit: Double = limit) -> PdfiumPool { PdfiumPool(exe: exe, count: 4, dir: dir, limit: limit, patience: min(patience, limit / 3))! } // 3 for the part on screen, 1 for whole pages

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
        check(big?.body == picture(8_000_000), "a big picture comes whole")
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
        func freeze(_ hs: [PdfiumPool.Helper]) { for h in hs { kill(h.proc.processIdentifier, SIGSTOP) } }
        func copy(_ id: String) -> Bool { FileManager.default.fileExists(atPath: dir.appendingPathComponent("\(id).pdf").path) }
        func idle(_ p: PdfiumPool) -> Bool { until(5) { p.helpers.allSatisfy { $0.pending == 0 } } }
        // Drawings asked for, each of its own page unless said otherwise, and what became of them.
        final class Asked {
            var answers: [Int], late: [Int], pictures = 0
            init(_ p: PdfiumPool, _ n: Int, id: String = "a", page: Int? = nil, first: Int = 0, priority: (Int) -> Bool = { _ in true }, skip: Bool = false) {
                answers = [Int](repeating: 0, count: n); late = answers
                for i in 0..<n {
                    p.page(id, req: ["w": 10, "h": 10, "p": page ?? first + i], priority: priority(i), skip: { skip }, late: { self.late[i] += 1 }) {
                        self.answers[i] += 1
                        if $0 != nil { self.pictures += 1 }
                    }
                }
            }
            // Nobody waits for a helper: answered, or macOS was asked to draw it too.
            var freed: Bool { zip(answers, late).allSatisfy { $0 + $1 > 0 } }
            var once: Bool { answers.allSatisfy { $0 == 1 } && late.allSatisfy { $0 <= 1 } }
        }

        // All frozen: macOS is asked to draw everything, long before the helpers are ended.
        var p = pool()
        _ = p.open("a", data: Data("x".utf8))
        check(idle(p) && p.lanes == 3, "four helpers, three for the part on screen")
        freeze(p.helpers)
        var a = Asked(p, 20, priority: { $0 % 4 != 0 })
        check(until(patience * 2) { a.freed } && a.pictures == 0 && p.helpers.allSatisfy(\.alive), "all frozen: nobody waits long for them")
        let next = Asked(p, 3, first: 50)
        check(next.answers == [1, 1, 1], "all frozen: the next drawings go straight to macOS")
        check(!p.open("b", data: Data("x".utf8)) && !p.has("b") && p.lanes == 1, "all frozen: so does the next PDF")
        p.close("a")
        check(copy("a"), "all frozen: the copy of the PDF is still there")
        check(until(limit + 1) { !copy("a") }, "all frozen: the copy of the PDF is cleared away after closing")
        check(until(2) { p.helpers.allSatisfy(gone) }, "all frozen: none is left running")
        check(until(1) { a.once }, "all frozen: each was answered once")

        // They freeze one after another, each on the drawing it's given (and open and close are still fine).
        p = pool()
        _ = p.open("page:freezes", data: Data("x".utf8)); _ = idle(p)
        a = Asked(p, 2, id: "page:freezes", first: 1)
        check(until(patience * 2) { a.freed }, "one after another: nobody waits long for the first ones")
        let again = Asked(p, 4, id: "page:freezes", page: 1)
        check(again.answers == [1, 1, 1, 1] && p.helpers.contains { $0.alive && !$0.slow }, "a page that froze a helper isn't given to the others")
        let more = Asked(p, 8, id: "page:freezes", first: 10)
        // (more drawings than helpers: what waited behind one that froze can land on another, so twice the wait and a bit)
        check(until(patience * 3) { more.freed }, "one after another: nor for the rest")
        check(until(limit + 2) { a.once && more.once && p.helpers.allSatisfy(gone) }, "one after another: all ended, each answered once")

        // One frozen: the others draw, also what was waiting for it.
        p = pool()
        _ = p.open("a", data: Data("x".utf8)); _ = idle(p)
        freeze([p.helpers[0]])
        a = Asked(p, 12)
        check(until(patience * 0.8) { a.pictures >= 8 }, "one frozen: the others go on meanwhile")
        check(until(patience) { a.freed && a.pictures == 11 } && p.helpers[0].alive, "one frozen: another one draws what was waiting for it")
        check(until(limit + 1) { a.once && gone(p.helpers[0]) } && p.lanes == 2, "one frozen: each was answered once")
        p.end()

        // Slow, not frozen: macOS is asked to help, but its picture still comes and it's used again.
        p = pool()
        _ = p.open("page:slow", data: Data("x".utf8)); _ = idle(p)
        a = Asked(p, 1, id: "page:slow")
        check(until(limit) { a.once } && a.late == [1] && p.helpers.allSatisfy { $0.alive && !$0.slow }, "slow: macOS helps out, and the helper stays")
        p.page("page:slow", req: ["w": 1, "h": 1, "p": 0], priority: true, skip: { false }, late: {}) { _ in }
        check(p.helpers.contains { $0.pending == 1 }, "slow: its page is given to a helper again")
        p.end()

        // The one for whole pages frozen: the part on screen doesn't wait for it, and another takes over.
        p = pool()
        _ = p.open("a", data: Data("x".utf8)); _ = idle(p)
        freeze([p.helpers[3]])
        let whole = Asked(p, 4, priority: { _ in false })
        let unwanted = Asked(p, 1, first: 20, priority: { _ in false }, skip: true)
        let screen = Asked(p, 6, first: 30)
        check(until(patience * 0.8) { screen.pictures == 6 } && whole.pictures == 0, "whole pages frozen: the part on screen doesn't wait")
        check(until(patience) { whole.freed && whole.pictures == 3 }, "whole pages frozen: the others take them over")
        check(until(1) { unwanted.once } && unwanted.pictures == 0, "whole pages frozen: one nobody wants any more isn't drawn")
        p.end()

        // Quitting PlanMark while they're frozen, long before the time limit.
        p = pool(limit: 120)
        _ = p.open("a", data: Data("x".utf8)); _ = idle(p)
        // (stuck in their own code: macOS clears away paused ones by itself when the app quits)
        for i in 0..<4 { p.page("page:freezes", req: ["w": 10, "h": 10, "p": i], priority: i < 3, skip: { false }, late: {}) { _ in } }
        _ = until(0.2) { false }
        check(!p.helpers.contains(where: gone), "quitting: they're running until then")
        p.end()
        check(until(2) { p.helpers.allSatisfy(gone) }, "quitting: no frozen helper is left running")

        // Helpers that freeze or quit at any moment, while drawings are asked for and given up.
        var rounds = 0
        for _ in 0..<15 {
            p = pool(limit: 0.3)
            _ = p.open("a", data: Data("x".utf8))
            var answers = [Int](repeating: 0, count: 60), late = answers
            for h in p.helpers { DispatchQueue.global().asyncAfter(deadline: .now() + .random(in: 0...0.03)) { kill(h.proc.processIdentifier, Bool.random() ? SIGSTOP : SIGKILL) } }
            for i in 0..<60 {
                let off = Int.random(in: 0..<5) == 0
                p.page("a", req: ["w": 10, "h": 10, "p": i % 7], priority: i % 3 != 0, skip: { off }, late: { late[i] += 1 }) { _ in answers[i] += 1 }
                if i % 10 == 0 { _ = until(0.005) { false } }
            }
            p.close("a")
            let all = until(6) { !answers.contains(0) && !copy("a") }
            _ = until(0.02) { false }
            p.end()
            if all, answers.allSatisfy({ $0 == 1 }), late.allSatisfy({ $0 <= 1 }), until(2, { p.helpers.allSatisfy(gone) }) { rounds += 1 }
        }
        check(rounds == 15, "stopping at any moment: each drawing answered once, copy cleared away, none left running (\(rounds) of 15)")
    }
}
