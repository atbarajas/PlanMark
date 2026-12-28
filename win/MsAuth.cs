// Microsoft sign-in (Entra ID) and Microsoft Graph, for live sessions and Projects in OneDrive: the same
// as the Mac app's mac/msauth.swift (read that for how it works).
//
// Adapted from redcolumn's desktop sign-in (apps/desktop/src/auth.ts, loopback.ts, pkce.ts, graph.ts),
// Copyright Colby Gallagher and the redcolumn contributors, Apache License 2.0 (see NOTICE). Changed:
// rewritten in C#; the sign-in is kept with Windows' data protection (DPAPI, this Windows user only);
// the app's ID and tenant are set in Preferences › Account.

using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace PlanMark;

static class MsAuth
{
    static readonly string[][] Levels = { new[] { "Files.ReadWrite.AppFolder" }, new[] { "Files.ReadWrite" }, new[] { "Files.ReadWrite.All" } };
    static readonly string[] Always = { "openid", "profile", "email", "offline_access" };

    sealed class Saved
    {
        public string ClientId { get; set; } = "";
        public string Tenant { get; set; } = "";
        public string Refresh { get; set; } = "";
        public int Level { get; set; }
        public string Name { get; set; } = "";
        public string Email { get; set; } = "";
    }

    sealed class Failure : Exception
    {
        public string Code { get; }
        public Failure(string code, string text) : base(text) { Code = code; }
    }

    static Saved saved = Load();
    static readonly Dictionary<int, (string token, DateTime until)> tokens = new();
    // Bumped by every sign-in and sign-out: an exchange that started before one (a refresh still on its
    // way) is thrown away when it comes back (see mac/msauth.swift).
    static int generation;
    static CancellationTokenSource waiting;
    static readonly HttpClient http = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = TimeSpan.FromSeconds(120) };

    public static bool ValidClientId(string s) => Regex.IsMatch(s ?? "", "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");
    public static bool ValidTenant(string s) => Regex.IsMatch(s ?? "", "^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$");

    // ---------- kept sign-in (DPAPI) ----------

    static string File => Path.Combine(Paths.Local, "microsoft-signin.bin");

    static Saved Load()
    {
        try
        {
            var data = ProtectedData.Unprotect(System.IO.File.ReadAllBytes(File), Encoding.UTF8.GetBytes("PlanMark Microsoft sign-in"), DataProtectionScope.CurrentUser);
            return JsonSerializer.Deserialize<Saved>(data);
        }
        catch { return null; }
    }

    static void Store(Saved s)
    {
        saved = s;
        try
        {
            if (s == null) { System.IO.File.Delete(File); return; }
            Directory.CreateDirectory(Paths.Local);
            var data = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(s), Encoding.UTF8.GetBytes("PlanMark Microsoft sign-in"), DataProtectionScope.CurrentUser);
            var tmp = File + ".tmp";
            System.IO.File.WriteAllBytes(tmp, data);
            System.IO.File.Move(tmp, File, true);
        }
        catch { }
    }

    public static JsonNode Status() => saved == null
        ? new JsonObject { ["signedIn"] = false }
        : new JsonObject
        {
            ["signedIn"] = true, ["name"] = saved.Name, ["email"] = saved.Email, ["level"] = saved.Level,
            ["clientId"] = saved.ClientId, ["tenant"] = saved.Tenant,
        };

    // ---------- sign-in ----------

    static string B64Url(byte[] d) => Convert.ToBase64String(d).Replace('+', '-').Replace('/', '_').TrimEnd('=');
    static string Random(int n) => B64Url(RandomNumberGenerator.GetBytes(n));
    static string Scopes(int level) => string.Join(" ", Always.Concat(Levels[Math.Clamp(level, 0, 2)]));

    /// Opens Microsoft's sign-in page in the browser and waits (up to 3 minutes) for it to come back
    /// to a one-time listener on this PC (http://127.0.0.1:<random port>).
    public static async Task<JsonNode> SignIn(string clientId, string tenant, int level)
    {
        if (!ValidClientId(clientId) || !ValidTenant(tenant))
            throw new HostError("The Application (client) ID or Directory (tenant) ID isn't right. Check them in Preferences › Account.");
        waiting?.Cancel(); // one sign-in at a time: a new one replaces one still waiting
        var attempt = ++generation; // (and anything an earlier one, or a refresh, still has on its way is thrown away)
        var cts = new CancellationTokenSource(TimeSpan.FromMinutes(3));
        waiting = cts;
        var verifier = Random(32);
        var challenge = B64Url(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));
        var state = Random(16);
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try
        {
            var redirect = $"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}";
            var q = new Dictionary<string, string>
            {
                ["client_id"] = clientId, ["response_type"] = "code", ["redirect_uri"] = redirect, ["response_mode"] = "query",
                ["scope"] = Scopes(level), ["state"] = state, ["code_challenge"] = challenge, ["code_challenge_method"] = "S256",
                ["prompt"] = "select_account",
            };
            if (!string.IsNullOrEmpty(saved?.Email)) q["login_hint"] = saved.Email;
            Shell.OpenUrl($"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize?" + Form(q));
            while (true)
            {
                TcpClient client;
                try { client = await listener.AcceptTcpClientAsync(cts.Token); }
                catch (OperationCanceledException)
                {
                    throw new HostError(waiting == cts ? "The sign-in wasn't finished in 3 minutes. Try again." : "Sign-in was cancelled.");
                }
                using (client)
                {
                    var stream = client.GetStream();
                    var buf = new byte[16384];
                    int n;
                    try { n = await stream.ReadAsync(buf, cts.Token).AsTask().WaitAsync(TimeSpan.FromSeconds(10)); } catch { continue; }
                    var line = Encoding.UTF8.GetString(buf, 0, n).Split("\r\n")[0].Split(' ');
                    var target = line.Length > 1 ? line[1] : "";
                    var qs = System.Web.HttpUtility.ParseQueryString(target.Contains('?') ? target[(target.IndexOf('?') + 1)..] : "");
                    var ok = qs["state"] == state;
                    async Task Answer(string title, string text)
                    {
                        var html = $"<!doctype html><meta charset=utf-8><title>PlanMark</title><body style=\"font:16px Segoe UI,sans-serif;margin:3em\"><h2>{title}</h2><p>{text}</p>";
                        var body = Encoding.UTF8.GetBytes(html);
                        var head = Encoding.ASCII.GetBytes($"HTTP/1.1 {(ok ? 200 : 400)} OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {body.Length}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n");
                        try { await stream.WriteAsync(head); await stream.WriteAsync(body); } catch { }
                    }
                    if (!ok) { await Answer("Not this one", "This isn't the sign-in PlanMark is waiting for."); continue; }
                    if (qs["error"] != null)
                    {
                        await Answer("Not signed in", "You can close this tab and go back to PlanMark.");
                        throw new HostError((qs["error_description"] ?? "Microsoft didn't sign you in.").Split("\r\n")[0]);
                    }
                    var code = qs["code"];
                    if (code == null) { await Answer("Not signed in", "No sign-in code came back."); continue; }
                    await Answer("You're signed in", "You can close this tab and go back to PlanMark.");
                    listener.Stop();
                    try
                    {
                        await Exchange(new()
                        {
                            ["grant_type"] = "authorization_code", ["code"] = code, ["redirect_uri"] = redirect,
                            ["code_verifier"] = verifier, ["scope"] = Scopes(level),
                        }, clientId, tenant, level, attempt);
                    }
                    catch (Failure f) { throw new HostError(f.Message); }
                    return Status();
                }
            }
        }
        finally
        {
            listener.Stop();
            if (waiting == cts) waiting = null;
        }
    }

    static string Form(Dictionary<string, string> d) => string.Join("&", d.Select(kv => $"{kv.Key}={Uri.EscapeDataString(kv.Value)}"));

    static JsonObject Claims(string jwt)
    {
        try
        {
            var p = (jwt ?? "").Split('.')[1].Replace('-', '+').Replace('_', '/');
            p = p.PadRight(p.Length + (4 - p.Length % 4) % 4, '=');
            return JsonNode.Parse(Convert.FromBase64String(p)) as JsonObject ?? new JsonObject();
        }
        catch { return new JsonObject(); }
    }

    // attempt: the sign-in it belongs to (a refresh: whatever is current when it starts).
    static async Task<string> Exchange(Dictionary<string, string> fields, string clientId, string tenant, int level, int? attempt = null)
    {
        fields["client_id"] = clientId;
        var gen = attempt ?? generation;
        JsonObject o;
        try
        {
            using var resp = await http.PostAsync($"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
                new StringContent(Form(fields), Encoding.UTF8, "application/x-www-form-urlencoded"));
            o = JsonNode.Parse(await resp.Content.ReadAsStringAsync()) as JsonObject;
        }
        catch (Exception e) { throw new Failure("network", "Couldn't reach Microsoft: " + e.Message); }
        if (gen != generation) throw new Failure("signIn", "Signed out or signed in again meanwhile.");
        var access = (string)o?["access_token"];
        if (access == null)
            throw new Failure((string)o?["error"] ?? "error", ((string)o?["error_description"] ?? "Microsoft didn't sign you in.").Split("\r\n")[0]);
        var c = Claims((string)o["id_token"]);
        var fresh = fields["grant_type"] == "authorization_code";
        if (fresh) { generation++; tokens.Clear(); } // a new sign-in (maybe another account): nothing of the last one is kept
        var s = (fresh ? null : saved) ?? new Saved { ClientId = clientId, Tenant = tenant, Level = level };
        s.ClientId = clientId;
        s.Tenant = tenant;
        if ((string)o["refresh_token"] is string r) s.Refresh = r; // (Microsoft may hand out a new one each time)
        s.Level = fields["grant_type"] == "authorization_code" ? level : Math.Max(s.Level, level);
        if ((string)c["name"] is string nm) s.Name = nm;
        if (((string)c["preferred_username"] ?? (string)c["email"]) is string em) s.Email = em;
        Store(s);
        var secs = o["expires_in"] is JsonValue ev && ev.TryGetValue<int>(out var e1) ? e1 : 3600;
        tokens[level] = (access, DateTime.UtcNow.AddSeconds(secs));
        return access;
    }

    /// An access token for a level: a kept one with a minute left, else from the refresh token.
    /// A Failure "signIn" when the person has to sign in (again, or for more access).
    static async Task<string> Token(int level)
    {
        if (tokens.TryGetValue(level, out var t) && (t.until - DateTime.UtcNow).TotalSeconds > 60) return t.token;
        var s = saved;
        if (s == null || string.IsNullOrEmpty(s.Refresh)) throw new Failure("signIn", "Sign in to Microsoft in Preferences › Account first.");
        try
        {
            return await Exchange(new() { ["grant_type"] = "refresh_token", ["refresh_token"] = s.Refresh, ["scope"] = Scopes(level) }, s.ClientId, s.Tenant, level);
        }
        catch (Failure f) when (f.Code is "invalid_grant" or "interaction_required" or "consent_required" or "login_required")
        {
            throw new Failure("signIn", level > s.Level ? "This needs more access to your OneDrive. Sign in again to allow it." : "Your Microsoft sign-in has ended. Sign in again.");
        }
    }

    public static void SignOut(bool everywhere)
    {
        generation++; // (a refresh still on its way is thrown away)
        waiting?.Cancel();
        var s = saved;
        Store(null);
        tokens.Clear();
        if (everywhere && s != null && ValidTenant(s.Tenant)) Shell.OpenUrl($"https://login.microsoftonline.com/{s.Tenant}/oauth2/v2.0/logout");
    }

    // ---------- Graph ----------

    static readonly string[] FileHosts = { "sharepoint.com", "1drv.com", "onedrive.com", "live.com", "livefilestore.com", "1drv.ms" };
    static bool IsFileHost(Uri u) => u.Scheme == "https" && FileHosts.Any(h => u.Host.Equals(h, StringComparison.OrdinalIgnoreCase) || u.Host.EndsWith("." + h, StringComparison.OrdinalIgnoreCase));
    static bool IsGraph(Uri u) => u.Scheme == "https" && u.Host.Equals("graph.microsoft.com", StringComparison.OrdinalIgnoreCase)
        && u.AbsolutePath.StartsWith("/v1.0/") && !u.AbsolutePath.Contains("/../");

    /// One Graph request for the page: { method, path, headers, body (base64), level } → { status, headers, body (base64) }.
    public static async Task<JsonNode> Graph(JsonObject b)
    {
        var method = ((string)b["method"] ?? "GET").ToUpperInvariant();
        if (method is not ("GET" or "POST" or "PUT" or "PATCH" or "DELETE")) throw new HostError("Not a request PlanMark makes.");
        var path = (string)b["path"] ?? "";
        Uri.TryCreate(path.StartsWith('/') ? "https://graph.microsoft.com/v1.0" + path : path, UriKind.Absolute, out var url);
        if (url == null || !(IsGraph(url) || IsFileHost(url))) throw new HostError("PlanMark only talks to Microsoft Graph here.");
        var level = Math.Clamp(b["level"] is JsonValue lv && lv.TryGetValue<int>(out var l) ? l : 0, 0, 2);
        var bodyBytes = b["body"] is JsonValue bv && bv.TryGetValue<string>(out var bs) && bs.Length > 0 ? Convert.FromBase64String(bs) : null;
        var headers = b["headers"] as JsonObject;
        var seconds = Math.Clamp(b["timeout"] is JsonValue tv && tv.TryGetValue<int>(out var ts) ? ts : 120, 10, 120);
        string token = null;
        if (!IsFileHost(url))
        {
            try { token = await Token(level); }
            catch (Failure f) { return new JsonObject { ["status"] = 401, ["signIn"] = f.Code == "signIn", ["error"] = f.Message }; }
        }
        for (var hops = 0; ; hops++)
        {
            using var req = new HttpRequestMessage(new HttpMethod(hops == 0 ? method : "GET"), url);
            if (token != null) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + token);
            if (hops == 0)
            {
                if (bodyBytes != null) req.Content = new ByteArrayContent(bodyBytes);
                foreach (var (k, v) in headers ?? new JsonObject())
                {
                    var key = k.ToLowerInvariant();
                    var val = (string)v;
                    if (val == null) continue;
                    if (key is "content-type" or "content-range")
                    {
                        req.Content ??= new ByteArrayContent(Array.Empty<byte>());
                        req.Content.Headers.TryAddWithoutValidation(k, val);
                    }
                    else if (key is "prefer" or "if-match" or "if-none-match") req.Headers.TryAddWithoutValidation(k, val);
                }
            }
            HttpResponseMessage resp;
            // (how long to wait, in seconds: a live session gives up sooner than a big file)
            using var giveUp = new CancellationTokenSource(TimeSpan.FromSeconds(seconds));
            try { resp = await http.SendAsync(req, giveUp.Token); }
            catch (OperationCanceledException) { throw new HostError("Couldn't reach Microsoft: no answer."); }
            catch (Exception e) { throw new HostError("Couldn't reach Microsoft: " + e.Message); }
            using (resp)
            {
                var st = (int)resp.StatusCode;
                // A download: Graph points to a link that carries its own permission (no token sent there).
                if (st is >= 300 and < 400 && hops < 3 && resp.Headers.Location is Uri loc)
                {
                    var next = loc.IsAbsoluteUri ? loc : new Uri(url, loc);
                    if (IsFileHost(next) || IsGraph(next))
                    {
                        if (!IsGraph(next)) token = null;
                        url = next;
                        continue;
                    }
                }
                var outH = new JsonObject();
                if (resp.Headers.ETag != null) outH["etag"] = resp.Headers.ETag.ToString();
                if (resp.Headers.Location != null) outH["location"] = resp.Headers.Location.ToString();
                if (resp.Headers.TryGetValues("Retry-After", out var ra)) outH["retry-after"] = ra.First();
                if (resp.Content.Headers.ContentType != null) outH["content-type"] = resp.Content.Headers.ContentType.ToString();
                var data = await resp.Content.ReadAsByteArrayAsync();
                return new JsonObject { ["status"] = st, ["headers"] = outH, ["body"] = Convert.ToBase64String(data) };
            }
        }
    }
}
