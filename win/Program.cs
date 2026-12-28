// PlanMark for Windows: a window hosting the PlanMark web app (WebView2, the Edge engine), with real
// file dialogs, save-in-place, a menu bar, Explorer "Open with", and unsaved-change prompts.
// It does for Windows what mac/main.swift does for the Mac: the web app is the same code.
//
// Build with win/build.sh (on a Mac with the .NET SDK) or `dotnet publish` on Windows.

using System.IO.Pipes;
using System.Text;
using System.Text.Json;

namespace PlanMark;

static class Program
{
    public static string PipeName => "PlanMark-" + Environment.UserName;

    [STAThread]
    static void Main(string[] args)
    {
        // A page-drawing helper started by Renderer (see RenderPool.cs): no window, talks over its stdin/stdout.
        if (args.Length > 0 && args[0] == "--render-worker") { RenderWorker.Run(); return; }
        // Started by an AI app (Claude) to reach PlanMark: no window. See Mcp.cs.
        if (args.Length > 0 && args[0] == "--mcp") { McpRelay.Run(); return; }
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length >= 3 && args[0] == "--apply-update") { Install.ApplyUpdate(args[1], int.TryParse(args[2], out var pid) ? pid : 0); return; }
        if (args.Length >= 2 && args[0] == "--setup") { Install.Setup(args[1]); return; }
        if (args.Length > 0 && args[0] == "--uninstall")
        {
            using var m = new Mutex(false, "Local\\PlanMark-" + Environment.UserName, out _);
            if (!m.WaitOne(0)) { MessageBox.Show("Close PlanMark first, then uninstall it.", "PlanMark"); return; }
            Install.Uninstall();
            return;
        }
        // Run straight out of the zip, Windows unpacks PlanMark.exe alone, without its web folder.
        if (!File.Exists(Path.Combine(Paths.Web, "index.html")))
        {
            if (Install.FromZip()) return; // it found its zip, unzipped it and is installing from there
            MessageBox.Show("PlanMark needs the rest of its folder.\n\nRight-click the zip file and choose Extract All, then open PlanMark.exe in the folder that makes.", "PlanMark", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        var files = args.Where(a => !a.StartsWith("--")).Select(a => { try { return Path.GetFullPath(a); } catch { return null; } })
                        .Where(p => p != null && File.Exists(p)).ToArray();
        // Run from an unzipped folder: offer to install (or hand over to the installed copy).
        if (Install.OfferAtStartup(files)) return;
        using var mutex = new Mutex(true, "Local\\PlanMark-" + Environment.UserName, out bool first);
        // PlanMark is already running: hand it the files (or just bring it to the front) and leave.
        if (!first && SendToRunning(files)) return;
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (_, e) => Log.Write("UI error: " + e.Exception);
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Write("Fatal: " + e.ExceptionObject);

        try { Registration.Register(); } catch (Exception e) { Log.Write("Registering file types failed: " + e.Message); }
        var app = new AppHost(files);
        ListenForOthers(app);
        Application.Run(app);
    }

    static bool SendToRunning(string[] files)
    {
        try
        {
            using var pipe = new NamedPipeClientStream(".", PipeName, PipeDirection.Out);
            pipe.Connect(3000);
            var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(files) + "\n");
            pipe.Write(bytes, 0, bytes.Length);
            pipe.Flush();
            return true;
        }
        catch { return false; } // the other copy is quitting or stuck: start normally
    }

    // Files double-clicked in Explorer while PlanMark is open arrive here from the new copy.
    static void ListenForOthers(AppHost app)
    {
        var t = new Thread(() =>
        {
            while (true)
            {
                try
                {
                    using var pipe = new NamedPipeServerStream(PipeName, PipeDirection.In, 1, PipeTransmissionMode.Byte);
                    pipe.WaitForConnection();
                    using var reader = new StreamReader(pipe, Encoding.UTF8);
                    var line = reader.ReadLine();
                    var files = string.IsNullOrEmpty(line) ? Array.Empty<string>() : JsonSerializer.Deserialize<string[]>(line) ?? Array.Empty<string>();
                    app.Post(() => app.OpenFromOutside(files));
                }
                catch (Exception e) { Log.Write("Pipe: " + e.Message); Thread.Sleep(500); }
            }
        }) { IsBackground = true, Name = "PlanMark pipe" };
        t.Start();
    }
}

static class Log
{
    public static void Write(string line)
    {
        try
        {
            Directory.CreateDirectory(Paths.Local);
            File.AppendAllText(Path.Combine(Paths.Local, "planmark.log"), $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {line}\r\n");
        }
        catch { }
    }
}

static class Paths
{
    // Settings, recent files, digital ID list (small; roams with the Windows profile).
    public static string Roaming => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "PlanMark");
    // Recovery copies, backups, the web engine's data (can be large; stays on this PC).
    public static string Local => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PlanMark");
    public static string Web => Path.Combine(AppContext.BaseDirectory, "web");
}
