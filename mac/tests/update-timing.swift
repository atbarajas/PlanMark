import Foundation

// Checks the Mac updater's timing and version order (mac/update.swift). Built and run by the Mac test
// build (.github/workflows/mac-test-build.yml), with update.swift:
//   xcrun swiftc -parse-as-library mac/update.swift mac/tests/update-timing.swift -o /tmp/t && /tmp/t
@main
struct UpdateDueTest {
    static func main() {
        var failed = 0
        func check(_ ok: Bool, _ what: String) { if !ok { failed += 1; print("FAIL: \(what)") } else { print("ok: \(what)") } }
        check(Updater.looksAfterOpening == [10, 180], "looks 10 seconds and 3 minutes after opening, and no more")
        check(!Updater.newer("2026.12.03", than: "2026.12.03") && Updater.newer("2026.12.03", than: "2026.12.02")
              && Updater.newer("2027.01.01", than: "2026.12.04") && Updater.newer("2026.12.02", than: "2026.12.1"), "versions with leading zeros")
        if failed > 0 { print("\(failed) failed"); exit(1) }
        print("all passed")
    }
}
