using Microsoft.Win32;

namespace PlanMark;

// Tells Explorer about PlanMark (for this Windows user only; no administrator needed), each launch
// so it follows the program if its folder moves:
//  • .planmarkset and .bex drawing sets open in PlanMark when double-clicked (if nothing else claimed them)
//  • PDFs and images get PlanMark under "Open with" (Windows asks the user before
//    changing the default PDF app, so that stays the user's choice in Settings › Default apps)
static class Registration
{
    const string SetProg = "PlanMark.Set", PdfProg = "PlanMark.PDF", BexProg = "PlanMark.Bex", ImgProg = "PlanMark.Image";

    public static void Register()
    {
        var exe = Environment.ProcessPath;
        if (string.IsNullOrEmpty(exe)) return;
        var open = $"\"{exe}\" \"%1\"";
        using var classes = Registry.CurrentUser.CreateSubKey(@"Software\Classes");

        ProgId(classes, SetProg, "PlanMark Drawing Set", exe, open);
        ProgId(classes, PdfProg, "PDF Document (PlanMark)", exe, open);
        ProgId(classes, BexProg, ".bex Set File (PlanMark)", exe, open);
        ProgId(classes, ImgProg, "Image (PlanMark)", exe, open);

        using (var ext = classes.CreateSubKey(".planmarkset"))
        {
            var cur = ext.GetValue("") as string;
            if (string.IsNullOrEmpty(cur) || cur == SetProg) ext.SetValue("", SetProg);
            ext.SetValue("Content Type", "application/json");
            using var ow = ext.CreateSubKey("OpenWithProgids");
            ow.SetValue(SetProg, Array.Empty<byte>(), RegistryValueKind.None);
        }
        OpenWith(classes, ".pdf", PdfProg);
        // .bex set files open on double-click too, unless another program (the one that makes
        // them) already opens them.
        using (var ext = classes.CreateSubKey(".bex"))
        {
            var cur = ext.GetValue("") as string;
            if (string.IsNullOrEmpty(cur) || cur == BexProg) ext.SetValue("", BexProg);
            using var ow = ext.CreateSubKey("OpenWithProgids");
            ow.SetValue(BexProg, Array.Empty<byte>(), RegistryValueKind.None);
        }
        foreach (var e in new[] { ".png", ".jpg", ".jpeg", ".tif", ".tiff" }) OpenWith(classes, e, ImgProg);

        using (var app = classes.CreateSubKey(@"Applications\PlanMark.exe"))
        {
            app.SetValue("FriendlyAppName", "PlanMark");
            using (var cmd = app.CreateSubKey(@"shell\open\command")) cmd.SetValue("", open);
            using var st = app.CreateSubKey("SupportedTypes");
            foreach (var e in new[] { ".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".planmarkset", ".bex" }) st.SetValue(e, "");
        }
        // So "Default apps" in Settings can offer PlanMark for PDFs.
        using (var caps = Registry.CurrentUser.CreateSubKey(@"Software\PlanMark\Capabilities"))
        {
            caps.SetValue("ApplicationName", "PlanMark");
            caps.SetValue("ApplicationDescription", "PDF markup and takeoff for drawings");
            using var fa = caps.CreateSubKey("FileAssociations");
            fa.SetValue(".pdf", PdfProg);
            fa.SetValue(".planmarkset", SetProg);
            fa.SetValue(".bex", BexProg);
        }
        using (var reg = Registry.CurrentUser.CreateSubKey(@"Software\RegisteredApplications"))
            reg.SetValue("PlanMark", @"Software\PlanMark\Capabilities");
        Native.SHChangeNotify(0x08000000 /* SHCNE_ASSOCCHANGED */, 0, IntPtr.Zero, IntPtr.Zero);
    }

    // Uninstalling: take PlanMark out of Explorer again.
    public static void Unregister()
    {
        using var classes = Registry.CurrentUser.OpenSubKey(@"Software\Classes", true);
        if (classes == null) return;
        foreach (var id in new[] { SetProg, PdfProg, BexProg, ImgProg, @"Applications\PlanMark.exe" })
            try { classes.DeleteSubKeyTree(id, false); } catch { }
        foreach (var (ext, prog) in new[] { (".planmarkset", SetProg), (".pdf", PdfProg), (".bex", BexProg), (".png", ImgProg), (".jpg", ImgProg), (".jpeg", ImgProg), (".tif", ImgProg), (".tiff", ImgProg) })
        {
            try
            {
                using var ow = classes.OpenSubKey(ext + @"\OpenWithProgids", true);
                ow?.DeleteValue(prog, false);
                using var k = classes.OpenSubKey(ext, true);
                if (k?.GetValue("") as string == prog) k.DeleteValue("", false);
            }
            catch { }
        }
        try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\PlanMark", false); } catch { }
        try { using var r = Registry.CurrentUser.OpenSubKey(@"Software\RegisteredApplications", true); r?.DeleteValue("PlanMark", false); } catch { }
        Native.SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero);
    }

    static void ProgId(RegistryKey classes, string id, string name, string exe, string open)
    {
        using var k = classes.CreateSubKey(id);
        k.SetValue("", name);
        using (var icon = k.CreateSubKey("DefaultIcon")) icon.SetValue("", $"\"{exe}\",0");
        using (var cmd = k.CreateSubKey(@"shell\open\command")) cmd.SetValue("", open);
        using (var app = k.CreateSubKey("Application")) app.SetValue("ApplicationName", "PlanMark");
    }

    static void OpenWith(RegistryKey classes, string ext, string prog)
    {
        using var k = classes.CreateSubKey(ext + @"\OpenWithProgids");
        k.SetValue(prog, Array.Empty<byte>(), RegistryValueKind.None);
    }
}
