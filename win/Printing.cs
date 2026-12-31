using System.Drawing.Printing;

namespace PlanMark;

// Printing: the page sends a print-ready PDF (markups drawn in) and how to scale it, as on the Mac:
//   fit     each sheet fills the paper's printable area
//   actual  real size (for printing to scale); centered on the paper, cut off if the paper is smaller
//   shrink  real size, made smaller only if it doesn't fit
// Windows' print window picks the printer, paper, copies and pages; PDFium draws each sheet straight
// onto the printer (sharp vector lines, as Chrome and Edge print PDFs). Each sheet is turned to
// suit its shape (wide sheets print landscape).
static class Printing
{
    // [{ name, default }] for PlanMark's own Print window.
    public static System.Text.Json.Nodes.JsonArray List()
    {
        var arr = new System.Text.Json.Nodes.JsonArray();
        string def = null;
        try { def = new PrinterSettings().PrinterName; } catch { }
        try
        {
            foreach (string n in PrinterSettings.InstalledPrinters)
                arr.Add(new System.Text.Json.Nodes.JsonObject { ["name"] = n, ["default"] = n == def });
        }
        catch (Exception e) { Log.Write("Printers: " + e.Message); }
        return arr;
    }

    // The papers a printer takes: [{ id, name, w, h (points, portrait), margins [l, t, r, b] }]. The
    // margins are what the printer can't reach on its usual paper (Windows gives them for that one).
    public static System.Text.Json.Nodes.JsonArray Papers(string printer)
    {
        var arr = new System.Text.Json.Nodes.JsonArray();
        try
        {
            var ps = new PrinterSettings { PrinterName = printer };
            if (!ps.IsValid) return arr;
            var dp = ps.DefaultPageSettings;
            double l = dp.HardMarginX * 0.72, t = dp.HardMarginY * 0.72;
            double r = Math.Max(0, (dp.PaperSize.Width - dp.PrintableArea.Width - dp.HardMarginX) * 0.72);
            double bm = Math.Max(0, (dp.PaperSize.Height - dp.PrintableArea.Height - dp.HardMarginY) * 0.72);
            foreach (PaperSize p in ps.PaperSizes)
            {
                if (p.Width <= 0 || p.Height <= 0) continue;
                double w = p.Width * 0.72, h = p.Height * 0.72; // 1/100 inch -> points
                arr.Add(new System.Text.Json.Nodes.JsonObject
                {
                    ["id"] = p.PaperName, ["name"] = p.PaperName, ["w"] = Math.Min(w, h), ["h"] = Math.Max(w, h),
                    ["margins"] = new System.Text.Json.Nodes.JsonArray(l, t, r, bm),
                });
            }
        }
        catch (Exception e) { Log.Write("Papers: " + e.Message); }
        return arr;
    }

    // Prints a print-ready PDF (each page already the paper's size) on `printer` at 100%, without
    // Windows' print window: each sheet turned to suit its shape, on the named paper.
    public static bool Direct(DocForm owner, byte[] pdf, string title, string printer, string paper, int copies, bool collate) =>
        Show(owner, pdf, title, "actual", new DirectJob(printer, paper, Math.Max(1, copies), collate));

    public record DirectJob(string Printer, string Paper, int Copies, bool Collate);

    // Where a sheet of pw x ph points goes on the paper, and how big, in 1/100 inch from the paper's top-left
    // corner. "area" is the part the printer can reach: its margins needn't be the same on both sides.
    static (double x, double y, double w, double h) Place(string scaling, double pw, double ph, double paperW, double paperH,
                                                          double areaX, double areaY, double areaW, double areaH)
    {
        double actual = 100.0 / 72;                            // 1/100 inch per point at real size
        double fit = Math.Min(areaW / pw, areaH / ph);
        double s = scaling == "actual" ? actual : scaling == "shrink" ? Math.Min(actual, fit) : fit;
        double w = pw * s, h = ph * s;
        // Fitted sheets are centered in the printable area, the others on the paper.
        if (scaling == "fit") return (areaX + (areaW - w) / 2, areaY + (areaH - h) / 2, w, h);
        double x = (paperW - w) / 2, y = (paperH - h) / 2;
        // A shrunk sheet, or a small one, always fits the printable area: moved into it if it sticks out.
        if (scaling == "shrink")
        {
            x = Math.Max(areaX, Math.Min(x, areaX + areaW - w));
            y = Math.Max(areaY, Math.Min(y, areaY + areaH - h));
        }
        return (x, y, w, h);
    }

    public static bool Show(DocForm owner, byte[] pdf, string title, string scaling, DirectJob direct = null)
    {
        Pdfium.Doc doc;
        lock (Pdfium.Gate)
        {
            try { Pdfium.EnsureInit(); } catch (Exception e) { Log.Write("PDFium: " + e.Message); return false; }
            doc = Pdfium.Open(pdf, null);
        }
        if (doc == null) return false;
        try
        {
            using var pd = new PrintDocument { DocumentName = title };
            pd.PrinterSettings.MinimumPage = 1;
            pd.PrinterSettings.MaximumPage = doc.Pages;
            pd.PrinterSettings.FromPage = 1;
            pd.PrinterSettings.ToPage = doc.Pages;
            if (direct != null)
            {
                pd.PrinterSettings.PrinterName = direct.Printer;
                if (!pd.PrinterSettings.IsValid) { Ask.Message(owner, $"Couldn't find the printer “{direct.Printer}”."); return true; }
                pd.PrinterSettings.Copies = (short)Math.Min(direct.Copies, short.MaxValue);
                pd.PrinterSettings.Collate = direct.Collate;
                foreach (PaperSize p in pd.PrinterSettings.PaperSizes)
                    if (p.PaperName == direct.Paper) { pd.DefaultPageSettings.PaperSize = p; break; }
                pd.DefaultPageSettings.Margins = new Margins(0, 0, 0, 0);
            }
            else
            {
                using var dlg = new PrintDialog { Document = pd, AllowSomePages = true, AllowCurrentPage = false, UseEXDialog = true, AllowPrintToFile = false };
                if (dlg.ShowDialog(owner) != DialogResult.OK) return true; // cancelled: nothing went wrong
            }

            var all = pd.PrinterSettings.PrintRange != PrintRange.SomePages;
            int first = all ? 0 : Math.Max(0, pd.PrinterSettings.FromPage - 1);
            int last = all ? doc.Pages - 1 : Math.Min(doc.Pages - 1, pd.PrinterSettings.ToPage - 1);
            var index = first;
            (double w, double h) SizeOf(int i)
            {
                lock (Pdfium.Gate)
                {
                    var pg = Pdfium.LoadRaw(doc, i);
                    try { return pg == IntPtr.Zero ? (612, 792) : Pdfium.RawSize(pg); } finally { if (pg != IntPtr.Zero) Pdfium.CloseRaw(pg); }
                }
            }
            pd.QueryPageSettings += (_, e) =>
            {
                var (w, h) = SizeOf(index);
                e.PageSettings.Landscape = w > h;
            };
            pd.PrintPage += (_, e) =>
            {
                var g = e.Graphics!;
                var ps = e.PageSettings;
                // In printer pixels; the drawing origin is the printable area's top-left corner.
                double dpiX = g.DpiX, dpiY = g.DpiY;
                // Sizes in 1/100 inch, turned as the sheet prints. The printable area is what the printer
                // can reach; its top-left corner is the hard margin in from the paper's.
                double paperW = ps.PaperSize.Width, paperH = ps.PaperSize.Height;
                if (ps.Landscape) (paperW, paperH) = (paperH, paperW);
                var clip = g.VisibleClipBounds;                                  // printable area (PageUnit Display = 1/100 inch)
                double hx = ps.HardMarginX, hy = ps.HardMarginY;
                double areaX = hx, areaY = hy, areaW = clip.Width, areaH = clip.Height;
                lock (Pdfium.Gate)
                {
                    var page = Pdfium.LoadRaw(doc, index);
                    if (page != IntPtr.Zero)
                    {
                        try
                        {
                            var (pw, ph) = Pdfium.RawSize(page);              // points (1/72 inch)
                            var (x, y, w, h) = Place(scaling, pw, ph, paperW, paperH, areaX, areaY, areaW, areaH);
                            double left = x - hx, top = y - hy;                 // from the drawing origin
                            var hdc = g.GetHdc();
                            try
                            {
                                Pdfium.RenderToDC(hdc, page, (int)Math.Round(left * dpiX / 100), (int)Math.Round(top * dpiY / 100),
                                                  (int)Math.Round(w * dpiX / 100), (int)Math.Round(h * dpiY / 100));
                            }
                            finally { g.ReleaseHdc(hdc); }
                        }
                        finally { Pdfium.CloseRaw(page); }
                    }
                }
                index++;
                e.HasMorePages = index <= last;
            };
            pd.PrintController = new StandardPrintController(); // PlanMark's own busy note shows instead
            owner.UseWaitCursor = true;
            try { pd.Print(); }
            finally { owner.UseWaitCursor = false; }
            return true;
        }
        catch (Exception e)
        {
            Log.Write("Print: " + e);
            Ask.Message(owner, "Couldn't print.\n\n" + e.Message);
            return true;
        }
        finally { lock (Pdfium.Gate) Pdfium.Close(doc); }
    }
}
