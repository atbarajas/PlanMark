using System.IO.Enumeration;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PlanMark;

// What the page may name by path (as on the Mac: mac/main.swift, FileAccess). The page (PlanMark's own
// web app) asks the app to read and write files by path: a sheet of a drawing set, a batch job's files,
// a save over the open file. Script that isn't PlanMark's (text from a hostile file that got into the
// page) must not reach anything else, so:
//  • only document types are read (PDFs, pictures, drawing sets, markup files, spreadsheets, PlanMark's
//    own files), and only PDFs and drawing sets are written by path (anything else is saved where the
//    user picks in a Save dialog);
//  • a full path on a drive ("C:\…"), with no "..", "." or stream (":"), not in a hidden folder or the
//    app-data, Windows or program folders; links (symbolic links, junctions) are followed in every
//    folder on the way, so a link can't lead somewhere else;
//  • network paths (\\server\share) only on a share the user picked a file or folder on, checked
//    before anything touches the path (Windows would sign in to any server named);
//  • a file or folder the user picked (Open and Save dialogs, Explorer, dropped files, Open Recent,
//    folder pickers) is always fine, and so is anything in a folder they picked; a folder to list must
//    be one they picked (folders picked are remembered, as a batch job's or the Search folder is);
//  • a picked file with a recovery copy is remembered with the copy: when that's reopened after a restart,
//    the app asks, and the user's yes picks it again.
static class PathRules
{
    static readonly HashSet<string> picked = new(StringComparer.OrdinalIgnoreCase);
    static readonly HashSet<string> pickedFolders = new(StringComparer.OrdinalIgnoreCase);
    static readonly HashSet<string> shares = new(StringComparer.OrdinalIgnoreCase); // \\server\share the user picked on
    static readonly Dictionary<string, string> realPlace = new(StringComparer.OrdinalIgnoreCase); // a picked file's real place, by the path as picked
    static readonly object gate = new();
    static readonly List<string> recentFolders = new(); // picked folders, newest first (as saved)
    static bool loaded;
    static string FoldersFile => Path.Combine(Paths.Roaming, "picked-folders.json");
    // Workbooks the user linked to a PDF (Excel link): saved where they picked in a Save dialog, then
    // written again by path as the markups change. Remembered between launches; no other workbook is
    // written by path.
    static readonly List<string> linked = new();
    static string LinkedFile => Path.Combine(Paths.Roaming, "linked-workbooks.json");

    public static readonly HashSet<string> Readable = new(StringComparer.OrdinalIgnoreCase)
        { "pdf", "png", "jpg", "jpeg", "tif", "tiff", "planmarkset", "bex", "bax", "fdf", "xml", "xlsx", "csv", "json", "planmarkassemblies", "planmarktools", "planmarksetup", "txt" };
    public static readonly HashSet<string> Writable = new(StringComparer.OrdinalIgnoreCase) { "pdf", "planmarkset", "bex" };
    static bool IsXlsx(string f) => string.Equals(Path.GetExtension(f), ".xlsx", StringComparison.OrdinalIgnoreCase);
    public const string Refused = "PlanMark doesn't open or save that kind of file, or in that folder, by itself. Choose it with File › Open (or Save As).";

    static void Load()
    {
        if (loaded) return;
        loaded = true;
        try { recentFolders.AddRange(JsonSerializer.Deserialize<List<string>>(File.ReadAllText(FoldersFile)) ?? new()); } catch { }
        foreach (var f in recentFolders) { pickedFolders.Add(f); if (ShareOf(f) is string sh) shares.Add(sh); }
        try { linked.AddRange(JsonSerializer.Deserialize<List<string>>(File.ReadAllText(LinkedFile)) ?? new()); } catch { }
        foreach (var f in linked) if (ShareOf(f) is string sh) shares.Add(sh); // (a workbook on a network share stays reachable after a restart)
    }

    // A workbook saved in a Save dialog for an Excel link: written by path from now on (both the path
    // as picked and its real place, as for Pick).
    public static void Link(string path)
    {
        var asked = Form(path);
        if (asked == null || !string.Equals(Path.GetExtension(asked), ".xlsx", StringComparison.OrdinalIgnoreCase)) return;
        string real = asked;
        try { real = Real(asked) ?? asked; } catch { }
        lock (gate)
        {
            Load();
            foreach (var f in new[] { asked, real }.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (ShareOf(f) is string sh) shares.Add(sh);
                linked.RemoveAll(x => string.Equals(x, f, StringComparison.OrdinalIgnoreCase));
                linked.Insert(0, f);
            }
            if (linked.Count > 500) linked.RemoveRange(500, linked.Count - 500);
            try { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(LinkedFile, JsonSerializer.Serialize(linked)); } catch { }
        }
    }

    // Excel has the workbook open: its lock file ("~$Takeoff.xlsx", or with the name's first one or
    // two letters left out, as Office does for some names) is beside it.
    public static bool ExcelHasOpen(string path)
    {
        try
        {
            var dir = Path.GetDirectoryName(path);
            var n = Path.GetFileName(path);
            if (dir == null) return false;
            return File.Exists(Path.Combine(dir, "~$" + n)) || (n.Length > 1 && File.Exists(Path.Combine(dir, "~$" + n[1..]))) || (n.Length > 2 && File.Exists(Path.Combine(dir, "~$" + n[2..])));
        }
        catch { return false; }
    }

    // "\\server\share" of a network path, else null.
    public static string ShareOf(string p)
    {
        if (string.IsNullOrEmpty(p) || !p.StartsWith(@"\\")) return null;
        var parts = p[2..].Split('\\');
        return parts.Length >= 2 && parts[0] != "" && parts[1] != "" ? $@"\\{parts[0]}\{parts[1]}" : null;
    }

    // A network path is touched only on a share the user picked something on.
    public static bool ShareOk(string p)
    {
        if (!p.StartsWith(@"\\")) return true;
        lock (gate) { Load(); return ShareOf(p) is string sh && shares.Contains(sh); }
    }

    // The folder a Save or folder window starts in, as the page asks; null if it isn't there, or isn't one to
    // look in (the same rule for network paths as everywhere).
    public static string StartFolder(string dir)
    {
        var f = Form(dir);
        try { return f != null && ShareOk(f) && Real(f) != null && Directory.Exists(f) ? f : null; } catch { return null; }
    }

    // The PDFs in a folder (from Allowed), and in the folders in it if asked. A folder in it that's a link is gone into
    // only if everything on its way may be looked at: the same rule for network paths as everywhere.
    public static IEnumerable<(string Path, long Size)> Pdfs(string root, bool deep)
    {
        var opts = new EnumerationOptions { RecurseSubdirectories = deep, IgnoreInaccessible = true, AttributesToSkip = FileAttributes.Hidden | FileAttributes.System };
        return new FileSystemEnumerable<(string, long)>(root, (ref FileSystemEntry f) => (f.ToSpecifiedFullPath(), f.Length), opts)
        {
            ShouldIncludePredicate = (ref FileSystemEntry f) => !f.IsDirectory && FileSystemName.MatchesSimpleExpression("*.pdf", f.FileName),
            ShouldRecursePredicate = (ref FileSystemEntry f) => (f.Attributes & FileAttributes.ReparsePoint) == 0 || MayEnter(f.ToFullPath()),
        };
    }

    static bool MayEnter(string dir) { try { return Real(dir) != null; } catch { return false; } } // (OneDrive's folders aren't links: see Real)

    // Whether a file the user picked is the one named, which mustn't be replaced: also by another way to it (a short
    // name, a link, a mapped drive, the same folder shared under two names) or written another way. Not a question of
    // what may be opened: a name the other rules refuse can still be that file. On a share nothing was picked on only
    // the names are compared, so another name there can't be told from it: then no file that's there is replaced. Nor
    // is it for a name that can't be understood, or a place that can't be looked at.
    public enum Same { No, Yes, Unsure }

    public static Same SameFile(string pick, string named)
    {
        if (string.IsNullOrEmpty(named)) return Same.No;
        // (not there just now: still the one named if the names say so. A new file by another name is fine.)
        var there = File.Exists(pick);
        try
        {
            string a = Plain(pick), b = Plain(named);
            if (a == null || b == null) return there ? Same.Unsure : Same.No;
            if (string.Equals(a, b, StringComparison.OrdinalIgnoreCase)) return Same.Yes;
            if (!ShareOk(b)) return there ? Same.Unsure : Same.No;
            string ra = Real(a), rb = Real(b);
            if (ra == null || rb == null) return there ? Same.Unsure : Same.No; // (a link to somewhere that isn't looked at)
            if (string.Equals(ra, rb, StringComparison.OrdinalIgnoreCase)) return Same.Yes;
            if (!there) return Same.No;
            var far = ra.StartsWith(@"\\") || rb.StartsWith(@"\\");
            if (!File.Exists(rb)) return far && !Directory.Exists(Path.GetDirectoryName(rb)) ? Same.Unsure : Same.No; // (moved or deleted, or a server that's gone)
            // By the number the disk gave the file. (The disk's own number can differ for a folder shared twice.)
            if (Native.FileNumber(ra) is not var (da, na) || Native.FileNumber(rb) is not var (db, nb) || na == 0 || nb == 0)
                return string.Equals(Path.GetFileName(ra), Path.GetFileName(rb), StringComparison.OrdinalIgnoreCase) ? Same.Unsure : Same.No;
            return na != nb ? Same.No : da == db ? Same.Yes : far ? Same.Unsure : Same.No;
        }
        catch { return there ? Same.Unsure : Same.No; }
    }

    // A path written the plain way, to compare with another (nothing on disk is touched): "." and ".." worked out,
    // and \\?\ and \\?\UNC\ taken off. Null if it isn't a whole path to a file.
    static string Plain(string path)
    {
        var p = path.Replace('/', '\\');
        if (p.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) p = @"\\" + p[8..];
        else if (p.StartsWith(@"\\?\")) p = p[4..];
        if (!Path.IsPathFullyQualified(p) || p.StartsWith(@"\\.\") || p.StartsWith(@"\\?\") || p[2..].Contains(':')) return null;
        return Path.GetFullPath(p);
    }

    // The real place of a full path: each folder on the way that is a link (symbolic link or junction) is
    // followed, then the rest added back. (OneDrive's cloud-only files aren't links: kept as they are.)
    // Null if a link on the way leads to a network share the user didn't pick (it isn't followed there)
    // or links go round in circles. Each link's target is read without following it, and the walk
    // starts again from the target, so links inside links are followed too. Then the deepest folder
    // that exists is asked for its final name (GetFinalPathNameByHandle), which spells out short
    // names (PROGRA~1, CONFIG~1 for .config) so they're judged by their real names.
    public static string Real(string f)
    {
        var hops = 0;
        var parts = new List<string>();
        var root = Path.GetPathRoot(f) ?? "";
        parts.AddRange(f[root.Length..].Split('\\', StringSplitOptions.RemoveEmptyEntries));
        var cur = root;
        for (var i = 0; i < parts.Count; i++)
        {
            var next = Path.Combine(cur, parts[i]);
            if (!ShareOk(next)) return null;
            // A link is read as a link even if what it points to is gone (a dangling one is still followed,
            // so nothing is written through it to somewhere else).
            string target = null;
            try { target = new FileInfo(next).LinkTarget ?? new DirectoryInfo(next).LinkTarget; } catch { }
            if (target != null)
            {
                if (++hops > 40) return null;
                var t = LinkTargetPath(target, cur);
                if (t == null || !ShareOk(t)) return null; // (not even looked at)
                // Start again from the link's target, with the rest of the path after it.
                var rest = parts.Skip(i + 1).ToList();
                root = Path.GetPathRoot(t) ?? "";
                parts = t[root.Length..].Split('\\', StringSplitOptions.RemoveEmptyEntries).Concat(rest).ToList();
                cur = root;
                i = -1;
                continue;
            }
            cur = next;
        }
        cur = Path.TrimEndingDirectorySeparator(cur); // (a drive's top, "P:\\", keeps its backslash)
        // The final name of the deepest folder that exists (no file is opened: a cloud-only file stays so).
        var tail = new List<string>();
        var dir = cur;
        while (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) { tail.Insert(0, Path.GetFileName(dir)); dir = Path.GetDirectoryName(dir); }
        if (string.IsNullOrEmpty(dir)) return cur;
        var final = Native.FinalPath(dir);
        if (final == null)
        {
            // A drive that can't give final names (some cloud and virtual drives): links were already
            // followed above, so the path stands as it is, unless it has a short name (~) that can't be
            // spelled out, which is refused rather than guessed.
            return cur.Split('\\').Any(x => x.Contains('~')) || !ShareOk(cur) ? null : cur;
        }
        // A drive letter Windows has mapped to a network share (P:\ for \\server\projects): the share
        // behind it is the user's own (set up on this PC, not named by a page), so it's allowed.
        if (final.StartsWith(@"\\") && (Path.GetPathRoot(dir) ?? "") is var r && r.Length >= 2 && r[1] == ':')
        {
            try { if (new DriveInfo(r).DriveType == DriveType.Network && ShareOf(final) is string sh) lock (gate) { Load(); shares.Add(sh); } } catch { }
        }
        if (!ShareOk(final)) return null;
        // The first missing part may be a file that exists, under its short name: its long name.
        if (tail.Count > 0 && Native.LongName(Path.Combine(final, tail[0])) is string longName) tail[0] = longName;
        return Path.TrimEndingDirectorySeparator(tail.Aggregate(final, Path.Combine));
    }

    // A link's target as a full path: \\?\ and \\?\UNC\ taken off (in any case) first; a target on the
    // same drive ("\\Users\…") joined to the link's drive; volume names and device paths refused.
    static string LinkTargetPath(string target, string cur)
    {
        var t = target.Replace('/', '\\');
        var prefixed = false;
        // (\\?\ is how programs write long paths; \??\ is how junctions store their target)
        if (t.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase) || t.StartsWith(@"\??\UNC\", StringComparison.OrdinalIgnoreCase)) { t = @"\\" + t[8..]; prefixed = true; }
        else if (t.StartsWith(@"\\?\", StringComparison.OrdinalIgnoreCase) || t.StartsWith(@"\??\", StringComparison.OrdinalIgnoreCase)) { t = t[4..]; prefixed = true; }
        if (prefixed && !Path.IsPathFullyQualified(t)) return null; // (\\?\GLOBALROOT\… and other device names)
        if (t.StartsWith(@"\\?\") || t.StartsWith(@"\\.\") || t.StartsWith(@"\??\") || t.Contains("Volume{", StringComparison.OrdinalIgnoreCase)) return null;
        try
        {
            if (Path.IsPathFullyQualified(t)) return Path.GetFullPath(t);
            if (t.StartsWith('\\')) return Path.GetFullPath(Path.Combine(Path.GetPathRoot(cur) ?? "", t.TrimStart('\\'))); // the link's own drive
            if (t.Length >= 2 && t[1] == ':') return null; // "C:x": relative to a drive's current folder
            return Path.GetFullPath(Path.Combine(cur, t));
        }
        catch { return null; }
    }

    // A page-supplied path as a full path, checked for its form only (nothing on disk is touched).
    static string Form(string path)
    {
        if (string.IsNullOrEmpty(path)) return null;
        var raw = path.Replace('/', '\\');
        var unc = raw.StartsWith(@"\\");
        if (raw.StartsWith(@"\\?\") || raw.StartsWith(@"\\.\")) return null; // device paths
        if (!unc && !System.Text.RegularExpressions.Regex.IsMatch(raw, @"^[A-Za-z]:\\")) return null;
        if (raw[2..].Contains(':')) return null; // a file's hidden streams
        if (raw.Split('\\').Any(s => s == ".." || s == ".")) return null;
        try { return Path.GetFullPath(raw); } catch { return null; }
    }

    public static void Pick(string path, bool folder = false)
    {
        var asked = Form(path);
        if (asked == null) return;
        lock (gate)
        {
            Load();
            if (ShareOf(asked) is string sh) shares.Add(sh);
            string real = asked;
            try { real = Real(asked) ?? asked; } catch { }
            if (ShareOf(real) is string sh2) shares.Add(sh2);
            // Both the path as picked (what the page is given: W:\Job1 on a SUBST drive, a folder through a
            // junction) and its real place: either one passes as the user's choice.
            var forms = new[] { Path.TrimEndingDirectorySeparator(asked), real }.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            foreach (var f in forms) picked.Add(f);
            if (!folder) { realPlace[forms[0]] = real; return; }
            foreach (var f in forms)
            {
                pickedFolders.Add(f);
                // Saved newest first, the 50 most recent.
                recentFolders.RemoveAll(x => string.Equals(x, f, StringComparison.OrdinalIgnoreCase));
                recentFolders.Insert(0, f);
            }
            if (recentFolders.Count > 50) recentFolders.RemoveRange(50, recentFolders.Count - 50);
            try { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(FoldersFile, JsonSerializer.Serialize(recentFolders)); } catch { }
        }
    }

    // A recovery copy's note of what the user picked, for after a restart: the file it's of is theirs to
    // save then too (see AllowAgain, and FileSafety: PickedSeal). Only for a file picked since the start, or on a
    // share something was picked on. From what's remembered: nothing on disk or the network is touched, so a
    // server that's gone can't hold up the copy. Null if there's nothing to note.
    public static JsonObject PickedNote(string path)
    {
        var f = Form(path);
        if (f == null) return null;
        var files = new List<string>();
        var on = new List<string>();
        lock (gate)
        {
            Load();
            if (picked.Contains(f)) files.Add(f);
            if (files.Count > 0 && realPlace.TryGetValue(f, out var real) && !files.Contains(real, StringComparer.OrdinalIgnoreCase)) files.Add(real);
            foreach (var x in files.Append(f))
                if (ShareOf(x) is string sh && shares.Contains(sh) && !on.Contains(sh, StringComparer.OrdinalIgnoreCase)) on.Add(sh);
        }
        if (files.Count == 0 && on.Count == 0) return null;
        return new JsonObject
        {
            ["files"] = new JsonArray(files.Select(x => (JsonNode)x).ToArray()),
            ["shares"] = new JsonArray(on.Select(x => (JsonNode)x).ToArray()),
        };
    }

    // Whether a yes to that note would allow anything that isn't allowed now. From what's remembered and the paths
    // themselves: nothing on disk or the network is touched, so a server that's gone can't hold up reopening a copy.
    public static bool Forgotten(string path, JsonObject note)
    {
        var f = Form(path);
        if (f == null || !Fits(f, note, out var files, out var on)) return false;
        // (a drive letter Windows has for a share, the user's own: Real allows that share by itself)
        var mapped = f[1] == ':' && new DriveInfo(f[..2]).DriveType == DriveType.Network;
        // (...but not the folder there, if it's one PlanMark stays out of: its real place is judged too, as Allowed does)
        return files.Append(f).Any(x => !Judge(x, true, false)) || (!mapped && files.Append(f).Concat(on).Any(x => !ShareOk(x)));
    }

    // The network shares a note names (see PickedNote).
    public static IEnumerable<string> SharesIn(JsonObject note) => note["shares"] is JsonArray ss ? ss.Select(x => (string)x) : Array.Empty<string>();

    // The copy is reopened after a restart and the user said yes: what its note says was picked is picked again. All of it must
    // fit the copy's own path (that file, its real place, and the shares of those two), or none of it counts.
    // (Nothing is touched here either: a path is judged by its real place when it's used, as always.)
    public static bool AllowAgain(string path, JsonObject note)
    {
        var f = Form(path);
        if (f == null || !Fits(f, note, out var files, out var on)) return false;
        lock (gate)
        {
            Load();
            foreach (var x in files) picked.Add(x);
            if (files.Count > 0) realPlace[files[0]] = files[^1];
            foreach (var sh in on) shares.Add(sh);
        }
        return true;
    }

    static bool Fits(string f, JsonObject note, out List<string> files, out List<string> on)
    {
        files = on = null;
        if (note["files"] is not JsonArray fs || note["shares"] is not JsonArray ss || fs.Count > 2) return false;
        files = fs.Select(x => Form((string)x)).ToList();
        on = ss.Select(x => (string)x).ToList();
        if (files.Contains(null) || (files.Count > 0 && !string.Equals(files[0], f, StringComparison.OrdinalIgnoreCase))) return false;
        var fits = files.Append(f).Select(ShareOf).Where(x => x != null).ToList();
        return on.All(x => x != null && fits.Contains(x, StringComparer.OrdinalIgnoreCase));
    }

    static bool Under(string f, string dir)
    {
        if (string.IsNullOrEmpty(dir)) return false;
        var d = Path.TrimEndingDirectorySeparator(dir);
        var prefix = d.EndsWith('\\') ? d : d + "\\"; // (a drive's top already ends in one: "P:\\")
        return string.Equals(f, d, StringComparison.OrdinalIgnoreCase) || f.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
    }

    // The full path a page-supplied path names, if PlanMark may read (or write) it; else null.
    public static string Allowed(string path, bool write = false, bool folder = false)
    {
        var form = Form(path);
        if (form == null || !ShareOk(form)) return null; // (a network path is refused before it's touched)
        if (!folder && !(write ? Writable : Readable).Contains(Path.GetExtension(form).TrimStart('.')) && !(write && IsXlsx(form))) return null;
        // Judged by its real place (links followed, final names), but handed back as asked: a mapped
        // drive's P:\… stays P:\… (not the \\server\share behind it) for tabs, recents, backups and lists.
        string f;
        try { f = Real(form); } catch { return null; }
        if (f == null || !ShareOk(f)) return null; // a link leading to another server
        // Both the real place and the path as asked must pass: a link in a blocked folder can't be used
        // to reach an allowed file, or be written over there.
        return Judge(f, write, folder) && (string.Equals(f, form, StringComparison.OrdinalIgnoreCase) || Judge(form, write, folder) || SameMapped(form, f)) ? form : null;
    }

    // Why there's nothing to say about a file the page names (fileInfo's null): "refused", it may not be looked at
    // (a share nothing was picked on since PlanMark started, say); else what Look says.
    public static string Why(string path)
    {
        if (Allowed(path) is string p) return Look(p);
        if (Form(path) is string form && ShareOk(form)) try { Real(form); } catch { return "unreachable"; } // (it couldn't be told where it leads)
        return "refused";
    }

    // "there"; "missing", for sure: the disk or share answers, and the file isn't on it; or "unreachable" (a server or
    // drive that's off, or a folder Windows doesn't let this user look in). Only for a path that's allowed.
    public static string Look(string path)
    {
        try { File.GetAttributes(path); return "there"; }
        catch (FileNotFoundException) { return "missing"; }
        catch (DirectoryNotFoundException) { return Directory.Exists(Path.GetPathRoot(path)) ? "missing" : "unreachable"; }
        catch { return "unreachable"; }
    }

    // (the temporary folder by its real name: Windows often gives it with short names, ALICE~1)
    static string movedDir;
    static string MovedDir => movedDir ??= (Real(Path.Combine(Path.GetTempPath(), "PlanMark Moved")) ?? Path.Combine(Path.GetTempPath(), "PlanMark Moved"));

    // A mapped drive's path (P:\…) whose real place is the share behind it (\\server\share\…), with no link
    // in between: the same file, so the drive-letter path needn't pass on its own.
    static bool SameMapped(string form, string real)
    {
        try { return new FileInfo(form).LinkTarget == null && new DirectoryInfo(form).LinkTarget == null && !form.Split('\\').Skip(1).Any(x => x.StartsWith(".")) && (Path.GetPathRoot(form) ?? "") is var r && r.Length >= 2 && r[1] == ':' && new DriveInfo(r).DriveType == DriveType.Network && real.StartsWith(@"\\"); }
        catch { return false; }
    }

    static bool Judge(string f, bool write, bool folder)
    {
        lock (gate)
        {
            Load();
            if (folder) return pickedFolders.Any(d => Under(f, d));
            // (a workbook is written by path only where it was linked)
            if (write && IsXlsx(f)) return linked.Contains(f, StringComparer.OrdinalIgnoreCase);
            if (!(write ? Writable : Readable).Contains(Path.GetExtension(f).TrimStart('.'))) return false;
            if (picked.Contains(f) || pickedFolders.Any(d => Under(f, d))) return true;
        }
        if (Under(f, MovedDir)) return true; // a tab moved between windows
        if (f.Split('\\').Skip(1).Any(s => s.StartsWith("."))) return false;
        var off = new[]
        {
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.Startup), Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup),
        };
        return !off.Any(d => Under(f, d));
    }

    // Web pages opened from PlanMark (a link in a markup, a word looked up): a site not opened before is
    // asked about first, by the app, so a script in the page can't send things out in an address.
    static string SitesFile => Path.Combine(Paths.Roaming, "opened-sites.json");
    public static bool MayOpen(IWin32Window owner, string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || !(u.Scheme is "http" or "https" or "mailto")) return false;
        var site = u.Scheme == "mailto" ? "mail" : u.Host.ToLowerInvariant();
        if (site == "") return false; // a web address with no site in it
        HashSet<string> known;
        try { known = JsonSerializer.Deserialize<HashSet<string>>(File.ReadAllText(SitesFile)) ?? new(); } catch { known = new(); }
        if (known.Contains(site)) return true;
        var open = new TaskDialogButton("Open");
        var never = new TaskDialogVerificationCheckBox(u.Scheme == "mailto" ? "Don't ask again for email" : $"Don't ask again for {site}");
        var page = new TaskDialogPage
        {
            Caption = "PlanMark", Heading = u.Scheme == "mailto" ? "Write an email?" : $"Open {site} in your browser?",
            Text = url.Length > 200 ? url[..200] + "…" : url, Buttons = { open, TaskDialogButton.Cancel }, Verification = never,
        };
        if (TaskDialog.ShowDialog(owner, page) != open) return false;
        if (never.Checked) { known.Add(site); try { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(SitesFile, JsonSerializer.Serialize(known)); } catch { } }
        return true;
    }
}
