using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PlanMark;

// One PlanMark window: its own web page with its own document tabs.
sealed class DocForm : Form
{
    public const string Host = "planmark.example";
    public static string Origin => $"https://{Host}/";
    static int count;
    static string shim;

    public readonly int Id;
    public readonly AppHost App;
    public readonly WebView2 Web;
    public readonly MenuBar Menus;
    public bool Ready, Dirty;
    public readonly List<(JsonObject f, TaskCompletionSource<bool> opened)> Opens = new(); // documents to open once the page is ready (a moved tab), and who hears whether they did
    readonly bool first;
    readonly Dictionary<int, TaskCompletionSource<JsonNode>> calls = new();
    int callSeq;
    bool closeOk, asking;
    FormWindowState beforeFull;
    bool full;

    public DocForm(AppHost app, bool first)
    {
        Id = ++count;
        App = app;
        this.first = first;
        Text = "PlanMark";
        try { Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath); } catch { }
        AutoScaleMode = AutoScaleMode.Dpi;
        Size = new Size(1440, 900);
        MinimumSize = new Size(900, 560);
        StartPosition = FormStartPosition.CenterScreen;
        KeyPreview = false;
        // While the page loads, the window shows the theme's background (kept from last time), not white.
        var back = app.WindowBack ?? Color.White;
        BackColor = back;
        Web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = back };
        Menus = new MenuBar(this);
        Controls.Add(Web);
        Controls.Add(Menus.Strip);
        MainMenuStrip = Menus.Strip;
        Menus.FillTools(app.ToolCats);
        Load += async (_, _) => await Init();
        HandleCreated += (_, _) => { ApplyTheme(); ApplyFrame(); };
        Resize += (_, _) => FrameToPage();
    }

    // ---------- PlanMark's own title bar ----------
    // As in Office and most Windows programs today, PlanMark's top bar is the title bar: the menus
    // (File, Edit, …), the document tabs, search and the window buttons share one row. File ›
    // Settings › Use the Windows Title Bar goes back to the standard caption and menu bar.
    static string StandardFlag => Path.Combine(Paths.Roaming, "standard-titlebar");
    public static bool CustomFrame = !File.Exists(StandardFlag);
    bool Framed => CustomFrame && !full;
    bool lastMax;

    public static void SetCustomFrame(AppHost app, bool on)
    {
        CustomFrame = on;
        try
        {
            if (on) File.Delete(StandardFlag);
            else { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(StandardFlag, ""); }
        }
        catch { }
        foreach (var d in app.Docs) d.ApplyFrame();
    }

    public void ApplyFrame()
    {
        if (!IsHandleCreated) return;
        Menus.Strip.Visible = !CustomFrame && !full;
        Menus.FrameChecked(!CustomFrame);
        Native.FrameChanged(Handle);
        FrameToPage(true);
    }

    // Tells the page whether its top bar is the title bar, and whether the window is maximized.
    public void FrameToPage(bool always = false)
    {
        var max = WindowState == FormWindowState.Maximized && !full;
        if (!always && max == lastMax) return;
        lastMax = max;
        Call($"window.planmarkWinFrame && window.planmarkWinFrame({(Framed ? "true" : "false")}, {(max ? "true" : "false")})");
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x83 /* WM_NCCALCSIZE */ && m.WParam != IntPtr.Zero && Framed)
        {
            // Keep the standard frame on the sides and bottom (resizing, shadow, snapping) but give
            // the caption's room to the page.
            var top = Marshal.PtrToStructure<Native.NCCALCSIZE_PARAMS>(m.LParam).R0.Top;
            base.WndProc(ref m);
            var p = Marshal.PtrToStructure<Native.NCCALCSIZE_PARAMS>(m.LParam);
            p.R0.Top = top + (WindowState == FormWindowState.Maximized ? Native.FrameThickness(Handle) : 0);
            Marshal.StructureToPtr(p, m.LParam, false);
            m.Result = IntPtr.Zero;
            return;
        }
        base.WndProc(ref m);
    }

    async Task Init()
    {
        try { await Web.EnsureCoreWebView2Async(App.Env); }
        catch (Exception e) { Log.Write("WebView2: " + e); MessageBox.Show(this, "PlanMark couldn't start its page: " + e.Message, "PlanMark"); return; }
        var cw = Web.CoreWebView2;
        var s = cw.Settings;
        s.AreBrowserAcceleratorKeysEnabled = false; // Ctrl+P, Ctrl+F, F5… are PlanMark's, not the browser's
        s.IsZoomControlEnabled = false;             // Ctrl + wheel zooms the drawing, not the page
        s.IsPinchZoomEnabled = false;
        s.IsStatusBarEnabled = false;
        s.IsGeneralAutofillEnabled = false;
        s.IsPasswordAutosaveEnabled = false;
        s.AreDefaultScriptDialogsEnabled = false;   // the page's messages are PlanMark's own windows (OnScriptDialog, only asked when this is off), not headed with the page's made-up address
        s.AreDevToolsEnabled = Environment.GetEnvironmentVariable("PLANMARK_DEVTOOLS") == "1";
        s.AreDefaultContextMenusEnabled = true;     // the page shows its own menus where it has them
        // PlanMark answers every request to its address itself (page files from the web folder, plus
        // the special /__ addresses). WebView2's folder mapping isn't used: it would also claim the
        // /__ addresses and fail them before PlanMark could answer.
        cw.AddWebResourceRequestedFilter($"https://{Host}/*", CoreWebView2WebResourceContext.All);
        cw.WebResourceRequested += (_, e) => Resources.Handle(this, e);
        shim ??= ReadShim();
        await cw.AddScriptToExecuteOnDocumentCreatedAsync(shim);
        cw.WebMessageReceived += OnMessage;
        cw.ScriptDialogOpening += OnScriptDialog;
        // Web and mail links (only those: Shell.OpenUrl) go to the browser when the user clicked one, and a
        // site not opened before is asked about first; the page itself can't send anyone anywhere.
        // (the question is asked after WebView2's event has returned: never a dialog inside it)
        cw.NewWindowRequested += (_, e) => { e.Handled = true; var uri = e.Uri; if (e.IsUserInitiated) BeginInvoke(() => { if (PathRules.MayOpen(this, uri)) Shell.OpenUrl(uri); }); };
        // Frames inside the page stay on PlanMark's own address (they'd get the page's helpers otherwise).
        cw.FrameNavigationStarting += (_, e) => { if (!e.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase) && !e.Uri.StartsWith("about:") && !e.Uri.StartsWith("blob:") && !e.Uri.StartsWith("data:")) e.Cancel = true; };
        cw.NavigationStarting += (_, e) =>
        {
            if (e.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase)) return;
            e.Cancel = true; // the page never leaves PlanMark; web links the user clicks go to the browser
            var uri = e.Uri;
            if (e.IsUserInitiated) BeginInvoke(() => { if (PathRules.MayOpen(this, uri)) Shell.OpenUrl(uri); });
        };
        cw.DocumentTitleChanged += (_, _) => { };
        cw.ProcessFailed += (_, e) =>
        {
            Log.Write($"Web process failed: {e.ProcessFailedKind}");
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
            {
                Ready = false; // (until it has loaded again)
                NoAnswers();
                MessageBox.Show(this, "PlanMark's page stopped unexpectedly and will reload.\n\nUnsaved changes can be recovered from the copy PlanMark keeps.", "PlanMark");
                try { Web.Reload(); } catch { }
            }
        };
        cw.Navigate(Origin + "index.html?v=" + Install.CurrentText + (first ? "" : "&win=1"));
    }

    static string ReadShim()
    {
        using var st = Assembly.GetExecutingAssembly().GetManifestResourceStream("PlanMark.shim.js");
        using var r = new StreamReader(st);
        return r.ReadToEnd();
    }

    // ---------- calling the page ----------

    public void Call(string js)
    {
        if (Web.CoreWebView2 == null) return;
        _ = Web.CoreWebView2.ExecuteScriptAsync(js);
    }

    // Runs `js` (an expression, awaited if it's a promise) and returns its result.
    public Task<JsonNode> CallAsync(string js)
    {
        var tcs = new TaskCompletionSource<JsonNode>();
        if (Web.CoreWebView2 == null) { tcs.SetResult(null); return tcs.Task; }
        var id = ++callSeq;
        calls[id] = tcs;
        _ = Web.CoreWebView2.ExecuteScriptAsync(
            $"(async () => {{ let r = null, err = null; try {{ r = await ({js}); }} catch (e) {{ err = String((e && e.message) || e); }} " +
            $"chrome.webview.postMessage({{ __done: {id}, result: r === undefined ? null : r, error: err }}); }})()");
        return tcs.Task;
    }

    // A document handed over from another window (a moved tab). Whether it's open here in the end: the window it
    // came from keeps it until then.
    public Task<bool> Deliver(JsonObject f)
    {
        var opened = new TaskCompletionSource<bool>();
        if (Ready) _ = DeliverTo(f, opened); else Opens.Add((f, opened));
        return opened.Task;
    }

    public async Task DeliverTo(JsonObject f, TaskCompletionSource<bool> opened)
    {
        var ok = false;
        try { ok = await CallAsync($"planmarkHost.open({f.ToJsonString()})") is JsonValue v && v.TryGetValue<bool>(out var b) && b; }
        finally { DropMoved(f); opened.TrySetResult(ok); }
    }

    static void DropMoved(JsonObject f)
    {
        if (f["temp"]?.GetValue<string>() is string temp) try { File.Delete(temp); } catch { }
    }

    // The page is gone, or starts again: what it was asked for gets no answer any more.
    void NoAnswers()
    {
        var open = calls.Values.ToList();
        calls.Clear();
        foreach (var c in open) c.TrySetResult(null);
    }

    // ---------- messages from the page ----------

    async void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        // Only PlanMark's own page talks to the app.
        if (!(e.Source ?? "").StartsWith(Origin, StringComparison.OrdinalIgnoreCase)) return;
        JsonObject body;
        try { body = JsonNode.Parse(e.WebMessageAsJson) as JsonObject; } catch { return; }
        if (body == null) return;
        static int Num(JsonNode n) => n is JsonValue v && v.TryGetValue<int>(out var i) ? i : 0;
        if (body["__done"] is JsonNode done)
        {
            if (calls.Remove(Num(done), out var tcs)) tcs.SetResult(body["result"]);
            return;
        }
        var reqId = Num(body["__id"]);
        JsonNode result = null;
        string error = null;
        try
        {
            if (body["cmd"]?.GetValue<string>() == "dropPaths") result = DropPaths(e);
            else result = await Commands.Run(this, body);
        }
        catch (HostError he) { error = he.Message; }
        catch (Exception ex) { error = ex.Message; Log.Write($"{body["cmd"]}: {ex}"); }
        if (reqId == 0 || IsDisposed || Web.CoreWebView2 == null) return;
        var reply = new JsonObject { ["__reply"] = reqId, ["result"] = result, ["error"] = error };
        try { Web.CoreWebView2.PostWebMessageAsJson(reply.ToJsonString()); } catch { /* window closed meanwhile */ }
    }

    JsonNode DropPaths(CoreWebView2WebMessageReceivedEventArgs e)
    {
        var arr = new JsonArray();
        foreach (var o in e.AdditionalObjects ?? (IReadOnlyList<object>)Array.Empty<object>())
        {
            if (o is CoreWebView2File f) PathRules.Pick(f.Path); // dropped: the user's choice
            arr.Add(o is CoreWebView2File f2 ? f2.Path : null);
        }
        return arr;
    }

    // alert(), confirm(), prompt() from the page, as Windows dialogs.
    void OnScriptDialog(object sender, CoreWebView2ScriptDialogOpeningEventArgs e)
    {
        var def = e.GetDeferral();
        BeginInvoke(() =>
        {
            try
            {
                switch (e.Kind)
                {
                    case CoreWebView2ScriptDialogKind.Alert:
                        Ask.Message(this, e.Message);
                        e.Accept();
                        break;
                    case CoreWebView2ScriptDialogKind.Confirm:
                        if (Ask.Confirm(this, e.Message)) e.Accept();
                        break;
                    case CoreWebView2ScriptDialogKind.Prompt:
                        var secret = e.Message.Contains("password", StringComparison.OrdinalIgnoreCase);
                        var r = Ask.Text(this, e.Message, e.DefaultText, secret);
                        if (r != null) { e.ResultText = r; e.Accept(); }
                        break;
                    default:
                        e.Accept();
                        break;
                }
            }
            finally
            {
                def.Complete();
                if (IsHandleCreated) BeginInvoke(TypeInPage);
            }
        });
    }

    // When a message closes, Windows gives the page the keyboard back while the page still waits for its answer, and its
    // typing boxes then take no typing. So the keyboard is taken and given once more, now that the page goes on: the
    // window hands it to the page (its ActiveControl). Not when another window, or the page's next message, is in front.
    void TypeInPage()
    {
        if (!IsDisposed && ActiveForm == this) Native.SetFocus(Handle);
    }

    // ---------- window ----------

    public void SetDirty(bool dirty, string title, string path)
    {
        Dirty = dirty;
        var t = string.IsNullOrEmpty(title) || title == "PlanMark" ? "PlanMark" : $"{(dirty ? "*" : "")}{title} - PlanMark";
        Text = t;
    }

    public void ToggleFullScreen()
    {
        if (!full)
        {
            beforeFull = WindowState;
            full = true;
            Menus.Strip.Visible = false;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Normal;
            WindowState = FormWindowState.Maximized;
        }
        else
        {
            full = false;
            FormBorderStyle = FormBorderStyle.Sizable;
            WindowState = beforeFull;
        }
        ApplyFrame();
        ApplyAppIcon();
    }

    // The app icon in the accent color (AppHost.SetIconColor), at this window's display scaling. Again
    // when the window moves to a screen with other scaling, and after Windows Forms sets its own icon
    // (a new window handle, or full screen changing the frame).
    public void ApplyAppIcon()
    {
        if (!IsHandleCreated || App.IconColor == null) return;
        var (small, big) = AppIcon.SizesFor(Handle);
        AppIcon.SetWindowIcons(Handle, App.IconAt(small), App.IconAt(big));
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyAppIcon();
    }

    protected override void OnDpiChanged(DpiChangedEventArgs e)
    {
        base.OnDpiChanged(e);
        ApplyAppIcon();
    }

    public void ApplyTheme()
    {
        if (!IsHandleCreated) return;
        var dark = App.Theme == "dark" || (App.Theme != "light" && Native.SystemDark());
        Native.DarkTitleBar(Handle, dark);
        Menus.SetDark(dark);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (closeOk || e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing)
        {
            if (App.Docs.Count == 1 || App.Docs.FirstOrDefault() == this) WindowPlace.Save(this);
            base.OnFormClosing(e);
            return;
        }
        e.Cancel = true;
        if (asking) return;
        asking = true;
        BeginInvoke(async () =>
        {
            try
            {
                if (await App.MayClose(this)) { closeOk = true; Close(); }
            }
            finally { asking = false; }
        });
    }

    // A move to another window: close without asking (the documents went with it).
    public void CloseQuietly() { closeOk = true; Close(); }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        NoAnswers();
        foreach (var (f, opened) in Opens) { DropMoved(f); opened.TrySetResult(false); } // (they stay where they came from)
        Opens.Clear();
        Renderer.Shared.Forget(this);
        base.OnFormClosed(e);
    }
}

sealed class HostError : Exception { public HostError(string m) : base(m) { } }

// The first window keeps its size and place between launches.
static class WindowPlace
{
    static string FilePath => Path.Combine(Paths.Roaming, "window.json");

    public static void Restore(Form f)
    {
        try
        {
            var j = JsonNode.Parse(File.ReadAllText(FilePath));
            var r = new Rectangle(j["x"].GetValue<int>(), j["y"].GetValue<int>(), j["w"].GetValue<int>(), j["h"].GetValue<int>());
            if (!Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(new Rectangle(r.X + 40, r.Y, Math.Max(100, r.Width - 80), 40)))) return;
            f.StartPosition = FormStartPosition.Manual;
            f.Bounds = r;
            if (j["max"]?.GetValue<bool>() == true) f.WindowState = FormWindowState.Maximized;
        }
        catch { /* first run: centered */ }
    }

    public static void Save(Form f)
    {
        try
        {
            var r = f.WindowState == FormWindowState.Normal ? f.Bounds : f.RestoreBounds;
            Directory.CreateDirectory(Paths.Roaming);
            File.WriteAllText(FilePath, JsonSerializer.Serialize(new { x = r.X, y = r.Y, w = r.Width, h = r.Height, max = f.WindowState == FormWindowState.Maximized }));
        }
        catch { }
    }
}
