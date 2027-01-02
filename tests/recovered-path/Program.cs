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

                var h6 = Home("damaged");
                Run(h6, "edit", pdf, "pick");
                var note = Directory.GetFiles(Path.Combine(h6, "local", "Recovery"), "*.json").Single();
                foreach (var bad in new[] { "5", "{}", "{\"files\":7,\"shares\":{}}", "{\"files\":[1,null],\"shares\":[null,\"\",\"C:\\\\\",\"\\\\\\\\x\"]}" })
                {
                    var o = (JsonObject)JsonNode.Parse(File.ReadAllText(note));
                    o["picked"] = JsonNode.Parse(bad);
                    File.WriteAllText(note, o.ToJsonString());
                    Check($"a damaged note ({bad}): the copy is still offered", Run(h6, "recover", pdf) == "no, 1 offered");
                }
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
                var list = files.RecoveryList();
                if (list.Any(r => r.Meta.ContainsKey("picked"))) { Console.WriteLine("the page is given the note"); return 1; }
                if (what == "recover-edit") { Copy(Meta()); Console.WriteLine(MaySave()); }
                else Console.WriteLine($"{MaySave()}, {list.Count} offered");
            }
            return 0;
        }
    }
}
