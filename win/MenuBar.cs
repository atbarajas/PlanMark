using System.Text.Json.Nodes;

namespace PlanMark;

// The window's menu bar: the same menus as the Mac app. The shortcuts shown are handled in the page
// (shim.js), so typing in a box keeps its own Ctrl+C, Ctrl+V and so on.
sealed class MenuBar
{
    public readonly MenuStrip Strip = new() { Dock = DockStyle.Top, GripStyle = ToolStripGripStyle.Hidden, Padding = new Padding(4, 2, 0, 2) };
    readonly DocForm doc;
    readonly ToolStripMenuItem tools = new("T&ools");
    readonly ToolStripMenuItem recent = new("Open &Recent");

    public MenuBar(DocForm doc)
    {
        this.doc = doc;
        Build();
    }

    readonly Dictionary<string, List<ToolStripMenuItem>> byName = new();

    ToolStripMenuItem Cmd(string title, string name, string keys = null)
    {
        var item = new ToolStripMenuItem(title) { ShortcutKeyDisplayString = keys };
        item.Click += (_, _) => Run(name);
        if (!byName.TryGetValue(name, out var list)) byName[name] = list = new();
        list.Add(item);
        return item;
    }

    // Check marks beside on/off commands (Sync Split View, Rulers, …), as the page reports them.
    public void SetChecks(JsonObject checks)
    {
        foreach (var (name, v) in checks)
            if (byName.TryGetValue(name, out var items))
                foreach (var it in items) it.Checked = v is JsonValue jv && jv.TryGetValue<bool>(out var on) && on;
    }

    ToolStripMenuItem Act(string title, Action a, string keys = null)
    {
        var item = new ToolStripMenuItem(title) { ShortcutKeyDisplayString = keys };
        item.Click += (_, _) => a();
        return item;
    }

    static ToolStripMenuItem Group(string title, params ToolStripItem[] items)
    {
        var g = new ToolStripMenuItem(title);
        g.DropDownItems.AddRange(items);
        return g;
    }

    static ToolStripSeparator Sep() => new();

    void Run(string name)
    {
        doc.Web.Focus();
        if (name is "cut" or "copy" or "paste")
            doc.Call($"window.planmarkWinHost.edit('{name}')");
        else
            doc.Call($"planmarkHost.command('{name}')");
    }

    readonly ToolStripMenuItem frameItem = new("Use the &Windows Title Bar");

    // A menu of the bar opened from PlanMark's own title bar (the bar itself is hidden then), below
    // the button at (x, y) in page pixels.
    public void FrameChecked(bool standard) => frameItem.Checked = standard;

    public void ShowAt(string name, double x, double y)
    {
        var item = Strip.Items.OfType<ToolStripMenuItem>().FirstOrDefault(i => i.Text.Replace("&", "") == name);
        if (item == null) return;
        CloseMenus();
        var s = doc.DeviceDpi / 96.0;
        var dd = item.DropDown;
        if (!hooked.Contains(dd))
        {
            hooked.Add(dd);
            dd.Closed += (_, _) => doc.Call("window.planmarkMenuClosed && window.planmarkMenuClosed()");
        }
        dd.Show(doc.Web, new Point((int)Math.Round(x * s), (int)Math.Round(y * s)));
    }
    readonly HashSet<ToolStripDropDown> hooked = new();

    // A click on the page (another process's window) doesn't close the menu by itself: the page asks.
    public void CloseMenus()
    {
        foreach (var it in Strip.Items.OfType<ToolStripMenuItem>())
            if (it.DropDown.Visible) it.DropDown.Close(ToolStripDropDownCloseReason.CloseCalled);
    }

    void Build()
    {
        frameItem.Click += (_, _) => DocForm.SetCustomFrame(doc.App, !DocForm.CustomFrame);
        frameItem.Checked = !DocForm.CustomFrame;
        recent.DropDownOpening += (_, _) => FillRecent();
        recent.DropDownItems.Add(new ToolStripMenuItem("No Recent Files") { Enabled = false });
        Strip.Items.Add(Group("&File",
            Cmd("&New Blank PDF…", "newPdf", "Ctrl+N"),
            Cmd("&Open…", "open", "Ctrl+O"),
            recent,
            Cmd("Show in File E&xplorer", "reveal"),
            Sep(),
            Cmd("&Save", "save", "Ctrl+S"),
            Cmd("Save &As…", "saveAs", "Ctrl+Shift+S"),
            Cmd("Previous &Versions…", "versions"),
            Cmd("&Reduce File Size…", "reduceSize"),
            Cmd("Securit&y…", "security"),
            Sep(),
            Group("&Drawing Sets",
                Cmd("&New Drawing Set…", "newSet"),
                Cmd("&Open Drawing Set…", "openSet"),
                Cmd("&Add Drawings to Set…", "addDrawings")),
            Group("&Export",
                Cmd("Markups to &CSV…", "exportCsv"),
                Cmd("E&xcel Link (Takeoff)…", "excelLink"),
                Cmd("&Summary Report…", "summary"),
                Cmd("P&oints for Survey or CAD…", "tool:act:review:points"),
                Cmd("&Issues…", "issues"),
                Cmd("Export Set as One &PDF…", "exportSet"),
                Cmd("Markups &File (.bax)…", "exportBax"),
                Cmd("Markups as F&DF (.fdf)…", "exportFdf")),
            Cmd("&Import Markups (.bax, .fdf)…", "importBax"),
            Sep(),
            Group("&Live Session",
                Cmd("&Start or Join…", "liveSession"),
                Cmd("&Join a Session…", "liveJoinLink"),
                Cmd("Session &Records…", "sessionRecords")),
            Sep(),
            Cmd("&Print…", "print", "Ctrl+P"),
            Sep(),
            Group("Se&ttings",
                Cmd("&Settings…", "settings", "Ctrl+,"),
                Cmd("S&nap Settings…", "snapSettings"),
                Sep(),
                Group("Side B&ars",
                    Cmd("Icons and Names", "rails:names"),
                    Cmd("Icons Only", "rails:icons"),
                    Cmd("Hidden", "rails:hidden")),
                Group("Ri&bbon Buttons",
                    Cmd("Icons and Names", "ribbon:names"),
                    Cmd("Icons Only", "ribbon:icons")),
                Group("Side Bar &Buttons",
                    Cmd("Pages", "railBtn:pages"),
                    Cmd("Library", "railBtn:tools"),
                    Cmd("Bookmarks", "railBtn:bookmarks"),
                    Cmd("Symbols", "railBtn:symbols"),
                    Cmd("Layers", "railBtn:layers"),
                    Cmd("Drawing Sets", "railBtn:sets"),
                    Sep(),
                    Cmd("Details", "railBtn:props"),
                    Cmd("Markups", "railBtn:markups"),
                    Cmd("Scales", "railBtn:scales"),
                    Cmd("Compare", "railBtn:compare"),
                    Cmd("Form Fields", "railBtn:fields"),
                    Cmd("Links", "railBtn:links"),
                    Cmd("Signatures", "railBtn:sigs"),
                    Cmd("Search", "railBtn:search")),
                Sep(),
                frameItem),
            Sep(),
            Cmd("&Close Tab", "closeTab", "Ctrl+W"),
            Cmd("Reopen Closed &Tab", "reopenTab", "Ctrl+Shift+T"),
            Act("Close &Window", () => doc.Close(), "Ctrl+Shift+W"),
            Act("E&xit", () => doc.App.QuitAll(), "Alt+F4")));
        Strip.Items.Add(Group("&Edit",
            Cmd("&Undo", "undo", "Ctrl+Z"),
            Cmd("&Redo", "redo", "Ctrl+Y"),
            Sep(),
            Cmd("Cu&t", "cut", "Ctrl+X"),
            Cmd("&Copy", "copy", "Ctrl+C"),
            Cmd("Copy with &Base Point", "copyBase", "Ctrl+Alt+C"),
            Cmd("&Paste", "paste", "Ctrl+V"),
            Cmd("Paste in Pla&ce", "pasteInPlace", "Ctrl+Shift+V"),
            Cmd("&Duplicate", "duplicate", "Ctrl+D"),
            Cmd("&Multiply…", "multiply"),
            Cmd("Select &All", "selectAll", "Ctrl+A"),
            Cmd("D&elete", "deleteSel", "Del"),
            Sep(),
            Cmd("&Group", "group", "Ctrl+G"),
            Cmd("U&ngroup", "ungroup", "Ctrl+Shift+G"),
            Cmd("&Lock or Unlock", "lockSel", "Ctrl+Shift+L"),
            Cmd("&Hide", "hideSel"),
            Cmd("Format &Painter", "formatPainter", "Ctrl+Shift+C"),
            Group("Mar&kup",
                Cmd("Add to &Library", "addToLibrary"),
                Cmd("Set as &Default Style", "setDefaultStyle"),
                Cmd("&Flatten Selected", "flattenSel"),
                Cmd("&Properties", "panel:props")),
            Sep(),
            Group("A&rrange",
                Cmd("Bring to &Front", "bringFront", "Ctrl+Shift+J"),
                Cmd("Bring &Forward", "bringForward", "Ctrl+J"),
                Cmd("Send &Backward", "sendBackward", "Ctrl+["),
                Cmd("Send to Bac&k", "sendBack", "Ctrl+Shift+[")),
            Group("Ali&gn",
                Cmd("Align &Left", "alignLeft", "Ctrl+Alt+L"),
                Cmd("Align &Center", "alignCenter", "Ctrl+Alt+E"),
                Cmd("Align &Right", "alignRight", "Ctrl+Alt+R"),
                Sep(),
                Cmd("Align &Top", "alignTop", "Ctrl+Alt+T"),
                Cmd("Align &Middle", "alignMiddle", "Ctrl+Alt+M"),
                Cmd("Align &Bottom", "alignBottom", "Ctrl+Alt+B"),
                Sep(),
                Cmd("Space &Across", "distH"),
                Cmd("Space &Down", "distV")),
            Sep(),
            Cmd("&Find…", "find", "Ctrl+F"),
            Cmd("Find &Next", "findNext", "F3"),
            Cmd("Find Pre&vious", "findPrev", "Shift+F3"),
            Cmd("Check &Spelling…", "checkSpelling", "F7"),
            Sep(),
            Cmd("Command &Search…", "palette", "Ctrl+K")));
        Strip.Items.Add(Group("&View",
            Cmd("Zoom &In", "zoomIn", "Ctrl+="),
            Cmd("Zoom &Out", "zoomOut", "Ctrl+-"),
            Cmd("Fit &Page", "fitPage", "Ctrl+9"),
            Cmd("Fit &Width", "fit", "Ctrl+0"),
            Cmd("&Actual Size", "actualSize", "Ctrl+8"),
            Cmd("&Zoom Box", "tool:zoombox"),
            Sep(),
            Cmd("&Single Page", "singlePage", "Ctrl+4"),
            Cmd("&Continuous", "continuous", "Ctrl+5"),
            Cmd("Sp&lit View", "split", "Ctrl+2"),
            Cmd("S&ync Split View", "toggleSync"),
            Cmd("P&resent", "present", "Ctrl+Enter"),
            Cmd("Present from &First Page", "presentStart", "Ctrl+Shift+Enter"),
            Sep(),
            Cmd("F&ade Drawing", "fadeDrawing"),
            Cmd("&Markups Only", "hideDrawing"),
            Cmd("&Thin Lines", "thinLines"),
            Cmd("&Count Labels", "countLabels"),
            Cmd("Fast Page &Drawing (PDFium)", "nativeDraw"),
            Sep(),
            Cmd("R&ulers", "rulers", "Ctrl+R"),
            Cmd("&Viewport Outlines", "showViewports"),
            Group("Tool&bar",
                Cmd("&Ribbon", "layout:ribbon"),
                Cmd("&Mac Toolbar", "layout:mac"),
                Cmd("&Toolbars", "layout:bars"),
                Sep(),
                Cmd("&Customize Toolbars…", "customizeBars"),
                Cmd("&Export Toolbars…", "exportBars"),
                Cmd("&Import Toolbars…", "importBars")),
            Cmd("&Markups Table", "markupsTable", "Alt+L"),
            Group("Pa&nels",
                Cmd("Pages", "panel:pages", "Alt+T"),
                Cmd("Library", "panel:tools", "Alt+X"),
                Cmd("Symbols", "panel:symbols"),
                Cmd("Bookmarks", "bookmarks", "Alt+B"),
                Cmd("Layers", "panel:layers", "Alt+Y"),
                Cmd("Drawing Sets", "panel:sets", "Alt+2"),
                Sep(),
                Cmd("Details", "panel:props", "Alt+P"),
                Cmd("Markups", "panel:markups"),
                Cmd("Scales", "panel:scales", "Alt+U"),
                Cmd("Compare", "panel:compare"),
                Cmd("Form Fields", "panel:fields", "Alt+Q"),
                Cmd("Links", "panel:links", "Alt+N"),
                Cmd("Signatures", "panel:sigs", "Alt+4"),
                Cmd("Search", "panel:search", "Alt+1"),
                Cmd("Flags", "panel:flags"),
                Cmd("Stitch", "panel:stitch"),
                Sep(),
                Cmd("Recent Files", "panel:recent", "Alt+A"),
                Cmd("Sessions and Projects", "panel:projects")),
            Sep(),
            Act("&Full Screen", () => doc.ToggleFullScreen(), "F11")));
        // Everything about pages in one place (PlanDiFy's Page menu): moving between them, then adding,
        // taking out, turning, sizing, labeling and linking them.
        Strip.Items.Add(Group("&Page",
            Cmd("&Previous Page", "prevPage", "Ctrl+Left"),
            Cmd("&Next Page", "nextPage", "Ctrl+Right"),
            Cmd("&Go to Page…", "goToPage", "Ctrl+L"),
            Cmd("&Back", "goBack", "Alt+Left"),
            Cmd("Previous &Sheet in Set", "prevSheet", "Ctrl+Alt+["),
            Cmd("Next S&heet in Set", "nextSheet", "Ctrl+Alt+]"),
            Sep(),
            Cmd("&Add Pages…", "insertPage", "Ctrl+Shift+N"),
            Cmd("&Insert Pages from PDF…", "insertPdf", "Ctrl+Shift+I"),
            Cmd("Slip Sh&eet…", "slipSheet"),
            Cmd("E&xtract Pages…", "extractPages", "Ctrl+Shift+X"),
            Cmd("&Delete Pages…", "deletePages", "Ctrl+Shift+D"),
            Cmd("&Rotate Pages", "rotatePages", "Ctrl+Shift+R"),
            Cmd("S&titch Sheets…", "tool:act:insert:stitch"),
            Sep(),
            Cmd("Page Si&ze…", "pageSize"),
            Cmd("&Crop with a Preset…", "cropPreset"),
            Cmd("&Uncrop Pages", "uncrop"),
            Sep(),
            Cmd("Page &Labels…", "pageLabels"),
            Cmd("Headers && &Footers…", "headerFooter"),
            Cmd("Bates Nu&mbering…", "batesNumbers"),
            Cmd("Add Boo&kmark…", "addBookmark", "Ctrl+B"),
            Cmd("Aut&o-link Sheet References…", "autoLink"),
            Sep(),
            Cmd("Compare with Previous Re&vision…", "compare", "Ctrl+Shift+K")));
        Strip.Items.Add(tools);
        Strip.Items.Add(Group("&Window",
            Cmd("&Next Document Tab", "nextTab", "Ctrl+Tab"),
            Cmd("&Previous Document Tab", "prevTab", "Ctrl+Shift+Tab"),
            Act("&Merge All Windows", () => doc.App.MergeWindows())));
        Strip.Items.Add(Group("&Help",
            Cmd("&Keyboard Shortcuts", "shortcuts", "F1"),
            Cmd("&Command Search…", "palette"),
            Cmd("&What's New in PlanMark", "whatsNew"),
            Sep(),
            Cmd("&Report a Bug…", "reportBug"),
            Cmd("&Suggest a Feature…", "suggestFeature"),
            Sep(),
            Act("Check for &Updates…", () => Install.CheckForUpdate(doc.App, false)),
            Act("&About PlanMark", About)));
    }

    void About()
    {
        var page = new TaskDialogPage
        {
            Caption = "About PlanMark", Heading = $"PlanMark {Install.CurrentText}",
            Text = "PDF markup and takeoff for drawings.\n\n" +
                   $"Windows {(System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture == System.Runtime.InteropServices.Architecture.Arm64 ? "ARM" : "x64")} version" +
                   (Install.IsInstalled ? $", installed in {Install.Dir}" : $", running from {AppContext.BaseDirectory.TrimEnd('\\')}") +
                   $".\nSettings, recovery copies and backups: {Paths.Local}\n\nPage drawing: PDFium. Open-source parts: PDF.js, pdf-lib, fontkit, polygon-clipping, Tabler icons (licenses in the web\\vendor folder).",
            Buttons = { TaskDialogButton.OK },
        };
        // The app icon in the accent color, drawn for this dialog alone (its own icon, freed with it: the
        // shared ones can be destroyed while it's open, by an accent change in another window), else PlanMark.exe's own.
        Bitmap bmp = null;
        TaskDialogIcon ti = null;
        try
        {
            if (AppIcon.Parse(doc.App.IconColor) is Color c) bmp = AppIcon.Render(c, AppIcon.SizesFor(doc.Handle).big);
            ti = bmp != null ? new TaskDialogIcon(bmp) : new TaskDialogIcon(doc.Icon);
            page.Icon = ti;
        }
        catch { }
        try { TaskDialog.ShowDialog(doc, page); }
        finally { ti?.Dispose(); bmp?.Dispose(); }
    }

    void FillRecent()
    {
        recent.DropDownItems.Clear();
        var list = doc.App.Recents.List();
        var names = list.Select(Path.GetFileName).ToList();
        foreach (var p in list)
        {
            var n = Path.GetFileName(p);
            var title = names.Count(x => string.Equals(x, n, StringComparison.OrdinalIgnoreCase)) > 1
                ? $"{n} — {Path.GetFileName(Path.GetDirectoryName(p))}" : n;
            var item = new ToolStripMenuItem(title.Replace("&", "&&")) { ToolTipText = p };
            item.Click += (_, _) => doc.App.OpenRecent(p, doc);
            recent.DropDownItems.Add(item);
        }
        if (list.Count == 0) recent.DropDownItems.Add(new ToolStripMenuItem("No Recent Files") { Enabled = false });
        recent.DropDownItems.Add(Sep());
        var clear = new ToolStripMenuItem("Clear Menu") { Enabled = list.Count > 0 };
        clear.Click += (_, _) => doc.App.Recents.Clear();
        recent.DropDownItems.Add(clear);
    }

    // Every tool by category (sent by the page, so it matches the toolbar), then the rest.
    public void FillTools(JsonArray cats)
    {
        tools.DropDownItems.Clear();
        ToolStripMenuItem Tool(JsonNode t)
        {
            var id = t?["id"]?.GetValue<string>();
            var name = t?["name"]?.GetValue<string>();
            if (id == null || name == null) return null;
            var key = t["key"]?.GetValue<string>();
            return Cmd(name.Replace("&", "&&"), "tool:" + id, string.IsNullOrEmpty(key) ? null : key);
        }
        foreach (var cat in cats ?? new JsonArray())
        {
            var list = (cat?["tools"] as JsonArray ?? new JsonArray()).Select(Tool).Where(x => x != null).ToArray();
            var name = cat?["name"]?.GetValue<string>() ?? "";
            if (name == "") { tools.DropDownItems.AddRange(list); tools.DropDownItems.Add(Sep()); continue; }
            tools.DropDownItems.Add(Group(name.Replace("&", "&&"), list));
        }
        if (cats?.Count > 0) tools.DropDownItems.Add(Sep());
        // What was in the Document and Batch menus and isn't a page command (those are in Page).
        tools.DropDownItems.AddRange(new ToolStripItem[] {
            Cmd("Recognize &Text (OCR)…", "ocr", "Ctrl+Shift+O"),
            Cmd("&Flatten Markups…", "flatten", "Ctrl+Shift+M"),
            Cmd("Flatten &Layers…", "flattenLayers"),
            Cmd("U&nflatten Markups…", "unflatten", "Ctrl+Shift+U"),
            Group("B&atch",
                Cmd("Batch &Link…", "batchLink"),
                Cmd("Batch &Stamp…", "batchStamp"),
                Cmd("Batch &Folder…", "tool:act:insert:batch"),
                Sep(),
                Cmd("&Merge Markups from Copies…", "mergeMarkups")),
            Sep() });
        foreach (var (title, name, keys) in new[] { ("Snap to PDF", "snapPdf", "Ctrl+Shift+F8"), ("Snap to Markups", "snapMarkups", "Ctrl+Shift+F7"), ("Snap Settings…", "snapSettings", null) })
            tools.DropDownItems.Add(Cmd(title, name, keys));
        if (themed) SetDark(dark_);
    }

    // ---------- light / dark ----------

    public void SetDark(bool dark)
    {
        Strip.Renderer = new ToolStripProfessionalRenderer(new Colors(dark)) { RoundedEdges = false };
        Strip.BackColor = dark ? Color.FromArgb(32, 32, 32) : Color.FromArgb(249, 249, 249);
        void Paint(ToolStripItemCollection items)
        {
            foreach (ToolStripItem i in items)
            {
                i.ForeColor = dark ? Color.FromArgb(230, 230, 230) : Color.FromArgb(25, 25, 25);
                if (i is ToolStripMenuItem m) { m.DropDown.BackColor = dark ? Color.FromArgb(43, 43, 43) : Color.White; Paint(m.DropDownItems); }
            }
        }
        Paint(Strip.Items);
        dark_ = dark;
        themed = true;
    }
    bool dark_, themed;

    sealed class Colors : ProfessionalColorTable
    {
        readonly bool d;
        public Colors(bool dark) { d = dark; UseSystemColors = false; }
        Color Bar => d ? Color.FromArgb(32, 32, 32) : Color.FromArgb(249, 249, 249);
        Color Drop => d ? Color.FromArgb(43, 43, 43) : Color.White;
        Color Hi => d ? Color.FromArgb(61, 61, 61) : Color.FromArgb(229, 239, 251);
        Color Edge => d ? Color.FromArgb(70, 70, 70) : Color.FromArgb(210, 210, 210);
        public override Color MenuStripGradientBegin => Bar;
        public override Color MenuStripGradientEnd => Bar;
        public override Color ToolStripDropDownBackground => Drop;
        public override Color ImageMarginGradientBegin => Drop;
        public override Color ImageMarginGradientMiddle => Drop;
        public override Color ImageMarginGradientEnd => Drop;
        public override Color MenuItemSelected => Hi;
        public override Color MenuItemSelectedGradientBegin => Hi;
        public override Color MenuItemSelectedGradientEnd => Hi;
        public override Color MenuItemPressedGradientBegin => Drop;
        public override Color MenuItemPressedGradientEnd => Drop;
        public override Color MenuItemBorder => Hi;
        public override Color MenuBorder => Edge;
        public override Color SeparatorDark => Edge;
        public override Color SeparatorLight => Drop;
    }
}
