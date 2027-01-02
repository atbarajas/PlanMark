using Microsoft.Web.WebView2.Core;

namespace PlanMark;

// Answers every request to https://planmark.example/:
//   the page itself (index.html, src/, vendor/…) from the web folder next to PlanMark.exe
//   /__file/<token>   a file the user chose (or a sheet of the open drawing set), read whole
//   /__render/…       drawing pages with PDFium (see Renderer.cs)
static class Resources
{
    public static void Handle(DocForm d, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var env = d.App.Env;
        Uri uri;
        try { uri = new Uri(e.Request.Uri); } catch { return; }
        var path = Uri.UnescapeDataString(uri.AbsolutePath);
        if (path.StartsWith("/__file/"))
        {
            var file = d.App.Tokens.Lookup(path["/__file/".Length..], out var read);
            byte[] data = null;
            // Read whole and let go at once, so the file is never held open (Windows would then
            // refuse to save over it, here or in other apps).
            if (file != null) try { data = ReadShared(file); } catch (Exception ex) { Log.Write($"Read {file}: {ex.Message}"); }
            if (data != null) read?.Invoke(data);
            e.Response = data == null ? Status(env, 404, "Not Found")
                : env.CreateWebResourceResponse(new MemoryStream(data, false), 200, "OK",
                    $"Content-Type: {Mime(file)}\r\nContent-Length: {data.Length}\r\nCache-Control: no-store");
            return;
        }
        if (path.StartsWith("/__render/"))
        {
            var q = new Dictionary<string, string>();
            foreach (var part in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                var kv = part.Split('=', 2);
                q[Uri.UnescapeDataString(kv[0])] = kv.Length > 1 ? Uri.UnescapeDataString(kv[1].Replace('+', ' ')) : "";
            }
            Renderer.Shared.Handle(d, e, path, q);
            return;
        }
        if (path.StartsWith("/__host"))
        {
            e.Response = Status(env, 501, "Not Implemented");
            return;
        }
        e.Response = WebFile(env, path);
    }

    // A file of the page from the web folder (never outside it).
    static CoreWebView2WebResourceResponse WebFile(CoreWebView2Environment env, string path)
    {
        try
        {
            var root = Path.GetFullPath(Paths.Web) + Path.DirectorySeparatorChar;
            var rel = path.TrimStart('/');
            if (rel.Length == 0) rel = "index.html";
            var file = Path.GetFullPath(Path.Combine(root, rel.Replace('/', Path.DirectorySeparatorChar)));
            if (!file.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(file)) return Status(env, 404, "Not Found");
            var data = File.ReadAllBytes(file);
            return env.CreateWebResourceResponse(new MemoryStream(data, false), 200, "OK",
                $"Content-Type: {Mime(file)}\r\nContent-Length: {data.Length}\r\nCache-Control: no-cache");
        }
        catch (Exception ex)
        {
            Log.Write($"Page file {path}: {ex.Message}");
            return Status(env, 500, "Error");
        }
    }

    public static byte[] ReadShared(string path)
    {
        using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var data = new byte[fs.Length];
        var n = 0;
        while (n < data.Length)
        {
            var r = fs.Read(data, n, data.Length - n);
            if (r <= 0) break;
            n += r;
        }
        return n == data.Length ? data : data[..n];
    }

    static CoreWebView2WebResourceResponse Status(CoreWebView2Environment env, int code, string why) =>
        env.CreateWebResourceResponse(null, code, why, "Content-Type: text/plain");

    static string Mime(string file) => Path.GetExtension(file).ToLowerInvariant() switch
    {
        ".pdf" => "application/pdf",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".tif" or ".tiff" => "image/tiff",
        ".json" or ".planmarkset" => "application/json",
        ".bex" => "application/xml",
        ".html" or ".htm" => "text/html; charset=utf-8",
        ".js" or ".mjs" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".wasm" => "application/wasm",
        ".woff2" => "font/woff2",
        ".woff" => "font/woff",
        ".ttf" => "font/ttf",
        ".otf" => "font/otf",
        ".txt" or ".map" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
}
