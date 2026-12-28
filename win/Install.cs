using System.Diagnostics;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace PlanMark;

// Installing, updating and uninstalling, for this Windows user only (no administrator needed).
//  • Run from wherever it was unzipped, PlanMark offers to install itself into
//    %LOCALAPPDATA%\Programs\PlanMark, with a Start menu entry and an entry in Settings › Apps.
//  • It remembers the folder it was installed from (say a OneDrive or SharePoint folder). At launch,
//    and from Help › Check for Updates, it looks there for a newer PlanMark-<version>-<x64|arm64>.zip.
//  • Updating: the new copy is unzipped to a temporary folder and started with --apply-update; it waits
//    for the old one to quit, copies itself over the installed one and starts that.
static class Install
{
    public static string Dir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "PlanMark");
    static string Exe => Path.Combine(Dir, "PlanMark.exe");
    static string ShortcutPath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "PlanMark.lnk");
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\PlanMark";
    static string SettingsPath => Path.Combine(Paths.Roaming, "install.json");

    // Updates are signed (tools/sign-update.sh): next to PlanMark-x.y.z-<arch>.zip, its .sig is a short
    // note naming the file and its SHA-256, signed (ECDSA P-256) with the release key. An update counts
    // only when its note checks out against this public key and names that very file (so an old release,
    // or another architecture's, renamed doesn't), and it's installed only when the zip matches the note:
    // a zip anyone drops in the shared folder is never offered or installed.
    const string UpdateKey = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEKwvz1WOqJh0dcv1n6ZbIW5FqYf74KldLRIt3c4OLCSzF76HffNgSFzhWWf0Oz2w6yrapP8htukEwdzSJfvP5Sw==";
    // The SHA-256 (hex) a release's signed note gives for `file`, or null if there's no good note.
    static string SignedHash(string file)
    {
        try
        {
            var bytes = new byte[4097]; // a note is a few hundred bytes
            int n;
            using (var f = File.OpenRead(file + ".sig")) n = f.ReadAtLeast(bytes, bytes.Length, false);
            if (n > 4096) return null;
            var lines = Encoding.UTF8.GetString(bytes, 0, n).Split('\n');
            if (lines.Length < 4 || lines[0] != "PlanMark update 1" || lines[1] != "file " + Path.GetFileName(file)
                || !lines[2].StartsWith("sha256 ") || !lines[3].StartsWith("signature ")) return null;
            var sha = lines[2][7..];
            if (sha.Length != 64 || !sha.All(Uri.IsHexDigit)) return null;
            using var key = ECDsa.Create();
            key.ImportSubjectPublicKeyInfo(Convert.FromBase64String(UpdateKey), out _);
            var note = Encoding.UTF8.GetBytes(string.Join("\n", lines[..3]) + "\n");
            return key.VerifyData(note, Convert.FromBase64String(lines[3][10..]), HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence) ? sha.ToLowerInvariant() : null;
        }
        catch (Exception e) { Log.Write("Update signature: " + e.Message); return null; }
    }
    static string Sha256(string file)
    {
        using var f = File.OpenRead(file);
        return Convert.ToHexString(SHA256.HashData(f)).ToLowerInvariant();
    }

    public static Version Current => typeof(Install).Assembly.GetName().Version ?? new Version(0, 0, 0);
    // The version as written in PlanMark.csproj, leading zeros and all ("2026.12.02"): System.Version
    // reads "02" as 2, so the text comes from the informational version (anything after a "+" cut off).
    public static string CurrentText { get; } = ReadCurrentText();
    static string ReadCurrentText()
    {
        var info = typeof(Install).Assembly.GetCustomAttributes(typeof(System.Reflection.AssemblyInformationalVersionAttribute), false)
            .OfType<System.Reflection.AssemblyInformationalVersionAttribute>().FirstOrDefault()?.InformationalVersion;
        var t = info?.Split('+')[0].Trim();
        // Only if it's the same version, three whole numbers (else the numbers alone).
        return t != null && System.Text.RegularExpressions.Regex.IsMatch(t, @"^\d{1,6}\.\d{1,6}\.\d{1,6}$")
            && Version.TryParse(t, out var tv) && tv.Major == Current.Major && tv.Minor == Current.Minor && tv.Build == Current.Build
            ? t : $"{Current.Major}.{Current.Minor}.{Current.Build}";
    }
    // The version in an update's file name, as written there ("PlanMark-2026.12.02-x64.zip" → "2026.12.02").
    static string VersionText(string zip, Version v)
    {
        var m = System.Text.RegularExpressions.Regex.Match(Path.GetFileName(zip ?? ""), @"^PlanMark-(\d{1,6}\.\d{1,6}\.\d{1,6})-");
        return m.Success ? m.Groups[1].Value : v?.ToString(3);
    }
    static string Arch => RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? "arm64" : "x64";

    sealed class Settings
    {
        public string Source { get; set; }       // the folder PlanMark was installed from: updates are looked for there
        public bool NeverAsk { get; set; }       // "Don't ask again" to installing
        public string Skipped { get; set; }      // an update the user said "Skip this version" to
    }

    static Settings Load()
    {
        try { return JsonSerializer.Deserialize<Settings>(File.ReadAllText(SettingsPath)) ?? new(); } catch { return new(); }
    }

    static void Save(Settings s)
    {
        try { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(SettingsPath, JsonSerializer.Serialize(s)); } catch { }
    }

    public static bool IsInstalled => string.Equals(Path.GetFullPath(AppContext.BaseDirectory).TrimEnd('\\'), Path.GetFullPath(Dir).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

    // ---------- first run: offer to install ----------

    // Returns true when the installed copy was started instead (this one should quit).
    public static bool OfferAtStartup(string[] files)
    {
        if (IsInstalled) return false;
        var s = Load();
        var here = AppContext.BaseDirectory.TrimEnd('\\');
        if (s.NeverAsk) return false;
        // An installed copy of the same or a newer version: just use it.
        if (File.Exists(Exe) && InstalledVersion() is Version v && v >= Current)
        {
            Start(Exe, files);
            return true;
        }
        var install = new TaskDialogButton("Install");
        var run = new TaskDialogButton("Just run it from here");
        var never = new TaskDialogVerificationCheckBox("Don't ask again");
        var page = new TaskDialogPage
        {
            Caption = "PlanMark",
            Heading = File.Exists(Exe) ? $"Update the installed PlanMark to version {CurrentText}?" : "Install PlanMark on this PC?",
            Text = "PlanMark will be added to the Start menu and to Settings › Apps (where it can be uninstalled). " +
                   "It installs for you only; no administrator is needed.\n\nLater versions put in this same folder will be offered as updates.",
            Buttons = { install, run }, DefaultButton = install, Verification = never, Icon = TaskDialogIcon.Information,
        };
        var r = TaskDialog.ShowDialog(page);
        if (r != install)
        {
            if (never.Checked) { s.NeverAsk = true; Save(s); }
            return false;
        }
        try
        {
            CopyApp(AppContext.BaseDirectory, Dir);
            s.Source = SourceFolder(here) ?? s.Source; // keep the folder chosen before if this one has no zips
            Save(s);
            Register();
            Start(Exe, files);
            return true;
        }
        catch (Exception e)
        {
            Log.Write("Install: " + e);
            MessageBox.Show("PlanMark couldn't be installed: " + e.Message + "\n\nIt will run from here instead.", "PlanMark");
            return false;
        }
    }

    // The folder the zip was in (the one a newer zip will be put in): the unzipped folder's parent
    // when it's named like PlanMark-0.4.65-x64.
    // The folder the zips are in, above the unzipped PlanMark-x.y.z-<arch> folder(s) it was run from
    // (Extract All can make one inside another). Null when no folder up there holds PlanMark zips.
    static string SourceFolder(string here)
    {
        var d = here?.TrimEnd('\\');
        while (d != null && Path.GetFileName(d).StartsWith("PlanMark-", StringComparison.OrdinalIgnoreCase)) d = Path.GetDirectoryName(d);
        for (var up = 0; d != null && up < 2; up++, d = Path.GetDirectoryName(d)) if (HasZips(d)) return d;
        return null;
    }

    static Version InstalledVersion()
    {
        try { return Version.Parse(FileVersionInfo.GetVersionInfo(Exe).FileVersion ?? "0.0.0"); } catch { return null; }
    }

    // The new version in place of the folder `to`: copied beside it, then swapped in by renaming. Other
    // PlanMark processes still running from `to` without a window (the AI apps' relays) are closed first,
    // as they'd keep the folder from being renamed; the AI app starts them again.
    static void SwapIn(string from, string to)
    {
        var fresh = to + ".new";
        var old = to + ".old";
        foreach (var d in new[] { fresh, old }) if (Directory.Exists(d)) Directory.Delete(d, true);
        CopyApp(from, fresh);
        CloseRelays(to);
        // Each rename is tried for up to ten seconds: a copy still closing, or an antivirus scan of the
        // new files, holds a folder for a moment.
        Move(to, old);
        try { Move(fresh, to); }
        catch { Move(old, to); throw; } // put the old one back
        try { Directory.Delete(old, true); } catch { /* removed next time */ }
    }

    static void Move(string from, string to)
    {
        for (var i = 0; ; i++)
        {
            try { Directory.Move(from, to); return; }
            catch (IOException) when (i < 40) { Thread.Sleep(250); }
            catch (UnauthorizedAccessException) when (i < 40) { Thread.Sleep(250); }
        }
    }

    // Closes PlanMark processes without a window running from `dir` (the AI apps' relays, which would
    // keep the folder from being renamed or removed); the AI app starts them again.
    static void CloseRelays(string dir)
    {
        var me = Environment.ProcessId;
        foreach (var p in Process.GetProcessesByName("PlanMark"))
        {
            using (p)
            {
                try
                {
                    if (p.Id == me || p.MainWindowHandle != IntPtr.Zero) continue;
                    var exe = p.MainModule?.FileName;
                    if (exe != null && Path.GetFullPath(exe).StartsWith(Path.GetFullPath(dir).TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(3000); }
                }
                catch { }
            }
        }
    }

    static void CopyApp(string from, string to)
    {
        Directory.CreateDirectory(to);
        foreach (var f in Directory.GetFiles(from, "*", SearchOption.AllDirectories))
        {
            var rel = Path.GetRelativePath(from, f);
            var dest = Path.Combine(to, rel);
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            for (var i = 0; ; i++)
            {
                try { File.Copy(f, dest, true); break; }
                catch (IOException) when (i < 20) { Thread.Sleep(250); } // the old copy may still be closing
            }
        }
        // Files the new version no longer has (web/src/*.js renamed or removed).
        var web = Path.Combine(to, "web");
        if (Directory.Exists(web))
            foreach (var f in Directory.GetFiles(web, "*", SearchOption.AllDirectories))
                if (!File.Exists(Path.Combine(from, Path.GetRelativePath(to, f)))) try { File.Delete(f); } catch { }
    }

    static void Register()
    {
        CreateShortcut(ShortcutPath, Exe, "PDF markup and takeoff for drawings");
        using var k = Registry.CurrentUser.CreateSubKey(UninstallKey);
        k.SetValue("DisplayName", "PlanMark");
        k.SetValue("DisplayVersion", CurrentText);
        k.SetValue("Publisher", "PlanMark");
        k.SetValue("DisplayIcon", $"\"{Exe}\",0");
        k.SetValue("InstallLocation", Dir);
        k.SetValue("UninstallString", $"\"{Exe}\" --uninstall");
        k.SetValue("NoModify", 1, RegistryValueKind.DWord);
        k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        try
        {
            long size = Directory.GetFiles(Dir, "*", SearchOption.AllDirectories).Sum(f => new FileInfo(f).Length);
            k.SetValue("EstimatedSize", (int)(size / 1024), RegistryValueKind.DWord);
        }
        catch { }
    }

    static void CreateShortcut(string lnk, string target, string description)
    {
        var type = Type.GetTypeFromProgID("WScript.Shell");
        if (type == null) return;
        dynamic shell = Activator.CreateInstance(type);
        try
        {
            dynamic sc = shell.CreateShortcut(lnk);
            sc.TargetPath = target;
            sc.WorkingDirectory = Path.GetDirectoryName(target);
            sc.Description = description;
            sc.IconLocation = target + ",0";
            sc.Save();
            Marshal.FinalReleaseComObject(sc);
        }
        finally { Marshal.FinalReleaseComObject(shell); }
    }

    static void Start(string exe, IEnumerable<string> files, string extra = null)
    {
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe) };
        if (extra != null) foreach (var a in extra.Split('\n')) psi.ArgumentList.Add(a);
        foreach (var f in files) psi.ArgumentList.Add(f);
        Process.Start(psi);
    }

    // ---------- installing straight from the zip ----------
    // Opened from inside the zip (double-click the zip, then PlanMark.exe), Windows unpacks PlanMark.exe
    // alone into a folder named like Temp1_PlanMark-0.6.42-x64.zip. PlanMark finds that zip (in the
    // shared folder, Downloads, the desktop or OneDrive), unzips all of it to a temporary folder and
    // installs from there; the temporary copy is deleted once the installed PlanMark starts.
    static string SetupRoot => Path.GetTempPath();
    const string SetupPrefix = "PlanMark-setup-";

    public static bool FromZip()
    {
        try
        {
            var m = System.Text.RegularExpressions.Regex.Match(AppContext.BaseDirectory, @"\\Temp\d+_(PlanMark-[^\\]+\.zip)\\", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (!m.Success) return false;
            // Each zip of that name, in turn, until the one this PlanMark came out of: its PlanMark.exe
            // must be this very program, and a zip anywhere but Downloads or the desktop (a shared
            // folder others can write to) must also be a signed release, whole (the program's other
            // files, its web pages, must be the publisher's too).
            foreach (var zip in FindZips(m.Groups[1].Value))
            {
                // A private copy of each candidate: it's what's checked and what's unpacked (the shared
                // folder's file could change in between). One that can't be read is skipped.
                var id = Guid.NewGuid().ToString("N")[..8];
                var copy = Path.Combine(SetupRoot, SetupPrefix + id + ".zip");
                var dir = Path.Combine(SetupRoot, SetupPrefix + id); // its own folder each time
                try
                {
                    var want = SignedHash(zip);
                    if (want == null && !IsPersonal(zip)) continue;
                    File.Copy(zip, copy, true);
                    if (want != null && Sha256(copy) != want) continue;
                    ZipFile.ExtractToDirectory(copy, dir);
                    var exe = Directory.GetFiles(dir, "PlanMark.exe", SearchOption.AllDirectories).FirstOrDefault();
                    if (exe == null || Environment.ProcessPath is not string self || Sha256(exe) != Sha256(self))
                    {
                        try { Directory.Delete(dir, true); } catch { }
                        continue;
                    }
                    Start(exe, Array.Empty<string>(), $"--setup\n{Path.GetDirectoryName(zip)}");
                    return true;
                }
                catch (Exception e)
                {
                    Log.Write("From zip " + zip + ": " + e.Message);
                    try { if (Directory.Exists(dir)) Directory.Delete(dir, true); } catch { }
                }
                finally { try { File.Delete(copy); } catch { } }
            }
            return false;
        }
        catch (Exception e) { Log.Write("From zip: " + e); return false; }
    }

    static string Downloads => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
    static string Desktop => Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    // In this user's own Downloads or desktop folder (not a folder others can write to).
    static bool IsPersonal(string file)
    {
        var d = Path.GetFullPath(Path.GetDirectoryName(file) ?? "").TrimEnd('\\');
        return new[] { Downloads, Desktop }.Any(p => !string.IsNullOrEmpty(p) && string.Equals(d, Path.GetFullPath(p).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase));
    }

    // Every zip with that name: Downloads and the desktop first (where a zip someone opened usually
    // is), then the shared folder, then this PC's OneDrive folders.
    static IEnumerable<string> FindZips(string name)
    {
        var s = Load();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in new[] { Downloads, Desktop, s.Source })
        {
            if (string.IsNullOrEmpty(p)) continue;
            var f = Path.Combine(p, name);
            if (File.Exists(f) && seen.Add(Path.GetFullPath(f))) yield return f;
        }
        var opts = new EnumerationOptions { RecurseSubdirectories = true, MaxRecursionDepth = 5, IgnoreInaccessible = true };
        foreach (var root in new[] { "OneDriveCommercial", "OneDrive", "OneDriveConsumer" }.Select(Environment.GetEnvironmentVariable).Where(r => !string.IsNullOrEmpty(r) && Directory.Exists(r)))
        {
            List<string> found;
            try { found = Directory.EnumerateFiles(root, name, opts).ToList(); } catch { continue; }
            foreach (var f in found) if (seen.Add(Path.GetFullPath(f))) yield return f;
        }
    }

    // --setup <folder>: install this (unzipped) copy without asking, remember <folder> for updates,
    // start the installed copy (which deletes this temporary one).
    public static void Setup(string source)
    {
        using (var m = new Mutex(false, "Local\\PlanMark-" + Environment.UserName, out _))
        {
            static bool Take(Mutex m) { try { return m.WaitOne(0); } catch (AbandonedMutexException) { return true; } } // left by a PlanMark that crashed
            while (!Take(m))
            {
                if (MessageBox.Show("PlanMark is open. Close it (File › Exit), then click OK to install the new version.", "PlanMark", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return;
            }
            m.ReleaseMutex();
        }
        try
        {
            CopyApp(AppContext.BaseDirectory, Dir);
            var s = Load();
            if (!string.IsNullOrEmpty(source) && HasZips(source)) s.Source = source;
            s.Skipped = null;
            Save(s);
            Register();
            Start(Exe, Array.Empty<string>());
        }
        catch (Exception e)
        {
            Log.Write("Setup: " + e);
            MessageBox.Show("PlanMark couldn't be installed: " + e.Message, "PlanMark");
        }
    }

    // ---------- uninstall (Settings › Apps › PlanMark › Uninstall) ----------

    public static void Uninstall()
    {
        var page = new TaskDialogPage
        {
            Caption = "PlanMark", Heading = "Uninstall PlanMark?",
            Text = "Your PDFs and drawing sets are not touched. PlanMark's settings, recovery copies and backups " +
                   $"stay in {Paths.Local} in case you install it again.",
            Buttons = { TaskDialogButton.Yes, TaskDialogButton.Cancel }, Icon = TaskDialogIcon.Warning,
        };
        if (TaskDialog.ShowDialog(page) != TaskDialogButton.Yes) return;
        try { File.Delete(ShortcutPath); } catch { }
        try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch { }
        Registration.Unregister();
        CloseRelays(Dir); // the AI apps' relays would keep the folder from being removed
        MessageBox.Show("PlanMark has been uninstalled.", "PlanMark");
        // This program can't delete itself while it runs: a short-lived command does it once it has quit
        // (it waits for this process to end). The folder goes in through the environment, not the command line.
        var psi = new ProcessStartInfo("cmd.exe", "/c (for /l %i in (1,1,30) do (tasklist /fi \"PID eq %PMPID%\" /nh | find /i \"PlanMark\" >nul && ping 127.0.0.1 -n 2 >nul)) & rmdir /s /q \"%PMDIR%\"")
            { CreateNoWindow = true, UseShellExecute = false, WorkingDirectory = Path.GetTempPath() };
        psi.Environment["PMDIR"] = Dir;
        psi.Environment["PMPID"] = Environment.ProcessId.ToString();
        Process.Start(psi);
    }

    // ---------- updates ----------

    // Looks for a newer zip in the folder PlanMark was installed from. `quiet`: at launch, say nothing
    // when there's none (or the folder can't be reached).
    // The folder updates are looked for in (Preferences › Updates).
    public static string UpdateFolder => Load().Source;

    // When PlanMark looks by itself (AppHost): milliseconds after it opens.
    public static readonly int[] LooksAfterOpening = { 6000, 3 * 60 * 1000 };
    static bool asking;         // an update window is showing: no second one on top of it
    static bool checking;       // a look is under way: no second one at the same time
    static bool wantAnswer;     // Check for Updates… was chosen while a quiet look was under way

    public static void CheckForUpdate(AppHost app, bool quiet)
    {
        // One look and one update window at a time, across all of PlanMark's windows (an update window
        // only blocks the window it's on). Check for Updates… during a quiet look gets that look's answer.
        if (!quiet && checking) wantAnswer = true;
        if (applying || checking || asking) return;
        checking = true;
        var s = Load();
        // Older versions could remember the unzipped folder itself: use the folder above it.
        if (Above(s.Source) is string up && up != s.Source && HasZips(up)) { s.Source = up; Save(s); }
        Task.Run(() =>
        {
            var folder = s.Source;
            (Version v, string zip) best = (null, null);
            try
            {
                best = Newest(folder);
                // The shared PlanMark folders PlanMark knows about (the new company folder, the old Apps
                // one): if one has a newer version than the folder remembered, that one is used from now
                // on, so a move to a new folder is followed by itself.
                foreach (var k in KnownFolders())
                {
                    var nb = Newest(k);
                    if (nb.v != null && (best.v == null || nb.v > best.v)) { best = nb; folder = k; }
                }
                if (folder != s.Source && best.v != null) { s.Source = folder; Save(s); }
                // The folder it came from has no PlanMark zips (unzipped from Downloads, say, or the
                // shared folder moved): look through this PC's OneDrive folders for them, and keep that.
                if (best.v == null && (string.IsNullOrEmpty(folder) || !Directory.Exists(folder) || !HasZips(folder)))
                {
                    var found = SearchCloud();
                    if (found != null) { folder = found; s.Source = found; Save(s); best = Newest(found); }
                }
            }
            catch (Exception e) { Log.Write("Update check: " + e.Message); }
            app.Post(() =>
            {
                checking = false;
                var q = quiet && !wantAnswer;
                wantAnswer = false;
                if (asking) return; // (an update window opened meanwhile)
                asking = true;
                try { Offer(app, s, folder, best.v, best.zip, q); } finally { asking = false; }
            });
        });
    }

    // Where the shared PlanMark folder may be kept, in each OneDrive or SharePoint folder on this PC: the
    // company's own folders first (updateFoldersWindows in web/src/site.json, written at build time from
    // PLANMARK_SITE so they stay out of the public code), then the usual places. The ARM copy (Windows in
    // Parallels on a Mac) is kept with the Mac version, away from the PCs'.
    static readonly string[] KnownPaths = SiteList("updateFoldersWindows")
        .Concat(new[] { @"PlanMark\windows", @"PlanMark\mac\Parallels", @"Apps\PlanMark\Windows (test)" })
        .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();

    // src/site.json: one company's settings, if this copy was built with them (see its "about").
    static JsonNode Site()
    {
        try { return JsonNode.Parse(File.ReadAllText(Path.Combine(Paths.Web, "src", "site.json"))); }
        catch (Exception e) { Log.Write("site.json: " + e.Message); return null; }
    }
    // (Never throws: a bad site.json only means the usual places are looked in.)
    static string[] SiteList(string key)
    {
        try
        {
            return (Site()?[key] as JsonArray)?.Select((n) => n is JsonValue v && v.TryGetValue(out string p) ? p : null)
                .Where((p) => !string.IsNullOrWhiteSpace(p)).Select((p) => p.Replace('/', '\\')).ToArray() ?? Array.Empty<string>();
        }
        catch (Exception e) { Log.Write("site.json " + key + ": " + e.Message); return Array.Empty<string>(); }
    }
    static string SiteText(string key)
    {
        try { return Site()?[key] is JsonValue v && v.TryGetValue(out string t) && !string.IsNullOrWhiteSpace(t) ? t : null; }
        catch (Exception e) { Log.Write("site.json " + key + ": " + e.Message); return null; }
    }

    static IEnumerable<string> KnownFolders()
    {
        var found = new List<string>();
        foreach (var r in SyncRoots())
        {
            foreach (var k in KnownPaths) { var p = Path.Combine(r, k); if (Directory.Exists(p)) found.Add(p); }
            // A "PlanMark" folder a few levels into this OneDrive or SharePoint folder (a company folder
            // added as a shortcut anywhere, or a whole SharePoint library synced) with "windows" in it.
            try
            {
                var sub = Arch == "arm64" ? Path.Combine("mac", "Parallels") : "windows";
                if (Path.GetFileName(r.TrimEnd('\\')).Equals("PlanMark", StringComparison.OrdinalIgnoreCase)) found.Add(Path.Combine(r, sub));
                var opts = new EnumerationOptions { RecurseSubdirectories = true, MaxRecursionDepth = 3, IgnoreInaccessible = true };
                foreach (var d in Directory.EnumerateDirectories(r, "PlanMark", opts)) found.Add(Path.Combine(d, sub));
            }
            catch (Exception e) { Log.Write("Update folders: " + e.Message); }
        }
        return found.Where(Directory.Exists).Distinct(StringComparer.OrdinalIgnoreCase);
    }

    // Every folder OneDrive syncs on this PC: the personal OneDrive folders, and each SharePoint library
    // or shortcut OneDrive keeps (on Windows these can be outside OneDrive, e.g. C:\Users\name\Company
    // Name Inc\…); OneDrive lists them in the registry.
    static IEnumerable<string> SyncRoots()
    {
        var roots = new List<string>();
        roots.AddRange(new[] { "OneDriveCommercial", "OneDrive", "OneDriveConsumer" }.Select(Environment.GetEnvironmentVariable).Where((r) => !string.IsNullOrEmpty(r)));
        try
        {
            using var providers = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\SyncEngines\Providers\OneDrive");
            if (providers != null)
                foreach (var name in providers.GetSubKeyNames())
                {
                    using var k = providers.OpenSubKey(name);
                    if (k?.GetValue("MountPoint") is string mp && !string.IsNullOrEmpty(mp)) roots.Add(mp);
                }
        }
        catch (Exception e) { Log.Write("Update roots: " + e.Message); }
        // The libraries synced whole sit side by side in the organization's folder, next to OneDrive's
        // own ("C:\Users\name\OneDrive - Company Name Inc" and "C:\Users\name\Company Name Inc\<library>").
        try
        {
            var biz = Environment.GetEnvironmentVariable("OneDriveCommercial");
            var name = Path.GetFileName(biz?.TrimEnd('\\') ?? "");
            if (name.StartsWith("OneDrive - ", StringComparison.OrdinalIgnoreCase))
            {
                var org = Path.Combine(Path.GetDirectoryName(biz.TrimEnd('\\')), name.Substring("OneDrive - ".Length));
                if (Directory.Exists(org)) roots.AddRange(Directory.EnumerateDirectories(org));
            }
        }
        catch (Exception e) { Log.Write("Update org folder: " + e.Message); }
        return roots.Where(Directory.Exists).Distinct(StringComparer.OrdinalIgnoreCase);
    }

    // A folder, or the folder above the unzipped PlanMark-x.y.z-<arch> folder(s) it's inside.
    static string Above(string folder)
    {
        var d = folder?.TrimEnd('\\');
        while (!string.IsNullOrEmpty(d) && Path.GetFileName(d).StartsWith("PlanMark-", StringComparison.OrdinalIgnoreCase)) d = Path.GetDirectoryName(d);
        return string.IsNullOrEmpty(d) ? null : d;
    }

    static bool HasZips(string folder) => ZipsIn(folder).Any();

    // The PlanMark zips in a folder, or in the folders just inside it (so the shared PlanMark folder works
    // as well as the folder with the zips in it). The folder itself stays the one remembered.
    static IEnumerable<string> ZipsIn(string folder)
    {
        if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return Array.Empty<string>();
        try
        {
            var opts = new EnumerationOptions { RecurseSubdirectories = true, MaxRecursionDepth = 2, IgnoreInaccessible = true };
            // Only signed updates count: a note signed with the release key, naming this file.
            return Directory.EnumerateFiles(folder, $"PlanMark-*-{Arch}.zip", opts).Where(z => File.Exists(z + ".sig") && SignedHash(z) != null).ToList();
        }
        catch { return Array.Empty<string>(); }
    }

    // The newest PlanMark-x.y.z-<arch>.zip in a folder.
    static (Version v, string zip) Newest(string folder)
    {
        (Version v, string zip) best = (null, null);
        foreach (var z in ZipsIn(folder))
        {
            var m = System.Text.RegularExpressions.Regex.Match(Path.GetFileName(z), @"^PlanMark-(\d{1,6}\.\d{1,6}\.\d{1,6})-");
            if (m.Success && Version.TryParse(m.Groups[1].Value, out var v) && (best.v == null || v > best.v)) best = (v, z);
        }
        return best;
    }

    // A folder in OneDrive (work or personal) holding PlanMark zips, a few folders deep; one with
    // "PlanMark" in its path first, then the one with the newest version.
    static string SearchCloud()
    {
        var roots = new[] { "OneDriveCommercial", "OneDrive", "OneDriveConsumer" }
            .Select(Environment.GetEnvironmentVariable).Where((r) => !string.IsNullOrEmpty(r) && Directory.Exists(r)).Distinct(StringComparer.OrdinalIgnoreCase);
        var opts = new EnumerationOptions { RecurseSubdirectories = true, MaxRecursionDepth = 5, IgnoreInaccessible = true };
        (string dir, Version v, bool named) pick = (null, null, false);
        foreach (var root in roots)
        {
            try
            {
                foreach (var z in Directory.EnumerateFiles(root, $"PlanMark-*-{Arch}.zip", opts))
                {
                    if (!File.Exists(z + ".sig")) continue;
                    var dir = Path.GetDirectoryName(z);
                    var (v, _) = Newest(dir);
                    if (v == null) continue;
                    var named = dir.Contains("PlanMark", StringComparison.OrdinalIgnoreCase);
                    if (pick.dir == null || (named && !pick.named) || (named == pick.named && v > pick.v)) pick = (dir, v, named);
                }
            }
            catch (Exception e) { Log.Write("Update search: " + e.Message); }
        }
        return pick.dir;
    }

    // Help › Check for Updates › Change Folder…: the folder the PlanMark zips are kept in.
    static void ChooseFolder(AppHost app, Settings s)
    {
        using var d = new FolderBrowserDialog
        {
            Description = "Choose the folder the PlanMark updates (PlanMark-x.y.z-x64.zip) are kept in",
            UseDescriptionForTitle = true, ShowNewFolderButton = false,
            InitialDirectory = Above(s.Source) is string a && Directory.Exists(a) ? a : Environment.GetEnvironmentVariable("OneDriveCommercial") ?? Environment.GetEnvironmentVariable("OneDrive") ?? "",
        };
        if (d.ShowDialog((IWin32Window)app.Front) != DialogResult.OK) return;
        if (!HasZips(d.SelectedPath))
        {
            Ask.Message((IWin32Window)app.Front, $"There's no PlanMark update in that folder.\n\nLook for the folder with files named like PlanMark-{CurrentText}-{Arch}.zip (in the shared PlanMark folder, under \"windows\").");
            return;
        }
        s.Source = d.SelectedPath;
        Save(s);
        // (once the update window this was chosen from has closed: until then a new look waits)
        app.Post(() => CheckForUpdate(app, false));
    }

    // A version "Later" was clicked for: not offered again while PlanMark stays open; it's asked about
    // again the next time PlanMark starts.
    static string laterThisTime;

    static void Offer(AppHost app, Settings s, string folder, Version v, string zip, bool quiet)
    {
        if (applying) return; // an update is already being got ready
        var owner = (IWin32Window)app.Front;
        if (v == null || v <= Current || (quiet && s.Skipped == v.ToString(3))
            || (quiet && laterThisTime == v.ToString(3)))
        {
            if (quiet) return;
            var why = string.IsNullOrEmpty(folder)
                ? (SiteText("updateHelpWindows") ?? "PlanMark looks for its updates in a \"PlanMark\" folder (with a \"windows\" folder in it) in your OneDrive or SharePoint.\n\nIf File Explorer doesn't show it, sync it from SharePoint or Teams, or open that folder on the web and choose \"Add shortcut to My files\". Then choose Help › Check for Updates again; PlanMark finds it by itself. Or click Choose Folder… and pick the \"windows\" folder.")
                : !Directory.Exists(folder) ? $"The folder PlanMark checks for updates can't be reached right now:\n{folder}"
                : $"Updates are looked for in:\n{folder}";
            var change = new TaskDialogButton(string.IsNullOrEmpty(folder) ? "Choose Folder…" : "Change Folder…");
            var info = new TaskDialogPage { Caption = "PlanMark", Heading = $"PlanMark {CurrentText} is the newest version.", Text = why, Buttons = { TaskDialogButton.OK, change }, DefaultButton = TaskDialogButton.OK };
            if (TaskDialog.ShowDialog(owner, info) == change) ChooseFolder(app, s);
            return;
        }
        var update = new TaskDialogButton("Update now");
        var later = new TaskDialogButton("Later");
        var skip = new TaskDialogButton("Skip this version");
        var page = new TaskDialogPage
        {
            Caption = "PlanMark", Heading = $"PlanMark {VersionText(zip, v)} is available",
            Text = $"You have {CurrentText}. PlanMark will close (asking first about unsaved changes), update and open again.",
            Buttons = { update, later, skip }, DefaultButton = update, Icon = TaskDialogIcon.Information,
        };
        var r = TaskDialog.ShowDialog(owner, page);
        if (r == skip) { s.Skipped = v.ToString(3); Save(s); return; }
        if (r != update) { laterThisTime = v.ToString(3); return; }
        _ = Apply(app, zip, v);
    }

    // An update is being copied, checked and unpacked: a second one doesn't start meanwhile (they'd
    // share the same staging folder).
    static bool applying;

    static async Task Apply(AppHost app, string zip, Version v)
    {
        if (applying) return;
        applying = true;
        try { await ApplyNow(app, zip, v); } finally { applying = false; }
    }

    static async Task ApplyNow(AppHost app, string zip, Version v)
    {
        string newExe;
        try
        {
            var stage = Path.Combine(Paths.Local, "Update");
            if (Directory.Exists(stage)) Directory.Delete(stage, true);
            // A private copy of the zip (reading it downloads it, if it's only in the cloud so far); its
            // signature is checked, and that same copy is what gets unzipped and run.
            var local = Path.Combine(Paths.Local, "Update.zip");
            await Task.Run(() => File.Copy(zip, local, true));
            var want = await Task.Run(() => SignedHash(zip));
            if (want == null || await Task.Run(() => Sha256(local)) != want)
            {
                try { File.Delete(local); } catch { }
                throw new Exception("This update isn't signed by PlanMark's publisher (its signature doesn't check out), so it wasn't installed. Tell whoever looks after PlanMark.");
            }
            await Task.Run(() => ZipFile.ExtractToDirectory(local, stage));
            try { File.Delete(local); } catch { }
            newExe = Directory.GetFiles(stage, "PlanMark.exe", SearchOption.AllDirectories).FirstOrDefault()
                     ?? throw new Exception("The update has no PlanMark.exe in it.");
            var got = FileVersionInfo.GetVersionInfo(newExe).FileVersion;
            if (!Version.TryParse(got, out var gv) || gv.Major != v.Major || gv.Minor != v.Minor || gv.Build != v.Build)
                throw new Exception($"The update holds version {got ?? "?"}, not {VersionText(zip, v)}.");
        }
        catch (Exception e)
        {
            Log.Write("Update: " + e);
            Ask.Message(app.Front, "Couldn't get the update ready.\n\n" + e.Message);
            return;
        }
        if (!await app.MayQuit(app.Front)) return; // unsaved changes: the user cancelled
        var target = IsInstalled ? Dir : AppContext.BaseDirectory.TrimEnd('\\');
        Start(newExe, Array.Empty<string>(), $"--apply-update\n{target}\n{Environment.ProcessId}");
        app.QuitNow();
    }

    // Run from the unzipped update: wait for the old PlanMark to quit, put the new one in its place,
    // start it. The new copy is made beside the old folder first, then the two folders are swapped
    // (renames), so a failure part way leaves the old PlanMark whole.
    public static void ApplyUpdate(string target, int pid)
    {
        try { Process.GetProcessById(pid).WaitForExit(30000); } catch { /* already gone */ }
        try
        {
            SwapIn(AppContext.BaseDirectory, target.TrimEnd('\\'));
            if (string.Equals(Path.GetFullPath(target).TrimEnd('\\'), Path.GetFullPath(Dir).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            {
                using var k = Registry.CurrentUser.CreateSubKey(UninstallKey);
                k.SetValue("DisplayVersion", CurrentText);
            }
            Start(Path.Combine(target, "PlanMark.exe"), Array.Empty<string>());
        }
        catch (Exception e)
        {
            Log.Write("Apply update: " + e);
            MessageBox.Show("PlanMark couldn't finish updating: " + e.Message + "\n\nClose any open PlanMark windows, then choose Help › Check for Updates again (or run the new version's PlanMark.exe from its zip).", "PlanMark");
            try { Start(Path.Combine(target, "PlanMark.exe"), Array.Empty<string>()); } catch { }
        }
    }
}
