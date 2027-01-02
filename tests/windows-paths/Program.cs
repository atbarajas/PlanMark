using System.Diagnostics;

// The folder a Save window starts in, and "is this the same file?", by the same path rules as everything else
// (win/PathRules.cs itself).
//
//   dotnet publish tests/windows-paths/windows-paths.csproj -c Release -r win-x64 --self-contained -o <folder>
//   <folder>\windows-paths.exe \\server\share\some-folder      (in Windows: a folder on a network share it may write in)
//
// Everything it makes is in new folders of its own, in that folder and in the temporary one, and goes afterwards.

namespace PlanMark
{
    // (the app's own: win/Program.cs, win/DocForm.cs)
    static class Paths { public static readonly string Roaming = Path.Combine(Path.GetTempPath(), "PlanMark windows-paths " + Guid.NewGuid().ToString("N")); }
    sealed class HostError : Exception { public HostError(string m) : base(m) { } }

    static class Test
    {
        static int failed;
        static void Check(string what, bool ok) { Console.WriteLine($"{(ok ? "ok    " : "FAILED")} {what}"); if (!ok) failed++; }
        static void Subst(params string[] a) { using var p = Process.Start(new ProcessStartInfo("subst.exe", a) { UseShellExecute = false }); p.WaitForExit(); }

        static int Main(string[] a)
        {
            if (a.Length != 1 || !a[0].StartsWith(@"\\")) { Console.WriteLine(@"Name a folder on a network share: \\server\share\folder"); return 2; }
            var share = Path.Combine(a[0], "PlanMark windows-paths " + Guid.NewGuid().ToString("N"));
            var local = Path.Combine(Paths.Roaming, "jobs");
            string drive = null;
            try
            {
                Directory.CreateDirectory(share);
                Directory.CreateDirectory(local);
                string there = Path.Combine(share, "plan.pdf"), here = Path.Combine(local, "plan.pdf"), other = Path.Combine(local, "other.pdf");
                foreach (var f in new[] { there, here, other }) File.WriteAllText(f, "made up");

                Check("a local folder: the window starts there", PathRules.StartFolder(local) == local);
                Check("one that isn't there, or no folder: it doesn't", PathRules.StartFolder(Path.Combine(local, "gone")) == null && PathRules.StartFolder(null) == null && PathRules.StartFolder("") == null);
                Check("a path that isn't a whole, plain one: it doesn't", PathRules.StartFolder(@"jobs") == null && PathRules.StartFolder(local + @"\..\jobs") == null && PathRules.StartFolder(@"\\?\" + local) == null);
                Check("a share nothing was picked on: it doesn't", PathRules.StartFolder(share) == null);

                Check("the same local file", PathRules.SameFile(here, here) && PathRules.SameFile(here, here.ToUpperInvariant()) && PathRules.SameFile(here, here.Replace('\\', '/')));
                // (the same file, written in ways the other rules refuse)
                foreach (var way in new[] { local + @"\.\plan.pdf", local + @"\gone\..\plan.pdf", @"\\?\" + here, (local + @"\.\plan.pdf").Replace('\\', '/'), here + ".", here + " " })
                    Check($"the same file as {way.Replace(local, "…").Replace(local.Replace('\\', '/'), "…")}", PathRules.SameFile(here, way) && !PathRules.SameFile(other, way));
                Check("the same file on a share nothing was picked on, written another way", PathRules.SameFile(there, share + @"\.\plan.pdf") && PathRules.SameFile(there, @"\\?\UNC\" + there[2..]));
                foreach (var odd in new[] { "plan.pdf", @"C:plan.pdf", @"\\.\C:\plan.pdf", @"\\?\GLOBALROOT\x", here + "::$DATA" })
                    Check($"a name that isn't a whole plain path ({odd.Replace(local, "…")}): no file that's there is replaced", PathRules.SameFile(here, odd) && !PathRules.SameFile(Path.Combine(local, "new.pdf"), odd));
                Check("another file, or none", !PathRules.SameFile(here, other) && !PathRules.SameFile(here, null) && !PathRules.SameFile(here, ""));
                Check("a new file isn't one that's there", !PathRules.SameFile(Path.Combine(local, "new.pdf"), Path.Combine(local, "new.pdf")));
                Check("a file on a share nothing was picked on isn't looked at", !PathRules.SameFile(here, there));
                Check("...but by its own name it's still known", PathRules.SameFile(there, there));

                // Addresses nobody has (kept free for examples): only looking for one takes Windows seconds. Another each
                // time, as Windows remembers for a while which one didn't answer.
                static bool AtOnce(Func<bool> f) { var t = Stopwatch.StartNew(); var r = f(); Console.WriteLine($"       ({t.ElapsedMilliseconds} ms)"); return r && t.ElapsedMilliseconds < 500; }
                Check("a server nothing was picked on is never looked for: the window's folder", AtOnce(() => PathRules.StartFolder(@"\\192.0.2.1\jobs\plans") == null));
                Check("...nor the top of its share", AtOnce(() => PathRules.StartFolder(@"\\198.51.100.1\tops") == null));
                Check("...nor to compare a file", AtOnce(() => !PathRules.SameFile(here, @"\\203.0.113.1\files\plan.pdf")));

                drive = "ZYXWVUTSRQPONM".Select(c => c + ":").First(d => !Directory.Exists(d + @"\") && !DriveInfo.GetDrives().Any(x => x.Name.StartsWith(d)));
                Subst(drive, local);
                Check("the same file by another drive letter, both ways", PathRules.SameFile(drive + @"\plan.pdf", here) && PathRules.SameFile(here, drive + @"\plan.pdf"));

                PathRules.Pick(there);
                Check("once a file on the share was picked: the window starts there", PathRules.StartFolder(share) == share);
                Check("...and its files are compared", PathRules.SameFile(there, there) && !PathRules.SameFile(there, here));
            }
            finally
            {
                if (drive != null) Subst(drive, "/d");
                foreach (var d in new[] { share, Paths.Roaming }) try { Directory.Delete(d, true); } catch { }
            }
            Console.WriteLine(failed == 0 ? "All passed" : $"{failed} FAILED");
            return failed == 0 ? 0 : 1;
        }
    }
}
