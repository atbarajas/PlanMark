import Cocoa
import CryptoKit

// Updates, as on Windows (win/Install.cs): PlanMark looks in the shared folder it's handed out from
// (the PlanMark folder in OneDrive, or wherever it's kept) for a newer PlanMark-x.y.z.dmg. When it opens
// it checks quietly (twice: after 10 seconds and after 3 minutes); PlanMark › Check for Updates… checks
// and always answers. "Update Now" copies the new app out of the disk image,
// quits PlanMark (asking about unsaved changes as usual), swaps the app in place and opens it again.
final class Updater: NSObject {
    private static let folderKey = "UpdateFolder"
    private static let skipKey = "UpdateSkipped"
    private var laterThisTime: String? // a version "Later" was clicked for: asked again the next time PlanMark opens
    private var busy = false
    private var progress: NSWindow?

    // For PlanMark's own tests only (debug builds): look in this folder and update without asking.
    #if DEBUG
    private static let testFolder = ProcessInfo.processInfo.environment["PLANMARK_UPDATE_TEST"]
    #else
    private static let testFolder: String? = nil
    #endif
    static var current: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0" }

    func checkSoon() {
        // What's left of an update that has been put in (it ran before this copy of PlanMark opened), or
        // of one that stopped part way.
        let fm = FileManager.default
        try? fm.removeItem(at: fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PlanMark/Update"))
        try? fm.removeItem(at: Self.stagedURL)
        // Only when PlanMark opens: a first look after 10 seconds, and a second look 3 minutes in. The
        // shared folder comes through OneDrive, which needs a little while after the Mac starts or wakes
        // to bring down a new release, so the first look can come too soon to see it. (Nothing more while
        // PlanMark stays open; PlanMark › Check for Updates… looks at any time.)
        for delay in Self.looksAfterOpening {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { self.check(quiet: true) }
        }
    }
    @objc func checkNow(_ sender: Any?) { check(quiet: false) }

    static let looksAfterOpening: [TimeInterval] = [10, 3 * 60] // seconds after PlanMark opens
    private var asking = false   // an update window is showing: no second one on top of it
    private var wantAnswer = false // Check for Updates… was chosen while a quiet look was under way

    // MARK: Versions

    // Updates are signed (tools/sign-update.sh): next to PlanMark-x.y.z.dmg, PlanMark-x.y.z.dmg.sig is a
    // short note naming the file and its SHA-256, signed (ECDSA P-256) with the release key. An update
    // counts only when its note checks out against this public key and names that very file (so an old
    // release renamed newer doesn't), and it's installed only when the disk image matches the note: a
    // file anyone drops in the shared folder is never offered or installed.
    static let updateKey = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKwvz1WOqJh0dcv1n6ZbIW5FqYf74KldLRIt3c4OLCSzF76HffNgSFzhWWf0Oz2w6yrapP8htukEwdzSJfvP5Sw=="
    /// The SHA-256 (hex) a release's signed note gives for `file`, or nil if there's no good note.
    static func signedHash(of file: URL) -> String? {
        guard let h = FileHandle(forReadingAtPath: file.path + ".sig") else { return nil }
        defer { try? h.close() }
        // (read with the throwing call: a cloud file that can't be read is no update, not a crash)
        guard let d = try? h.read(upToCount: 4097) ?? Data(), // a note is a few hundred bytes
              d.count <= 4096, let text = String(data: d, encoding: .utf8) else { return nil }
        let lines = text.components(separatedBy: "\n")
        guard lines.count >= 4, lines[0] == "PlanMark update 1", lines[1] == "file \(file.lastPathComponent)",
              lines[2].hasPrefix("sha256 "), lines[3].hasPrefix("signature ") else { return nil }
        let sha = String(lines[2].dropFirst(7))
        guard sha.count == 64, sha.allSatisfy({ $0.isHexDigit }),
              let der = Data(base64Encoded: updateKey), let key = try? P256.Signing.PublicKey(derRepresentation: der),
              let s = Data(base64Encoded: String(lines[3].dropFirst(10))), let signature = try? P256.Signing.ECDSASignature(derRepresentation: s),
              key.isValidSignature(signature, for: Data((lines[0..<3].joined(separator: "\n") + "\n").utf8)) else { return nil }
        return sha.lowercased()
    }
    /// The SHA-256 (hex) of a file, read a piece at a time.
    static func sha256(of file: URL) -> String? {
        guard let h = FileHandle(forReadingAtPath: file.path) else { return nil }
        defer { try? h.close() }
        var hasher = SHA256()
        while true {
            // (the end of the file reads as nil or nothing; only a thrown error means no hash)
            let more: Bool? = autoreleasepool {
                do {
                    guard let d = try h.read(upToCount: 4 << 20), !d.isEmpty else { return false }
                    hasher.update(data: d)
                    return true
                } catch { return nil }
            }
            guard let more else { return nil }
            if !more { break }
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    // "x.y.z", three whole numbers; anything else isn't a version.
    static func parts(_ v: String) -> [Int] {
        let p = v.components(separatedBy: ".")
        guard p.count == 3, p.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) && $0.count <= 6 }) else { return [] }
        return p.compactMap { Int($0) }
    }
    static func newer(_ a: String, than b: String) -> Bool {
        let x = parts(a), y = parts(b)
        for i in 0..<max(x.count, y.count) {
            let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0
            if p != q { return p > q }
        }
        return false
    }

    // The newest PlanMark-x.y.z.dmg in a folder.
    static func newest(in folder: URL) -> (version: String, dmg: URL)? {
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return nil }
        var best: (version: String, dmg: URL)?
        for n in names where n.hasPrefix("PlanMark-") && n.hasSuffix(".dmg") {
            let v = String(n.dropFirst(9).dropLast(4))
            guard parts(v).count == 3 else { continue }
            // Only signed updates count: a note signed with the release key, naming this file.
            guard names.contains(n + ".sig"), signedHash(of: folder.appendingPathComponent(n)) != nil else { continue }
            if best == nil || newer(v, than: best!.version) { best = (v, folder.appendingPathComponent(n)) }
        }
        return best
    }

    // The folder to look in: the one found (or chosen) before, else a search of the cloud folders
    // (OneDrive, Dropbox, iCloud…) a few levels down for one holding PlanMark disk images.
    // Where the shared PlanMark folder may be kept, in each cloud folder on this Mac: the company's own
    // folders first (updateFoldersMac in web/src/site.json, written at build time from PLANMARK_SITE so
    // they stay out of the public code), then the usual places.
    static let knownPaths: [String] = {
        var site: [String] = []
        if let url = Bundle.main.resourceURL?.appendingPathComponent("web/src/site.json"),
           let data = try? Data(contentsOf: url),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let list = json["updateFoldersMac"] as? [String] {
            site = list.filter { !$0.isEmpty }
        }
        return site + ["PlanMark/mac", "Apps/PlanMark"].filter { !site.contains($0) }
    }()
    static func knownFolders() -> [URL] {
        let fm = FileManager.default
        let cloud = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/CloudStorage")
        let roots = (try? fm.contentsOfDirectory(at: cloud, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? []
        return roots.flatMap { r in knownPaths.map { r.appendingPathComponent($0) } }.filter { fm.fileExists(atPath: $0.path) }
    }

    static func findFolder() -> URL? {
        if let t = testFolder { return URL(fileURLWithPath: t) }
        // The folder remembered, or a known PlanMark folder with a newer version (so a move to a new
        // folder is followed by itself); the newest wins and is remembered.
        var best: (URL, String)?
        if let p = UserDefaults.standard.string(forKey: folderKey), let n = newest(in: URL(fileURLWithPath: p)) { best = (URL(fileURLWithPath: p), n.version) }
        for k in knownFolders() {
            if let n = newest(in: k), best == nil || newer(n.version, than: best!.1) { best = (k, n.version) }
        }
        if let best {
            UserDefaults.standard.set(best.0.path, forKey: folderKey)
            return best.0
        }
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser
        var queue: [(URL, Int)] = [(home.appendingPathComponent("Library/CloudStorage"), 0)]
        var seen = 0
        var found: [URL] = []
        while !queue.isEmpty && seen < 4000 {
            let (dir, depth) = queue.removeFirst()
            seen += 1
            if newest(in: dir) != nil { found.append(dir) }
            guard depth < 6, let kids = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey, .isPackageKey], options: [.skipsHiddenFiles]) else { continue }
            for k in kids {
                let r = try? k.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey])
                if r?.isDirectory == true && r?.isPackage != true { queue.append((k, depth + 1)) }
            }
        }
        // Prefer a folder called PlanMark, then the one with the newest version (read once: a file can
        // come and go while OneDrive syncs).
        let versions = Dictionary(found.map { ($0, newest(in: $0)?.version ?? "0.0.0") }, uniquingKeysWith: { a, _ in a })
        let pick = found.sorted { a, b in
            let pa = a.path.contains("/PlanMark"), pb = b.path.contains("/PlanMark")
            if pa != pb { return pa }
            return newer(versions[a] ?? "0.0.0", than: versions[b] ?? "0.0.0")
        }.first
        if let pick { UserDefaults.standard.set(pick.path, forKey: folderKey) }
        return pick
    }

    // MARK: Checking

    func check(quiet: Bool) {
        // Check for Updates… during a quiet look gets that look's answer.
        if !quiet && busy { wantAnswer = true }
        guard !busy, !installing, !(quiet && asking) else { return }
        busy = true
        DispatchQueue.global(qos: .utility).async {
            let folder = Self.findFolder()
            let best = folder.flatMap { Self.newest(in: $0) }
            DispatchQueue.main.async {
                self.busy = false
                let q = quiet && !self.wantAnswer
                self.wantAnswer = false
                self.offer(folder: folder, best: best, quiet: q)
            }
        }
    }

    private func offer(folder: URL?, best: (version: String, dmg: URL)?, quiet: Bool) {
        let cur = Self.current
        guard let best, Self.newer(best.version, than: cur) else {
            if quiet { return }
            asking = true
            defer { asking = false }
            let a = NSAlert()
            if let folder {
                a.messageText = "PlanMark \(cur) is the newest version."
                a.informativeText = "Updates are looked for in:\n\(folder.path)"
            } else {
                a.messageText = "PlanMark couldn't find where its updates are kept."
                a.informativeText = "Choose the shared PlanMark folder (the one the PlanMark disk images are in, e.g. in OneDrive) and PlanMark will check it from now on."
            }
            a.addButton(withTitle: "OK")
            a.addButton(withTitle: folder == nil ? "Choose Folder…" : "Change Folder…")
            if a.runModal() == .alertSecondButtonReturn { chooseFolder() }
            return
        }
        if quiet && UserDefaults.standard.string(forKey: Self.skipKey) == best.version { return }
        // "Later": not again while PlanMark stays open; it asks the next time it opens (Check for Updates… still asks at once).
        if quiet && laterThisTime == best.version { return }
        if Self.testFolder != nil { return install(best.dmg, version: best.version) }
        asking = true
        defer { asking = false }
        let a = NSAlert()
        a.messageText = "PlanMark \(best.version) is available"
        a.informativeText = "You have \(cur). PlanMark will close (asking first about unsaved changes), update and open again."
        a.addButton(withTitle: "Update Now")
        a.addButton(withTitle: "Later")
        a.addButton(withTitle: "Skip This Version")
        switch a.runModal() {
        case .alertFirstButtonReturn: install(best.dmg, version: best.version)
        case .alertThirdButtonReturn: UserDefaults.standard.set(best.version, forKey: Self.skipKey)
        default: laterThisTime = best.version
        }
    }

    private func chooseFolder() {
        let p = NSOpenPanel()
        p.canChooseDirectories = true
        p.canChooseFiles = false
        p.prompt = "Use This Folder"
        p.message = "Choose the folder the PlanMark disk images (PlanMark-x.y.z.dmg) are kept in"
        guard p.runModal() == .OK, let url = p.url else { return }
        if Self.newest(in: url) == nil {
            let a = NSAlert()
            a.messageText = "There's no PlanMark disk image in that folder."
            a.informativeText = "Look for the folder with files named like PlanMark-0.6.0.dmg."
            a.runModal()
            return
        }
        UserDefaults.standard.set(url.path, forKey: Self.folderKey)
        check(quiet: false)
    }

    // MARK: Installing

    @discardableResult
    private static func run(_ tool: String, _ args: [String]) -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: tool)
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { return -1 }
        p.waitUntilExit()
        return p.terminationStatus
    }

    private func showProgress(_ text: String) {
        let w = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 320, height: 70), styleMask: [.titled], backing: .buffered, defer: false)
        w.title = "PlanMark"
        let spin = NSProgressIndicator(frame: NSRect(x: 20, y: 25, width: 20, height: 20))
        spin.style = .spinning
        spin.startAnimation(nil)
        let label = NSTextField(labelWithString: text)
        label.frame = NSRect(x: 52, y: 26, width: 250, height: 18)
        w.contentView?.addSubview(spin)
        w.contentView?.addSubview(label)
        w.center()
        w.makeKeyAndOrderFront(nil)
        progress = w
    }

    /// `trusted`: the disk image's signature checked out, so updating by hand from it can be suggested.
    /// One that didn't is never opened or suggested.
    private func fail(_ message: String, dmg: URL, trusted: Bool) {
        progress?.close()
        progress = nil
        let a = NSAlert()
        a.messageText = "PlanMark couldn't update itself."
        if trusted {
            a.informativeText = "\(message)\n\nYou can still update by hand: open the disk image and drag PlanMark into Applications."
            a.addButton(withTitle: "Open Disk Image")
            a.addButton(withTitle: "Cancel")
            if a.runModal() == .alertFirstButtonReturn { NSWorkspace.shared.open(dmg) }
        } else {
            a.informativeText = message
            a.addButton(withTitle: "OK")
            a.runModal()
        }
    }

    /// Where a new version is put beside the installed app, to be swapped in once PlanMark quits.
    static var stagedURL: URL { Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent(".PlanMark-update.app") }
    /// The script waiting for PlanMark to quit, if "Update Now" was clicked and the quit was cancelled.
    private var waiting: Process?
    /// An update is being copied, checked and staged: no other check or install starts meanwhile.
    private var installing = false

    private func install(_ dmg: URL, version: String) {
        guard !installing else { return }
        let target = Bundle.main.bundleURL
        let fm = FileManager.default
        guard fm.isWritableFile(atPath: target.deletingLastPathComponent().path) else {
            return fail("PlanMark is in a folder it isn't allowed to change (\(target.deletingLastPathComponent().path)).", dmg: dmg, trusted: false)
        }
        // "Update Now" clicked again after a cancelled quit: the script still waiting from then is
        // stopped first (it hasn't touched anything yet), so only one ever swaps the app.
        if let w = waiting, w.isRunning { w.terminate(); w.waitUntilExit() }
        waiting = nil
        installing = true
        showProgress("Getting PlanMark \(version) ready…")
        let pid = ProcessInfo.processInfo.processIdentifier
        DispatchQueue.global(qos: .userInitiated).async {
            let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("PlanMark/Update")
            let mount = support.appendingPathComponent("mnt")
            let staged = Self.stagedURL // beside the app: the swap is a rename
            let local = support.appendingPathComponent("PlanMark.dmg")
            var error: String?
            var trusted = false
            var waiter: Process?
            do {
                Self.run("/usr/bin/hdiutil", ["detach", mount.path, "-force"]) // left from a try that stopped part way
                try? fm.removeItem(at: support)
                try? fm.removeItem(at: staged)
                try fm.createDirectory(at: mount, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                // A private copy of the disk image (reading it downloads it, if it's only in the cloud so
                // far); its signature is checked, and that same copy is what gets installed.
                try fm.copyItem(at: dmg, to: local)
                guard let want = Self.signedHash(of: dmg), Self.sha256(of: local) == want else {
                    throw NSError(domain: "PlanMark", code: 5, userInfo: [NSLocalizedDescriptionKey: "This update isn't signed by PlanMark's publisher (its signature doesn't check out), so it wasn't installed. Don't open it by hand; tell whoever looks after PlanMark."])
                }
                if Self.run("/usr/bin/hdiutil", ["attach", local.path, "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount.path]) != 0 {
                    throw NSError(domain: "PlanMark", code: 1, userInfo: [NSLocalizedDescriptionKey: "The disk image couldn't be opened (is it finished downloading?)."])
                }
                defer { Self.run("/usr/bin/hdiutil", ["detach", mount.path, "-force"]) }
                let app = mount.appendingPathComponent("PlanMark.app")
                guard fm.fileExists(atPath: app.path) else {
                    throw NSError(domain: "PlanMark", code: 2, userInfo: [NSLocalizedDescriptionKey: "The disk image has no PlanMark in it."])
                }
                if Self.run("/usr/bin/ditto", [app.path, staged.path]) != 0 {
                    throw NSError(domain: "PlanMark", code: 3, userInfo: [NSLocalizedDescriptionKey: "The new version couldn't be copied out of the disk image."])
                }
                let got = Bundle(url: staged)?.infoDictionary?["CFBundleShortVersionString"] as? String
                guard got == version else {
                    throw NSError(domain: "PlanMark", code: 4, userInfo: [NSLocalizedDescriptionKey: "The disk image holds version \(got ?? "?"), not \(version)."])
                }
                trusted = true // signed, and the version it says: updating by hand from it is fine
                Self.run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", staged.path])
                // Once PlanMark has quit: the new app goes in place of the old (which comes back if that
                // fails), then opens. If the quit is cancelled, this gives up after ten minutes.
                // The new app is already beside the old one (same folder, same disk), so the swap is two
                // renames; the old one only goes once the new one is in place, and comes back if not.
                let script = """
                pid=\(pid); t="$1"; new="$2"
                i=0; while kill -0 $pid 2>/dev/null; do i=$((i+1)); [ $i -gt 1200 ] && exit 1; sleep 0.5; done
                /bin/rm -rf "$t.old"
                if /bin/mv "$t" "$t.old"; then
                  if /bin/mv "$new" "$t"; then /bin/rm -rf "$t.old"; else /bin/mv "$t.old" "$t"; fi
                fi
                /bin/rm -rf "$new"
                /usr/bin/open "$t"
                """
                let sh = support.appendingPathComponent("install.sh")
                try script.write(to: sh, atomically: true, encoding: .utf8)
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/bin/sh")
                p.arguments = [sh.path, target.path, staged.path]
                p.standardOutput = FileHandle.nullDevice
                p.standardError = FileHandle.nullDevice
                try p.run()
                waiter = p
            } catch let e {
                error = e.localizedDescription
                try? fm.removeItem(at: staged) // nothing half-done is left beside the app
            }
            DispatchQueue.main.async {
                self.waiting = waiter
                // (if the quit below is cancelled, "Update Now" can be clicked again: it starts over)
                defer { self.installing = false }
                // A failure offers the private copy that was checked, never the shared folder's file.
                if let error { return self.fail(error, dmg: local, trusted: trusted) }
                self.progress?.close()
                self.progress = nil
                NSApp.terminate(nil)
            }
        }
    }
}
