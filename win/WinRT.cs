using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.Json.Nodes;
using Windows.Data.Pdf;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace PlanMark;

// Text recognition with Windows' own OCR (Windows.Media.Ocr, on the PC, no internet), answering as
// the Mac app's Vision does: lines with corner points normalized to 0…1, origin top-left:
// [{ text, conf, quad: [[x,y] bottom-left, bottom-right, top-right, top-left] }].
static class Ocr
{
    static OcrEngine engine;
    static readonly object gate = new();

    static OcrEngine Engine
    {
        get
        {
            lock (gate)
            {
                if (engine != null) return engine;
                try { engine = OcrEngine.TryCreateFromLanguage(new Language("en-US")); } catch { }
                engine ??= OcrEngine.TryCreateFromUserProfileLanguages();
                return engine;
            }
        }
    }

    public static void WarmUp() => Task.Run(() => { try { _ = Engine; } catch { } });

    public static async Task<List<Dictionary<string, object>>> Recognize(byte[] image)
    {
        var eng = Engine ?? throw new HostError("Text recognition isn't set up on this PC.\n\nIn Windows Settings › Time & language › Language & region, add English (United States) with its optical character recognition feature.");
        using var ras = new InMemoryRandomAccessStream();
        await ras.WriteAsync(image.AsBuffer());
        ras.Seek(0);
        var dec = await BitmapDecoder.CreateAsync(ras);
        uint w = dec.PixelWidth, h = dec.PixelHeight;
        var max = OcrEngine.MaxImageDimension;
        double s = Math.Min(1.0, Math.Min((double)max / w, (double)max / h));
        var tf = new BitmapTransform { ScaledWidth = (uint)Math.Max(1, w * s), ScaledHeight = (uint)Math.Max(1, h * s), InterpolationMode = BitmapInterpolationMode.Fant };
        using var bmp = await dec.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, tf, ExifOrientationMode.IgnoreExifOrientation, ColorManagementMode.DoNotColorManage);
        var result = await eng.RecognizeAsync(bmp);
        double W = bmp.PixelWidth, H = bmp.PixelHeight;
        var lines = new List<Dictionary<string, object>>();
        foreach (var line in result.Lines)
        {
            if (line.Words.Count == 0) continue;
            double x0 = double.MaxValue, y0 = double.MaxValue, x1 = double.MinValue, y1 = double.MinValue;
            foreach (var word in line.Words)
            {
                var r = word.BoundingRect;
                x0 = Math.Min(x0, r.X); y0 = Math.Min(y0, r.Y);
                x1 = Math.Max(x1, r.X + r.Width); y1 = Math.Max(y1, r.Y + r.Height);
            }
            double[] P(double x, double y) => new[] { x / W, y / H };
            lines.Add(new()
            {
                ["text"] = line.Text,
                ["conf"] = 1.0, // Windows doesn't give a confidence
                ["quad"] = new[] { P(x0, y1), P(x1, y1), P(x1, y0), P(x0, y0) },
            });
        }
        return lines;
    }
}

// A print-ready PDF (markups already drawn in) becomes PNG/JPEG files or one multi-page TIFF, with
// the dpi recorded in the files (so a sheet reopened in PlanMark comes back at its real size).
static class ImageExport
{
    public static async Task<JsonNode> Run(DocForm doc, JsonObject b)
    {
        byte[] data;
        try { data = Convert.FromBase64String(b["data"]?.GetValue<string>() ?? ""); } catch { throw new HostError("Couldn't read the pages"); }
        var ras = new InMemoryRandomAccessStream();
        await ras.WriteAsync(data.AsBuffer());
        ras.Seek(0);
        PdfDocument pdf;
        try { pdf = await PdfDocument.LoadFromStreamAsync(ras); } catch { throw new HostError("Couldn't read the pages"); }
        var format = b["format"] is JsonValue fv && fv.TryGetValue<string>(out var fs) && fs is "png" or "jpg" or "tiff" ? fs : "png";
        var baseName = Dialogs.Clean(b["base"]?.GetValue<string>() ?? "Untitled");
        var labels = (b["labels"] as JsonArray)?.Select(x => x?.GetValue<string>() ?? "").ToList() ?? new();
        var sizes = (b["sizes"] as JsonArray)?.Select(x => (w: Num(x?["w"]), h: Num(x?["h"]), dpi: Num(x?["dpi"], 72))).ToList() ?? new();
        var dir = b["dir"]?.GetValue<string>();
        var count = (int)pdf.PageCount;
        List<string> paths;
        if (format == "tiff" || count == 1)
        {
            var to = Dialogs.SaveAs(doc, $"{baseName}.{format}", format, dir);
            if (to == null) return null;
            paths = new() { to };
        }
        else
        {
            var folder = Dialogs.Folder(doc, $"Choose a folder for the {count} images (\"{baseName} - {(labels.Count > 0 ? labels[0] : "p1")}.{format}\" and so on).", dir);
            if (folder == null) return null;
            var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            paths = Enumerable.Range(0, count).Select(i =>
            {
                var stem = Dialogs.Clean($"{baseName} - {(i < labels.Count && labels[i] != "" ? labels[i] : $"p{i + 1}")}");
                var p = Path.Combine(folder, $"{stem}.{format}");
                for (var n = 2; File.Exists(p) || used.Contains(p); n++) p = Path.Combine(folder, $"{stem} ({n}).{format}"); // never overwrite
                used.Add(p);
                return p;
            }).ToList();
        }
        var err = await Task.Run(() => Write(pdf, sizes, format, paths));
        if (err != null) throw new HostError(err);
        return new JsonObject { ["count"] = paths.Count, ["name"] = Path.GetFileName(paths[0]), ["folder"] = Path.GetFileName(Path.GetDirectoryName(paths[0])) };
    }

    static int Num(JsonNode n, int def = 0) => n is JsonValue v ? (v.TryGetValue<int>(out var i) ? i : v.TryGetValue<double>(out var d) ? (int)d : def) : def;

    static async Task<string> Write(PdfDocument pdf, List<(int w, int h, int dpi)> sizes, string format, List<string> paths)
    {
        var id = format == "jpg" ? BitmapEncoder.JpegEncoderId : format == "tiff" ? BitmapEncoder.TiffEncoderId : BitmapEncoder.PngEncoderId;
        BitmapPropertySet Options()
        {
            var o = new BitmapPropertySet();
            if (format == "jpg") o["ImageQuality"] = new BitmapTypedValue(0.9f, Windows.Foundation.PropertyType.Single);
            if (format == "tiff") o["TiffCompressionMethod"] = new BitmapTypedValue((byte)TiffCompressionMode.Lzw, Windows.Foundation.PropertyType.UInt8);
            return o;
        }
        FileStream tiffFile = null;
        BitmapEncoder tiff = null;
        try
        {
            for (var i = 0; i < pdf.PageCount; i++)
            {
                using var page = pdf.GetPage((uint)i);
                var (w, h, dpi) = i < sizes.Count ? sizes[i] : ((int)page.Size.Width, (int)page.Size.Height, 72);
                if (w <= 0 || h <= 0) return $"Couldn't draw page {i + 1}.";
                byte[] pixels;
                try
                {
                    using var png = new InMemoryRandomAccessStream();
                    await page.RenderToStreamAsync(png, new PdfPageRenderOptions { DestinationWidth = (uint)w, DestinationHeight = (uint)h, BackgroundColor = Windows.UI.Color.FromArgb(255, 255, 255, 255) });
                    png.Seek(0);
                    var dec = await BitmapDecoder.CreateAsync(png);
                    w = (int)dec.PixelWidth; h = (int)dec.PixelHeight;
                    var pd = await dec.GetPixelDataAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore, new BitmapTransform(), ExifOrientationMode.IgnoreExifOrientation, ColorManagementMode.DoNotColorManage);
                    pixels = pd.DetachPixelData();
                }
                catch { return $"Couldn't draw page {i + 1} (it may be too large)."; }
                BitmapEncoder enc;
                FileStream file = null;
                if (format == "tiff")
                {
                    if (tiff == null)
                    {
                        tiffFile = new FileStream(paths[0], FileMode.Create);
                        tiff = await BitmapEncoder.CreateAsync(id, tiffFile.AsRandomAccessStream(), Options());
                    }
                    else await tiff.GoToNextFrameAsync(Options());
                    enc = tiff;
                }
                else
                {
                    file = new FileStream(paths[i], FileMode.Create);
                    enc = await BitmapEncoder.CreateAsync(id, file.AsRandomAccessStream(), Options());
                }
                enc.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore, (uint)w, (uint)h, dpi, dpi, pixels);
                if (file != null)
                {
                    try { await enc.FlushAsync(); } catch { return $"Couldn't write {Path.GetFileName(paths[i])}."; }
                    finally { file.Dispose(); }
                }
            }
            if (tiff != null)
            {
                try { await tiff.FlushAsync(); } catch { return $"Couldn't write {Path.GetFileName(paths[0])}."; }
            }
            return null;
        }
        finally { tiffFile?.Dispose(); }
    }
}
