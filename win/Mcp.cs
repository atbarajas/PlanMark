using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PlanMark;

// PlanMark for AI apps (Claude): the Model Context Protocol link, as on the Mac
// (mac/mcp.swift; the protocol and tools are in src/mcp.js).
//  - McpBridge, inside the running app: listens on 127.0.0.1 (a random port, written with a secret
//    token to %LOCALAPPDATA%\PlanMark\mcp.json) and hands each message to the page in front.
//  - McpRelay, "PlanMark.exe --mcp": what the AI app starts. MCP over stdin/stdout, each line passed
//    to the bridge, starting PlanMark first if it isn't running. No window.
static class McpFiles
{
    public static string Info => Path.Combine(Paths.Local, "mcp.json");
    static string Home => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    public static string ClaudeConfig
    {
        get
        {
            // The Microsoft Store copy of Claude keeps its settings inside its package folder.
            try
            {
                var pk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Packages");
                foreach (var d in Directory.Exists(pk) ? Directory.GetDirectories(pk, "Claude_*") : Array.Empty<string>())
                {
                    var dir = Path.Combine(d, "LocalCache", "Roaming", "Claude");
                    if (Directory.Exists(dir)) return Path.Combine(dir, "claude_desktop_config.json");
                }
            }
            catch { }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Claude", "claude_desktop_config.json");
        }
    }
}

sealed class McpBridge
{
    readonly AppHost app;
    readonly string token = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
    TcpListener listener;
    int clients;
    public int Port { get; private set; }

    public McpBridge(AppHost app) { this.app = app; }

    public void Start()
    {
        try
        {
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            Port = ((IPEndPoint)listener.LocalEndpoint).Port;
            Directory.CreateDirectory(Paths.Local);
            // Written whole and then renamed into place, so a relay never reads half of it.
            var tmp = McpFiles.Info + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(new { port = Port, token, pid = Environment.ProcessId, version = Install.CurrentText }));
            File.Move(tmp, McpFiles.Info, true);
            _ = AcceptLoop();
        }
        catch (Exception e) { Log.Write("AI link didn't start: " + e.Message); }
    }

    public void Stop()
    {
        try { listener?.Stop(); } catch { }
        try
        {
            var j = JsonNode.Parse(File.ReadAllText(McpFiles.Info));
            if ((int?)j?["pid"] == Environment.ProcessId) File.Delete(McpFiles.Info);
        }
        catch { }
    }

    async Task AcceptLoop()
    {
        while (true)
        {
            TcpClient c;
            try { c = await listener.AcceptTcpClientAsync(); } catch { return; }
            _ = Serve(c);
        }
    }

    // Lines from a link: each at most `max` bytes (UTF-8), else null (as at the end), so a link that
    // sends a line without end can't use up memory. Each byte is looked through for a line end once,
    // and the buffer is compacted once per read, not once per line.
    sealed class LineReader
    {
        readonly Stream s;
        byte[] buf = new byte[1 << 16];
        int start, end, scanned; // the unread bytes are buf[start..end); buf[start..start+scanned) has no line end
        public LineReader(Stream s) { this.s = s; }
        public async Task<string> ReadLine(int max, CancellationToken ct = default)
        {
            while (true)
            {
                var i = Array.IndexOf(buf, (byte)'\n', start + scanned, end - start - scanned);
                if (i >= 0)
                {
                    if (i - start > max) return null;
                    var line = Encoding.UTF8.GetString(buf, start, i - start).TrimEnd('\r');
                    start = i + 1; scanned = 0;
                    return line;
                }
                scanned = end - start;
                if (scanned > max) return null;
                if (start > 0) { Buffer.BlockCopy(buf, start, buf, 0, end - start); end -= start; start = 0; }
                if (end == buf.Length) Array.Resize(ref buf, (int)Math.Min((long)buf.Length * 2, (long)max + (1 << 16) + 1));
                var n = await s.ReadAsync(buf.AsMemory(end, buf.Length - end), ct);
                if (n <= 0) return null;
                end += n;
            }
        }
    }

    const int MaxClients = 16;
    const int MaxLine = 32 << 20; // a request: big takeoffs can send many points

    async Task Serve(TcpClient c)
    {
        if (Interlocked.Increment(ref clients) > MaxClients) { Interlocked.Decrement(ref clients); c.Dispose(); return; }
        try
        {
            using (c)
            {
                var s = c.GetStream();
                var w = new StreamWriter(s, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
                var r = new LineReader(s);
                // The first line proves the relay read the token file: short, and within a few seconds.
                string first;
                using (var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5)))
                {
                    try { first = await r.ReadLine(4096, cts.Token); } catch { return; }
                }
                string auth = null;
                try { auth = JsonNode.Parse(first ?? "")?["auth"]?.GetValue<string>(); } catch { }
                if (auth == null || !System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(auth), Encoding.UTF8.GetBytes(token))) return;
                string line;
                var firstMessage = true;
                var needsNotify = false; // owed a "tools changed" once PlanMark's page has really answered
                // One request at a time: each is answered before the next is read (a link can't queue thousands).
                while ((line = await r.ReadLine(MaxLine)) != null)
                {
                    if (string.IsNullOrWhiteSpace(line)) continue;
                    // A link that reconnects mid-session (its first message isn't "initialize") is one whose
                    // AI app started with an earlier PlanMark: tell it the tools may have changed.
                    if (firstMessage && !IsInitialize(line)) needsNotify = true;
                    firstMessage = false;
                    string answer; bool ok;
                    try { (answer, ok) = await Answer(line); } catch (Exception e) { answer = Error(line, "PlanMark couldn't answer: " + e.Message); ok = false; }
                    if (!string.IsNullOrEmpty(answer)) await w.WriteLineAsync(answer);
                    if (ok && needsNotify) { needsNotify = false; await w.WriteLineAsync(ToolsChanged); }
                }
            }
        }
        catch { }
        finally { Interlocked.Decrement(ref clients); }
    }

    // The page in front answers (waiting up to half a minute for it while PlanMark starts).
    async Task<(string text, bool ok)> Answer(string line)
    {
        for (var i = 0; i < 150; i++)
        {
            var tcs = new TaskCompletionSource<Task<JsonNode>>();
            app.Post(() =>
            {
                var d = app.LastActive ?? app.Docs.FirstOrDefault();
                tcs.SetResult(d != null && d.Ready ? d.CallAsync($"window.planmarkMCP.handle({JsonSerializer.Serialize(line)}, {JsonSerializer.Serialize(Install.CurrentText)})") : null);
            });
            var call = await tcs.Task;
            if (call != null)
            {
                try { var r = await call; return (r is JsonValue v && v.TryGetValue<string>(out var s) ? s : null, true); }
                catch (Exception e) { return (Error(line, "PlanMark couldn't answer: " + e.Message), false); }
            }
            await Task.Delay(200);
        }
        return (Error(line, "PlanMark's window isn't ready."), false);
    }

    const string ToolsChanged = "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}";
    static bool IsInitialize(string line)
    {
        try { return JsonNode.Parse(line)?["method"]?.GetValue<string>() == "initialize"; } catch { return false; }
    }

    public static string Error(string line, string message)
    {
        try
        {
            var id = JsonNode.Parse(line)?["id"];
            if (id == null) return null;
            return new JsonObject { ["jsonrpc"] = "2.0", ["id"] = id.DeepClone(), ["error"] = new JsonObject { ["code"] = -32000, ["message"] = message } }.ToJsonString();
        }
        catch { return null; }
    }

    // ---- Settings › AI apps ----

    public JsonObject Info()
    {
        string Read(string p) { try { return File.Exists(p) ? File.ReadAllText(p) : null; } catch { return null; } }
        var claude = McpFiles.ClaudeConfig;
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        bool claudeThere = Directory.Exists(Path.GetDirectoryName(claude)) || File.Exists(Path.Combine(local, "AnthropicClaude", "claude.exe"));
        return new JsonObject
        {
            ["command"] = Environment.ProcessPath,
            ["args"] = new JsonArray("--mcp"),
            ["running"] = Port != 0,
            ["clients"] = clients,
            ["claude"] = new JsonObject { ["path"] = claude, ["text"] = Read(claude), ["exists"] = File.Exists(claude), ["installed"] = claudeThere },
        };
    }

    // The page hands over the whole new settings file, but only PlanMark's own entry may differ from
    // what's there now, and it must start this PlanMark with --mcp: nothing else can be put in it.
    static JsonObject CheckClaudeEdit(string oldText, string text)
    {
        JsonObject Parse(string t) { try { return JsonNode.Parse(string.IsNullOrWhiteSpace(t) ? "{}" : t) as JsonObject; } catch { return null; } }
        // Settings already there that aren't valid are never replaced (that would lose the AI app's
        // other settings): the user fixes the file first.
        var before = Parse(oldText) ?? throw new HostError("Claude's settings file couldn't be read as settings, so it wasn't changed. Fix or move it, then try again.");
        var after = Parse(text) ?? throw new HostError("The new settings aren't valid.");
        var other = new HostError("Only PlanMark's own entry can be changed.");
        // Same keys (a key holding null counts), same values.
        bool Same(JsonObject x, JsonObject y, string k) => x.ContainsKey(k) == y.ContainsKey(k) && JsonNode.DeepEquals(x[k], y[k]);
        foreach (var k in before.Select(k => k.Key).Union(after.Select(k => k.Key)))
            if (k != "mcpServers" && !Same(before, after, k)) throw other;
        if (after.ContainsKey("mcpServers") && after["mcpServers"] is not JsonObject) throw new HostError("The new settings aren't valid.");
        var bs = before["mcpServers"] as JsonObject ?? new JsonObject();
        var as_ = after["mcpServers"] as JsonObject ?? new JsonObject();
        foreach (var k in bs.Select(x => x.Key).Union(as_.Select(x => x.Key)))
            if (k != "planmark" && !Same(bs, as_, k)) throw other;
        if (as_.ContainsKey("planmark"))
        {
            static string Str(JsonNode n) => n is JsonValue v && v.TryGetValue<string>(out var t) ? t : null;
            var ok = as_["planmark"] is JsonObject pm && Environment.ProcessPath is string exe && pm.Count <= 2
                && Str(pm["command"]) == exe && pm["args"] is JsonArray a && a.Count == 1 && Str(a[0]) == "--mcp";
            if (!ok) throw new HostError("PlanMark's entry must start this PlanMark.");
        }
        return after;
    }

    public void Write(string which, string text)
    {
        var path = which == "claude" ? McpFiles.ClaudeConfig : throw new HostError("Unknown app");
        // What's written is the settings as checked (written out again), not the text handed over.
        var checkedSettings = CheckClaudeEdit(File.Exists(path) ? File.ReadAllText(path) : null, text);
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        if (File.Exists(path)) File.Copy(path, path + ".planmark-backup", true);
        var tmp = path + ".planmark-saving";
        File.WriteAllText(tmp, checkedSettings.ToJsonString(new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }), new UTF8Encoding(false));
        File.Move(tmp, path, true);
    }

    // Starts "PlanMark.exe --mcp" as the AI apps do and asks it for its tools.
    public async Task<JsonObject> SelfTest()
    {
        try
        {
            var psi = new ProcessStartInfo(Environment.ProcessPath, "--mcp") { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true };
            using var p = Process.Start(psi);
            await p.StandardInput.WriteAsync(
                "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"PlanMark test\",\"version\":\"1\"}}}\n" +
                "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\n");
            await p.StandardInput.FlushAsync();
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            try
            {
                while (true)
                {
                    var line = await p.StandardOutput.ReadLineAsync(cts.Token);
                    if (line == null) break;
                    var j = JsonNode.Parse(line);
                    if ((int?)j?["id"] == 2)
                    {
                        var n = (j["result"]?["tools"] as JsonArray)?.Count ?? 0;
                        return n > 0 ? new JsonObject { ["tools"] = n } : new JsonObject { ["error"] = "it answered without tools" };
                    }
                }
            }
            catch (OperationCanceledException) { return new JsonObject { ["error"] = "no reply within 20 seconds" }; }
            finally { try { p.StandardInput.Close(); if (!p.WaitForExit(2000)) p.Kill(); } catch { } }
            return new JsonObject { ["error"] = "it stopped without answering" };
        }
        catch (Exception e) { return new JsonObject { ["error"] = e.Message }; }
    }
}

// "PlanMark.exe --mcp"
static class McpRelay
{
    static NetworkStream net; // read and changed under `gate`
    static TcpClient client;
    static readonly object gate = new();
    static NetworkStream Net { get { lock (gate) return net; } }
    // The link to PlanMark, replaced (the old one closed) or dropped.
    static void SetLink(TcpClient c, NetworkStream s)
    {
        lock (gate)
        {
            if (client != null && client != c) { try { client.Dispose(); } catch { } }
            client = c; net = s;
        }
    }
    static void Drop(NetworkStream s) { lock (gate) { if (net == s) { try { client?.Dispose(); } catch { } client = null; net = null; } } }

    public static void Run()
    {
        var stdout = Console.OpenStandardOutput();
        var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        if (!Connect(true)) { Console.Error.WriteLine("PlanMark: couldn't start PlanMark or reach it."); Environment.Exit(1); }
        // PlanMark -> the AI app.
        new Thread(() =>
        {
            var buf = new byte[1 << 16];
            while (true)
            {
                var s = Net;
                if (s == null) { Thread.Sleep(100); continue; }
                int n;
                try { n = s.Read(buf, 0, buf.Length); } catch { n = 0; }
                if (n > 0) { lock (gate) { stdout.Write(buf, 0, n); stdout.Flush(); } }
                else { Drop(s); Thread.Sleep(200); }
            }
        }) { IsBackground = true }.Start();
        // The AI app -> PlanMark.
        string line;
        while ((line = stdin.ReadLine()) != null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            var data = Encoding.UTF8.GetBytes(line + "\n");
            if (Send(data) || (Connect(true) && Send(data))) continue;
            var err = McpBridge.Error(line, "PlanMark isn't running and couldn't be started.");
            if (err != null) lock (gate) { var b = Encoding.UTF8.GetBytes(err + "\n"); stdout.Write(b, 0, b.Length); stdout.Flush(); }
        }
        Environment.Exit(0);
    }

    static bool Send(byte[] data)
    {
        var s = Net;
        if (s == null) return false;
        try { s.Write(data, 0, data.Length); s.Flush(); return true; } catch { Drop(s); return false; }
    }

    static bool TryConnect()
    {
        try
        {
            var j = JsonNode.Parse(File.ReadAllText(McpFiles.Info));
            var pid = (int?)j?["pid"] ?? 0;
            try { Process.GetProcessById(pid); } catch { return false; } // left behind by a PlanMark that's gone
            var port = (int?)j?["port"] ?? 0;
            if (port < 1 || port > 65535) return false;
            var c = new TcpClient();
            try
            {
                c.Connect(IPAddress.Loopback, port);
                var s = c.GetStream();
                var auth = Encoding.UTF8.GetBytes(new JsonObject { ["auth"] = (string)j["token"] }.ToJsonString() + "\n");
                s.Write(auth, 0, auth.Length);
                SetLink(c, s);
                return true;
            }
            catch { c.Dispose(); throw; }
        }
        catch { return false; }
    }

    static bool Connect(bool launch)
    {
        if (TryConnect()) return true;
        if (!launch) return false;
        try { Process.Start(new ProcessStartInfo(Environment.ProcessPath) { UseShellExecute = false }); } catch { return false; }
        for (var i = 0; i < 200; i++)
        {
            Thread.Sleep(200);
            if (TryConnect()) return true;
        }
        return false;
    }
}
