using System.Runtime.InteropServices;

namespace PlanMark;

// PDFium (the PDF engine in Chrome and Edge): opening documents and drawing parts of pages into RGBA
// pixels. Not thread-safe: call from one thread only (Renderer's worker). No Windows-only parts, so
// win/pdfium-check can run it on a Mac to compare with PDF.js.
static class Pdfium
{
    public sealed class Doc
    {
        public IntPtr Mem, Handle, Form;
        public int Pages;
        public readonly Dictionary<int, IntPtr> Loaded = new(); // a few parsed pages, newest last
        public readonly List<int> Order = new();
        public readonly HashSet<IntPtr> Fields = new(); // of those pages, the ones with form fields to draw
        public object Owner;
    }

    public static void Init() => P.FPDF_InitLibrary();

    // In PlanMark itself PDFium is shared by the fallback drawer and printing: one at a time.
    public static readonly object Gate = new();
    static bool inited;
    public static void EnsureInit() { lock (Gate) { if (!inited) { P.FPDF_InitLibrary(); inited = true; } } }

    // For printing: the page as it is (form fields and all, unlike Page(), which prepares it for the screen).
    public static IntPtr LoadRaw(Doc doc, int index) => P.FPDF_LoadPage(doc.Handle, index);
    public static void CloseRaw(IntPtr page) => P.FPDF_ClosePage(page);
    public static (double w, double h) RawSize(IntPtr page) => (P.FPDF_GetPageWidthF(page), P.FPDF_GetPageHeightF(page));
    // Draws onto a Windows device context (a printer), PDFium's own print path (as Chrome prints PDFs).
    public static void RenderToDC(IntPtr hdc, IntPtr page, int x, int y, int w, int h)
    {
        const int ANNOT = 0x01, PRINTING = 0x800;
        P.FPDF_RenderPage(hdc, page, x, y, w, h, 0, ANNOT | PRINTING);
    }

    // The page's size in points as shown (crop box, page rotation applied).
    public static (double w, double h) PageSize(Doc doc, int index)
    {
        var page = Page(doc, index);
        return page == IntPtr.Zero ? (0, 0) : (P.FPDF_GetPageWidthF(page), P.FPDF_GetPageHeightF(page));
    }


    public static Doc Open(byte[] bytes, object owner)
    {
        var mem = Marshal.AllocHGlobal(bytes.Length); // PDFium reads from this memory while the document is open
        Marshal.Copy(bytes, 0, mem, bytes.Length);
        var h = P.FPDF_LoadMemDocument64(mem, (UIntPtr)(ulong)bytes.Length, null);
        if (h == IntPtr.Zero) { Marshal.FreeHGlobal(mem); return null; } // damaged, or needs a password to open
        var doc = new Doc { Mem = mem, Handle = h, Pages = P.FPDF_GetPageCount(h), Owner = owner };
        // A form environment: tells which form fields to keep, and draws them (see Draw).
        doc.Form = P.FPDFDOC_InitFormFillEnvironment(h, FormInfo);
        return doc;
    }

    // FPDF_FORMFILLINFO version 1 with no callbacks: zeroed memory, version first.
    static readonly IntPtr FormInfo = MakeFormInfo();
    static IntPtr MakeFormInfo()
    {
        var p = Marshal.AllocHGlobal(1024);
        for (var i = 0; i < 1024; i += 4) Marshal.WriteInt32(p, i, 0);
        Marshal.WriteInt32(p, 0, 1);
        return p;
    }

    public static void Close(Doc doc)
    {
        foreach (var page in doc.Loaded.Values) ClosePage(doc, page);
        doc.Loaded.Clear();
        if (doc.Form != IntPtr.Zero) P.FPDFDOC_ExitFormFillEnvironment(doc.Form);
        P.FPDF_CloseDocument(doc.Handle);
        Marshal.FreeHGlobal(doc.Mem);
    }

    // PDFium's form part is told first: it keeps its own record of a page, by where the page is in memory,
    // and the next page may land in the same spot.
    static void ClosePage(Doc doc, IntPtr page)
    {
        if (doc.Fields.Remove(page)) P.FORM_OnBeforeClosePage(page, doc.Form);
        P.FPDF_ClosePage(page);
    }

    static IntPtr Page(Doc doc, int index)
    {
        if (doc.Loaded.TryGetValue(index, out var have))
        {
            doc.Order.Remove(index);
            doc.Order.Add(index);
            return have;
        }
        var page = P.FPDF_LoadPage(doc.Handle, index);
        if (page == IntPtr.Zero) return IntPtr.Zero;
        Prepare(doc, page);
        doc.Loaded[index] = page;
        doc.Order.Add(index);
        while (doc.Order.Count > 4) // busy sheets take a while to parse: keep the last few
        {
            var old = doc.Order[0];
            doc.Order.RemoveAt(0);
            ClosePage(doc, doc.Loaded[old]);
            doc.Loaded.Remove(old);
        }
        return page;
    }

    // As the web engine shows them: no form fields (PlanMark lays its own over the page) except
    // signatures, push buttons and read-only ones; no links or pop-up notes. (Fields that have to do with
    // layers come drawn into the page: see fieldsIntoPages in src/pdfio.js.)
    static void Prepare(Doc doc, IntPtr page)
    {
        const int LINK = 2, POPUP = 16, WIDGET = 20, PUSHBUTTON = 1, SIGNATURE = 7;
        const int HIDDEN = 2, NOVIEW = 32;
        var fields = false;
        for (var i = P.FPDFPage_GetAnnotCount(page) - 1; i >= 0; i--)
        {
            var a = P.FPDFPage_GetAnnot(page, i);
            if (a == IntPtr.Zero) continue;
            var t = P.FPDFAnnot_GetSubtype(a);
            var remove = t == LINK || t == POPUP;
            if (t == WIDGET)
            {
                var ft = doc.Form != IntPtr.Zero ? P.FPDFAnnot_GetFormFieldType(doc.Form, a) : -1;
                var readOnly = doc.Form != IntPtr.Zero && (P.FPDFAnnot_GetFormFieldFlags(doc.Form, a) & 1) != 0;
                // (hidden, or for paper only: PDFium's form step draws a No View field all the same;
                // "Invisible" is only about kinds of annotation a reader doesn't know, so not about these)
                var unseen = (P.FPDFAnnot_GetFlags(a) & (HIDDEN | NOVIEW)) != 0;
                remove = unseen || !(ft == SIGNATURE || ft == PUSHBUTTON || readOnly);
                fields |= !remove;
            }
            P.FPDFPage_CloseAnnot(a);
            if (remove) P.FPDFPage_RemoveAnnot(page, i);
        }
        if (fields && doc.Form != IntPtr.Zero && doc.Fields.Add(page)) P.FORM_OnAfterLoadPage(page, doc.Form); // (once the others are off the page)
    }

    public static byte[] Draw(Doc doc, int index, double W, double H, double x, double y, int w, int h)
    {
        if (index < 0 || index >= doc.Pages) return null;
        var page = Page(doc, index);
        if (page == IntPtr.Zero) return null;
        var bmp = P.FPDFBitmap_CreateEx(w, h, 4 /* BGRx/BGRA */, IntPtr.Zero, 0);
        if (bmp == IntPtr.Zero) return null; // too large for memory
        try
        {
            P.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xFFFFFFFF);
            // (x, y) is the top-left of the wanted part within the whole page drawn at W × H. The page's
            // own rotation and crop box are applied by PDFium. Bytes come out as RGBA.
            const int ANNOT = 0x01, REVERSE_BYTE_ORDER = 0x10;
            int left = (int)Math.Round(-x), top = (int)Math.Round(-y), pw = (int)Math.Round(W), ph = (int)Math.Round(H);
            P.FPDF_RenderPageBitmap(bmp, page, left, top, pw, ph, 0, ANNOT | REVERSE_BYTE_ORDER);
            // Form fields aren't in that picture, whatever the flags: PDFium draws them in a step of their own.
            // Without it a signature doesn't show on the page. (No ANNOT here: it would add pop-up notes.)
            if (doc.Fields.Contains(page)) P.FPDF_FFLDraw(doc.Form, bmp, page, left, top, pw, ph, 0, REVERSE_BYTE_ORDER);
            var stride = P.FPDFBitmap_GetStride(bmp);
            var buf = P.FPDFBitmap_GetBuffer(bmp);
            var outp = new byte[w * h * 4];
            if (stride == w * 4) Marshal.Copy(buf, outp, 0, outp.Length);
            else for (var r = 0; r < h; r++) Marshal.Copy(buf + r * stride, outp, r * w * 4, w * 4);
            return outp;
        }
        finally { P.FPDFBitmap_Destroy(bmp); }
    }

    static class P
    {
        const string L = "pdfium";
        [DllImport(L)] public static extern void FPDF_InitLibrary();
        [DllImport(L)] public static extern IntPtr FPDF_LoadMemDocument64(IntPtr data, UIntPtr size, [MarshalAs(UnmanagedType.LPStr)] string password);
        [DllImport(L)] public static extern void FPDF_CloseDocument(IntPtr doc);
        [DllImport(L)] public static extern int FPDF_GetPageCount(IntPtr doc);
        [DllImport(L)] public static extern IntPtr FPDF_LoadPage(IntPtr doc, int index);
        [DllImport(L)] public static extern void FPDF_ClosePage(IntPtr page);
        [DllImport(L)] public static extern float FPDF_GetPageWidthF(IntPtr page);
        [DllImport(L)] public static extern float FPDF_GetPageHeightF(IntPtr page);
        [DllImport(L)] public static extern IntPtr FPDFDOC_InitFormFillEnvironment(IntPtr doc, IntPtr info);
        [DllImport(L)] public static extern void FPDFDOC_ExitFormFillEnvironment(IntPtr form);
        [DllImport(L)] public static extern void FORM_OnAfterLoadPage(IntPtr page, IntPtr form);
        [DllImport(L)] public static extern void FORM_OnBeforeClosePage(IntPtr page, IntPtr form);
        [DllImport(L)] public static extern void FPDF_FFLDraw(IntPtr form, IntPtr bmp, IntPtr page, int x, int y, int w, int h, int rotate, int flags);
        [DllImport(L)] public static extern int FPDFPage_GetAnnotCount(IntPtr page);
        [DllImport(L)] public static extern IntPtr FPDFPage_GetAnnot(IntPtr page, int index);
        [DllImport(L)] public static extern void FPDFPage_CloseAnnot(IntPtr annot);
        [DllImport(L)] public static extern bool FPDFPage_RemoveAnnot(IntPtr page, int index);
        [DllImport(L)] public static extern int FPDFAnnot_GetSubtype(IntPtr annot);
        [DllImport(L)] public static extern int FPDFAnnot_GetFlags(IntPtr annot);
        [DllImport(L)] public static extern int FPDFAnnot_GetFormFieldType(IntPtr form, IntPtr annot);
        [DllImport(L)] public static extern int FPDFAnnot_GetFormFieldFlags(IntPtr form, IntPtr annot);
        [DllImport(L)] public static extern IntPtr FPDFBitmap_CreateEx(int w, int h, int format, IntPtr first, int stride);
        [DllImport(L)] public static extern void FPDFBitmap_FillRect(IntPtr bmp, int l, int t, int w, int h, uint color);
        [DllImport(L)] public static extern IntPtr FPDFBitmap_GetBuffer(IntPtr bmp);
        [DllImport(L)] public static extern int FPDFBitmap_GetStride(IntPtr bmp);
        [DllImport(L)] public static extern void FPDFBitmap_Destroy(IntPtr bmp);
        [DllImport(L)] public static extern void FPDF_RenderPage(IntPtr hdc, IntPtr page, int x, int y, int w, int h, int rotate, int flags);
        [DllImport(L)] public static extern void FPDF_RenderPageBitmap(IntPtr bmp, IntPtr page, int x, int y, int w, int h, int rotate, int flags);
    }
}
