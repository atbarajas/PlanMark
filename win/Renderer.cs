using System.Diagnostics;
using Microsoft.Web.WebView2.Core;

namespace PlanMark;

// Draws PDF pages with PDFium (the PDF engine in Chrome and Edge), much faster than drawing them in
// the page with PDF.js, especially busy CAD sheets. Same contract as the Mac app's NativeRenderer:
//   POST /__render/open?id=…   the PDF the page has open → {"pages": n}
//   /__render/page?id=…&p=<page index>&W=&H=<whole page in pixels>&x=&y=&w=&h=<the part wanted>
//                              → raw RGBA pixels (w × h × 4 bytes), straight onto the page's canvas
//   /__render/close?id=…
// Several drawers work at once (RenderPool.cs). Markups and form fields are drawn by PlanMark itself,
// so form fields, links and pop-ups are left out here, as in PDF.js and the Mac app.
sealed class Renderer
{
    public static readonly Renderer Shared = new();
    RenderPool pool;
    bool broken;
    readonly Dictionary<string, object> owners = new(); // document id → its window (UI thread)

    RenderPool Pool()
    {
        if (pool != null || broken) return pool;
        RenderPool.Log = Log.Write;
        var n = Math.Max(2, Math.Min(4, Environment.ProcessorCount - 1)); // one core left for the window and its page
        var exe = Environment.ProcessPath;
        pool = new RenderPool(_ => new ProcessDrawer(new ProcessStartInfo(exe!, "--render-worker")), n);
        if (pool.Count == 0)
        {
            Log.Write("Page-drawing helpers didn't start; drawing inside PlanMark");
            try { pool = new RenderPool(_ => new LocalDrawer(), 1); }
            catch (Exception e) { Log.Write("PDFium didn't load: " + e.Message); pool = null; }
            if (pool?.Count == 0) pool = null;
        }
        broken = pool == null;
        return pool;
    }

    public void Handle(DocForm d, CoreWebView2WebResourceRequestedEventArgs e, string path, Dictionary<string, string> q)
    {
        var id = q.GetValueOrDefault("id", "");
        var p = Pool();
        if (p == null) { Reply(d, e, null, 500, "PDFium missing"); return; }
        var deferral = e.GetDeferral();
        void Done(byte[] data, int code, string type) => d.App.Post(() =>
        {
            try { Reply(d, e, data, code, type); } finally { deferral.Complete(); }
        });
        switch (path)
        {
            case "/__render/open":
            {
                byte[] bytes = null;
                try
                {
                    using var s = e.Request.Content;
                    if (s != null) { using var ms = new MemoryStream(); s.CopyTo(ms); bytes = ms.ToArray(); }
                }
                catch (Exception ex) { Log.Write("Render open body: " + ex.Message); }
                if (bytes == null || bytes.Length == 0) { Done(null, 500, "No PDF"); return; }
                owners[id] = d;
                // "lanes": how many helpers draw at once, so the page can split a big view between them.
                p.Open(id, bytes, n => Done(n < 0 ? null : System.Text.Encoding.UTF8.GetBytes($"{{\"pages\":{n},\"lanes\":{p.Count}}}"), n < 0 ? 500 : 200, "application/json"));
                return;
            }
            case "/__render/close":
                owners.Remove(id);
                p.Close(id);
                Done(System.Text.Encoding.UTF8.GetBytes("{}"), 200, "application/json");
                return;
            case "/__render/page":
            {
                double N(string k) => double.TryParse(q.GetValueOrDefault(k, ""), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var v) ? v : 0;
                int pg = (int)N("p"), w = (int)N("w"), h = (int)N("h");
                double W = N("W"), H = N("H"), x = N("x"), y = N("y");
                if (w <= 0 || h <= 0 || (long)w * h > 80_000_000 || W <= 0 || H <= 0) { Done(null, 500, "Bad size"); return; }
                p.Draw(id, pg, W, H, x, y, w, h, px => Done(px, px == null ? 500 : 200, "application/octet-stream"));
                return;
            }
            default:
                Done(null, 404, "Unknown");
                return;
        }
    }

    // When a window closes, its documents go too.
    public void Forget(object owner)
    {
        foreach (var k in owners.Where(kv => kv.Value == owner).Select(kv => kv.Key).ToList())
        {
            owners.Remove(k);
            pool?.Close(k);
        }
    }

    static void Reply(DocForm d, CoreWebView2WebResourceRequestedEventArgs e, byte[] data, int code, string type)
    {
        try
        {
            var env = d.App.Env;
            e.Response = data == null
                ? env.CreateWebResourceResponse(null, code, "Error", "Content-Type: text/plain")
                : env.CreateWebResourceResponse(new MemoryStream(data, false), code, "OK",
                    $"Content-Type: {type}\r\nContent-Length: {data.Length}\r\nCache-Control: no-store");
        }
        catch (Exception ex) { Log.Write("Render reply: " + ex.Message); } // the window closed meanwhile
    }
}
