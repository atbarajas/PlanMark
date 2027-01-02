using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;

// A PDF with unsaved changes, PlanMark stops, and its recovery copy is opened again: may it be saved where it
// was? (win/PathRules.cs and win/FileSafety.cs themselves. Each "start" of PlanMark is a process of its own.)
//
//   dotnet publish tests/recovered-path/recovered-path.csproj -c Release -r win-x64 --self-contained -o <folder>
//   <folder>\recovered-path.exe \\server\share\some-folder      (in Windows: a folder on a network share it may write in)
//
// Everything it makes is in new folders of its own, in that folder and in the temporary one, and goes afterwards.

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

    static class Test
    {
        static int failed;
        static void Check(string what, bool ok) { Console.WriteLine($"{(ok ? "ok    " : "FAILED")} {what}"); if (!ok) failed++; }

        static int Main(string[] a)
        {
            if (a.Length > 1 && a[0] == "start") { Console.OutputEncoding = Encoding.UTF8; return Start(a[1], a.Skip(2).ToArray()); }
            if (a.Length != 1 || !a[0].StartsWith(@"\\")) { Console.WriteLine(@"Name a folder on a network share: \\server\share\folder"); return 2; }

            var temp = Path.Combine(Path.GetTempPath(), "PlanMark recovered-path " + Guid.NewGuid().ToString("N"));
            var share = Path.Combine(a[0], "PlanMark recovered-path " + Guid.NewGuid().ToString("N"));
            try
            {
                Directory.CreateDirectory(temp);
                Directory.CreateDirectory(share);
                var pdf = Path.Combine(share, "plan.pdf");
                var other = Path.Combine(share, "other.pdf");
                File.WriteAllText(pdf, "made up");
                File.WriteAllText(other, "made up");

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
                foreach (var d in new[] { temp, share }) try { Directory.Delete(d, true); } catch { }
            }
            Console.WriteLine(failed == 0 ? "All passed" : $"{failed} FAILED");
            return failed == 0 ? 0 : 1;
        }

        // One start of PlanMark, which ends without tidying up, as in a crash.
        static int Start(string what, string[] a)
        {
            var pdf = a[0];
            var files = new FileSafety();
            string MaySave() => PathRules.Allowed(pdf, write: true) != null && PathRules.Allowed(pdf) != null ? "yes" : "no";
            void Copy(JsonObject meta) => files.SaveRecovery("one", Convert.ToBase64String(Encoding.UTF8.GetBytes("made up")), meta).Wait();
            JsonObject Meta() => new() { ["name"] = "plan.pdf", ["path"] = pdf };
            if (what == "edit")
            {
                if (a[1] == "pick") PathRules.Pick(pdf);
                if (a[1] == "pick-other") PathRules.Pick(a[2]);
                var meta = Meta();
                if (a[1] == "claimed") meta["picked"] = new JsonObject { ["files"] = new JsonArray(pdf), ["shares"] = new JsonArray(PathRules.ShareOf(pdf)) };
                Copy(meta);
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
                if (list.Any(r => r.Meta.ContainsKey("picked"))) { Console.WriteLine("the page is given the note"); return 1; }
                foreach (var r in list)
                {
                    if (what == "delete") files.DeleteRecovery(r.Id);
                    else if (what != "list") files.Reopened(r.Id, File.ReadAllBytes(r.Path)); // (as win/Resources.cs does when the page reads it)
                }
                if (what == "delete") files.DiscardRecoveryFromThisRun(); // (waits for it)
                if (what == "recover-edit") { Copy(Meta()); Console.WriteLine(MaySave()); }
                else Console.WriteLine($"{MaySave()}, {list.Count} offered");
            }
            return 0;
        }
    }
}
