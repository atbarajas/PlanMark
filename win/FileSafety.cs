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
    // compare if the page didn't say which), or that can't be looked at just now. True: it's gone for sure, and is
    // only to be made anew, never over one that turns up.
    // expect: { mtime, size }, with sha256: also what's in it. Or { absent: true }: a new file, never over one.
    public static bool CheckUnchanged(string path, JsonNode expect)
    {
        if (expect is not JsonObject ex) return false;
        var absent = Absent(expect);
        if (absent && (File.Exists(path) || Directory.Exists(path))) throw Taken(path);
        if (!absent && (string)ex["sha256"] is string sha && !string.Equals(Sha256(path), sha, StringComparison.OrdinalIgnoreCase))
            throw new HostError($"\"{Path.GetFileName(path)}\" was changed on disk just now (by a coworker or OneDrive), so nothing was written. Save again to choose what to do.");
        var mt = (double?)ex["mtime"]; var sz = (double?)ex["size"];
        if (!absent && (mt == null || sz == null)) return false;
        if (Stamp(path) is not Dictionary<string, object> now)
        {
            if (PathRules.Look(path) == "missing") return true;
            throw new HostError($"PlanMark can't check \"{Path.GetFileName(path)}\" just now, so nothing was written: its folder or drive may be out of reach. Save again in a moment, or use Save As.");
        }
        if (absent) throw Taken(path);
        if (Math.Abs(Convert.ToDouble(now["mtime"]) - mt.Value) <= 1 && Convert.ToDouble(now["size"]) == sz.Value) return false;
        throw Changed(path);
    }

    // What a copy may replace, looked at before its place is compared with the PDF it must leave alone: the file that's
    // there now, or nothing. One that turns up after that (the PDF itself, back on its server) stays as it is.
    public static JsonNode AsNow(string path) => Stamp(path) is Dictionary<string, object> s
        ? new JsonObject { ["mtime"] = Convert.ToDouble(s["mtime"]), ["size"] = Convert.ToDouble(s["size"]) } : new JsonObject { ["absent"] = true };

    static HostError Changed(string path)
    {
        var what = $"\"{Path.GetFileName(path)}\" was changed on disk just now";
        if (string.Equals(Path.GetExtension(path), ".xlsx", StringComparison.OrdinalIgnoreCase)) return new HostError(what + "."); // (a linked workbook: the page reads it again first)
        return new HostError(what + " (by a coworker or OneDrive), so nothing was written. Save again to choose what to do.");
    }

    // Puts a file that's whole on the disk (tmp, beside it) in place of the old one, looking once more at what it replaces.
    // then: what happens between that look and the swap (tests).
    public static void SwapIn(string tmp, string path, JsonNode expect, Action then = null)
    {
        bool gone;
        try { gone = CheckUnchanged(path, expect); }
        catch { try { File.Delete(tmp); } catch { } throw; } // (the file itself wasn't touched)
        then?.Invoke();
        try
        {
            if (gone) New(tmp, path, expect);
            else if (File.Exists(path))
            {
                try { File.Replace(tmp, path, null, true); }
                catch (IOException)
                {
                    // Replace can fail after taking the old file away: then the new one simply goes in.
                    if (!File.Exists(path)) File.Move(tmp, path);
                    else if (CheckUnchanged(path, expect)) New(tmp, path, expect); // (or it was being changed just then)
                    else // e.g. a network drive without Replace
                    {
                        File.Copy(tmp, path, true);
                        File.Delete(tmp);
                    }
                }
            }
            else File.Move(tmp, path);
        }
        catch
        {
            // The temporary copy is the only one left if the file itself is gone: it stays.
            if (File.Exists(path)) { try { File.Delete(tmp); } catch { } }
            throw;
        }
    }

    // Only where there's no file (a move never replaces one): one that came back just now (a sync) stays as it is.
    static void New(string tmp, string path, JsonNode expect)
    {
        try { File.Move(tmp, path); }
        catch (IOException) when (File.Exists(path)) { throw Absent(expect) ? Taken(path) : Changed(path); }
    }

    static bool Absent(JsonNode expect) => expect is JsonObject x && x["absent"] is JsonValue v && v.TryGetValue<bool>(out var yes) && yes;
    static HostError Taken(string path) => new($"There's a file called \"{Path.GetFileName(path)}\" there already, so nothing was written.");
    // (null: it's gone, or can't be read)
    static string Sha256(string path)
    {
        try
        {
            using var f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return Convert.ToHexString(SHA256.HashData(f));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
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
            lock (refused) refused.Remove(id); // (the copy says itself by now where it belongs)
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

    // Made once and never over one that's there: another PlanMark starting at the same time may have made it, and
    // sealed a copy with it already. Only one at a time looks, so a broken key is put right only once too.
    static byte[] SealKey()
    {
        // (Windows can refuse a file for a moment while another PlanMark, or a virus scanner, has it: tried again)
        for (var i = 0; ; i++)
        {
            try { return ReadOrMakeKey(Path.Combine(Paths.Local, "recovery-key")); }
            catch (Exception e) when (i < 8 && (e is IOException or UnauthorizedAccessException)) { Thread.Sleep(25 << Math.Min(i, 4)); }
            catch { return null; }
        }
    }

    static byte[] ReadOrMakeKey(string file)
    {
        byte[] Read()
        {
            try
            {
                using var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var m = new MemoryStream();
                f.CopyTo(m);
                return m.ToArray();
            }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }
        if (Read() is { Length: 32 } key) return key;
        using var one = new Mutex(false, @"Local\PlanMark recovery key");
        try { if (!one.WaitOne(10000)) return null; } catch (AbandonedMutexException) { } // (that one stopped: it's ours now)
        try
        {
            var there = Read();
            if (there is { Length: 32 }) return there;
            Directory.CreateDirectory(Paths.Local);
            if (there != null) File.Delete(file);
            AtomicWrite(file, RandomNumberGenerator.GetBytes(32), over: false); // (refused if it was made meanwhile, under another sign-in to Windows: read the next time round)
            return Read() is { Length: 32 } made ? made : null;
        }
        finally { one.ReleaseMutex(); }
    }

    // What's noted beside a copy, and the app's own note of what was picked. A name that's in it twice doesn't hide
    // the copy (the last one counts), except for the app's own note: then there is none.
    JsonObject Sidecar(string id, out JsonObject picked)
    {
        picked = null;
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(Recovery, id + ".json")));
        if (doc.RootElement.ValueKind != JsonValueKind.Object) return null;
        var meta = new JsonObject();
        var notes = new List<string>();
        foreach (var x in doc.RootElement.EnumerateObject())
            if (x.Name == "picked") notes.Add(x.Value.GetRawText());
            else meta[x.Name] = JsonNode.Parse(x.Value.GetRawText());
        if (notes.Count == 1) picked = JsonNode.Parse(notes[0]) as JsonObject;
        return meta;
    }

    readonly HashSet<string> asked = new(); // (each copy is asked about once)
    readonly HashSet<string> refused = new(); // those the answer was no for, until a newer copy is written
    Task<List<string>> reopening = Task.FromResult(new List<string>());

    // Recovery copies are about to be opened again. Where a file couldn't be saved back to its place by itself (on a
    // network share, until something is picked there), the user is asked, and their yes counts as picking it again.
    // ask: puts the question itself, in a window of the app: that the page says so isn't enough. It gets the files'
    // paths and the network shares a yes opens, all of them, so a long list is asked about in parts: a yes counts
    // only for what was shown. Anything wrong with a copy's note and it isn't asked about; it opens all the same.
    // Gives back the ids of those the answer was no for, also when it was given before: the page can have stopped
    // and started again since, or while the question was up (then this waits for the answer).
    public Task<List<string>> Reopen(IEnumerable<string> ids, Func<Ask, bool> ask) => reopening = ReopenAfter(reopening, ids.ToList(), ask);

    async Task<List<string>> ReopenAfter(Task before, List<string> ids, Func<Ask, bool> ask)
    {
        await Task.Yield(); // (so one that comes while this one asks does wait for it)
        try { await before; } catch { }
        var all = ids.Select(SafeId).Where(x => x.Length > 0).Distinct().ToList();
        var mine = all.Where(asked.Add).ToList();
        // (asked before, and no answer came or it couldn't be written: asked again, also if its share is open by now)
        var looked = await Task.Run(() => mine.Select(id => (Id: id, Again: Unanswered(id), Note: Noted(id, Unanswered(id)))).ToList());
        await Refuse(looked.Where(x => x.Again != null && x.Note.Path == null).Select(x => (x.Id, x.Again)).ToList()); // (and if that can't be: no)
        var found = looked.Where(x => x.Note.Path != null).ToList();
        // Noted with each copy before the question: whatever stops from here on, it's never taken for a yes. One that
        // can't be noted isn't asked about: it's a PDF of its own this time.
        var noted = await Rewrite(found.Select(x => (x.Id, x.Note.Path)), (meta, _) => meta["asking"] = true, keep: true);
        lock (refused) foreach (var x in found.Where(x => !noted.Contains(x.Id))) refused.Add(x.Id);
        found = found.Where(x => noted.Contains(x.Id)).ToList();
        var parts = found.Chunk(AskAtOnce).ToList();
        for (var i = 0; i < parts.Count; i++)
        {
            static List<string> Each(IEnumerable<string> x) => x.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var q = new Ask(Each(parts[i].Select(x => x.Note.Path)), Each(parts[i].SelectMany(x => PathRules.SharesIn(x.Note.Note))), i + 1, parts.Count);
            var yes = false;
            try { yes = ask(q); } catch (Exception e) { Log.Write($"Recovery question: {e.GetType().Name}"); } // (not answered: no)
            if (yes)
            {
                foreach (var x in parts[i]) PathRules.AllowAgain(x.Note.Path, x.Note.Note);
                await Rewrite(parts[i].Select(x => (x.Id, x.Note.Path)), (meta, _) => meta.Remove("asking"), keep: true);
            }
            else await Refuse(parts[i].Select(x => (x.Id, x.Note.Path)).ToList());
        }
        lock (refused) return all.Where(refused.Contains).ToList();
    }

    // No: from now on the copy is a PDF of its own, which mustn't replace the file it came from. Written with the
    // copy before anything else happens, so the answer stays, whatever stops next. If it can't be written, it's
    // kept in mind for this run, and the next start asks again ("asking" is still there then).
    async Task Refuse(List<(string Id, string Path)> those)
    {
        if (those.Count == 0) return;
        lock (refused) foreach (var x in those) refused.Add(x.Id);
        await Rewrite(those, (meta, path) =>
        {
            // (and not the ones it already mustn't replace, as in src/main.js: notOverAlso)
            var before = new[] { meta["notOver"] }.Concat(meta["notOverToo"] as JsonArray ?? new JsonArray()).Select(x => x is JsonValue v && v.TryGetValue<string>(out var s) ? s : null)
                .Where(x => !string.IsNullOrEmpty(x) && !string.Equals(x, path, StringComparison.OrdinalIgnoreCase)).ToList();
            meta["notOver"] = path;
            meta.Remove("notOverToo");
            if (before.Count > 0) meta["notOverToo"] = new JsonArray(before.Select(x => (JsonNode)x).ToArray());
            meta["path"] = null;
            meta["stamp"] = null;
            meta.Remove("asking");
        }, keep: false);
    }

    // Changes what's noted with these copies, if they're still of those files. keep: with the app's own note of what
    // was picked. Gives back the ids of those it was written for.
    async Task<HashSet<string>> Rewrite(IEnumerable<(string Id, string Path)> those, Action<JsonObject, string> change, bool keep)
    {
        var done = new HashSet<string>();
        var list = those.ToList();
        await Queue(() =>
        {
            foreach (var (id, path) in list)
                for (var i = 0; ; i++)
                    try
                    {
                        var meta = Sidecar(id, out var picked);
                        if (meta == null || (string)meta["path"] != path) break;
                        change(meta, path);
                        if (keep && picked != null) meta["picked"] = picked;
                        AtomicWrite(Path.Combine(Recovery, id + ".json"), Encoding.UTF8.GetBytes(meta.ToJsonString()));
                        done.Add(id);
                        break;
                    }
                    // (Windows can refuse a file for a moment while something else has it: tried again)
                    catch (Exception e) when (i < 4 && (e is IOException or UnauthorizedAccessException)) { Thread.Sleep(25 << i); }
                    catch (Exception e) { Log.Write($"Recovery answer: {e.GetType().Name}"); break; }
        });
        return done;
    }

    // The file of a copy that was asked about without an answer that could be written; else null.
    string Unanswered(string id)
    {
        try { return Sidecar(id, out _) is JsonObject meta && meta["asking"] != null ? (string)meta["path"] : null; } catch { return null; }
    }

    public const int AskAtOnce = 6; // (as many as fit on a small screen, also with long paths)
    public record Ask(List<string> Files, List<string> Shares, int Part, int Parts);

    (string Path, JsonObject Note) Noted(string id, string again)
    {
        try
        {
            var meta = Sidecar(id, out var picked);
            if (meta == null || picked == null) return default;
            string path = (string)meta["path"], note = (string)picked["note"], seal = (string)picked["seal"];
            if (path == null || note == null || seal == null) return default;
            if (PickedSeal(id, path, note, File.ReadAllBytes(Path.Combine(Recovery, id + ".pdf"))) is not string right) return default;
            if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(right), Encoding.UTF8.GetBytes(seal))) return default;
            var was = (JsonObject)JsonNode.Parse(note);
            return again != null || PathRules.Forgotten(path, was) ? (path, was) : default;
        }
        catch (Exception e) { Log.Write($"Recovery note: {e.GetType().Name}"); return default; }
    }

    // Written whole to a temporary file of its own and flushed to the disk, then renamed into place:
    // a power cut can't leave a half-written copy in place of a good one.
    public static void AtomicWrite(string path, byte[] data, bool over = true)
    {
        var tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var f = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write))
            {
                f.Write(data, 0, data.Length);
                f.Flush(true);
            }
            File.Move(tmp, path, over);
        }
        catch { try { File.Delete(tmp); } catch { } throw; }
    }

    public void DeleteRecovery(string id)
    {
        id = SafeId(id);
        recoveryIds.Remove(id);
        Queue(() =>
        {
            lock (refused) refused.Remove(id);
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
                if (File.Exists(pdf) && Sidecar(id, out _) is JsonObject meta) // (without the app's own note: see Reopen)
                {
                    // A copy belonging to a PlanMark that's still running (not this one) isn't offered.
                    var pid = (int?)meta["pid"] ?? 0;
                    if (pid != 0 && pid != Environment.ProcessId && Alive(pid)) continue;
                    meta.Remove("asking"); // (the app's own, see Reopen)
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
