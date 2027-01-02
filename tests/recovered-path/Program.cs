using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;

// A PDF with unsaved changes, PlanMark stops, and its recovery copy is opened again: may it be saved where it
// was? (win/PathRules.cs and win/FileSafety.cs themselves. Each "start" of PlanMark is a process of its own.)
//
//   dotnet publish tests/recovered-path/recovered-path.csproj -c Release -r win-x64 --self-contained -o <folder>
//   <folder>\recovered-path.exe \\server\share\some-folder      (in Windows: a folder on a network share it may write in)
//
// Everything it makes is in new folders of its own, in that folder, in the temporary one and at the top of its drive,
// and goes afterwards.

namespace PlanMark
{
    // (the app's own: win/Program.cs, win/DocForm.cs)
    static class Paths
    {
        static readonly string home = Environment.GetEnvironmentVariable("PLANMARK_TEST_HOME") ?? throw new Exception("No test folder");
        public static string Roaming => Path.Combine(home, "roaming");
        public static string Local => Path.Combine(home, "local");
    }
    sealed class HostError : Exception { public HostError(string m) : base(m) { } }
    static class AppHost { public static readonly string[] OpenTypes = { "pdf" }; }
    static class Log { public static void Write(string what) { } }

    // A drive letter for a network folder, for this run only (net.exe's own way changes a setting of Windows).
    static class DriveLetter
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct Resource { public int Scope, Type, DisplayType, Usage; public string LocalName, RemoteName, Comment, Provider; }
        [DllImport("mpr.dll", CharSet = CharSet.Unicode)] static extern int WNetAddConnection2W(ref Resource what, string password, string user, int flags);
        [DllImport("mpr.dll", CharSet = CharSet.Unicode)] static extern int WNetCancelConnection2W(string name, int flags, bool force);
        public static bool Make(string letter, string folder)
        {
            var what = new Resource { Type = 1, LocalName = letter, RemoteName = folder }; // (1: a disk)
            return WNetAddConnection2W(ref what, null, null, 4) == 0; // (4: not remembered)
        }
        public static void Remove(string letter) => WNetCancelConnection2W(letter, 0, true);
    }

    static class Test
    {
        static int failed;
        static void Check(string what, bool ok) { Console.WriteLine($"{(ok ? "ok    " : "FAILED")} {what}"); if (!ok) failed++; }

        static int Main(string[] a)
        {
            if (a.Length > 1 && a[0] == "start") { Console.OutputEncoding = Encoding.UTF8; return Start(a[1], a.Skip(2).ToArray()); }
            if (a.Length != 1 || !a[0].StartsWith(@"\\")) { Console.WriteLine(@"Name a folder on a network share: \\server\share\folder"); return 2; }

            var temp = Path.Combine(Path.GetTempPath(), "PlanMark recovered-path " + Guid.NewGuid().ToString("N"));
            var ordinary = Path.Combine(Path.GetPathRoot(temp), Path.GetFileName(temp)); // (the temporary folder is one PlanMark stays out of)
            var share = Path.Combine(a[0], "PlanMark recovered-path " + Guid.NewGuid().ToString("N"));
            try
            {
                Directory.CreateDirectory(temp);
                Directory.CreateDirectory(share);
                var pdf = Path.Combine(share, "plan.pdf");
                var other = Path.Combine(share, "other.pdf");
                File.WriteAllText(pdf, "made up");
                File.WriteAllText(other, "made up");

                Swaps(Path.Combine(temp, "swaps"));
                Swaps(Path.Combine(share, "swaps"));

                string Home(string name) { var h = Path.Combine(temp, name); Directory.CreateDirectory(h); return h; }
                string Run(string home, params string[] args)
                {
                    var p = new ProcessStartInfo(Environment.ProcessPath) { RedirectStandardOutput = true, UseShellExecute = false, StandardOutputEncoding = Encoding.UTF8 };
                    p.ArgumentList.Add("start");
                    foreach (var x in args) p.ArgumentList.Add(x);
                    p.Environment["PLANMARK_TEST_HOME"] = home;
                    using var run = Process.Start(p);
                    var said = run.StandardOutput.ReadToEnd().Trim();
                    run.WaitForExit();
                    return run.ExitCode == 0 ? said : "stopped: " + said;
                }

                var h1 = Home("network");
                Check("a PDF on a share: saved while it's open", Run(h1, "edit", pdf, "pick") == "yes");
                Check("PlanMark stopped: its recovered PDF can be saved there", Run(h1, "recover", pdf) == "yes, 1 offered");
                Check("the copy is made again, PlanMark stops again: still", Run(h1, "recover-edit", pdf) == "yes" && Run(h1, "recover", pdf) == "yes, 1 offered");
                Check("without asking for the copies, the share stays closed", Run(h1, "look", pdf) == "no");

                var h2 = Home("never-picked");
                Check("a share nobody picked anything on is closed", Run(h2, "edit", pdf, "named") == "no");
                Check("...and a recovery copy that only names it doesn't open it", Run(h2, "recover", pdf) == "no, 1 offered");
                var h3 = Home("page-says");
                Run(h3, "edit", pdf, "claimed");
                Check("...also if the page says it was picked", Run(h3, "recover", pdf) == "no, 1 offered");

                var h4 = Home("same-share");
                Check("a PDF the page opened on a share something else was picked on", Run(h4, "edit", pdf, "pick-other", other) == "yes");
                Check("...can be saved after a restart", Run(h4, "recover", pdf) == "yes, 1 offered");

                // A file in a folder PlanMark stays out of, unless the user picks the file.
                var hidden = Path.Combine(temp, ".jobs");
                Directory.CreateDirectory(hidden);
                var mine = Path.Combine(hidden, "plan.pdf");
                var beside = Path.Combine(hidden, "beside.pdf");
                File.WriteAllText(mine, "made up");
                File.WriteAllText(beside, "made up");
                var h5 = Home("hidden");
                Check("a picked PDF in a folder PlanMark stays out of", Run(h5, "edit", mine, "pick") == "yes");
                Check("...can be saved after a restart", Run(h5, "recover", mine) == "yes, 1 offered");
                Check("...and nothing else in that folder", Run(h5, "recover", beside) == "no, 1 offered");

                // Offered isn't reopened: looking at the list, Not now and Delete allow nothing.
                var h6 = Home("not-reopened");
                Run(h6, "edit", pdf, "pick");
                Check("the copy is only listed: its share stays closed", Run(h6, "list", pdf) == "no, 1 offered");
                Check("the copy is deleted instead: still closed", Run(h6, "delete", pdf) == "no, 1 offered" && Run(h6, "recover", pdf) == "no, 0 offered");

                // Opening the copy isn't a yes either: only the answer to the app's own question is.
                var h8 = Home("asked");
                Run(h8, "edit", pdf, "pick");
                Check("the copy is read, and nobody was asked: still closed", Run(h8, "read", pdf) == "no, 1 offered");
                Check("the question is up: still closed, and it names the file and the share", Run(h8, "waiting", pdf) == $"no, asked about {pdf} on {PathRules.ShareOf(pdf)}");
                h8 = Home("answered"); // (a copy of its own: the answer just given stays with that one)
                Run(h8, "edit", pdf, "pick");
                Check("the answer is no: still closed, and it isn't asked again", Run(h8, "no", pdf) == "no, asked 1, not one");
                Check("...the next start knows the answer: it isn't asked, and the copy mustn't replace its file", Run(h8, "answered", pdf) == "no, asked 0, 1 offered: a PDF of its own");
                // Saved as another PDF after a no, changed, stopped, and a no again: neither may be replaced.
                var h25 = Home("second-no");
                Run(h25, "edit", pdf, "pick", "over", @"C:\first.pdf", @"C:\older.pdf");
                Check("a second no, for the PDF it was saved as: that one mustn't be replaced, nor those before it", Run(h25, "both", pdf) == pdf + @" | C:\first.pdf C:\older.pdf");
                var h26 = Home("same-no");
                Run(h26, "edit", pdf, "pick", "over", pdf.ToUpperInvariant());
                Check("...the same one twice is noted once", Run(h26, "both", pdf) == pdf + " |");
                var h13 = Home("stopped");
                Run(h13, "edit", pdf, "pick");
                Check("the page stops right after a no, and starts again: the answer is still no", Run(h13, "page-stops", pdf) == "asked 1, not one, and in the copy");
                var h14 = Home("stopped-asking");
                Run(h14, "edit", pdf, "pick");
                Check("the page stops while the question is up: it's told the answer once there is one", Run(h14, "page-stops-asking", pdf) == "asked 1, not one");
                var h15 = Home("not-written");
                Run(h15, "edit", pdf, "pick");
                Check("the answer can't be written: it counts until PlanMark is closed", Run(h15, "not-written", pdf) == "asked 1, not one");
                Check("...the next start asks again, also if something was opened on that share first, and no is a no", Run(h15, "open-first", pdf, other) == "asked 1, not one: a PDF of its own");
                var h21 = Home("not-written-yes");
                Run(h21, "edit", pdf, "pick");
                Run(h21, "not-written", pdf);
                Check("...and yes is a yes, and isn't asked about again", Run(h21, "recover", pdf) == "yes, 1 offered" && Run(h21, "open-first", pdf, other) == "asked 0, not : still that file's");
                var h22 = Home("not-written-no-key");
                Run(h22, "edit", pdf, "pick");
                Run(h22, "not-written", pdf);
                File.Delete(Path.Combine(h22, "local", "recovery-key"));
                Check("...and if it can't be asked then: no", Run(h22, "open-first", pdf, other) == "asked 0, not one: a PDF of its own");
                var h23 = Home("not-noted");
                Run(h23, "edit", pdf, "pick");
                Check("the question can't be noted with the copy first: it isn't asked, and that's a no", Run(h23, "not-noted", pdf) == "asked 0, not one");
                var h24 = Home("unanswered");
                Run(h24, "edit", pdf, "pick");
                Run(h24, "stops-asking", pdf);
                Check("PlanMark stops while the question is up: asked again, also if something was opened on that share first", Run(h24, "open-first", pdf, other) == "asked 1, not one: a PDF of its own");
                var h16 = Home("saved-elsewhere");
                Run(h16, "edit", pdf, "pick");
                Check("saved somewhere else after a no: its next copy is that file's", Run(h16, "elsewhere", pdf, other) == "told no, then yes");
                var h17 = Home("no-question");
                Run(h17, "edit", pdf, "pick");
                Check("the question can't be shown: that's a no", Run(h17, "no-question", pdf) == "no, not one");
                Check("a copy that isn't there isn't asked about", Run(h8, "wrong-ids", pdf) == "no, asked 0");
                var h9 = Home("local");
                Directory.CreateDirectory(ordinary);
                var plain = Path.Combine(ordinary, "plan.pdf");
                File.WriteAllText(plain, "made up");
                Run(h9, "edit", plain, "pick");
                Check("a PDF in an ordinary folder isn't asked about", Run(h9, "no", plain) == "yes, asked 0");

                // More than fit in one question: every one is shown, and a yes is only for those shown with it.
                var h11 = Home("many");
                var lots = Enumerable.Range(1, 15).Select(n => Path.Combine(hidden, $"lot{n:00}.pdf")).ToArray();
                foreach (var f in lots) File.WriteAllText(f, "made up");
                Run(h11, new[] { "edit-lots" }.Concat(lots).ToArray());
                Check("fifteen copies: asked about in three parts, all named, and a yes only counts for its own part",
                    Run(h11, new[] { "recover-lots" }.Concat(lots).ToArray()) == "6 6 3, 15 named, saved back 9: only those said yes to");

                // PlanMark stops in the middle of the questions: the noes given so far stay.
                var h18 = Home("between");
                Run(h18, new[] { "edit-lots" }.Concat(lots).ToArray());
                Run(h18, new[] { "stop-at-second" }.Concat(lots).ToArray());
                Check("fifteen copies, PlanMark stops at the second question: the first six are still a no", Run(h18, new[] { "asked-now" }.Concat(lots).ToArray()) == "6 of their own, asked about 9");

                // A drive letter for a folder on the share that PlanMark stays out of: the file itself is picked.
                var away = Path.Combine(share, ".away");
                Directory.CreateDirectory(away);
                File.WriteAllText(Path.Combine(away, "plan.pdf"), "made up");
                var letter = Enumerable.Range('G', 20).Select(c => $"{(char)c}:").FirstOrDefault(d => !Directory.GetLogicalDrives().Contains(d + "\\", StringComparer.OrdinalIgnoreCase));
                if (letter == null || !DriveLetter.Make(letter, away)) Console.WriteLine("       (skipped: a drive letter for the share, Windows wouldn't make one)");
                else
                    try
                    {
                        var h19 = Home("letter");
                        var there = letter + @"\plan.pdf";
                        Check("a picked PDF on a drive letter for such a folder", Run(h19, "edit", there, "pick") == "yes");
                        Check("...needs asking about after a restart", Run(h19, "look", there) == "no" && Run(h19, "waiting", there) == $"no, asked about {there} on {PathRules.ShareOf(away)}");
                        var h20 = Home("letter-yes");
                        Run(h20, "edit", there, "pick");
                        Check("...and can be saved after a yes", Run(h20, "recover", there) == "yes, 1 offered");
                    }
                    finally { DriveLetter.Remove(letter); }

                // A server that's gone (192.0.2.1 is kept free for examples), on a share picked on since the start, doesn't hold up the copies.
                var h12 = Home("gone");
                Check("a server that's gone doesn't hold up reopening", Run(h12, "gone", @"\\192.0.2.1\jobs\plan.pdf") == "at once");

                // Several start at once, the first time: each one's copy counts after the restart.
                ThreadPool.SetMinThreads(16, 16);
                bool AtOnce(bool brokenKey)
                {
                    for (var round = 0; round < 8; round++)
                    {
                        var race = Home($"at-once-{brokenKey}-{round}");
                        if (brokenKey) { Directory.CreateDirectory(Path.Combine(race, "local")); File.WriteAllBytes(Path.Combine(race, "local", "recovery-key"), new byte[5]); }
                        var at = DateTime.UtcNow.AddSeconds(2.5).Ticks.ToString();
                        var many = Enumerable.Range(1, 8).Select(n => Task.Run(() => Run(race, "edit-at", pdf, $"c{n}", at))).ToArray();
                        Task.WaitAll(many);
                        var each = Run(race, "recover-each", pdf);
                        if (many.All(x => x.Result == "yes") && each == "8 of 8") continue;
                        Console.WriteLine($"       (round {round + 1}: {string.Join(", ", many.Select(x => x.Result))}; {each})");
                        return false;
                    }
                    return true;
                }
                Check("eight PlanMarks start at once without a key, eight times: each one's copy counts", AtOnce(false));
                Check("...also with a broken key", AtOnce(true));

                // A note that isn't whole, or isn't this copy's: the copy is offered and opens, and nothing is allowed.
                void Bad(string what, Action<string> spoil)
                {
                    var h = Home("bad-" + Guid.NewGuid().ToString("N"));
                    Run(h, "edit", pdf, "pick");
                    spoil(Path.Combine(h, "local"));
                    Check($"{what}: the copy is offered, nothing is allowed", Run(h, "recover", pdf) == "no, 1 offered");
                }
                static string Note(string local) => Path.Combine(local, "Recovery", "one.json");
                void BadNote(string what, Action<JsonObject> change) => Bad(what, local =>
                {
                    var o = (JsonObject)JsonNode.Parse(File.ReadAllText(Note(local)));
                    change(o);
                    File.WriteAllText(Note(local), o.ToJsonString());
                });
                foreach (var bad in new[] { "5", "null", "{}", "[]", "{\"note\":7,\"seal\":{}}", "{\"note\":\"{}\",\"seal\":\"00\"}" })
                    BadNote($"a note that's {bad}", o => o["picked"] = JsonNode.Parse(bad));
                Bad("a note with the same name in it twice", local =>
                {
                    var was = File.ReadAllText(Note(local));
                    var now = was.Replace("\"picked\":{", "\"picked\":{\"note\":\"{}\",");
                    if (now == was) throw new Exception("No note to spoil");
                    File.WriteAllText(Note(local), now);
                });
                foreach (var twice in new[] { "\"picked\":{},", "\"picked\":null,", "\"pick\\u0065d\":{}," })
                    Bad($"two notes in the copy ({twice.TrimEnd(',')} first)", local => File.WriteAllText(Note(local), "{" + twice + File.ReadAllText(Note(local))[1..]));
                Bad("two whole notes in the copy", local =>
                {
                    var was = File.ReadAllText(Note(local));
                    File.WriteAllText(Note(local), was[..^1] + ",\"picked\":" + JsonNode.Parse(was)["picked"].ToJsonString() + "}");
                });
                var h10 = Home("twice");
                Run(h10, "edit", pdf, "pick");
                File.WriteAllText(Note(Path.Combine(h10, "local")), "{\"name\":\"old.pdf\"," + File.ReadAllText(Note(Path.Combine(h10, "local")))[1..]);
                Check("something else in the copy twice: it's offered, and counts", Run(h10, "recover", pdf) == "yes, 1 offered");
                BadNote("another path in the copy", o => o["path"] = other);
                BadNote("another share added", o => o["picked"]["note"] = ((string)o["picked"]["note"]).Replace("\"shares\":[", "\"shares\":[\"\\\\\\\\elsewhere\\\\x\","));
                BadNote("no seal", o => ((JsonObject)o["picked"]).Remove("seal"));
                Bad("another PDF in the copy", local => File.WriteAllText(Path.Combine(local, "Recovery", "one.pdf"), "something else"));
                Bad("the copy under another id", local =>
                {
                    foreach (var x in new[] { ".json", ".pdf" }) File.Move(Path.Combine(local, "Recovery", "one" + x), Path.Combine(local, "Recovery", "two" + x));
                });
                Bad("the key gone", local => File.Delete(Path.Combine(local, "recovery-key")));
                Bad("another key", local => File.WriteAllBytes(Path.Combine(local, "recovery-key"), new byte[32]));

                // What a note may say at all, also with a seal: only its own file, and the shares of that.
                var h7 = Home("says");
                string Q(params string[] x) => new JsonArray(x.Select(y => (JsonNode)y).ToArray()).ToJsonString();
                var sh = PathRules.ShareOf(pdf);
                string Says(string files, string on) => Run(h7, "says", pdf, $"{{\"files\":{files},\"shares\":{on}}}");
                Check("a note of its own file and share counts", Says(Q(pdf), Q(sh)) == "taken, yes");
                Check("...not with another file", Says(Q(other), Q(sh)) == "refused, no");
                Check("...not with a share that isn't the file's", Says(Q(pdf), Q(sh, @"\\elsewhere\x")) == "refused, no");
                Check("...not with three files", Says(Q(pdf, pdf, other), Q(sh)) == "refused, no");
                Check("...not with something else in it", Says("7", Q(sh)) == "refused, no" && Says(Q(pdf), "{}") == "refused, no" && Says("[null]", Q(sh)) == "refused, no");
            }
            finally
            {
                foreach (var d in new[] { temp, share, ordinary }) try { Directory.Delete(d, true); } catch { }
            }
            Console.WriteLine(failed == 0 ? "All passed" : $"{failed} FAILED");
            return failed == 0 ? 0 : 1;
        }

        // What a save may put in place of what (FileSafety.SwapIn), in this folder.
        static void Swaps(string dir)
        {
            Directory.CreateDirectory(dir);
            var to = Path.Combine(dir, "plan.pdf");
            string Put(JsonNode expect, string was)
            {
                if (was == null) File.Delete(to); else File.WriteAllText(to, was);
                var tmp = Path.Combine(dir, ".new.tmp");
                File.WriteAllText(tmp, "new");
                string said = null;
                try { FileSafety.SwapIn(tmp, to, expect); } catch (HostError e) { said = e.Message; }
                var left = File.Exists(tmp);
                File.Delete(tmp);
                return $"{(File.Exists(to) ? File.ReadAllText(to) : "nothing")}{(said == null ? "" : ", refused")}{(left && was != null ? ", left over" : "")}";
            }
            string Sha(string text) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();
            JsonObject Is(string sha) { var s = FileSafety.Stamp(to); return (JsonObject)JsonNode.Parse($"{{\"mtime\":{s["mtime"]},\"size\":{s["size"]},\"sha256\":\"{sha}\"}}"); } // (read from text, as the page's are)
            Check("a new file goes in under a free name", Put(new JsonObject { ["absent"] = true }, null) == "new");
            Check("but never over another one", Put(new JsonObject { ["absent"] = true }, "theirs") == "theirs, refused");
            File.WriteAllText(to, "old1");
            var t = File.GetLastWriteTimeUtc(to);
            var want = Is(Sha("old1"));
            File.WriteAllText(to, "old2");
            File.SetLastWriteTimeUtc(to, t);
            var tmp2 = Path.Combine(dir, ".new.tmp");
            File.WriteAllText(tmp2, "new");
            var no = false;
            try { FileSafety.SwapIn(tmp2, to, want); } catch (HostError) { no = true; }
            Check("nor over one of the same size and time with something else in it", no && File.ReadAllText(to) == "old2" && !File.Exists(tmp2));
            Check("one that's gone isn't the one that was loaded", Put(want, null) == "nothing, refused");
            File.WriteAllText(to, "old1");
            File.SetLastWriteTimeUtc(to, t);
            File.WriteAllText(tmp2, "new");
            FileSafety.SwapIn(tmp2, to, want);
            Check("the one that was loaded is replaced", File.ReadAllText(to) == "new" && !File.Exists(tmp2));
            Check("with nothing said about it, as before", Put(null, "old") == "new" && Put(null, null) == "new");
        }

        // One start of PlanMark, which ends without tidying up, as in a crash.
        static int Start(string what, string[] a)
        {
            var pdf = a[0];
            var files = new FileSafety();
            string MaySave() => PathRules.Allowed(pdf, write: true) != null && PathRules.Allowed(pdf) != null ? "yes" : "no";
            void Copy(JsonObject meta, string id = "one") => files.SaveRecovery(id, Convert.ToBase64String(Encoding.UTF8.GetBytes("made up")), meta).Wait();
            if (what == "edit-lots")
            {
                foreach (var f in a) { PathRules.Pick(f); files.SaveRecovery(Path.GetFileNameWithoutExtension(f), "AAAA", new() { ["path"] = f }).Wait(); }
                return 0;
            }
            if (what == "recover-lots")
            {
                var parts = new List<List<string>>();
                var no = files.Reopen(files.RecoveryList().Select(r => r.Id), q => { parts.Add(q.Files); return q.Part != 2; }).Result;
                var back = a.Where(f => PathRules.Allowed(f, write: true) != null).ToList();
                var right = back.ToHashSet().SetEquals(parts[0].Concat(parts[2])) && no.Select(x => x + ".pdf").ToHashSet().SetEquals(parts[1].Select(Path.GetFileName));
                Console.WriteLine($"{string.Join(" ", parts.Select(x => x.Count))}, {parts.SelectMany(x => x).Intersect(a).Count()} named, saved back {back.Count}: {(right ? "only those said yes to" : "others")}");
                return 0;
            }
            if (what == "stop-at-second")
            {
                files.Reopen(files.RecoveryList().Select(r => r.Id), q => { if (q.Part == 2) Environment.Exit(0); return false; }).Wait();
                return 0;
            }
            if (what == "asked-now")
            {
                var l = files.RecoveryList();
                var n = 0;
                files.Reopen(l.Select(r => r.Id), q => { n += q.Files.Count; return false; }).Wait();
                Console.WriteLine($"{l.Count(r => OfItsOwn(r.Meta, a.First(f => Path.GetFileNameWithoutExtension(f) == r.Id)))} of their own, asked about {n}");
                return 0;
            }
            if (what == "gone")
            {
                PathRules.AllowAgain(pdf, (JsonObject)JsonNode.Parse(new JsonObject { ["files"] = new JsonArray(pdf), ["shares"] = new JsonArray(PathRules.ShareOf(pdf)) }.ToJsonString()));
                files.SaveRecovery("one", "AAAA", new() { ["path"] = pdf }).Wait();
                var t = Stopwatch.StartNew();
                files.Reopen(new[] { "one" }, _ => false).Wait();
                Console.WriteLine(t.ElapsedMilliseconds < 1000 ? "at once" : $"{t.ElapsedMilliseconds} ms");
                return 0;
            }
            static bool OfItsOwn(JsonObject m, string file) => m["path"] == null && m["stamp"] == null && (string)m["notOver"] == file;
            JsonObject Meta() => new() { ["name"] = "plan.pdf", ["path"] = pdf };
            if (what == "edit")
            {
                if (a[1] == "pick") PathRules.Pick(pdf);
                if (a[1] == "pick-other") PathRules.Pick(a[2]);
                var meta = Meta();
                if (a[1] == "claimed") meta["picked"] = new JsonObject { ["files"] = new JsonArray(pdf), ["shares"] = new JsonArray(PathRules.ShareOf(pdf)) };
                if (a.Length > 3 && a[2] == "over") { meta["notOver"] = a[3]; if (a.Length > 4) meta["notOverToo"] = new JsonArray(a.Skip(4).Select(x => (JsonNode)x).ToArray()); }
                Copy(meta);
                Console.WriteLine(MaySave());
            }
            else if (what == "edit-at") // (all at the same moment)
            {
                PathRules.Pick(pdf);
                while (DateTime.UtcNow.Ticks < long.Parse(a[2])) { }
                Copy(Meta(), a[1]);
                Console.WriteLine(MaySave());
            }
            else if (what == "look") Console.WriteLine(MaySave());
            else
            {
                if (what == "says")
                {
                    Console.WriteLine($"{(PathRules.AllowAgain(pdf, (JsonObject)JsonNode.Parse(a[1])) ? "taken" : "refused")}, {MaySave()}");
                    return 0;
                }
                var list = files.RecoveryList();
                var all = list.Select(r => r.Id).ToList();
                if (what == "recover-each")
                {
                    var n = 0;
                    foreach (var id in all) files.Reopen(new[] { id }, _ => { n++; return false; }).Wait();
                    Console.WriteLine($"{n} of {all.Count}");
                    return 0;
                }
                if (what == "waiting")
                {
                    files.Reopen(all, q => { Console.WriteLine($"{MaySave()}, asked about {string.Join(" and ", q.Files)} on {string.Join(" and ", q.Shares)}"); return false; }).Wait();
                    return 0;
                }
                if (what == "answered")
                {
                    var n = 0;
                    files.Reopen(all, _ => { n++; return true; }).Wait();
                    Console.WriteLine($"{MaySave()}, asked {n}, {list.Count} offered: {(list.All(r => OfItsOwn(r.Meta, pdf)) ? "a PDF of its own" : "still that file's")}");
                    return 0;
                }
                if (what == "both")
                {
                    files.Reopen(all, _ => false).Wait();
                    var m = files.RecoveryList()[0].Meta;
                    Console.WriteLine($"{m["notOver"]} | {string.Join(" ", m["notOverToo"] as JsonArray ?? new JsonArray())}");
                    return 0;
                }
                if (what == "stops-asking") files.Reopen(all, _ => { Environment.Exit(0); return true; }).Wait();
                if (what == "open-first")
                {
                    PathRules.Pick(a[1]);
                    var n = 0;
                    if (list.Any(r => r.Meta.ContainsKey("asking"))) Console.Write("(the page is told) ");
                    var not = files.Reopen(all, _ => { n++; return false; }).Result;
                    Console.WriteLine($"asked {n}, not {string.Join(" ", not)}: {(OfItsOwn(files.RecoveryList()[0].Meta, pdf) ? "a PDF of its own" : "still that file's")}");
                    return 0;
                }
                if (what == "not-noted")
                {
                    var n = 0;
                    using var h = new FileStream(Path.Combine(Path.GetDirectoryName(list[0].Path), "one.json"), FileMode.Open, FileAccess.Read, FileShare.Read);
                    var not = files.Reopen(all, _ => { n++; return true; }).Result;
                    Console.WriteLine($"asked {n}, not {string.Join(" ", not)}");
                    return 0;
                }
                if (what is "page-stops" or "page-stops-asking" or "not-written")
                {
                    var n = 0;
                    Task<List<string>> second = null;
                    FileStream held = null;
                    files.Reopen(all, _ =>
                    {
                        n++;
                        if (what == "page-stops-asking") second = files.Reopen(all, _ => { n++; return true; }); // (the new page asks before this one is answered)
                        if (what == "not-written") held = new FileStream(Path.Combine(Path.GetDirectoryName(list[0].Path), "one.json"), FileMode.Open, FileAccess.Read, FileShare.Read);
                        return false;
                    }).Wait();
                    held?.Dispose();
                    second ??= files.Reopen(all, _ => { n++; return true; });
                    Console.WriteLine($"asked {n}, not {string.Join(" ", second.Result)}{(what == "page-stops" && OfItsOwn(files.RecoveryList()[0].Meta, pdf) ? ", and in the copy" : "")}");
                    return 0;
                }
                if (what == "elsewhere")
                {
                    var first = files.Reopen(all, _ => false).Result;
                    PathRules.Pick(a[1]);
                    Copy(new() { ["name"] = "other.pdf", ["path"] = a[1] });
                    Console.WriteLine($"told {(first.Count == 1 ? "no" : "nothing")}, then {(files.Reopen(all, _ => false).Result.Count == 0 && (string)files.RecoveryList()[0].Meta["path"] == a[1] ? "yes" : "no")}");
                    return 0;
                }
                if (what == "no-question")
                {
                    var none = files.Reopen(all, _ => throw new InvalidOperationException()).Result;
                    Console.WriteLine($"{MaySave()}, not {string.Join(" ", none)}");
                    return 0;
                }
                if (what is "no" or "wrong-ids")
                {
                    var n = 0;
                    if (what == "wrong-ids") all = new() { "two", "", "..", "one.json" };
                    var said = files.Reopen(all, _ => { n++; return what != "no"; }).Result;
                    files.Reopen(all, _ => { n++; return what != "no"; }).Wait();
                    Console.WriteLine($"{MaySave()}, asked {n}{(said.Count > 0 ? ", not " + string.Join(" ", said) : "")}");
                    return 0;
                }
                if (list.Any(r => r.Meta.ContainsKey("picked"))) { Console.WriteLine("the page is given the note"); return 1; }
                foreach (var r in list)
                {
                    if (what == "delete") files.DeleteRecovery(r.Id);
                    else if (what == "read") File.ReadAllBytes(r.Path);
                }
                if (what.StartsWith("recover")) files.Reopen(all, _ => true).Wait();
                if (what == "delete") files.DiscardRecoveryFromThisRun(); // (waits for it)
                if (what == "recover-edit") { Copy(Meta()); Console.WriteLine(MaySave()); }
                else Console.WriteLine($"{MaySave()}, {list.Count} offered");
            }
            return 0;
        }
    }
}
