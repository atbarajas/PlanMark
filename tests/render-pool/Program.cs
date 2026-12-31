using System.Collections.Concurrent;
using System.Diagnostics;
using PlanMark;

// The Windows app's page-drawing helpers (win/RenderPool.cs) when they quit, freeze or answer halfway: whatever
// happens, everything asked of them gets exactly one answer. Takes about 10 seconds:
//
//   dotnet run --project tests/render-pool
//
// The real pool, the real pipes and the real helper loop. Only PDFium is a stand-in (at the end), so this
// says nothing about how pages look: that's win/pdfium-check.
if (args.Length > 0 && args[0] == "--helper") { Helper.Run(args[1], args[2]); return 0; }

using var watchdog = new Timer(_ => { Console.WriteLine("FAIL the tests themselves got stuck"); Environment.Exit(1); }, null, 90_000, Timeout.Infinite);
int bad = 0, n = 0;
var pids = Directory.CreateTempSubdirectory("render-pool-").FullName;
var pdf = new byte[] { 2 }; // (the stand-in PDFium: the first byte is how many pages)
var soon = TimeSpan.FromSeconds(1); // how long a helper may take, in these tests
const int Wait = 10_000;

void Check(string name, bool ok) { n++; if (!ok) bad++; Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}"); }
Process[] Helpers() => Directory.GetFiles(pids).Select(f => int.Parse(Path.GetFileName(f)))
    .Select(id => { try { return Process.GetProcessById(id); } catch (ArgumentException) { return null; } }).Where(p => p != null && !p.HasExited).ToArray();
bool Within(int ms, Func<bool> ok) { for (var sw = Stopwatch.StartNew(); sw.ElapsedMilliseconds < ms; Thread.Sleep(20)) if (ok()) return true; return ok(); }
ProcessDrawer Real(string mode, TimeSpan? limit = null)
{
    var psi = new ProcessStartInfo(Environment.ProcessPath);
    if (Path.GetFileNameWithoutExtension(psi.FileName).ToLowerInvariant() == "dotnet") psi.ArgumentList.Add(typeof(Helper).Assembly.Location);
    foreach (var a in new[] { "--helper", mode, pids }) psi.ArgumentList.Add(a);
    return new ProcessDrawer(psi, limit ?? soon);
}
static byte[] Picture(int p, int w, int h) => Pdfium.Draw(new Pdfium.Doc(), p, 0, 0, 0, 0, w, h);

// ---- Pretend drawers: when they stop is decided here ----
{
    var asked = new Asked(new RenderPool(_ => null, 3));
    asked.Open("a", pdf); asked.Draw(0);
    Check("no drawer at all: a clear no, at once", asked.All(0) && asked.Opens[0] == -1 && asked.Draws[0] == null);
}
{
    var d = new Fake { Hold = true };
    var asked = new Asked(new RenderPool(_ => d, 1));
    asked.Open("a", pdf);
    d.Busy.Wait(Wait);
    asked.Open("b", pdf); asked.Pool.Close("a"); asked.Draw(0); asked.Draw(1);
    d.Live = false; d.Go.Set();
    Check("the last drawer quits: everything waiting is answered once", asked.All(Wait) && asked.Opens[1] == -1 && asked.Draws.Values.All(x => x == null));
    asked.Open("c", pdf); asked.Draw(2);
    Check("and what's asked later, too", asked.All(Wait) && asked.Opens[2] == -1 && asked.Pool.Count == 0);
}
{
    var d = new Fake { Hold = true };
    var asked = new Asked(new RenderPool(_ => d, 1));
    asked.Open("a", pdf);
    d.Busy.Wait(Wait);
    for (var i = 0; i < 3; i++) asked.Draw(i);
    asked.Open("b", pdf); asked.Pool.Close("a");
    d.Go.Set();
    Check("a healthy drawer: open and close first and in order, then the newest drawing",
        asked.All(Wait) && string.Join(" ", d.Did) == "open:a open:b close:a draw:2 draw:1 draw:0" && asked.Opens.Values.All(x => x == 2) && asked.Draws.Values.All(x => x != null));
    d.Live = false;
}
{
    var fakes = new[] { new Fake { Hold = true }, new Fake { Hold = true } };
    var asked = new Asked(new RenderPool(i => fakes[i], 2));
    asked.Open("a", pdf);
    foreach (var f in fakes) f.Busy.Wait(Wait);
    asked.Open("b", pdf);
    for (var i = 0; i < 5; i++) asked.Draw(i);
    fakes[0].Live = false; fakes[0].Go.Set();
    var stopped = Within(Wait, () => asked.Pool.Count == 1);
    fakes[1].Go.Set();
    Check("one of two quits: the other does all the work", stopped && asked.All(Wait) && asked.Opens.Values.All(x => x == 2) && asked.Draws.Values.All(x => x != null));
    fakes[1].Live = false;
}
{
    var fakes = new[] { new Fake { Throws = true }, new Fake() };
    var asked = new Asked(new RenderPool(i => fakes[i], 2));
    asked.Open("a", pdf);
    Check("one drawer fails to open a file: the other's answer counts", asked.All(Wait) && asked.Opens[0] == 2);
    fakes[1].Throws = true;
    asked.Open("b", pdf); asked.Draw(0);
    Check("all of them fail: one no, and they go on", asked.All(Wait) && asked.Opens[1] == -1 && asked.Draws[0] == null && asked.Pool.Count == 2);
    fakes[0].Live = fakes[1].Live = false;
}
{
    var d = new Fake();
    var pool = new RenderPool(_ => d, 1);
    pool.Open("a", pdf, _ => throw new Exception("the window closed"));
    pool.Draw("a", 0, 9, 9, 0, 0, 2, 2, _ => throw new Exception("the window closed"));
    var asked = new Asked(pool);
    asked.Draw(1);
    Check("an answer nobody can take doesn't stop the drawer", asked.All(Wait) && asked.Draws[0] != null);
    d.Live = false;
}
{
    // Drawers quit at any moment while two others keep asking.
    var right = 0;
    for (var round = 0; round < 300; round++)
    {
        var fakes = new[] { new Fake(), new Fake() };
        var asked = new Asked(new RenderPool(i => fakes[i], 2));
        Parallel.Invoke(
            () => { for (var i = 0; i < 20; i++) asked.Open("a", pdf); },
            () => { for (var i = 0; i < 20; i++) asked.Draw(i); },
            () => { Thread.SpinWait(round * 40); fakes[0].Live = false; Thread.SpinWait(round * 40); fakes[1].Live = false; });
        if (asked.All(Wait)) right++; else break;
    }
    Check($"quitting at any moment, 300 times: each answered once ({right})", right == 300);
}

// ---- Real helper programs ----
{
    var asked = new Asked(new RenderPool(_ => Real("real", TimeSpan.FromMinutes(1)), 2));
    asked.Open("a", pdf);
    var open = asked.All(Wait) && asked.Opens[0] == 2;
    for (var i = 0; i < 8; i++) asked.Draw(i);
    Check("real helpers open and draw", open && asked.All(Wait) && asked.Draws.All(x => x.Value.AsSpan().SequenceEqual(Picture(x.Key, 10, 10))) && asked.Pool.Count == 2);
    foreach (var p in Helpers()) p.Kill();
    Check("both ended from outside: noticed", Within(Wait, () => asked.Pool.Count == 0));
    asked.Draw(9);
    Check("and the next drawing gets its no", asked.All(Wait) && asked.Draws[8] == null);
}
{
    // Six answers of 0.4 s with a limit of 1 s: the clock is for one answer, not for all together.
    var asked = new Asked(new RenderPool(_ => Real("slow"), 1));
    asked.Open("a", pdf);
    for (var i = 0; i < 5; i++) asked.Draw(i);
    Check("a slow helper that answers in time is left alone", asked.All(Wait) && asked.Draws.Values.All(x => x != null) && asked.Pool.Count == 1);
    foreach (var p in Helpers()) p.Kill();
}
foreach (var (mode, what) in new[] {
    ("silent", "never answers"), ("half", "stops halfway through an answer"), ("cut", "quits halfway through an answer"),
    ("quit", "quits when asked"), ("odd", "answers nonsense"), ("deaf", "stops listening while a big PDF is sent to it") })
{
    var asked = new Asked(new RenderPool(_ => Real(mode), 1));
    if (mode == "deaf") asked.Open("a", new byte[20_000_000]);
    else { asked.Open("a", pdf); if (!asked.All(Wait) || asked.Opens[0] != 2) Check("(it opened the PDF)", false); asked.Draw(0); }
    Thread.Sleep(200); // (it's busy with that by now: an open asked for sooner would go first)
    asked.Open("b", pdf); asked.Draw(1); asked.Draw(2);
    var ok = asked.All(Wait) && asked.Opens.Where(x => x.Key > 0 || mode == "deaf").All(x => x.Value == -1) && asked.Draws.Values.All(x => x == null);
    Check($"a helper that {what}: everything is answered", ok);
    Check("  and it's gone", Within(Wait, () => asked.Pool.Count == 0 && Helpers().Length == 0));
}
{
    // The first helper freezes at its first drawing, the second is fine.
    var asked = new Asked(new RenderPool(i => Real(i == 0 ? "silent" : "real"), 2));
    asked.Open("a", pdf);
    asked.All(Wait);
    for (var i = 0; i < 200; i++) asked.Draw(i);
    Check("one of two freezes: only the drawing it had is lost", asked.All(Wait) && asked.Draws.Values.Count(x => x == null) <= 1 && Within(Wait, () => asked.Pool.Count == 1));
    foreach (var p in Helpers()) p.Kill();
}
Check("no helper is left running", Within(Wait, () => Helpers().Length == 0));
Directory.Delete(pids, true);
Console.WriteLine($"{n} checks, {bad} failed");
return bad == 0 ? 0 : 1;

// What was asked of a pool, and every answer it gave.
sealed class Asked(RenderPool pool)
{
    public readonly RenderPool Pool = pool;
    public readonly ConcurrentDictionary<int, int> Opens = new();
    public readonly ConcurrentDictionary<int, byte[]> Draws = new();
    int opens, draws, answers;
    public void Open(string id, byte[] pdf)
    {
        var k = opens++;
        Pool.Open(id, pdf, x => { Opens[k] = x; Interlocked.Increment(ref answers); });
    }
    public void Draw(int p)
    {
        var k = draws++;
        Pool.Draw("a", p, 9, 9, 0, 0, 10, 10, px => { Draws[k] = px; Interlocked.Increment(ref answers); });
    }
    // Everything answered in time, and nothing twice (a second answer would come right behind the first).
    public bool All(int ms)
    {
        for (var sw = Stopwatch.StartNew(); Volatile.Read(ref answers) < opens + draws && sw.ElapsedMilliseconds < ms;) Thread.Sleep(1);
        Thread.Sleep(2);
        return Volatile.Read(ref answers) == opens + draws && Opens.Count == opens && Draws.Count == draws;
    }
}

sealed class Fake : IDrawer
{
    public volatile bool Live = true, Throws;
    public bool Hold; // waits in its first open until Go
    public readonly ManualResetEventSlim Busy = new(false), Go = new(false);
    public readonly ConcurrentQueue<string> Did = new();
    public bool Alive => Live;
    public int Open(string id, byte[] pdf)
    {
        Did.Enqueue("open:" + id);
        if (Hold) { Busy.Set(); Go.Wait(10_000); }
        if (Throws) throw new Exception("can't open");
        return Live ? 2 : -1;
    }
    public void Close(string id) => Did.Enqueue("close:" + id);
    public byte[] Draw(string id, int p, double W, double H, double x, double y, int w, int h)
    {
        Did.Enqueue("draw:" + p);
        if (Throws) throw new Exception("can't draw");
        return new byte[w * h * 4];
    }
}

// A helper program: a real one ("real", "slow"), or one that opens a PDF and then goes wrong at the first drawing.
static class Helper
{
    public static void Run(string mode, string pids)
    {
        File.WriteAllText(Path.Combine(pids, Environment.ProcessId.ToString()), "");
        new Thread(() => { Thread.Sleep(60_000); Environment.Exit(1); }) { IsBackground = true }.Start(); // (never left behind)
        if (mode == "slow") Pdfium.Slow = 400;
        if (mode is "real" or "slow") { RenderWorker.Run(); return; }
        if (mode == "deaf") Thread.Sleep(Timeout.Infinite);
        using var input = new BinaryReader(Console.OpenStandardInput());
        using var output = new BinaryWriter(Console.OpenStandardOutput());
        while (input.ReadInt32() != 3)
        {
            input.ReadString();
            input.ReadBytes(input.ReadInt32());
            output.Write(0); output.Write(4); output.Write(2);
            output.Flush();
        }
        if (mode is "half" or "cut") { output.Write(0); output.Write(400); output.Write(new byte[200]); output.Flush(); }
        if (mode == "odd") { output.Write(0); output.Write(-5); output.Flush(); }
        if (mode is "cut" or "quit") return;
        Thread.Sleep(Timeout.Infinite);
    }
}

namespace PlanMark
{
    static class Pdfium
    {
        public static readonly object Gate = new();
        public static int Slow; // ms for each picture
        public sealed class Doc { public int Pages; }
        public static void EnsureInit() { }
        public static Doc Open(byte[] b, string password) => new() { Pages = b[0] };
        public static void Close(Doc d) { }
        public static byte[] Draw(Doc d, int p, double W, double H, double x, double y, int w, int h)
        {
            Thread.Sleep(Slow);
            return Enumerable.Range(0, w * h * 4).Select(i => (byte)(i * 7 + p)).ToArray();
        }
    }
}
