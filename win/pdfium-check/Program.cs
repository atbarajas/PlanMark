using System.IO.Compression;
using PlanMark;

// For each PDF: page 1 whole at 1.5× (PNG to look at), and a 300 × 200 tile from its middle, which must
// match the same pixels of the whole page (tiles are how PlanMark asks for pages when zoomed in).
if (args[0] == "--render-worker") { RenderWorker.Run(); return 0; }
if (args[0] == "--pool") return PoolCheck(args[1], args.Length > 2 ? int.Parse(args[2]) : 120);
if (args[0] == "--place") return PlaceCheck();
if (args[0] == "--forms") return FormsCheck(args[1]);
var outDir = args[0];
Directory.CreateDirectory(outDir);
Pdfium.EnsureInit();
var failed = 0;
foreach (var path in args.Skip(1))
{
    var doc = Pdfium.Open(File.ReadAllBytes(path), null);
    if (doc == null) { Console.WriteLine($"{Path.GetFileName(path)}: couldn't open"); failed++; continue; }
    for (var p = 0; p < Math.Min(doc.Pages, 2); p++)
    {
        var (pw, ph) = Size(doc, p);
        double W = Math.Round(pw * 1.5), H = Math.Round(ph * 1.5);
        int w = (int)W, h = (int)H;
        var full = Pdfium.Draw(doc, p, W, H, 0, 0, w, h);
        var name = $"{Path.GetFileNameWithoutExtension(path)}-p{p + 1}";
        Png(Path.Combine(outDir, name + ".png"), full, w, h);
        int tw = Math.Min(300, w / 2), th = Math.Min(200, h / 2), tx = w / 2 - tw / 2, ty = h / 2 - th / 2;
        var tile = Pdfium.Draw(doc, p, W, H, tx, ty, tw, th);
        long diff = 0;
        for (var y = 0; y < th; y++)
            for (var x = 0; x < tw * 4; x++)
                diff += Math.Abs(tile[y * tw * 4 + x] - full[(ty + y) * w * 4 + tx * 4 + x]);
        var avg = diff / (double)(tw * th * 4);
        var ink = 0;
        for (var i = 0; i < full.Length; i += 4) if (full[i] < 200 || full[i + 1] < 200 || full[i + 2] < 200) ink++;
        Console.WriteLine($"{name}: {w}×{h}, ink {100.0 * ink / (w * h):F1}%, tile difference {avg:F2}, alpha {full[3]}");
        if (avg > 2 || full[3] != 255) failed++;
    }
    Pdfium.Close(doc);
}
return failed;

// tests/fixtures/form-boxes.pdf: signatures, push buttons and read-only fields are drawn (red), fields to
// fill in, hidden ones and ones for paper only (No View) aren't (blue). The same as tests/render-worker.js checks in the Mac app.
static int FormsCheck(string pdf)
{
    var bad = 0;
    void Check(string name, bool ok) { if (!ok) bad++; Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}"); }
    static bool Is(byte[] px, int i, int on, int off) => px[i + on] > 200 && px[i + 1] < 60 && px[i + off] < 60;
    Pdfium.EnsureInit();
    var doc = Pdfium.Open(File.ReadAllBytes(pdf), null);
    // Two rounds: the second draws pages that were closed and opened again.
    for (var round = 1; round <= 2; round++)
        for (var p = 0; p < doc.Pages; p++)
        {
            var turned = p == 2; // (page 3 lies on its side)
            int w = turned ? 100 : 360, h = turned ? 360 : 100, red = 0, blue = 0;
            var px = Pdfium.Draw(doc, p, w, h, 0, 0, w, h);
            for (var i = 0; i < px.Length; i += 4) { if (Is(px, i, 0, 2)) red++; if (Is(px, i, 2, 0)) blue++; }
            var spots = p == 0 ? new[] { 30, 80, 180, 230 } : new[] { 30 + 30 * p };
            var there = spots.All(x => Is(px, turned ? (x * w + 30) * 4 : (70 * w + x) * 4, 0, 2));
            Check($"round {round}, page {p + 1} (red {red}, blue {blue})", there && Math.Abs(red - spots.Length * 1600) < 200 && blue == 0);
        }
    var full = Pdfium.Draw(doc, 0, 720, 200, 0, 0, 720, 200);
    var piece = Pdfium.Draw(doc, 0, 720, 200, 50, 110, 90, 60);
    Check("a piece matches the whole page", Enumerable.Range(0, 60).All(y => piece.AsSpan(y * 360, 360).SequenceEqual(full.AsSpan((y + 110) * 2880 + 200, 360))));
    Pdfium.Close(doc);
    return bad;
}

// Where printed sheets go on the paper (dotnet run -- --place): the right size, and inside what the printer can
// reach unless it's Actual size, also with margins that aren't the same on both sides.
static int PlaceCheck()
{
    int bad = 0, n = 0;
    void Check(string name, bool ok) { n++; if (!ok) { bad++; Console.WriteLine($"FAIL {name}"); } }
    static bool Near(double a, double b) => Math.Abs(a - b) < 1e-7;
    // A sheet exactly as big as the part of Letter paper this printer reaches: moved into it, still full size.
    var e = Placement.Place("shrink", 540, 684, 850, 1100, 25, 25, 750, 950);
    Check($"a sheet that just fits: {e}", Near(e.x, 25) && Near(e.y, 25) && Near(e.w, 750) && Near(e.h, 950));
    foreach (var mode in new[] { "fit", "shrink", "actual" })
    foreach (var (pw, ph) in new (double, double)[] { (612, 792), (540, 684), (432, 576), (1224, 792), (2448, 1584), (792, 612), (576, 540) })
    foreach (var (W, H) in new (double, double)[] { (850, 1100), (1100, 850), (1100, 1700), (1700, 1100), (2200, 3400), (3400, 2200) })
    foreach (var (l, t, r, b) in new (double, double, double, double)[] { (0, 0, 0, 0), (25, 25, 75, 125), (75, 125, 25, 25), (12.5, 43, 34, 11.4), (50, 50, 50, 50) })
    {
        double aw = W - l - r, ah = H - t - b;
        var p = Placement.Place(mode, pw, ph, W, H, l, t, aw, ah);
        var name = $"{mode}, {pw} × {ph} on {W} × {H}, margins {l} {t} {r} {b}: {p}";
        double real = 100.0 / 72, s = p.w / pw;
        Check(name + ", stretched", Near(p.h, ph * s));
        var inside = p.x >= l - 1e-7 && p.y >= t - 1e-7 && p.x + p.w <= W - r + 1e-7 && p.y + p.h <= H - b + 1e-7;
        var full = Near(p.w, aw) || Near(p.h, ah);
        var fits = pw * real <= aw + 1e-7 && ph * real <= ah + 1e-7;
        Check(name, mode == "actual" ? Near(s, real) && Near(p.x, (W - p.w) / 2) && Near(p.y, (H - p.h) / 2)
            : mode == "fit" || !fits ? inside && full : inside && Near(s, real));
    }
    Console.WriteLine($"{n} checks, {bad} failed");
    return bad == 0 ? 0 : 1; // (not how many: a Mac keeps only the last 8 bits, so 256 would count as passed)
}

// Helpers in other processes, several at once: same pixels as drawing here, and how much faster. Stops with what
// went wrong if a helper doesn't start, stops, or takes longer than "seconds" to open the PDF or draw the parts
// (dotnet run -- --pool file.pdf [seconds]). The helpers are ended when this one ends (ProcessDrawer sees to that).
static int PoolCheck(string pdf, int seconds)
{
    const int Helpers = 4;
    static int Fail(string why) { Console.Error.WriteLine("FAIL pool: " + why); return 1; }
    RenderPool.Log = m => Console.Error.WriteLine("  " + m);
    var limit = TimeSpan.FromSeconds(seconds);
    var bytes = File.ReadAllBytes(pdf);
    var local = new LocalDrawer();
    var pages = local.Open("a", bytes);
    if (pages < 1) return Fail("the PDF doesn't open here either");
    // This same program again, as a helper. Started as "dotnet pdfium-check.dll", dotnet needs to be told which
    // program; started by "dotnet run" or as pdfium-check, it's the program itself.
    var exe = Environment.ProcessPath ?? throw new InvalidOperationException("no path to this program");
    var start = Path.GetFileNameWithoutExtension(exe).Equals("dotnet", StringComparison.OrdinalIgnoreCase)
        ? new[] { typeof(Pdfium).Assembly.Location, "--render-worker" } : new[] { "--render-worker" };
    var pool = new RenderPool(_ => new ProcessDrawer(new System.Diagnostics.ProcessStartInfo(exe, start)), Helpers);
    var opened = new TaskCompletionSource<int>();
    pool.Open("a", bytes, n => opened.TrySetResult(n));
    if (!opened.Task.Wait(limit)) return Fail($"no helper opened the PDF in {seconds} s ({pool.Count} of {Helpers} running)");
    Console.WriteLine($"pool: {pool.Count} helpers, pages {opened.Task.Result}");
    if (opened.Task.Result != pages) return Fail($"the helpers see {opened.Task.Result} pages, not {pages}");
    // 16 tiles of 1024 × 1024 from the page drawn at 8× (a deep zoom on a sheet).
    const double S = 8;
    var sw = System.Diagnostics.Stopwatch.StartNew();
    var tiles = Enumerable.Range(0, 16).Select(i => (x: (i % 4) * 1024.0 + 2000, y: (i / 4) * 1024.0 + 1000)).ToList();
    var mine = tiles.Select(t => local.Draw("a", 0, 2592 * S / 2, 1728 * S / 2, t.x, t.y, 1024, 1024)).ToList();
    var tLocal = sw.ElapsedMilliseconds;
    sw.Restart();
    var theirs = tiles.Select(t =>
    {
        var done = new TaskCompletionSource<byte[]>(); // (one each: an answer after the time is up does no harm)
        pool.Draw("a", 0, 2592 * S / 2, 1728 * S / 2, t.x, t.y, 1024, 1024, px => done.TrySetResult(px));
        return done.Task;
    }).ToArray();
    if (!Task.WaitAll(theirs, limit)) return Fail($"{theirs.Count(t => !t.IsCompleted)} of 16 tiles not drawn in {seconds} s ({pool.Count} of {Helpers} helpers running)");
    var tPool = sw.ElapsedMilliseconds;
    var missing = theirs.Count(t => t.Result == null);
    var same = missing == 0 && theirs.Zip(mine).All(t => t.First.Result.AsSpan().SequenceEqual(t.Second));
    Console.WriteLine($"16 tiles: here {tLocal} ms, helpers {tPool} ms, identical {same}");
    if (missing > 0) return Fail($"{missing} of 16 tiles came back empty");
    if (!same) return Fail("the helpers' tiles aren't the same as those drawn here");
    if (pool.Count != Helpers) return Fail($"{pool.Count} of {Helpers} helpers still running");
    return 0;
}

static (double, double) Size(Pdfium.Doc doc, int p) => Pdfium.PageSize(doc, p);

static void Png(string path, byte[] rgba, int w, int h)
{
    using var raw = new MemoryStream();
    for (var y = 0; y < h; y++) { raw.WriteByte(0); raw.Write(rgba, y * w * 4, w * 4); }
    using var z = new MemoryStream();
    using (var zs = new ZLibStream(z, CompressionLevel.Fastest, true)) { raw.Position = 0; raw.CopyTo(zs); }
    using var f = File.Create(path);
    void Chunk(string type, byte[] data)
    {
        var t = System.Text.Encoding.ASCII.GetBytes(type);
        f.Write(BE((uint)data.Length));
        f.Write(t); f.Write(data);
        f.Write(BE(Crc(t.Concat(data).ToArray())));
    }
    f.Write(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 });
    Chunk("IHDR", BE((uint)w).Concat(BE((uint)h)).Concat(new byte[] { 8, 6, 0, 0, 0 }).ToArray());
    Chunk("IDAT", z.ToArray());
    Chunk("IEND", Array.Empty<byte>());
}
static byte[] BE(uint v) => new[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v };
static uint Crc(byte[] d)
{
    uint c = 0xFFFFFFFF;
    foreach (var b in d) { c ^= b; for (var k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320 ^ (c >> 1) : c >> 1; }
    return ~c;
}
