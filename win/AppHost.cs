using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;

namespace PlanMark;

// The app: its windows, the shared web engine, and what happens when the last window closes.
sealed class AppHost : ApplicationContext
{
    public readonly List<DocForm> Docs = new();
    public DocForm LastActive;
    public CoreWebView2Environment Env;
    public readonly FileTokens Tokens = new();
    public readonly FileSafety Files = new();
    public readonly Recents Recents = new();
    // The theme (Preferences › Colors) and the page's background color, kept for next time so a new
    // window's title bar and background are right before its page has loaded (no white flash).
    public string Theme = ReadLook().theme;
    public Color? WindowBack = ReadLook().bg;
    static string LookFile => Path.Combine(Paths.Roaming, "look.txt");
    // The app icon's accent ("#RRGGBB", Preferences › Colors › Accent color; null: PlanMark.exe's own icon),
    // and its icons by size in pixels, made as windows need them (AppIcon.cs). Kept for next time, so the
    // first window has it before its page loads.
    public string IconColor = ReadIconColor();
    readonly Dictionary<int, IntPtr> icons = new();
    static string IconColorFile => Path.Combine(Paths.Roaming, "appicon.txt");
    public JsonArray ToolCats = new();
    readonly List<string> pendingOpens = new();
    bool ready;      // the first window's page has loaded
    bool quitting;   // the quit prompt was answered: windows close without asking again
    bool keepRecovery; // a window closed with unsaved changes without being asked (shutdown, Task Manager)
    readonly Control marshal = new();
    public McpBridge Mcp; // the link for AI apps (Mcp.cs)

    public AppHost(string[] files)
    {
        marshal.CreateControl(); // lets other threads post work to the UI thread
        pendingOpens.AddRange(files);
        _ = Start();
    }

    async Task Start()
    {
        try
        {
            Directory.CreateDirectory(Paths.Local);
            Env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.Local, "WebView2"));
        }
        catch (WebView2RuntimeNotFoundException)
        {
            MessageBox.Show("PlanMark needs the Microsoft Edge WebView2 Runtime, which comes with Windows 11 and most Windows 10 PCs.\n\n" +
                            "Install it from Microsoft (search for \"WebView2 Runtime\"), then open PlanMark again.", "PlanMark",
                            MessageBoxButtons.OK, MessageBoxIcon.Error);
            ExitThread();
            return;
        }
        Files.PruneAllBackups();
        Ocr.WarmUp();
        Mcp = new McpBridge(this);
        Mcp.Start();
        MakeDoc(null);
        // A newer version in the folder PlanMark was installed from? Only when PlanMark opens: a first
        // look after 6 seconds, and a second look 3 minutes in. The shared folder comes through OneDrive,
        // which needs a little while after the PC starts or wakes to bring down a new release, so the
        // first look can come too soon to see it. (Nothing more while PlanMark stays open; Help › Check
        // for Updates… looks at any time.)
        foreach (var ms in Install.LooksAfterOpening)
        {
            var t = new System.Windows.Forms.Timer { Interval = ms };
            t.Tick += (_, _) => { t.Stop(); t.Dispose(); Install.CheckForUpdate(this, true); };
            t.Start();
        }
    }

    public void Post(Action a) { if (marshal.IsHandleCreated) marshal.BeginInvoke(a); }

    public DocForm Front => LastActive != null && Docs.Contains(LastActive) ? LastActive : Docs.FirstOrDefault();

    public DocForm MakeDoc(Point? at)
    {
        var first = Docs.Count == 0;
        var from = Front;
        var d = new DocForm(this, first);
        Docs.Add(d);
        if (first) WindowPlace.Restore(d);
        else if (from != null)
        {
            d.StartPosition = FormStartPosition.Manual;
            // The other window's normal size (not its maximized one), kept on the screen it opens on.
            var size = from.WindowState == FormWindowState.Normal ? from.Size : from.RestoreBounds.Size;
            var k = from.DeviceDpi / 96.0;
            var loc = at is Point p ? new Point(p.X - (int)(120 * k), p.Y - (int)(12 * k)) : new Point(from.Left + 30, from.Top + 30);
            var wa = Screen.FromPoint(at ?? new Point(from.Left + from.Width / 2, from.Top + from.Height / 2)).WorkingArea;
            size = new Size(Math.Min(size.Width, wa.Width), Math.Min(size.Height, wa.Height));
            loc = new Point(Math.Clamp(loc.X, wa.Left, wa.Right - size.Width), Math.Clamp(loc.Y, wa.Top, wa.Bottom - size.Height));
            d.Size = size;
            d.Location = loc;
        }
        d.FormClosed += (_, _) =>
        {
            Docs.Remove(d);
            if (LastActive == d) LastActive = Docs.FirstOrDefault();
            // Closed by Windows shutting down or Task Manager with unsaved changes: keep the recovery
            // copies, so the work is offered back next time PlanMark opens.
            if (d.Dirty && !quitting) keepRecovery = true;
            if (Docs.Count == 0) { if (!keepRecovery) Files.DiscardRecoveryFromThisRun(); Mcp?.Stop(); FreeIcons(); ExitThread(); }
        };
        d.Activated += (_, _) => LastActive = d;
        d.Show();
        LastActive = d;
        return d;
    }

    // The first window's page is ready: files from Explorer that came in while it loaded open now.
    public void PageReady(DocForm d)
    {
        if (ready || d != Docs.FirstOrDefault()) return;
        ready = true;
        foreach (var p in pendingOpens) SendOpen(p);
        pendingOpens.Clear();
    }

    // Files double-clicked in Explorer (or handed over by a second copy of PlanMark).
    public void OpenFromOutside(string[] paths)
    {
        var f = Front;
        if (f != null)
        {
            if (f.WindowState == FormWindowState.Minimized) f.WindowState = FormWindowState.Normal;
            f.Activate();
            Native.ForceForeground(f.Handle);
        }
        foreach (var p in paths)
        {
            if (!Openable(p)) continue;
            if (ready) SendOpen(p); else pendingOpens.Add(p);
        }
    }

    public static readonly string[] OpenTypes = { "pdf", "png", "jpg", "jpeg", "tif", "tiff", "planmarkset", "bex" };
    static bool Openable(string p) => OpenTypes.Contains(Path.GetExtension(p).TrimStart('.').ToLowerInvariant());

    // into: the window it opens in (the one that asked, for the page's Open Recent and Reopen Closed
    // Tab), else the front one.
    public void SendOpen(string path, DocForm into = null)
    {
        var d = into != null && !into.IsDisposed ? into : Front;
        if (d == null) return;
        Recents.Add(path);
        PathRules.Pick(path); // opened from Explorer, the command line or Open Recent: the user's choice
        var f = new JsonObject { ["token"] = Tokens.Register(path), ["name"] = Path.GetFileName(path), ["path"] = path };
        d.Call($"planmarkHost.open({f.ToJsonString()})");
    }

    // "sent": handed to `into` to open; "missing": not there (said so); "elsewhere": opened another way
    // (the front window, or later once the first window is ready).
    public string OpenRecent(string path, DocForm into = null)
    {
        if (!File.Exists(path))
        {
            MessageBox.Show(into != null && !into.IsDisposed ? into : Front, $"\"{Path.GetFileName(path)}\" can't be found.\n\nIt may have been moved, renamed or deleted.", "PlanMark");
            Recents.Remove(path);
            return "missing";
        }
        // (the window that asked, if it's still there: not whichever is in front by the time this runs)
        if (into != null && !into.IsDisposed && ready && Openable(path)) { SendOpen(path, into); return "sent"; }
        OpenFromOutside(new[] { path });
        return "elsewhere";
    }

    // Closing the last window quits: one question about everything unsaved, then each window saves
    // in turn (a cancelled save stops the quit). Closing one of several asks about that window only.
    public async Task<bool> MayClose(DocForm d)
    {
        if (quitting) return true;
        var others = Docs.Where(x => x != d && !x.IsDisposed).ToList();
        if (others.Count > 0)
        {
            if (!d.Dirty) return true;
            var r = Ask.SaveChanges(d, "Do you want to save the changes you made in this window?");
            if (r == DialogResult.Cancel) return false;
            if (r == DialogResult.No) { await d.CallAsync("planmarkHost.discardAll()"); return true; }
            return (await d.CallAsync("planmarkHost.saveNow()"))?.GetValue<bool>() ?? false;
        }
        return await MayQuit(d);
    }

    public async Task<bool> MayQuit(DocForm asking)
    {
        var unsaved = Docs.Where(x => x.Dirty && !x.IsDisposed).ToList();
        if (unsaved.Count == 0) { Files.DiscardRecoveryFromThisRun(); return true; }
        var r = Ask.SaveChanges(asking, "Do you want to save the changes you made?");
        if (r == DialogResult.Cancel) return false;
        if (r == DialogResult.No) { Files.DiscardRecoveryFromThisRun(); quitting = true; return true; }
        foreach (var d in unsaved)
        {
            d.Activate();
            var ok = (await d.CallAsync("planmarkHost.saveNow()"))?.GetValue<bool>() ?? false;
            if (!ok) return false;
        }
        quitting = true;
        return true;
    }

    // Quit at once (an update: unsaved changes were already asked about).
    public void QuitNow()
    {
        quitting = true;
        foreach (var d in Docs.ToList()) d.Close();
    }

    public async void QuitAll()
    {
        var f = Front;
        if (f == null) { ExitThread(); return; }
        if (!await MayQuit(f)) return;
        quitting = true;
        foreach (var d in Docs.ToList()) d.Close();
    }

    // Window › Merge All Windows: every tab goes to the window in front.
    public void MergeWindows()
    {
        var dest = Front;
        foreach (var d in Docs.Where(x => x != dest).ToList()) d.Call($"planmarkHost.moveAllTo({dest.Id})");
    }

    // The PlanMark window (other than `from`) under a screen point, front to back.
    public DocForm DocAt(Point screen, DocForm from)
    {
        if (from.Bounds.Contains(screen)) return null;
        foreach (var h in Native.WindowsFrontToBack())
        {
            var d = Docs.FirstOrDefault(x => x.IsHandleCreated && x.Handle == h);
            if (d != null && d != from && d.Visible && d.Bounds.Contains(screen)) return d;
        }
        return null;
    }

    public void ApplyTheme(string t, string bg = null)
    {
        Theme = t;
        if (AppIcon.Parse(bg) is Color c) WindowBack = c;
        foreach (var d in Docs) d.ApplyTheme();
        try { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(LookFile, t + "\n" + (bg ?? "")); } catch { }
    }

    static (string theme, Color? bg) ReadLook()
    {
        try
        {
            var lines = File.ReadAllLines(LookFile);
            var t = lines.Length > 0 && lines[0].Trim() != "" ? lines[0].Trim() : "system";
            return (t, lines.Length > 1 ? AppIcon.Parse(lines[1]) : null);
        }
        catch { return ("system", null); }
    }

    // The app icon in a new accent: every window's title bar and taskbar icons change, then the old icons
    // are destroyed (none is left behind: Windows has a limited number of them per program).
    public bool SetIconColor(string hex)
    {
        if (AppIcon.Parse(hex) is not Color) return false;
        hex = hex.Trim().TrimStart('#').ToUpperInvariant();
        hex = "#" + hex;
        if (hex == IconColor && icons.Count > 0) return true;
        var old = icons.Values.ToList();
        icons.Clear();
        IconColor = hex;
        foreach (var d in Docs) d.ApplyAppIcon();
        foreach (var h in old) AppIcon.Destroy(h);
        try { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(IconColorFile, hex); } catch { }
        return true;
    }

    // The icon at a size, in the current accent (IntPtr.Zero: none, or it couldn't be drawn).
    public IntPtr IconAt(int px)
    {
        if (AppIcon.Parse(IconColor) is not Color c) return IntPtr.Zero;
        if (icons.TryGetValue(px, out var h)) return h;
        try { using var b = AppIcon.Render(c, px); h = AppIcon.ToHicon(b); }
        catch (Exception e) { Log.Write("App icon: " + e.Message); h = IntPtr.Zero; }
        if (h != IntPtr.Zero) icons[px] = h;
        return h;
    }

    void FreeIcons()
    {
        foreach (var h in icons.Values) AppIcon.Destroy(h);
        icons.Clear();
    }

    static string ReadIconColor()
    {
        try { var t = File.ReadAllText(IconColorFile).Trim(); return AppIcon.Parse(t) != null ? t : null; } catch { return null; }
    }

    public void ToolsChanged(JsonArray cats)
    {
        ToolCats = cats;
        foreach (var d in Docs) d.Menus.FillTools(cats);
    }
}

// Files the page may read, by token: /__file/<token> serves the bytes.
sealed class FileTokens
{
    readonly Dictionary<string, (string Path, Action<byte[]> Read)> map = new();
    // read: called with the bytes each time the page has read the file (a recovery copy being reopened).
    public string Register(string path, Action<byte[]> read = null)
    {
        lock (map)
        {
            var t = Guid.NewGuid().ToString("N");
            map[t] = (path, read);
            return t;
        }
    }
    public string Lookup(string token, out Action<byte[]> read)
    {
        lock (map)
        {
            var known = map.TryGetValue(token, out var f);
            read = known ? f.Read : null;
            return known ? f.Path : null;
        }
    }
}
