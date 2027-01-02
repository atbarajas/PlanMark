using System.Diagnostics;
using System.Runtime.InteropServices;

// The folder a Save window starts in, and "is this the same file?", by the same path rules as everything else
// (win/PathRules.cs itself).
//
//   dotnet publish tests/windows-paths/windows-paths.csproj -c Release -r win-x64 --self-contained -o <folder>
//   <folder>\windows-paths.exe \\server\share\some-folder      (in Windows: a folder on a network share it may write in)
//   (and, after it, the same folder by another share or server name, if there is one: \\other\share2\some-folder)
//
// Everything it makes is in new folders of its own, in that folder and in the temporary one, and goes afterwards.

namespace PlanMark
{
    // (the app's own: win/Program.cs, win/DocForm.cs)
    static class Paths { public static readonly string Roaming = Path.Combine(Path.GetTempPath(), "PlanMark windows-paths " + Guid.NewGuid().ToString("N")), Local = Roaming; }
    static class Log { public static void Write(string what) { } }
    static class AppHost { public static readonly string[] OpenTypes = { "pdf" }; }
    sealed class HostError : Exception { public HostError(string m) : base(m) { } }

    static class Test
    {
        static int failed;
        static void Check(string what, bool ok) { Console.WriteLine($"{(ok ? "ok    " : "FAILED")} {what}"); if (!ok) failed++; }
        static bool Same(string pick, string named) => PathRules.SameFile(pick, named) == PathRules.Same.Yes;
        static bool Unsure(string pick, string named) => PathRules.SameFile(pick, named) == PathRules.Same.Unsure;
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool CreateHardLinkW(string name, string of, IntPtr no);
        static void Subst(params string[] a) { using var p = Process.Start(new ProcessStartInfo("subst.exe", a) { UseShellExecute = false }); p.WaitForExit(); }

        static int Main(string[] a)
        {
            if (a.Length is < 1 or > 2 || a.Any(x => !x.StartsWith(@"\\"))) { Console.WriteLine(@"Name a folder on a network share: \\server\share\folder"); return 2; }
            var share = Path.Combine(a[0], "PlanMark windows-paths " + Guid.NewGuid().ToString("N"));
            var local = Path.Combine(Paths.Roaming, "jobs");
            string drive = null;
            // (every address this PC tried while the test ran, as Windows lists them: the ones nobody has mustn't be there)
            var tried = new HashSet<string>();
            using var stop = new CancellationTokenSource();
            var watch = Task.Run(() =>
            {
                while (!stop.IsCancellationRequested)
                {
                    foreach (var c in System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpConnections())
                        if (c.RemoteEndPoint.ToString() is var to && new[] { "192.0.2.", "198.51.100.", "203.0.113." }.Any(to.StartsWith)) tried.Add(to);
                    Thread.Sleep(5);
                }
            });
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

                Check("the same local file", Same(here, here) && Same(here, here.ToUpperInvariant()) && Same(here, here.Replace('\\', '/')));
                // (the same file, written in ways the other rules refuse)
                foreach (var way in new[] { local + @"\.\plan.pdf", local + @"\gone\..\plan.pdf", @"\\?\" + here, (local + @"\.\plan.pdf").Replace('\\', '/'), here + ".", here + " " })
                    Check($"the same file as {way.Replace(local, "…").Replace(local.Replace('\\', '/'), "…")}", Same(here, way) && !Same(other, way));
                Check("the same file on a share nothing was picked on, written another way", Same(there, share + @"\.\plan.pdf") && Same(there, @"\\?\UNC\" + there[2..]));
                foreach (var odd in new[] { "plan.pdf", @"C:plan.pdf", @"\\.\C:\plan.pdf", @"\\?\GLOBALROOT\x", here + "::$DATA" })
                    Check($"a name that isn't a whole plain path ({odd.Replace(local, "…")}): no file that's there is replaced", Unsure(here, odd) && PathRules.SameFile(Path.Combine(local, "new.pdf"), odd) == PathRules.Same.No);
                Check("another file, or none", !Same(here, other) && !Same(here, null) && !Same(here, ""));
                Check("a file that isn't there just now is still the one by that name, also written another way", Same(Path.Combine(local, "new.pdf"), Path.Combine(local, "new.pdf")) && Same(Path.Combine(local, "new.pdf"), local + @"\gone\..\NEW.pdf") && !Same(Path.Combine(local, "new.pdf"), Path.Combine(local, "newer.pdf")));
                Check("a file on a share nothing was picked on isn't looked at: another could be it, so it isn't replaced, a new one is fine", Unsure(here, there) && PathRules.SameFile(Path.Combine(local, "new.pdf"), there) == PathRules.Same.No);
                Check("...but by its own name it's still known", Same(there, there));

                // Addresses nobody has (kept free for examples): only looking for one takes Windows seconds. Another each
                // time, as Windows remembers for a while which one didn't answer.
                static bool AtOnce(Func<bool> f) { var t = Stopwatch.StartNew(); var r = f(); Console.WriteLine($"       ({t.ElapsedMilliseconds} ms)"); return r && t.ElapsedMilliseconds < 500; }
                Check("a server nothing was picked on is never looked for: the window's folder", AtOnce(() => PathRules.StartFolder(@"\\192.0.2.1\jobs\plans") == null));
                Check("...nor the top of its share", AtOnce(() => PathRules.StartFolder(@"\\198.51.100.1\tops") == null));
                Check("...nor to compare a file", AtOnce(() => Unsure(here, @"\\203.0.113.1\files\plan.pdf")));

                // Folders in a folder, and links to others. (Making a link needs Windows' developer mode or an administrator.)
                string set = Path.Combine(local, "set"), far = Path.Combine(Paths.Roaming, "far");
                Directory.CreateDirectory(Path.Combine(set, "sub", "deeper"));
                Directory.CreateDirectory(Path.Combine(far, "in"));
                foreach (var f in new[] { Path.Combine(set, "a.pdf"), Path.Combine(set, "sub", "b.PDF"), Path.Combine(set, "sub", "deeper", "c.pdf"), Path.Combine(set, "sub", "notes.txt"), Path.Combine(far, "in", "d.pdf") }) File.WriteAllText(f, "made up");
                string Found(bool deep) => string.Join(" ", PathRules.Pdfs(set, deep).Select(x => Path.GetRelativePath(set, x.Path) + (x.Size == 7 ? "" : "?")).Order(StringComparer.Ordinal));
                Check("a folder's PDFs, with and without the folders in it", Found(false) == "a.pdf" && Found(true) == @"a.pdf sub\b.PDF sub\deeper\c.pdf");
                var links = true;
                try { Directory.CreateSymbolicLink(Path.Combine(set, "link"), far); Directory.CreateSymbolicLink(Path.Combine(set, "sub", "away"), @"\\198.51.100.2\jobs"); Directory.CreateSymbolicLink(Path.Combine(far, "on"), @"\\203.0.113.2\jobs"); }
                catch (Exception e) { links = false; Console.WriteLine($"NOT TRIED: links ({e.Message})"); }
                if (links)
                {
                    Check("a link to a folder on this PC is gone into, one to a server nothing was picked on isn't", AtOnce(() => Found(true) == @"a.pdf link\in\d.pdf sub\b.PDF sub\deeper\c.pdf"));
                    Check("...nor is such a folder one a window starts in", AtOnce(() => PathRules.StartFolder(Path.Combine(set, "sub", "away")) == null));
                    Directory.CreateSymbolicLink(Path.Combine(set, "shared"), share);
                    Check("a link to a share nothing was picked on: not gone into", !Found(true).Contains("shared"));
                }

                // Why there's nothing to say about a file: gone for sure, out of reach, or not to be looked at.
                Check("a file that's there, one that's gone, and one whose folder is gone", PathRules.Look(here) == "there" && PathRules.Look(Path.Combine(local, "gone.pdf")) == "missing" && PathRules.Look(Path.Combine(local, "gone", "plan.pdf")) == "missing");
                Check("one on a drive that isn't there can't be reached", PathRules.Look(@"Q:\jobs\plan.pdf") == "unreachable" || Directory.Exists(@"Q:\"));
                Check("a share nothing was picked on is refused, and a server there never looked for", PathRules.Why(there) == "refused" && AtOnce(() => PathRules.Why(@"\\192.0.2.2\jobs\plan.pdf") == "refused"));
                // (the version as the page sends it)
                static System.Text.Json.Nodes.JsonNode Version(long mtime, long size) => System.Text.Json.Nodes.JsonNode.Parse($"{{\"mtime\":{mtime},\"size\":{size}}}");
                static bool Written(string f, System.Text.Json.Nodes.JsonNode expect) { try { FileSafety.CheckUnchanged(f, expect); return true; } catch (HostError) { return false; } }
                var was = Version(new DateTimeOffset(File.GetLastWriteTimeUtc(here)).ToUnixTimeMilliseconds(), new FileInfo(here).Length);
                Check("a save may replace the version it's from, and write one that's gone anew", Written(here, was) && Written(Path.Combine(local, "gone.pdf"), was) && Written(here, null));
                Check("...not another version, nor one that can't be looked at", !Written(here, Version(1, 1)) && (Directory.Exists(@"Q:\") || !Written(@"Q:\jobs\plan.pdf", was)));

                // A version that turns up (a sync, a coworker) between the last look and the swap isn't replaced.
                string late = Path.Combine(local, "late.pdf"), tmp = late + ".tmp";
                bool Swapped(System.Text.Json.Nodes.JsonNode expect, Action then)
                {
                    File.WriteAllText(tmp, "mine");
                    try { FileSafety.SwapIn(tmp, late, expect, then); return true; } catch (HostError) { return false; }
                }
                var nothing = System.Text.Json.Nodes.JsonNode.Parse("{\"absent\":true}");
                foreach (var (what, expect) in new[] { ("gone since it was opened", was), ("gone, and its version not known", nothing) })
                {
                    File.Delete(late);
                    Check($"{what}: made anew", Swapped(expect, null) && File.ReadAllText(late) == "mine" && !File.Exists(tmp));
                    File.Delete(late);
                    Check("...not over one that comes back at the last moment", !Swapped(expect, () => File.WriteAllText(late, "theirs")) && File.ReadAllText(late) == "theirs" && !File.Exists(tmp));
                }
                // A copy, where a Save window picked: only over what was there then.
                File.Delete(late);
                var none = FileSafety.AsNow(late);
                Check("a copy to a new name is made, not over a file that turns up there", Swapped(none, null) && !Swapped(none, null) && File.ReadAllText(late) == "mine" && !File.Exists(tmp));
                Check("a copy over a file that was there", Swapped(FileSafety.AsNow(late), null));
                var then = FileSafety.AsNow(late);
                File.WriteAllText(late, "theirs");
                Check("...not once that changed", !Swapped(then, null) && File.ReadAllText(late) == "theirs");
                Check("...nor over one that's back before that", !Swapped(nothing, null) && File.ReadAllText(late) == "theirs" && !File.Exists(tmp));
                Check("the version it's from is replaced", Swapped(Version(new DateTimeOffset(File.GetLastWriteTimeUtc(late)).ToUnixTimeMilliseconds(), 6), null) && File.ReadAllText(late) == "mine" && !File.Exists(tmp));

                drive = "ZYXWVUTSRQPONM".Select(c => c + ":").First(d => !Directory.Exists(d + @"\") && !DriveInfo.GetDrives().Any(x => x.Name.StartsWith(d)));
                Subst(drive, local);
                Check("the same file by another drive letter, both ways", Same(drive + @"\plan.pdf", here) && Same(here, drive + @"\plan.pdf"));
                Check("...also while it isn't there", Same(drive + @"\new.pdf", Path.Combine(local, "new.pdf")) && Same(Path.Combine(local, "new.pdf"), drive + @"\new.pdf") && PathRules.SameFile(drive + @"\newer.pdf", Path.Combine(local, "new.pdf")) == PathRules.Same.No);

                var twin = Path.Combine(local, "twin.pdf");
                if (CreateHardLinkW(twin, here, IntPtr.Zero)) Check("the same file under two names", Same(twin, here) && !Same(twin, other));

                // The same folder by two names: first only the other one was picked on, then both.
                string alias = a.Length > 1 ? Path.Combine(a[1], Path.GetFileName(share)) : null, beside = Path.Combine(share, "beside.pdf");
                File.WriteAllText(beside, "made up");
                if (alias == null) Console.WriteLine("NOT TRIED: a folder shared under two names (none given)");
                else
                {
                    PathRules.Pick(Path.Combine(alias, "beside.pdf"));
                    Check("a folder shared under two names, one picked on: its file isn't replaced under the other", Unsure(Path.Combine(alias, "plan.pdf"), there));
                    Check("...but a new file can be saved there", PathRules.SameFile(Path.Combine(alias, "new.pdf"), there) == PathRules.Same.No);
                }

                PathRules.Pick(there);
                if (alias != null) Check("...both picked on: still not, and another file there can be", PathRules.SameFile(Path.Combine(alias, "plan.pdf"), there) != PathRules.Same.No && PathRules.SameFile(Path.Combine(alias, "beside.pdf"), there) == PathRules.Same.No);
                Check("once a file on the share was picked: the window starts there", PathRules.StartFolder(share) == share);
                if (links) Check("...and a link to it is gone into", Found(true).Contains(@"shared\plan.pdf"));
                Check("...and a file that's gone from it is missing", PathRules.Why(there) == "there" && PathRules.Why(Path.Combine(share, "gone.pdf")) == "missing");
                var off = Path.GetPathRoot(there) + @" gone\plan.pdf"; // (the share beside it, which isn't there)
                Check("...while a share that doesn't answer can't be reached", PathRules.Look(off) == "unreachable" && !Written(off, was));
                Check("...and its files are compared", Same(there, there) && PathRules.SameFile(beside, there) == PathRules.Same.No);
                Check("...one that was moved away since is no reason to refuse another", PathRules.SameFile(beside, Path.Combine(share, "gone.pdf")) == PathRules.Same.No);
            }
            finally
            {
                stop.Cancel();
                watch.Wait();
                Check($"no server nothing was picked on was tried{(tried.Count > 0 ? ": " + string.Join(", ", tried) : "")}", tried.Count == 0);
                if (drive != null) Subst(drive, "/d");
                foreach (var d in new[] { share, Paths.Roaming }) try { Directory.Delete(d, true); } catch { }
            }
            Console.WriteLine(failed == 0 ? "All passed" : $"{failed} FAILED");
            return failed == 0 ? 0 : 1;
        }
    }
}
