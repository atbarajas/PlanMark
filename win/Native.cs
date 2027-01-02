using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace PlanMark;

// Small pieces of Windows reached directly.
static class Native
{
    [DllImport("user32.dll")]
    public static extern IntPtr SetFocus(IntPtr window);

    // The final name Windows has for a folder: links followed and short names (PROGRA~1) spelled out,
    // as "C:\\…" or "\\\\server\\share\\…"; null if it can't be had.
    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);
    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandleW(Microsoft.Win32.SafeHandles.SafeFileHandle h, System.Text.StringBuilder buf, uint len, uint flags);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential, CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    struct FindData
    {
        public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint SizeHigh, SizeLow, Reserved0, Reserved1;
        [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
    }
    [System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindFirstFileW(string name, out FindData data);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern bool FindClose(IntPtr h);
    // A file's long name in its folder (it may have been named by its short one, SECRET~1.TXT), read
    // from the folder's list (the file isn't opened); null if there's no such file. No wildcards.
    public static string LongName(string path)
    {
        var leaf = Path.GetFileName(path);
        if (string.IsNullOrEmpty(leaf) || leaf.IndexOfAny(new[] { '*', '?' }) >= 0) return null;
        var h = FindFirstFileW(path, out var d);
        if (h == IntPtr.Zero || h == new IntPtr(-1)) return null;
        FindClose(h);
        return string.IsNullOrEmpty(d.Name) ? null : d.Name;
    }

    public static string FinalPath(string dir)
    {
        try
        {
            // No access asked for, only the folder itself (FILE_FLAG_BACKUP_SEMANTICS opens folders).
            using var h = CreateFileW(dir, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
            if (h.IsInvalid) return null;
            var sb = new System.Text.StringBuilder(1024);
            var n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, 0);
            if (n >= sb.Capacity) { sb = new System.Text.StringBuilder((int)n + 1); n = GetFinalPathNameByHandleW(h, sb, (uint)sb.Capacity, 0); } // a long path: again with room for it
            if (n == 0 || n >= sb.Capacity) return null;
            var p = sb.ToString();
            if (p.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) p = @"\\" + p[8..];
            else if (p.StartsWith(@"\\?\")) p = p[4..];
            // Only a drive path or a network path counts (a volume's own name, Volume{…}, doesn't).
            return p.StartsWith(@"\\") && !p.StartsWith(@"\\?\") && !p.StartsWith(@"\\.\") || System.Text.RegularExpressions.Regex.IsMatch(p, @"^[A-Za-z]:\\") ? p : null;
        }
        catch { return null; }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct FileInformation { public uint Attributes; public long Created, Accessed, Written; public uint Disk, SizeHigh, SizeLow, Links, NumberHigh, NumberLow; }
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetFileInformationByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle h, out FileInformation info);
    // The numbers of a file's disk and of the file on it: the same whatever way leads to it. The file isn't read
    // (a cloud-only one stays so). Null if they can't be had.
    public static (uint Disk, ulong File)? FileNumber(string path)
    {
        using var h = CreateFileW(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
        if (h.IsInvalid || !GetFileInformationByHandle(h, out var x)) return null;
        return (x.Disk, (ulong)x.NumberHigh << 32 | x.NumberLow);
    }

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr pid);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("secur32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserNameEx(int format, StringBuilder name, ref uint size);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern void SHAddToRecentDocs(uint flags, string path);
    [DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, uint flags, IntPtr a, IntPtr b);

    // PlanMark's own title bar (its top bar): the window's frame without the standard caption.
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct NCCALCSIZE_PARAMS { public RECT R0, R1, R2; public IntPtr Pos; }

    // A press on an empty part of PlanMark's top bar moves the window, as on a title bar.
    public static void DragWindow(IntPtr h) { ReleaseCapture(); SendMessage(h, 0xA1 /* WM_NCLBUTTONDOWN */, (IntPtr)2 /* HTCAPTION */, IntPtr.Zero); }
    // Has Windows work out the frame again (after switching between PlanMark's and the standard title bar).
    public static void FrameChanged(IntPtr h) => SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020);
    // How far a maximized window's edges hang off the screen.
    public static int FrameThickness(IntPtr h)
    {
        var dpi = GetDpiForWindow(h);
        return GetSystemMetricsForDpi(33 /* SM_CYFRAME */, dpi) + GetSystemMetricsForDpi(92 /* SM_CXPADDEDBORDER */, dpi);
    }

    // The title bar follows PlanMark's Light / Dark / Match system setting.
    public static void DarkTitleBar(IntPtr hwnd, bool dark)
    {
        int v = dark ? 1 : 0;
        if (DwmSetWindowAttribute(hwnd, 20, ref v, 4) != 0) DwmSetWindowAttribute(hwnd, 19, ref v, 4); // older Windows 10 builds use 19
    }

    public static bool SystemDark()
    {
        try
        {
            using var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return k?.GetValue("AppsUseLightTheme") is int i && i == 0;
        }
        catch { return false; }
    }

    // Windows only lets the app in front bring a window forward; borrow its input for a moment.
    public static void ForceForeground(IntPtr hwnd)
    {
        var fg = GetForegroundWindow();
        if (fg == hwnd) return;
        var a = GetWindowThreadProcessId(fg, IntPtr.Zero);
        var me = GetCurrentThreadId();
        if (a != me) AttachThreadInput(a, me, true);
        SetForegroundWindow(hwnd);
        if (a != me) AttachThreadInput(a, me, false);
    }

    public static IEnumerable<IntPtr> WindowsFrontToBack()
    {
        for (var h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, 2 /* GW_HWNDNEXT */)) yield return h;
    }

    // The page reports screen points in its own (DPI-scaled) pixels; Windows wants physical ones.
    // Where a tab drag is happening, in screen pixels. The pointer is under the mouse, so Windows'
    // own cursor position is used: right on every monitor, whatever its scaling (the page's screen
    // coordinates are scaled pixels that don't map simply onto mixed-scaling monitor layouts).
    public static Point DragPoint() => Cursor.Position;

    public static string FullUserName()
    {
        try
        {
            uint size = 256;
            var sb = new StringBuilder((int)size);
            if (GetUserNameEx(3 /* NameDisplay */, sb, ref size) && sb.Length > 0) return sb.ToString();
        }
        catch { }
        return Environment.UserName;
    }

    // Also listed under the app's taskbar jump list and Explorer's Recent.
    public static void AddToRecentDocs(string path)
    {
        try { SHAddToRecentDocs(3 /* SHARD_PATHW */, path); } catch { }
    }
}
