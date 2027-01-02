using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PlanMark;

// PlanMark's safety copies, in %LOCALAPPDATA%\PlanMark (as the Mac app keeps them in Application Support):
//  Recovery\<id>.pdf + .json  autosaved copies of documents with unsaved changes
//  Backups\<name> - <hash>\   the file as it was before each save over it (the newest 5, plus the
//                             first of each day for 14 days; at most one per 10 minutes while
//                             only PlanMark has been saving it)
sealed class FileSafety
{
    readonly string root = Paths.Local;
    string Recovery => Path.Combine(root, "Recovery");
    string BackupRoot => Path.Combine(root, "Backups");
    readonly Dictionary<string, DateTime> written = new(StringComparer.OrdinalIgnoreCase); // path → time of our last write
    readonly HashSet<string> recoveryIds = new();

    public static Dictionary<string, object> Stamp(string path)
    {
        try
        {
            var fi = new FileInfo(path);
            if (!fi.Exists) return null;
            return new() { ["mtime"] = Math.Round((double)new DateTimeOffset(fi.LastWriteTimeUtc).ToUnixTimeMilliseconds()), ["size"] = fi.Length };
        }
        catch { return null; }
    }

    // Refuses to write over a file that isn't the version the page expects to replace any more (nothing to
    // compare if the page didn't say which).
    public static void CheckUnchanged(string path, JsonNode expect)
    {
        if (expect is not JsonObject ex || Stamp(path) is not Dictionary<string, object> now) return;
        var mt = (double?)ex["mtime"]; var sz = (double?)ex["size"];
        if (mt == null || sz == null || (Math.Abs(Convert.ToDouble(now["mtime"]) - mt.Value) <= 1 && Convert.ToDouble(now["size"]) == sz.Value)) return;
        var what = $"\"{Path.GetFileName(path)}\" was changed on disk just now";
        if (string.Equals(Path.GetExtension(path), ".xlsx", StringComparison.OrdinalIgnoreCase)) throw new HostError(what + "."); // (a linked workbook: the page reads it again first)
        throw new HostError(what + " (by a coworker or OneDrive), so nothing was written. Save again to choose what to do.");
    }

    static DateTime? ModDate(string path) { try { return File.Exists(path) ? File.GetLastWriteTimeUtc(path) : null; } catch { return null; } }

    public void NoteWritten(string path) { if (ModDate(path) is DateTime d) written[Canon(path)] = d; }

    // ---------- backups ----------

    static readonly object backupGate = new(); // backing up and pruning never at once
    static string Canon(string path) { try { return Path.GetFullPath(path); } catch { return path; } } // C:/x and C:\x are one file

    string BackupDir(string path)
    {
        path = Canon(path);
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(path.ToLowerInvariant()))).ToLowerInvariant()[..10];
        return Path.Combine(BackupRoot, $"{Path.GetFileNameWithoutExtension(path)} - {hash}");
    }

    public record Backup(string Path, DateTime Date, long Size);

    public List<Backup> Backups(string path)
    {
        var dir = BackupDir(path);
        if (!Directory.Exists(dir)) return new();
        return new DirectoryInfo(dir).GetFiles()
            .Where(f => f.Name != "source.txt" && !f.Name.StartsWith("."))
            .Where(f => !f.Name.EndsWith(".tmp", StringComparison.OrdinalIgnoreCase))
            .Select(f => new Backup(f.FullName, f.LastWriteTimeUtc, f.Length)) // UTC: no jump at a clock change
            .OrderByDescending(b => b.Date).ToList();
    }

    public void BackUp(string path, bool force)
    {
        path = Canon(path);
        if (!File.Exists(path)) return;
        lock (backupGate)
        {
            var have = Backups(path);
            var ours = written.TryGetValue(path, out var w) && ModDate(path) == w;
            if (have.Count > 0 && ours && !force && (DateTime.UtcNow - have[0].Date).TotalSeconds < 600) return;
            string tmp = null;
            try
            {
                var dir = BackupDir(path);
                Directory.CreateDirectory(dir);
                File.WriteAllText(Path.Combine(dir, "source.txt"), path);
                var stem = $"{Path.GetFileNameWithoutExtension(path)} {DateTime.Now:yyyy-MM-dd HH.mm.ss}";
                var dest = Path.Combine(dir, stem + Path.GetExtension(path));
                for (var k = 2; File.Exists(dest); k++) dest = Path.Combine(dir, $"{stem} ({k}){Path.GetExtension(path)}"); // two in one second
                // Copied whole to a temporary name, on disk, then renamed: a full disk or a failed copy
                // never leaves a damaged file looking like a good previous version.
                tmp = Path.Combine(dir, "." + Guid.NewGuid().ToString("N") + ".tmp");
                using (var src = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var dst = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write))
                {
                    src.CopyTo(dst);
                    dst.Flush(true);
                }
                File.Move(tmp, dest);
                tmp = null;
                File.SetLastWriteTimeUtc(dest, DateTime.UtcNow); // dated when the backup was made
                Prune(Backups(path));
            }
            catch (Exception e) { Log.Write($"Backup of {path} failed: {e.Message}"); }
            finally { if (tmp != null) try { File.Delete(tmp); } catch { } }
        }
    }

    static void Prune(List<Backup> have)
    {
        var keep = new HashSet<string>(have.Take(5).Select(b => b.Path));
        var days = new HashSet<string>();
        foreach (var b in Enumerable.Reverse(have))
            if ((DateTime.UtcNow - b.Date).TotalDays < 14 && days.Add(b.Date.ToLocalTime().ToString("yyyy-MM-dd"))) keep.Add(b.Path); // first of each (local) day
        foreach (var b in have.Where(b => !keep.Contains(b.Path))) try { File.Delete(b.Path); } catch { }
    }

    public void PruneAllBackups()
    {
        Task.Run(() =>
        {
            if (!Directory.Exists(BackupRoot)) return;
            foreach (var dir in Directory.GetDirectories(BackupRoot))
            {
                try
                {
                    var src = File.ReadAllText(Path.Combine(dir, "source.txt"));
                    lock (backupGate) Prune(Backups(src));
                }
                catch { }
            }
        });
    }

    // ---------- recovery copies ----------

    static string SafeId(string id) => new string(id.Where(c => char.IsLetterOrDigit(c) || c == '-' || c == '_').Take(64).ToArray());

    // Recovery copies are written and deleted in the background (see "recoverySave"), one after
    // another in the order they were asked for, as the Mac app does: a deletion never overtakes a
    // copy still being written, and quitting waits for them all. recoveryIds is only touched on the
    // window's thread, when each one is asked for.
    readonly object recoveryGate = new();
    Task recoveryChain = Task.CompletedTask;

    Task Queue(Action work)
    {
        lock (recoveryGate)
            return recoveryChain = recoveryChain.ContinueWith(_ => work(), CancellationToken.None, TaskContinuationOptions.None, TaskScheduler.Default);
    }

    public Task SaveRecovery(string id, string base64, JsonObject meta)
    {
        id = SafeId(id);
        if (id.Length == 0) return Task.CompletedTask;
        recoveryIds.Add(id); // (now: quitting while it's being written still deletes it)
        meta["pid"] = Environment.ProcessId; // whose copy it is: another PlanMark that's still running isn't "crashed"
        // What the user picked, kept for after a restart. Only the app says so: the page's own word isn't taken.
        meta = (JsonObject)meta.DeepClone();
        meta.Remove("picked");
        var file = meta["path"] is JsonValue at && at.TryGetValue<string>(out var p) ? p : null;
        var note = PathRules.PickedNote(file)?.ToJsonString();
        return Queue(() =>
        {
            byte[] data;
            try { data = Convert.FromBase64String(base64); } catch { throw new HostError("No data"); }
            if (note != null && PickedSeal(id, file, note, data) is string seal) meta["picked"] = new JsonObject { ["note"] = note, ["seal"] = seal };
            var json = Encoding.UTF8.GetBytes(meta.ToJsonString());
            Directory.CreateDirectory(Recovery);
            string pdf = Path.Combine(Recovery, id + ".pdf"), info = Path.Combine(Recovery, id + ".json");
            // A document's first copy: what it is goes first, so a stop between the two can't leave a PDF
            // nobody finds. After that the PDF first: the date never says more than the PDF has.
            if (!File.Exists(info)) AtomicWrite(info, json);
            AtomicWrite(pdf, data);
            AtomicWrite(info, json);
        });
    }

    // The note of what was picked counts only as the app wrote it, and only for the copy it was written with: its
    // id, its file and the PDF itself go into the seal, made with a key that stays in PlanMark's own folder. Null
    // without a key: then there's no note, and the file is picked again by hand.
    static string PickedSeal(string id, string path, string note, byte[] pdf)
    {
        if (SealKey() is not byte[] key) return null;
        var what = JsonSerializer.Serialize(new[] { id, path, note, Convert.ToHexString(SHA256.HashData(pdf)) });
        return Convert.ToHexString(HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(what)));
    }

    static byte[] SealKey()
    {
        var file = Path.Combine(Paths.Local, "recovery-key");
        try
        {
            for (var i = 0; i < 2; i++)
            {
                try { if (File.ReadAllBytes(file) is { Length: 32 } key) return key; } catch (FileNotFoundException) { } catch (DirectoryNotFoundException) { }
                Directory.CreateDirectory(Paths.Local);
                AtomicWrite(file, RandomNumberGenerator.GetBytes(32)); // (then read back: another PlanMark may have made one too)
            }
        }
        catch { }
        return null;
    }

    // The page has read a recovery copy to open it again: the file it's of can be saved as before the restart, also
    // on a network share. Anything wrong with the note, and nothing is allowed by it; the copy opens all the same.
    public void Reopened(string id, byte[] pdf)
    {
        try
        {
            var meta = (JsonObject)JsonNode.Parse(File.ReadAllText(Path.Combine(Recovery, SafeId(id) + ".json")));
            if (meta["picked"] is not JsonObject picked) return;
            string path = (string)meta["path"], note = (string)picked["note"], seal = (string)picked["seal"];
            if (path == null || note == null || seal == null || PickedSeal(id, path, note, pdf) is not string mine) return;
            if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(mine), Encoding.UTF8.GetBytes(seal))) return;
            PathRules.AllowAgain(path, (JsonObject)JsonNode.Parse(note));
        }
        catch (Exception e) { Log.Write($"Recovery note: {e.GetType().Name}"); }
    }

    // Written whole to a temporary file of its own and flushed to the disk, then renamed into place:
    // a power cut can't leave a half-written copy in place of a good one.
    public static void AtomicWrite(string path, byte[] data)
    {
        var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var f = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write))
            {
                f.Write(data, 0, data.Length);
                f.Flush(true);
            }
            File.Move(tmp, path, true);
        }
        catch { try { File.Delete(tmp); } catch { } throw; }
    }

    public void DeleteRecovery(string id)
    {
        id = SafeId(id);
        recoveryIds.Remove(id);
        Queue(() =>
        {
            try { File.Delete(Path.Combine(Recovery, id + ".pdf")); } catch { }
            try { File.Delete(Path.Combine(Recovery, id + ".json")); } catch { }
        });
    }

    // (on quitting: waits for copies still being written, and for their deletion)
    public void DiscardRecoveryFromThisRun()
    {
        foreach (var id in recoveryIds.ToList()) DeleteRecovery(id);
        Task last;
        lock (recoveryGate) last = recoveryChain;
        try { last.Wait(); } catch { }
    }

    public record RecoveryItem(string Id, string Path, JsonObject Meta);

    static bool Alive(int pid)
    {
        try { using var p = System.Diagnostics.Process.GetProcessById(pid); return !p.HasExited && p.ProcessName.StartsWith("PlanMark", StringComparison.OrdinalIgnoreCase); }
        catch { return false; }
    }

    // PlanMark stopped in the middle of writing a copy: the unfinished file it leaves is of no use and holds
    // a drawing. (Not a new one: another PlanMark may be writing it.)
    void ClearUnfinished() => Queue(() =>
    {
        foreach (var f in Directory.GetFiles(Recovery, "*.tmp"))
            try { if ((DateTime.UtcNow - File.GetLastWriteTimeUtc(f)).TotalMinutes > 10) File.Delete(f); } catch { }
    });

    public List<RecoveryItem> RecoveryList()
    {
        if (!Directory.Exists(Recovery)) return new();
        ClearUnfinished();
        var list = new List<RecoveryItem>();
        foreach (var j in Directory.GetFiles(Recovery, "*.json").OrderBy(x => Path.GetFileName(x), StringComparer.Ordinal))
        {
            var id = Path.GetFileNameWithoutExtension(j);
            var pdf = Path.Combine(Recovery, id + ".pdf");
            try
            {
                if (File.Exists(pdf) && JsonNode.Parse(File.ReadAllText(j)) is JsonObject meta)
                {
                    // A copy belonging to a PlanMark that's still running (not this one) isn't offered.
                    var pid = (int?)meta["pid"] ?? 0;
                    if (pid != 0 && pid != Environment.ProcessId && Alive(pid)) continue;
                    meta.Remove("picked"); // (the app's own: see Reopened)
                    list.Add(new(id, pdf, meta));
                }
            }
            catch { }
        }
        return list;
    }
}

// Recently opened and saved files (the start screen's list and File › Open Recent).
sealed class Recents
{
    static string FilePath => Path.Combine(Paths.Roaming, "recent.json");
    List<string> items;

    List<string> Load()
    {
        if (items != null) return items;
        try { items = JsonSerializer.Deserialize<List<string>>(File.ReadAllText(FilePath)) ?? new(); } catch { items = new(); }
        return items;
    }

    public void Add(string path)
    {
        var l = Load();
        l.RemoveAll(p => string.Equals(p, path, StringComparison.OrdinalIgnoreCase));
        l.Insert(0, path);
        if (l.Count > 20) l.RemoveRange(20, l.Count - 20);
        SaveList();
        Native.AddToRecentDocs(path);
    }

    public void Remove(string path) { Load().RemoveAll(p => string.Equals(p, path, StringComparison.OrdinalIgnoreCase)); SaveList(); }
    public void Clear() { Load().Clear(); SaveList(); }

    public List<string> List() => Load().Where(p => AppHost.OpenTypes.Contains(Path.GetExtension(p).TrimStart('.').ToLowerInvariant()) && File.Exists(p)).ToList();

    void SaveList()
    {
        try { Directory.CreateDirectory(Paths.Roaming); File.WriteAllText(FilePath, JsonSerializer.Serialize(items)); } catch { }
    }
}
