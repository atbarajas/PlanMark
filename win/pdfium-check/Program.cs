using System.IO.Compression;
using PlanMark;

// For each PDF: page 1 whole at 1.5× (PNG to look at), and a 300 × 200 tile from its middle, which must
// match the same pixels of the whole page (tiles are how PlanMark asks for pages when zoomed in).
if (args[0] == "--render-worker") { RenderWorker.Run(); return 0; }
if (args[0] == "--pool") return PoolCheck(args[1]);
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

// Helpers in other processes, several at once: same pixels as drawing here, and how much faster.
static int PoolCheck(string pdf)
{
    var bytes = File.ReadAllBytes(pdf);
    var dll = typeof(Pdfium).Assembly.Location;
    var dotnet = Environment.ProcessPath;
    var local = new LocalDrawer();
    local.Open("a", bytes);
    var pool = new RenderPool(_ => new ProcessDrawer(new System.Diagnostics.ProcessStartInfo(dotnet!) { ArgumentList = { dll, "--render-worker" } }), 4);
    var opened = new TaskCompletionSource<int>();
    pool.Open("a", bytes, n => opened.SetResult(n));
    Console.WriteLine($"pool: {pool.Count} helpers, pages {opened.Task.Result}");
    // 16 tiles of 1024 × 1024 from the page drawn at 8× (a deep zoom on a sheet).
    const double S = 8;
    var sw = System.Diagnostics.Stopwatch.StartNew();
    var tiles = Enumerable.Range(0, 16).Select(i => (x: (i % 4) * 1024.0 + 2000, y: (i / 4) * 1024.0 + 1000)).ToList();
    var mine = tiles.Select(t => local.Draw("a", 0, 2592 * S / 2, 1728 * S / 2, t.x, t.y, 1024, 1024)).ToList();
    var tLocal = sw.ElapsedMilliseconds;
    sw.Restart();
    var results = new byte[16][];
    using var left = new CountdownEvent(16);
    for (var i = 0; i < 16; i++) { var k = i; pool.Draw("a", 0, 2592 * S / 2, 1728 * S / 2, tiles[k].x, tiles[k].y, 1024, 1024, px => { results[k] = px; left.Signal(); }); }
    left.Wait();
    var tPool = sw.ElapsedMilliseconds;
    var same = Enumerable.Range(0, 16).All(i => results[i] != null && results[i].AsSpan().SequenceEqual(mine[i]));
    Console.WriteLine($"16 tiles: here {tLocal} ms, helpers {tPool} ms, identical {same}");
    return same ? 0 : 1;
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
