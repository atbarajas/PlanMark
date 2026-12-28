using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace PlanMark;

// The PlanMark app icon, the Angular Split P, in any accent color, for the title bar and taskbar while
// PlanMark runs. The shape is web/src/appicon-shape.json, the same one src/appicon.js and
// mac/appicon.swift draw. Each icon is drawn at the exact size Windows shows it (16 and 32 pixels at
// 100% display scaling, 24 and 48 at 150%…), smoothed, as a Windows icon handle (HICON).
// AppHost keeps the handles and destroys them when the color changes and when PlanMark quits.
static class AppIcon
{
    sealed class Tile { public double[] Rect { get; set; } public double Radius { get; set; } public double Scale { get; set; } }
    sealed class Pieces { public double[][][] Stem { get; set; } public double[][][] Accent { get; set; } }
    sealed class Shape
    {
        public string Stem { get; set; }
        public string Tile { get; set; }
        public Pieces Pieces { get; set; }
        public Pieces SmallPieces { get; set; }
        public int Small { get; set; }
        public Tile Win { get; set; }
        public Tile WinSmall { get; set; }
    }

    static Shape shape;
    static Shape Load() => shape ??= JsonSerializer.Deserialize<Shape>(File.ReadAllText(Path.Combine(Paths.Web, "src", "appicon-shape.json")),
        new JsonSerializerOptions { PropertyNameCaseInsensitive = true });

    // "#RRGGBB" (any case) as a color; null for anything else. Only a color checked this way is drawn.
    public static Color? Parse(string s)
    {
        var m = Regex.Match(s ?? "", @"^\s*#?([0-9A-Fa-f]{6})\s*$");
        if (!m.Success) return null;
        var v = Convert.ToInt32(m.Groups[1].Value, 16);
        return Color.FromArgb(255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
    }

    static GraphicsPath RoundRect(double[] r, double rad)
    {
        float x = (float)r[0], y = (float)r[1], w = (float)r[2], h = (float)r[3], d = (float)(rad * 2);
        var p = new GraphicsPath();
        p.AddArc(x, y, d, d, 180, 90);
        p.AddArc(x + w - d, y, d, d, 270, 90);
        p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        p.AddArc(x, y + h - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    // The icon, px × px, in an accent color.
    public static Bitmap Render(Color accent, int px)
    {
        var s = Load();
        var small = px <= s.Small;
        var t = small ? s.WinSmall : s.Win;
        var b = new Bitmap(px, px, PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(b);
        g.Clear(Color.Transparent);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.CompositingQuality = CompositingQuality.HighQuality;
        g.ScaleTransform(px / 1024f, px / 1024f);
        using (var tile = RoundRect(t.Rect, t.Radius))
        using (var br = new SolidBrush(Parse(s.Tile) ?? Color.White))
            g.FillPath(br, tile);
        g.TranslateTransform(512, 512);
        g.ScaleTransform((float)t.Scale, (float)t.Scale);
        g.TranslateTransform(-512, -512);
        var pieces = small ? s.SmallPieces : s.Pieces; // (wider gaps when tiny)
        foreach (var (polys, col) in new[] { (pieces.Stem, Parse(s.Stem) ?? Color.FromArgb(0x1A, 0x22, 0x2D)), (pieces.Accent, accent) })
        {
            using var path = new GraphicsPath(FillMode.Winding); // (nonzero, as the JS and Swift drawings fill)
            foreach (var poly in polys) path.AddPolygon(poly.Select((q) => new PointF((float)q[0], (float)q[1])).ToArray());
            using var br = new SolidBrush(col);
            g.FillPath(br, path);
        }
        return b;
    }

    // A bitmap as a Windows icon handle, its transparency kept (a 32-bit color part with alpha, and an
    // empty mask). The caller destroys it (DestroyIcon).
    public static IntPtr ToHicon(Bitmap b)
    {
        int w = b.Width, h = b.Height;
        var bi = new BITMAPINFOHEADER { biSize = Marshal.SizeOf<BITMAPINFOHEADER>(), biWidth = w, biHeight = -h, biPlanes = 1, biBitCount = 32 };
        var color = CreateDIBSection(IntPtr.Zero, ref bi, 0, out var bits, IntPtr.Zero, 0);
        if (color == IntPtr.Zero) return IntPtr.Zero;
        var mask = IntPtr.Zero;
        try
        {
            var data = b.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                var row = new byte[w * 4]; // both are 32-bit BGRA, top row first
                for (var y = 0; y < h; y++)
                {
                    Marshal.Copy(data.Scan0 + y * data.Stride, row, 0, row.Length);
                    Marshal.Copy(row, 0, bits + y * w * 4, row.Length);
                }
            }
            finally { b.UnlockBits(data); }
            mask = CreateBitmap(w, h, 1, 1, new byte[(w + 15) / 16 * 2 * h]); // all 0: the alpha decides
            if (mask == IntPtr.Zero) return IntPtr.Zero;
            var ii = new ICONINFO { fIcon = true, hbmMask = mask, hbmColor = color };
            return CreateIconIndirect(ref ii); // (a copy: the bitmaps are freed below)
        }
        finally
        {
            DeleteObject(color);
            if (mask != IntPtr.Zero) DeleteObject(mask);
        }
    }

    // The sizes Windows shows a window's small (title bar) and big (taskbar, Alt+Tab) icons at, at its
    // display scaling.
    public static (int small, int big) SizesFor(IntPtr hwnd)
    {
        var dpi = GetDpiForWindow(hwnd);
        if (dpi == 0) dpi = 96;
        int sm = GetSystemMetricsForDpi(49 /* SM_CXSMICON */, dpi), bg = GetSystemMetricsForDpi(11 /* SM_CXICON */, dpi);
        return (sm > 0 ? sm : 16, bg > 0 ? bg : 32);
    }

    // Always sent, even with no icon (IntPtr.Zero: Windows goes back to PlanMark.exe's own), so a window
    // never keeps an icon that AppHost is about to destroy.
    public static void SetWindowIcons(IntPtr hwnd, IntPtr small, IntPtr big)
    {
        const int WM_SETICON = 0x80;
        SendMessage(hwnd, WM_SETICON, (IntPtr)0 /* ICON_SMALL */, small);
        SendMessage(hwnd, WM_SETICON, (IntPtr)1 /* ICON_BIG */, big);
    }

    public static void Destroy(IntPtr icon) { if (icon != IntPtr.Zero) DestroyIcon(icon); }

    [StructLayout(LayoutKind.Sequential)]
    struct BITMAPINFOHEADER
    {
        public int biSize, biWidth, biHeight;
        public short biPlanes, biBitCount;
        public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ICONINFO
    {
        [MarshalAs(UnmanagedType.Bool)] public bool fIcon;
        public int xHotspot, yHotspot;
        public IntPtr hbmMask, hbmColor;
    }
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] static extern IntPtr CreateBitmap(int w, int h, uint planes, uint bitCount, byte[] bits);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("user32.dll")] static extern IntPtr CreateIconIndirect(ref ICONINFO info);
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
}
