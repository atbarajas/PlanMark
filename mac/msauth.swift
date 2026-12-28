// Microsoft sign-in (Entra ID) and Microsoft Graph, for live sessions and Projects in OneDrive.
//
// Adapted from redcolumn's desktop sign-in (apps/desktop/src/auth.ts, loopback.ts, pkce.ts, graph.ts),
// Copyright Colby Gallagher and the redcolumn contributors, Apache License 2.0 (see NOTICE). Changed:
// rewritten in Swift; the sign-in is kept in the Keychain; the app's ID and tenant are set in
// Preferences › Account (each company registers its own) rather than at build time.
//
// How it works: the sign-in page opens in the person's own web browser (so the company's sign-in
// rules, MFA and passkeys work as anywhere else), which comes back to a one-time listener on this Mac
// (http://127.0.0.1:<random port>) with a code; the code, with a secret only this run of PlanMark
// knows (PKCE), is swapped for tokens. The page never sees a token: it asks for Graph requests by
// path and this file adds the token, only for graph.microsoft.com/v1.0.

import Cocoa
import CryptoKit
import Network
import Security

enum MSAuth {
    // What each level may do (Preferences › Account explains them): 0 PlanMark's own folder in your
    // OneDrive (Apps/PlanMark); 1 your files (to share a folder by link); 2 files shared with you.
    static let levels: [[String]] = [["Files.ReadWrite.AppFolder"], ["Files.ReadWrite"], ["Files.ReadWrite.All"]]
    static let always = ["openid", "profile", "email", "offline_access"]

    struct Saved: Codable {
        var clientId: String
        var tenant: String
        var refresh: String
        var level: Int
        var name: String
        var email: String
    }

    struct Failure: Error, LocalizedError {
        let code: String
        let text: String
        var errorDescription: String? { text }
    }

    // The saved sign-in. Read from the Keychain the first time it's needed, away from the main thread:
    // after an update macOS can ask for the Mac's password before it lets PlanMark read it, and the read
    // waits until that's answered (read on the main thread, all of PlanMark froze until then). What needs
    // it goes through whenRead. Everything here but the Keychain calls themselves is on the main thread.
    private static var saved: Saved?
    private static var isRead = false
    private static var reading = false
    private static var whenReadWaiting: [() -> Void] = []
    private static var tokens: [Int: (token: String, until: Date)] = [:]
    // Bumped by every sign-in and sign-out: an exchange that started before one (a refresh still on its
    // way) is thrown away when it comes back, so it can't sign someone back in, or put the last
    // account's tokens back after a switch.
    private static var generation = 0
    private static var listener: NWListener?
    private static var waiting: ((Result<Void, Error>) -> Void)?

    static func valid(clientId: String) -> Bool {
        clientId.range(of: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", options: .regularExpression) != nil
    }
    static func valid(tenant: String) -> Bool {
        tenant.range(of: "^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$", options: .regularExpression) != nil
    }

    // MARK: Keychain

    private static let service = "PlanMark Microsoft sign-in"
    // Saving (and deleting) has its own queue, one at a time in the order asked. It doesn't wait for a
    // read macOS is still asking about: a sign-in or sign-out made meanwhile is the newer one, and
    // behind that read it would be lost if PlanMark quit before the password box was answered.
    private static let reads = DispatchQueue(label: "PlanMark Keychain read", qos: .userInitiated)
    private static let writes = DispatchQueue(label: "PlanMark Keychain save", qos: .userInitiated)

    /// Runs `then` (on the main thread) once the saved sign-in is known: right away if it is already.
    private static func whenRead(_ then: @escaping () -> Void) {
        if isRead { return then() }
        whenReadWaiting.append(then)
        guard !reading else { return }
        reading = true
        reads.async {
            let s = load()
            DispatchQueue.main.async {
                // (signed in or out while macOS was still asking: that's the newer answer)
                if !isRead { nowRead(s) }
            }
        }
    }
    private static func nowRead(_ s: Saved?) {
        saved = s
        isRead = true
        let waiting = whenReadWaiting
        whenReadWaiting = []
        for w in waiting { w() }
    }

    private static func load() -> Saved? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: "default", kSecReturnData as String: true]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(Saved.self, from: data)
    }

    private static func store(_ s: Saved?) {
        let data = s.flatMap { try? JSONEncoder().encode($0) }
        writes.async {
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "default"]
            SecItemDelete(q as CFDictionary)
            guard let data else { return }
            var add = q
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            add[kSecAttrLabel as String] = service
            SecItemAdd(add as CFDictionary, nil)
        }
        nowRead(s)
    }

    /// PlanMark is quitting: lets a sign-in or sign-out just made reach the Keychain (a few seconds at most).
    static func finishSaving() {
        let done = DispatchSemaphore(value: 0)
        writes.async { done.signal() }
        _ = done.wait(timeout: .now() + 3)
    }

    /// Who's signed in. Answers once the saved sign-in could be read (macOS may be asking first).
    static func status(_ done: @escaping ([String: Any]) -> Void) { whenRead { done(statusNow()) } }
    private static func statusNow() -> [String: Any] {
        guard let s = saved else { return ["signedIn": false] }
        return ["signedIn": true, "name": s.name, "email": s.email, "level": s.level, "clientId": s.clientId, "tenant": s.tenant]
    }

    // MARK: Sign-in

    private static func b64url(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    private static func random(_ n: Int) -> String {
        var b = [UInt8](repeating: 0, count: n)
        _ = SecRandomCopyBytes(kSecRandomDefault, n, &b)
        return b64url(Data(b))
    }
    private static func scopes(_ level: Int) -> String { (always + levels[max(0, min(2, level))]).joined(separator: " ") }

    private static func cancelWaiting() {
        listener?.cancel()
        listener = nil
        if let w = waiting { waiting = nil; w(.failure(Failure(code: "cancelled", text: "Sign-in was cancelled."))) }
    }

    /// Opens Microsoft's sign-in page in the browser and waits (up to 3 minutes) for it to come back.
    static func signIn(clientId: String, tenant: String, level: Int, done: @escaping (Result<[String: Any], Error>) -> Void) {
        guard valid(clientId: clientId), valid(tenant: tenant) else {
            return done(.failure(Failure(code: "config", text: "The Application (client) ID or Directory (tenant) ID isn't right. Check them in Preferences › Account.")))
        }
        cancelWaiting() // one sign-in at a time: a new one replaces one still waiting
        generation += 1 // (and anything an earlier one, or a refresh, still has on its way is thrown away)
        let attempt = generation
        let verifier = random(32)
        let challenge = b64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        let state = random(16)
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        guard let l = try? NWListener(using: params) else {
            return done(.failure(Failure(code: "listen", text: "PlanMark couldn't get ready for the sign-in page to come back.")))
        }
        listener = l
        var redirect = ""
        var finished = false
        let finish: (Result<Void, Error>) -> Void = { r in
            DispatchQueue.main.async {
                guard !finished else { return }
                finished = true
                if listener === l { listener = nil; waiting = nil }
                l.cancel()
                if case .failure(let e) = r { done(.failure(e)) }
            }
        }
        waiting = finish
        l.newConnectionHandler = { conn in
            conn.start(queue: .main)
            conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { data, _, _, _ in
                let req = String(decoding: data ?? Data(), as: UTF8.self)
                let target = req.split(separator: "\r\n").first?.split(separator: " ").dropFirst().first.map(String.init) ?? ""
                let q = URLComponents(string: "http://127.0.0.1" + target)?.queryItems ?? []
                let v = { (k: String) in q.first(where: { $0.name == k })?.value }
                let ok = v("state") == state
                func answer(_ title: String, _ text: String) {
                    let html = "<!doctype html><meta charset=utf-8><title>PlanMark</title><body style=\"font:16px -apple-system,sans-serif;margin:3em\"><h2>\(title)</h2><p>\(text)</p>"
                    let body = Data(html.utf8)
                    let head = "HTTP/1.1 \(ok ? 200 : 400) OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.count)\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n"
                    conn.send(content: Data(head.utf8) + body, completion: .contentProcessed { _ in conn.cancel() })
                }
                guard ok else { return answer("Not this one", "This isn't the sign-in PlanMark is waiting for.") } // keep waiting
                if let err = v("error") {
                    answer("Not signed in", "You can close this tab and go back to PlanMark.")
                    return finish(.failure(Failure(code: err, text: v("error_description").map { $0.components(separatedBy: "\r\n").first ?? $0 } ?? "Microsoft didn't sign you in.")))
                }
                guard let code = v("code") else { return answer("Not signed in", "No sign-in code came back.") }
                answer("You're signed in", "You can close this tab and go back to PlanMark.")
                l.cancel()
                exchange(["grant_type": "authorization_code", "code": code, "redirect_uri": redirect, "code_verifier": verifier, "scope": scopes(level)],
                         clientId: clientId, tenant: tenant, level: level, generation: attempt) { r in
                    DispatchQueue.main.async {
                        guard !finished else { return }
                        finished = true
                        if listener === l { listener = nil; waiting = nil }
                        switch r {
                        case .success: NSApp.activate(ignoringOtherApps: true); done(.success(statusNow()))
                        case .failure(let e): done(.failure(e))
                        }
                    }
                }
            }
        }
        l.stateUpdateHandler = { st in
            switch st {
            case .ready:
                guard let port = l.port?.rawValue else { return finish(.failure(Failure(code: "listen", text: "No port for the sign-in."))) }
                redirect = "http://127.0.0.1:\(port)"
                var u = URLComponents(string: "https://login.microsoftonline.com/\(tenant)/oauth2/v2.0/authorize")!
                u.queryItems = [
                    .init(name: "client_id", value: clientId), .init(name: "response_type", value: "code"),
                    .init(name: "redirect_uri", value: redirect), .init(name: "response_mode", value: "query"),
                    .init(name: "scope", value: scopes(level)), .init(name: "state", value: state),
                    .init(name: "code_challenge", value: challenge), .init(name: "code_challenge_method", value: "S256"),
                    .init(name: "prompt", value: "select_account"),
                ]
                if let hint = saved?.email, !hint.isEmpty { u.queryItems?.append(.init(name: "login_hint", value: hint)) }
                DispatchQueue.main.async { NSWorkspace.shared.open(u.url!) }
            case .failed(let e): finish(.failure(e))
            default: break
            }
        }
        l.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 180) {
            finish(.failure(Failure(code: "timeout", text: "The sign-in wasn't finished in 3 minutes. Try again.")))
        }
    }

    private static func form(_ d: [String: String]) -> Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return Data(d.map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")" }.joined(separator: "&").utf8)
    }

    private static func claims(_ jwt: String) -> [String: Any] {
        let parts = jwt.split(separator: ".")
        guard parts.count >= 2 else { return [:] }
        var s = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while s.count % 4 != 0 { s += "=" }
        guard let d = Data(base64Encoded: s), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
        return o
    }

    /// The token endpoint: a code (sign-in) or the saved refresh token (later) for an access token.
    /// generation: the sign-in attempt it belongs to (a refresh: whatever is current when it starts).
    private static func exchange(_ fields: [String: String], clientId: String, tenant: String, level: Int, generation attempt: Int? = nil,
                                 done: @escaping (Result<String, Error>) -> Void) {
        var req = URLRequest(url: URL(string: "https://login.microsoftonline.com/\(tenant)/oauth2/v2.0/token")!)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var f = fields
        f["client_id"] = clientId
        req.httpBody = form(f)
        req.timeoutInterval = 30
        let gen = attempt ?? generation
        URLSession.shared.dataTask(with: req) { data, _, err in
            DispatchQueue.main.async {
                guard gen == generation else { return done(.failure(Failure(code: "signIn", text: "Signed out or signed in again meanwhile."))) }
                if let err { return done(.failure(Failure(code: "network", text: "Couldn't reach Microsoft: \(err.localizedDescription)"))) }
                guard let o = (try? JSONSerialization.jsonObject(with: data ?? Data())) as? [String: Any] else {
                    return done(.failure(Failure(code: "network", text: "Microsoft's answer couldn't be read.")))
                }
                guard let access = o["access_token"] as? String else {
                    let code = o["error"] as? String ?? "error"
                    let text = (o["error_description"] as? String)?.components(separatedBy: "\r\n").first ?? "Microsoft didn't sign you in."
                    return done(.failure(Failure(code: code, text: text)))
                }
                let c = claims(o["id_token"] as? String ?? "")
                let fresh = fields["grant_type"] == "authorization_code"
                if fresh { // a new sign-in (maybe another account): nothing of the last one is kept
                    generation += 1
                    tokens = [:]
                }
                var s = (fresh ? nil : saved) ?? Saved(clientId: clientId, tenant: tenant, refresh: "", level: level, name: "", email: "")
                s.clientId = clientId
                s.tenant = tenant
                if let r = o["refresh_token"] as? String { s.refresh = r } // (Microsoft may hand out a new one each time)
                s.level = max(fields["grant_type"] == "authorization_code" ? level : s.level, level)
                if let n = c["name"] as? String { s.name = n }
                if let e = (c["preferred_username"] as? String) ?? (c["email"] as? String) { s.email = e }
                store(s)
                tokens[level] = (access, Date().addingTimeInterval(Double((o["expires_in"] as? NSNumber)?.intValue ?? 3600)))
                done(.success(access))
            }
        }.resume()
    }

    /// An access token for a level: a kept one if it has a minute left, else from the refresh token.
    /// Fails with code "signIn" when the person has to sign in (again, or for more access).
    static func token(level: Int, done: @escaping (Result<String, Error>) -> Void) {
        guard isRead else { return whenRead { token(level: level, done: done) } }
        if let t = tokens[level], t.until.timeIntervalSinceNow > 60 { return done(.success(t.token)) }
        guard let s = saved, !s.refresh.isEmpty else { return done(.failure(Failure(code: "signIn", text: "Sign in to Microsoft in Preferences › Account first."))) }
        exchange(["grant_type": "refresh_token", "refresh_token": s.refresh, "scope": scopes(level)], clientId: s.clientId, tenant: s.tenant, level: level) { r in
            if case .failure(let e as Failure) = r, ["invalid_grant", "interaction_required", "consent_required", "login_required"].contains(e.code) {
                return done(.failure(Failure(code: "signIn", text: level > s.level ? "This needs more access to your OneDrive. Sign in again to allow it." : "Your Microsoft sign-in has ended. Sign in again.")))
            }
            done(r)
        }
    }

    static func signOut(everywhere: Bool) {
        generation += 1 // (a refresh still on its way is thrown away)
        cancelWaiting()
        let s = saved
        store(nil)
        tokens = [:]
        if everywhere, let s, valid(tenant: s.tenant),
           let u = URL(string: "https://login.microsoftonline.com/\(s.tenant)/oauth2/v2.0/logout") {
            NSWorkspace.shared.open(u)
        }
    }

    // MARK: Graph

    // Download and upload links Graph hands out carry their own permission: they're used without the
    // token, and only on Microsoft's file hosts.
    private static let fileHosts = ["sharepoint.com", "1drv.com", "onedrive.com", "live.com", "livefilestore.com", "1drv.ms"]
    private static func isFileHost(_ u: URL) -> Bool {
        guard u.scheme == "https", let h = u.host?.lowercased() else { return false }
        return fileHosts.contains { h == $0 || h.hasSuffix("." + $0) }
    }
    private static func isGraph(_ u: URL) -> Bool {
        u.scheme == "https" && u.host?.lowercased() == "graph.microsoft.com" && u.path.hasPrefix("/v1.0/") && !u.path.contains("/../")
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse,
                        newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    }
    private static func newSession() -> URLSession { URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil) }
    private static var session = newSession()
    // After a request that timed out or lost its connection, the next ones start on new connections:
    // one gone dead (Wi-Fi changed, the Mac slept) would keep them all waiting. What's still under way
    // on the old ones finishes.
    private static func dropConnections(_ used: URLSession, after err: Error) {
        guard used === session, [.timedOut, .networkConnectionLost].contains((err as? URLError)?.code) else { return }
        session = newSession()
        used.finishTasksAndInvalidate()
    }

    /// One Graph request for the page: { method, path ("/me/drive/…" or a full graph.microsoft.com
    /// or file-host link), headers, body (base64), level, timeout (seconds without an answer, 10 to 120;
    /// 120 if left out) }. Answers { status, headers, body (base64) }.
    static func graph(_ b: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let method = (b["method"] as? String ?? "GET").uppercased()
        guard ["GET", "POST", "PUT", "PATCH", "DELETE"].contains(method) else { return reply(nil, "Not a request PlanMark makes.") }
        let path = b["path"] as? String ?? ""
        let url: URL? = path.hasPrefix("/") ? URL(string: "https://graph.microsoft.com/v1.0" + path) : URL(string: path)
        guard let url, isGraph(url) || isFileHost(url) else { return reply(nil, "PlanMark only talks to Microsoft Graph here.") }
        let level = max(0, min(2, (b["level"] as? NSNumber)?.intValue ?? 0))
        let asked = (b["timeout"] as? NSNumber)?.doubleValue ?? 120
        let timeout = asked.isFinite ? max(10, min(120, asked)) : 120
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = timeout
        for (k, v) in b["headers"] as? [String: String] ?? [:] where ["content-type", "prefer", "if-match", "if-none-match", "content-range"].contains(k.lowercased()) {
            req.setValue(v, forHTTPHeaderField: k)
        }
        if let s = b["body"] as? String, let d = Data(base64Encoded: s) { req.httpBody = d }
        func send(_ token: String?, hops: Int = 0, _ r: URLRequest) {
            var r = r
            if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
            let used = session
            used.dataTask(with: r) { data, resp, err in
                DispatchQueue.main.async {
                    if let err { dropConnections(used, after: err); return reply(nil, "Couldn't reach Microsoft: \(err.localizedDescription)") }
                    guard let h = resp as? HTTPURLResponse else { return reply(nil, "No answer from Microsoft.") }
                    // A download: Graph points to a link that carries its own permission (no token sent there).
                    if (300...399).contains(h.statusCode), hops < 3, let loc = h.value(forHTTPHeaderField: "Location"),
                       let next = URL(string: loc, relativeTo: r.url)?.absoluteURL, isFileHost(next) || isGraph(next) {
                        var n = URLRequest(url: next)
                        n.timeoutInterval = timeout
                        return send(isGraph(next) ? token : nil, hops: hops + 1, n)
                    }
                    var out: [String: String] = [:]
                    for k in ["ETag", "Location", "Retry-After", "Content-Type"] { if let v = h.value(forHTTPHeaderField: k) { out[k.lowercased()] = v } }
                    reply(["status": h.statusCode, "headers": out, "body": (data ?? Data()).base64EncodedString()], nil)
                }
            }.resume()
        }
        if isFileHost(url) { return send(nil, req) }
        token(level: level) { r in
            switch r {
            case .success(let t): send(t, req)
            case .failure(let e as Failure): reply(["status": 401, "signIn": e.code == "signIn", "error": e.text], nil)
            case .failure(let e): reply(nil, e.localizedDescription)
            }
        }
    }
}
