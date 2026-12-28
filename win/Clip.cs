using System.Collections.Specialized;
using System.Drawing.Imaging;
using System.Text;

namespace PlanMark;

// The Windows clipboard. Its sequence number plays the part of the Mac pasteboard's change count:
// it tells PlanMark's own copy from a newer one made in another app.
static class Clip
{
    public static int Count() => (int)Native.GetClipboardSequenceNumber();

    // A Snapshot: PNG (keeps transparency, for Office and browsers) and a plain bitmap (for everything else).
    public static int CopyImage(byte[] png)
    {
        var obj = new DataObject();
        obj.SetData("PNG", false, new MemoryStream(png));
        using (var ms = new MemoryStream(png))
        using (var img = Image.FromStream(ms))
            obj.SetImage(new Bitmap(img));
        Set(obj);
        return Count();
    }

    // Copied pages: the PDF itself, and as a file (paste into Explorer or attach to an email).
    public static int CopyPdf(byte[] pdf, string name)
    {
        var dir = Path.Combine(Path.GetTempPath(), "PlanMark Pages");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, Dialogs.Clean(name));
        File.WriteAllBytes(path, pdf);
        var obj = new DataObject();
        obj.SetData("Portable Document Format", false, new MemoryStream(pdf));
        obj.SetFileDropList(new StringCollection { path });
        Set(obj);
        return Count();
    }

    // A legend as a table: tab-separated text and HTML, for Excel.
    public static int CopyTable(string text, string html)
    {
        var obj = new DataObject();
        obj.SetText(text, TextDataFormat.UnicodeText);
        if (!string.IsNullOrEmpty(html)) obj.SetData(DataFormats.Html, CfHtml(html));
        Set(obj);
        return Count();
    }

    static void Set(DataObject obj)
    {
        for (var i = 0; ; i++) // another program may hold the clipboard for a moment
        {
            try { Clipboard.SetDataObject(obj, true, 5, 60); return; }
            catch (System.Runtime.InteropServices.ExternalException) when (i < 2) { Thread.Sleep(100); }
        }
    }

    // What Paste would bring from another app: a PDF, or a picture as PNG.
    public static Dictionary<string, object> Info()
    {
        var info = new Dictionary<string, object> { ["count"] = Count() };
        try
        {
            var obj = Clipboard.GetDataObject();
            if (obj == null) return info;
            if (obj.GetDataPresent("Portable Document Format") && obj.GetData("Portable Document Format") is MemoryStream pdf)
            {
                info["kind"] = "pdf";
                info["b64"] = Convert.ToBase64String(pdf.ToArray());
            }
            else if (obj.GetDataPresent("PNG") && obj.GetData("PNG") is MemoryStream png)
            {
                info["kind"] = "png";
                info["b64"] = Convert.ToBase64String(png.ToArray());
            }
            else if (Clipboard.ContainsImage() && Clipboard.GetImage() is Image img)
            {
                using var ms = new MemoryStream();
                img.Save(ms, ImageFormat.Png);
                info["kind"] = "png";
                info["b64"] = Convert.ToBase64String(ms.ToArray());
                img.Dispose();
            }
        }
        catch (Exception e) { Log.Write("Clipboard: " + e.Message); }
        return info;
    }

    // The clipboard's HTML format needs a header giving byte offsets of the fragment.
    static string CfHtml(string fragment)
    {
        const string head = "Version:0.9\r\nStartHTML:{0:D10}\r\nEndHTML:{1:D10}\r\nStartFragment:{2:D10}\r\nEndFragment:{3:D10}\r\n";
        var pre = "<html><body><!--StartFragment-->";
        var post = "<!--EndFragment--></body></html>";
        var headLen = string.Format(head, 0, 0, 0, 0).Length;
        var startHtml = headLen;
        var startFrag = startHtml + Encoding.UTF8.GetByteCount(pre);
        var endFrag = startFrag + Encoding.UTF8.GetByteCount(fragment);
        var endHtml = endFrag + Encoding.UTF8.GetByteCount(post);
        return string.Format(head, startHtml, endHtml, startFrag, endFrag) + pre + fragment + post;
    }
}
