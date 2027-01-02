namespace PlanMark;

// File dialogs.
static class Dialogs
{
    static readonly Dictionary<string, string> Names = new()
    {
        ["pdf"] = "PDF files", ["png"] = "PNG images", ["jpg"] = "JPEG images", ["jpeg"] = "JPEG images",
        ["planmarkset"] = "PlanMark drawing sets", ["bex"] = ".bex set files", ["csv"] = "CSV files (Excel)",
        ["json"] = "JSON files", ["p12"] = "Digital IDs", ["pfx"] = "Digital IDs", ["tiff"] = "TIFF images",
        ["tif"] = "TIFF images", ["planmarktools"] = "PlanMark tool sets", ["txt"] = "Text files", ["xml"] = "XML files",
        ["dxf"] = "DXF drawings", ["html"] = "Web pages", ["bax"] = "Markup files (.bax)", ["fdf"] = "Markup files (.fdf)",
    };

    static string Filter(IEnumerable<string> types)
    {
        var exts = types.Select(t => t.Trim('.').ToLowerInvariant()).Distinct().ToList();
        if (exts.Count == 0) return "All files|*.*";
        var parts = new List<string>();
        if (exts.Count > 1) parts.Add("All supported files|" + string.Join(";", exts.Select(e => "*." + e)));
        foreach (var g in exts.GroupBy(e => Names.TryGetValue(e, out var n) ? n : $".{e} files"))
            parts.Add($"{g.Key}|{string.Join(";", g.Select(e => "*." + e))}");
        parts.Add("All files|*.*");
        return string.Join("|", parts);
    }

    static string lastDir;

    // A folder (for batch jobs), or null.
    public static string Folder(IWin32Window owner, string title)
    {
        using var d = new FolderBrowserDialog { Description = title, UseDescriptionForTitle = true, ShowNewFolderButton = false };
        if (lastDir != null) d.InitialDirectory = lastDir;
        if (d.ShowDialog(owner) != DialogResult.OK) return null;
        lastDir = d.SelectedPath;
        PathRules.Pick(d.SelectedPath, folder: true);
        return d.SelectedPath;
    }

    public static string[] Open(IWin32Window owner, string[] types, bool multiple, string title = null)
    {
        using var d = new OpenFileDialog
        {
            Filter = Filter(types), Multiselect = multiple, CheckFileExists = true, RestoreDirectory = true,
            Title = title ?? (multiple ? "Open" : "Open"), AutoUpgradeEnabled = true,
        };
        if (lastDir != null) d.InitialDirectory = lastDir;
        if (d.ShowDialog(owner) != DialogResult.OK) return null;
        lastDir = Path.GetDirectoryName(d.FileName);
        foreach (var f in d.FileNames) PathRules.Pick(f);
        return d.FileNames;
    }

    public static string SaveAs(IWin32Window owner, string name, string ext, string dir)
    {
        ext = ext.Trim('.').ToLowerInvariant();
        using var d = new SaveFileDialog
        {
            Filter = Filter(new[] { ext }), FileName = Clean(name), DefaultExt = ext, AddExtension = true,
            OverwritePrompt = true, RestoreDirectory = true, AutoUpgradeEnabled = true,
        };
        var start = PathRules.StartFolder(dir) ?? lastDir;
        if (start != null) d.InitialDirectory = start;
        if (d.ShowDialog(owner) != DialogResult.OK) return null;
        lastDir = Path.GetDirectoryName(d.FileName);
        PathRules.Pick(d.FileName);
        return d.FileName;
    }

    public static string Folder(IWin32Window owner, string message, string dir)
    {
        using var d = new FolderBrowserDialog { Description = message, UseDescriptionForTitle = true, ShowNewFolderButton = true };
        var start = PathRules.StartFolder(dir) ?? lastDir;
        if (start != null) d.InitialDirectory = start;
        if (d.ShowDialog(owner) != DialogResult.OK) return null;
        PathRules.Pick(d.SelectedPath, folder: true);
        return d.SelectedPath;
    }

    // Characters Windows doesn't allow in file names (the Mac allows most of them).
    public static string Clean(string name)
    {
        foreach (var c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '-');
        return name;
    }
}

// Message boxes in the Windows style: a short first paragraph is the heading, the rest the details.
static class Ask
{
    static (string head, string rest) Split(string message)
    {
        var i = message.IndexOf("\n\n", StringComparison.Ordinal);
        var (head, rest) = i < 0 ? (message, null) : (message[..i], message[(i + 2)..]);
        // A heading is big: a long one, or a list, reads better as plain text.
        return head.Length > 160 || head.Contains('\n') ? (null, message) : (head, rest);
    }

    public static void Message(IWin32Window owner, string message) => Show(owner, message, TaskDialogButton.OK);

    public static bool Confirm(IWin32Window owner, string message) => Show(owner, message, TaskDialogButton.OK, TaskDialogButton.Cancel);

    // How the page marks a question whose OK loses something for good (confirmLoss in src/main.js): Enter is Cancel there.
    const char LossMark = '\u2063';

    // Whether OK was clicked.
    static bool Show(IWin32Window owner, string message, params TaskDialogButton[] buttons)
    {
        var loss = message.StartsWith(LossMark);
        if (loss) message = message[1..];
        if (message.Length > 2500 || message.Count(c => c == '\n') > 24) return Scrolling(owner, message, buttons.Length > 1, loss);
        var (h, r) = Split(message);
        var page = new TaskDialogPage { Caption = "PlanMark", Heading = h, Text = r, AllowCancel = true }; // (Esc and the X close it, also with only an OK)
        foreach (var b in buttons) page.Buttons.Add(b);
        if (loss && buttons.Length > 1) page.DefaultButton = page.Buttons[^1]; // (Cancel)
        return TaskDialog.ShowDialog(owner, page) == TaskDialogButton.OK;
    }

    // A long message (a list of many files): Windows' own message box would grow past the screen, its buttons too.
    static bool Scrolling(IWin32Window owner, string message, bool cancel, bool loss)
    {
        using var f = new Form
        {
            Text = "PlanMark", FormBorderStyle = FormBorderStyle.Sizable, MaximizeBox = false, MinimizeBox = false, ShowIcon = false,
            ShowInTaskbar = false, StartPosition = FormStartPosition.CenterParent, AutoScaleDimensions = new SizeF(96, 96), AutoScaleMode = AutoScaleMode.Dpi,
            ClientSize = new Size(560, 420), MinimumSize = new Size(360, 240), Padding = new Padding(14), Font = SystemFonts.MessageBoxFont,
        };
        f.SuspendLayout(); // (the sizes above are for 100% display scaling: made bigger once, when it's all in)
        var text = new TextBox
        {
            Text = message.ReplaceLineEndings(), Multiline = true, ReadOnly = true, WordWrap = true, ScrollBars = ScrollBars.Vertical,
            Dock = DockStyle.Fill, BorderStyle = BorderStyle.None, BackColor = SystemColors.Window, TabStop = false,
        };
        var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Bottom, Padding = new Padding(0, 10, 0, 0) };
        var ok = new Button { Text = "OK", DialogResult = DialogResult.OK, AutoSize = true };
        var no = new Button { Text = "Cancel", DialogResult = DialogResult.Cancel, AutoSize = true };
        if (cancel) buttons.Controls.Add(no);
        buttons.Controls.Add(ok);
        f.Controls.Add(text);
        f.Controls.Add(buttons);
        f.ResumeLayout(true);
        var enter = cancel && loss ? no : ok;
        f.AcceptButton = enter;
        f.CancelButton = cancel ? no : ok;
        f.Shown += (_, _) => { text.Select(0, 0); enter.Focus(); };
        return f.ShowDialog(owner) == DialogResult.OK;
    }

    // Yes = Save, No = Don't Save.
    public static DialogResult SaveChanges(IWin32Window owner, string heading)
    {
        var save = new TaskDialogButton("Save");
        var dont = new TaskDialogButton("Don't Save");
        var page = new TaskDialogPage
        {
            Caption = "PlanMark", Heading = heading, Text = "Your changes will be lost if you don't save them.",
            Icon = TaskDialogIcon.Warning, Buttons = { save, dont, TaskDialogButton.Cancel }, DefaultButton = save,
        };
        var r = TaskDialog.ShowDialog(owner, page);
        return r == save ? DialogResult.Yes : r == dont ? DialogResult.No : DialogResult.Cancel;
    }

    public static string Text(IWin32Window owner, string message, string def, bool secret)
    {
        var (h, rest) = Split(message);
        using var f = new Form
        {
            Text = "PlanMark", FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
            ShowInTaskbar = false, StartPosition = FormStartPosition.CenterParent, AutoScaleMode = AutoScaleMode.Dpi,
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(14),
        };
        var layout = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, WrapContents = false, Dock = DockStyle.Fill };
        layout.Controls.Add(new Label { Text = h ?? message, UseMnemonic = false, AutoSize = true, MaximumSize = new Size(420, 0), Font = new Font(SystemFonts.MessageBoxFont, FontStyle.Bold), Margin = new Padding(0, 0, 0, 6) });
        if (h != null && !string.IsNullOrEmpty(rest)) layout.Controls.Add(new Label { Text = rest, UseMnemonic = false, AutoSize = true, MaximumSize = new Size(420, 0), Margin = new Padding(0, 0, 0, 6) });
        var box = new TextBox { Text = def ?? "", Width = 400, UseSystemPasswordChar = secret };
        layout.Controls.Add(box);
        var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Width = 400, Margin = new Padding(0, 10, 0, 0) };
        var cancel = new Button { Text = "Cancel", DialogResult = DialogResult.Cancel, AutoSize = true };
        var ok = new Button { Text = "OK", DialogResult = DialogResult.OK, AutoSize = true };
        buttons.Controls.Add(cancel);
        buttons.Controls.Add(ok);
        layout.Controls.Add(buttons);
        f.Controls.Add(layout);
        f.AcceptButton = ok;
        f.CancelButton = cancel;
        f.Shown += (_, _) => { box.Focus(); box.SelectAll(); };
        return f.ShowDialog(owner) == DialogResult.OK ? box.Text : null;
    }
}

static class Shell
{
    // Returns whether it was handed on (to the browser or mail app).
    public static bool OpenUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || !(u.Scheme is "http" or "https" or "mailto")) return false;
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true }); return true; } catch (Exception e) { Log.Write("Open URL: " + e.Message); return false; }
    }

    // A file, selected in a File Explorer window of its folder. (A path can't hold a quote mark.)
    public static bool Reveal(string path)
    {
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", $"/select,\"{path}\"") { UseShellExecute = false }); return true; }
        catch (Exception e) { Log.Write("Show in File Explorer: " + e.Message); return false; }
    }
}
