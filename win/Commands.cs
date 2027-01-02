using System.Text.Json;
using System.Text.Json.Nodes;

namespace PlanMark;

// What the page asks of the app: the same commands, with the same answers, as the Mac app
// (mac/main.swift, userContentController). Each returns the reply's result; a HostError is the
// error message the page shows.
static class Commands
{
    static string S(JsonObject b, string k, string def = null) => b[k] is JsonValue v && v.TryGetValue<string>(out var s) ? s : def;
    static bool B(JsonObject b, string k, bool def = false) => b[k] is JsonValue v && v.TryGetValue<bool>(out var x) ? x : def;
    static int I(JsonObject b, string k, int def = 0) =>
        b[k] is JsonValue v ? (v.TryGetValue<int>(out var x) ? x : v.TryGetValue<double>(out var dbl) ? (int)dbl : def) : def;
    static double D(JsonObject b, string k, double def = 0) =>
        b[k] is JsonValue v ? (v.TryGetValue<double>(out var x) ? x : v.TryGetValue<int>(out var i) ? i : def) : def;
    static byte[] Bytes(JsonObject b, string k)
    {
        var s = S(b, k);
        if (string.IsNullOrEmpty(s)) return null;
        try { return Convert.FromBase64String(s); } catch { return null; }
    }
    public static JsonNode J(object o) => o == null ? null : JsonSerializer.SerializeToNode(o, o.GetType());

    static JsonObject FileRef(AppHost app, string path) =>
        new() { ["token"] = app.Tokens.Register(path), ["name"] = Path.GetFileName(path), ["path"] = path };

    public static async Task<JsonNode> Run(DocForm doc, JsonObject b)
    {
        var app = doc.App;
        var cmd = S(b, "cmd") ?? "";
        switch (cmd)
        {
            case "ready":
                doc.Ready = true;
                app.PageReady(doc);
                var opens = doc.Opens.ToList();
                doc.Opens.Clear();
                foreach (var (moved, heard) in opens) _ = doc.DeliverTo(moved, heard);
                return true;

            case "menuChecks":
                if (b["checks"] is JsonObject chk) doc.Menus.SetChecks(chk);
                return true;

            case "menuTools":
                if (b["cats"] is JsonArray cats) app.ToolsChanged((JsonArray)cats.DeepClone());
                return true;

            // PlanMark's own title bar (DocForm): moving the window, its buttons, the menus.
            case "dragWindow":
                Native.DragWindow(doc.Handle); // from maximized, Windows restores it under the pointer
                return true;

            case "winButton":
                switch (S(b, "name"))
                {
                    case "min": doc.WindowState = FormWindowState.Minimized; break;
                    case "max": doc.WindowState = doc.WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized; break;
                    case "close": doc.BeginInvoke(() => doc.Close()); break;
                }
                return true;

            case "menu":
                doc.Menus.ShowAt(S(b, "name") ?? "", D(b, "x"), D(b, "y"));
                return true;

            case "menuClose":
                doc.Menus.CloseMenus();
                return true;

            case "frameState":
                doc.FrameToPage(true);
                return true;

            case "winCommand": // keys the page passes to the window: Ctrl+Shift+W, F11
                var name = S(b, "name");
                if (name == "closeWindow") doc.BeginInvoke(() => doc.Close());
                else if (name == "fullScreen") doc.ToggleFullScreen();
                return true;

            case "windowAt":
            {
                var at = app.DocAt(Native.DragPoint(), doc);
                return at?.Id;
            }

            case "moveTab":
            {
                // A tab dragged out of a window: its document opens in the window it was let go over, or
                // (newOk) in a new window there. One with unsaved changes comes as data and stays unsaved.
                var f = new JsonObject { ["name"] = S(b, "name", "Untitled.pdf") };
                var path = S(b, "path");
                if (!string.IsNullOrEmpty(path)) f["path"] = path;
                var pt = Native.DragPoint();
                var to = b["to"] is JsonValue tv && tv.TryGetValue<int>(out var tid) ? app.Docs.FirstOrDefault(x => x.Id == tid) : null;
                var target = to ?? (b["x"] != null ? app.DocAt(pt, doc) : null);
                if (target == null && !B(b, "newOk")) return null;
                var data = Bytes(b, "data");
                if (data != null)
                {
                    var dir = Path.Combine(Path.GetTempPath(), "PlanMark Moved");
                    Directory.CreateDirectory(dir);
                    var tmp = Path.Combine(dir, Guid.NewGuid() + ".pdf");
                    File.WriteAllBytes(tmp, data);
                    f["token"] = app.Tokens.Register(tmp);
                    f["temp"] = tmp;
                }
                else if (!string.IsNullOrEmpty(path) && PathRules.Allowed(path) is string mp && File.Exists(mp)) f["token"] = app.Tokens.Register(mp);
                else throw new HostError("Couldn't find the document to move.");
                if (b["dirty"] != null) f["dirty"] = B(b, "dirty");
                if (b["stamp"] is JsonObject st) f["stamp"] = st.DeepClone();
                if (b["notAllowed"] is JsonArray no) f["notAllowed"] = no.DeepClone(); // (what its signature doesn't allow)
                if (b["notOver"] is JsonArray off) f["notOver"] = off.DeepClone(); // (the files it mustn't be saved over)
                if (target != null)
                {
                    // Answered once it's open there, or couldn't be: until then the page keeps it.
                    var there = target.Deliver(f);
                    target.Activate();
                    return await there ? "moved" : "stayed";
                }
                return await app.MakeDoc(b["x"] != null ? pt : null).Deliver(f) ? "new" : "stayed";
            }

            case "closeWindow": // its last tab was moved to another window
                if (app.Docs.Count > 1) doc.BeginInvoke(doc.CloseQuietly);
                return true;

            case "dirty":
                doc.SetDirty(B(b, "value"), S(b, "title", "PlanMark"), S(b, "path"));
                return true;

            case "open":
            {
                var multiple = B(b, "multiple");
                var types = b["types"] is JsonArray ta ? ta.Select(x => x?.GetValue<string>()).Where(x => x != null).ToArray() : new[] { "pdf" };
                var paths = Dialogs.Open(doc, types, multiple);
                if (paths == null || paths.Length == 0) return null;
                foreach (var p in paths) app.Recents.Add(p);
                if (B(b, "link")) foreach (var p in paths) PathRules.Link(p); // a workbook for an Excel link: written by path from now on
                return multiple ? new JsonArray(paths.Select(p => (JsonNode)FileRef(app, p)).ToArray()) : FileRef(app, paths[0]);
            }

            case "save":
            {
                var data = Bytes(b, "data") ?? throw new HostError("No data to save");
                var path = S(b, "path");
                if (!string.IsNullOrEmpty(path))
                {
                    path = PathRules.Allowed(path, write: true) ?? throw new HostError(PathRules.Refused);
                    // The version the page expects to replace: if the file changed since (a sync landed
                    // just now), nothing is written. (Looked at again in Write, right before the swap.)
                    FileSafety.CheckUnchanged(path, b["expect"]);
                    app.Files.BackUp(path, B(b, "forceBackup"));
                    app.Recents.Add(path);
                    return Write(app, data, path, b["expect"]);
                }
                var to = Dialogs.SaveAs(doc, S(b, "name", "Untitled.pdf"), "pdf", S(b, "dir"));
                if (to == null) return null;
                // keep: the signed PDF this is a copy of, which mustn't be replaced by it (also picked by another
                // way to the same file: a short name, a link, a mapped drive).
                // keepToo: others it came from before that one.
                var same = new[] { S(b, "keep") }.Concat((b["keepToo"] as JsonArray ?? new JsonArray()).Select(x => (string)x)).Select(x => PathRules.SameFile(to, x)).ToList();
                if (same.Contains(PathRules.Same.Yes))
                    throw new HostError($"“{Path.GetFileName(to)}” is the signed PDF itself, so the copy wasn't saved over it. Give the copy another name.");
                if (same.Contains(PathRules.Same.Unsure))
                    throw new HostError($"PlanMark can't tell if “{Path.GetFileName(to)}” is the PDF this copy was made from, so it wasn't replaced. Give the copy another name.");
                app.Recents.Add(to);
                return Write(app, data, to);
            }

            case "recents":
                return J(app.Recents.List().Take(50).Select(p => new Dictionary<string, object>
                {
                    ["name"] = Path.GetFileName(p), ["path"] = p, ["folder"] = Path.GetFileName(Path.GetDirectoryName(p) ?? ""),
                }).ToList());

            case "openRecent": // only a file on the recent list
                var rp = S(b, "path");
                // (or a pinned one, by the same rule as any path the page names: a pinned file can drop off
                // the recent list, and one moved or deleted is taken off it; clicked, nothing happened)
                var known = rp == null ? null : app.Recents.List().FirstOrDefault(p => string.Equals(p, rp, StringComparison.OrdinalIgnoreCase)) ?? PathRules.Allowed(rp);
                if (known == null) return false; // (not a file the page may name)
                // The answer is what the open itself did (one look at the file, made as it's opened):
                // true, sent to this window to open; "missing", not there (said so, and taken off the
                // list); "elsewhere", opened some other way. Only true means this page hears back.
                var opened = new TaskCompletionSource<string>();
                doc.BeginInvoke(() =>
                {
                    try { opened.SetResult(app.OpenRecent(known, doc)); }
                    catch (Exception e) { opened.SetException(e); }
                });
                var how = await opened.Task;
                if (how == "sent") return true;
                return how;

            case "reveal": // File › Show in File Explorer: the open PDF's file, selected in its folder
            {
                // (by the same rule as any path the page names; false if it isn't there any more)
                var vp = S(b, "path");
                var vk = vp == null ? null : app.Recents.List().FirstOrDefault(p => string.Equals(p, vp, StringComparison.OrdinalIgnoreCase)) ?? PathRules.Allowed(vp);
                return vk != null && File.Exists(vk) && Shell.Reveal(vk);
            }

            case "saveFile":
            {
                var data = Bytes(b, "data") ?? throw new HostError("No data to save");
                var path = S(b, "path");
                if (!string.IsNullOrEmpty(path))
                {
                    var to0 = PathRules.Allowed(path, write: true) ?? throw new HostError(PathRules.Refused);
                    if (string.Equals(Path.GetExtension(to0), ".xlsx", StringComparison.OrdinalIgnoreCase))
                    {
                        // A linked workbook: not while Excel has it open, and only if it's still the version
                        // the page read (saved in Excel or synced just now: the page reads it again first).
                        if (PathRules.ExcelHasOpen(to0)) throw new HostError($"\"{Path.GetFileName(to0)}\" is open in Excel.");
                        FileSafety.CheckUnchanged(to0, b["expect"]);
                        return Write(app, data, to0, b["expect"]);
                    }
                    return Write(app, data, to0, b["expect"]); // (a drawing set says which version it may replace)
                }
                var ext = S(b, "ext", "csv");
                var to = Dialogs.SaveAs(doc, S(b, "name", "export." + ext), ext, S(b, "dir"));
                if (to != null && B(b, "link")) PathRules.Link(to); // an Excel link's workbook: written by path from now on
                return to == null ? null : Write(app, data, to);
            }

            case "exportImages":
                return await ImageExport.Run(doc, b);

            case "aiInfo": // Settings › AI apps
                return app.Mcp?.Info();

            case "aiWrite":
            {
                await Task.Yield(); // (the question is asked after the page's message has been taken in)
                // Changing another app's settings is asked here, by the app, not by the page.
                var yes = new TaskDialogButton("Change Settings");
                var page = new TaskDialogPage
                {
                    Caption = "PlanMark", Heading = "Connect PlanMark to Claude?",
                    Text = $"PlanMark will change Claude's settings file so Claude can start PlanMark's AI connection ({McpFiles.ClaudeConfig}). Nothing else in it changes, and the old one is kept beside it.",
                    Buttons = { yes, TaskDialogButton.Cancel },
                };
                if (TaskDialog.ShowDialog(doc, page) != yes) throw new HostError("Cancelled");
                app.Mcp.Write(S(b, "app"), S(b, "text") ?? "");
                return true;
            }

            case "aiTest":
                return await app.Mcp.SelfTest();

            case "fileInfo":
            {
                if (PathRules.Allowed(S(b, "path", "")) is not string ip) return null;
                var st = FileSafety.Stamp(ip);
                // (a linked workbook: whether Excel has it open, so PlanMark waits before writing it)
                if (st != null && string.Equals(Path.GetExtension(ip), ".xlsx", StringComparison.OrdinalIgnoreCase)) st["excelOpen"] = PathRules.ExcelHasOpen(ip);
                return J(st);
            }

            case "fileWhy": // fileInfo had nothing to say: "missing", "unreachable", "refused" (or "there", by now)
                return PathRules.Why(S(b, "path", ""));

            case "sessionIO": // live sessions: list, read, append or write files in a "<file>.planmark-session" folder
            {
                var op = S(b, "op", "");
                // The path's real place (a full path, no "..") must be in a "<file>.planmark-session"
                // folder, holding only the session's own files (.json, .jsonl).
                var raw = S(b, "path", "").Replace('/', '\\');
                string path = null;
                if (raw.Length > 2 && raw[2..].Contains(':')) throw new HostError("Live sessions only use their own .planmark-session folder.");
                // (a network path only on a share the user picked a file on: checked before it's touched)
                try { if (!raw.Split('\\').Any(s => s == ".." || s == ".") && ((raw.StartsWith(@"\\") && PathRules.ShareOk(raw)) || System.Text.RegularExpressions.Regex.IsMatch(raw, @"^[A-Za-z]:\\"))) path = PathRules.Real(Path.GetFullPath(raw)); } catch { path = null; }
                if (path != null && !PathRules.ShareOk(path)) path = null; // (links followed: still on that share)
                var parts = path?.TrimEnd('\\').Split('\\') ?? Array.Empty<string>();
                var at = Array.FindIndex(parts, p => p.EndsWith(".planmark-session", StringComparison.OrdinalIgnoreCase));
                if (path == null || at < 1 || raw.StartsWith(@"\\?\") || raw.StartsWith(@"\\.\") || path[2..].Contains(':')
                    || (op != "list" && !(Path.GetExtension(path).Equals(".json", StringComparison.OrdinalIgnoreCase) || Path.GetExtension(path).Equals(".jsonl", StringComparison.OrdinalIgnoreCase)))
                    || (new FileInfo(path).Exists && new FileInfo(path).LinkTarget != null) || (Directory.Exists(path) && new DirectoryInfo(path).LinkTarget != null))
                    throw new HostError("Live sessions only use their own .planmark-session folder.");
                // The PDF the session folder belongs to must be one PlanMark may open (by the same rules as
                // any file), and nothing below the session folder may be hidden.
                {
                    var rawParts = raw.TrimEnd('\\').Split('\\');
                    var ra = Array.FindIndex(rawParts, p => p.EndsWith(".planmark-session", StringComparison.OrdinalIgnoreCase));
                    var pdf = ra < 1 ? null : string.Join('\\', rawParts[..ra].Append(rawParts[ra][..^".planmark-session".Length]));
                    // (and the PDF where the folder really is, links followed: both must be fine)
                    var realPdf = string.Join('\\', parts[..at].Append(parts[at][..^".planmark-session".Length]));
                    var linked = false;
                    for (var i = ra; i < rawParts.Length && !linked; i++)
                    {
                        var p = string.Join('\\', rawParts[..(i + 1)]);
                        try { linked = new FileInfo(p).LinkTarget != null || new DirectoryInfo(p).LinkTarget != null; } catch { linked = true; }
                    }
                    if (pdf == null || linked || PathRules.Allowed(pdf) == null || PathRules.Allowed(realPdf) == null
                        || parts.Skip(at).Any(p => p.StartsWith(".")) || rawParts.Skip(ra).Any(p => p.StartsWith(".")))
                        throw new HostError("Live sessions only use their own .planmark-session folder, next to a PDF PlanMark can open.");
                }
                var text = S(b, "text", "") ?? "";
                var from = Math.Max(0, (long)D(b, "from", 0));
                return await Task.Run<JsonNode>(() =>
                {
                    switch (op)
                    {
                        case "list":
                        {
                            if (!Directory.Exists(path)) return null;
                            var arr = new JsonArray();
                            foreach (var e in new DirectoryInfo(path).EnumerateFileSystemInfos().OrderBy(e => e.Name, StringComparer.Ordinal))
                                arr.Add(new JsonObject { ["name"] = e.Name, ["dir"] = e is DirectoryInfo, ["size"] = e is FileInfo fi ? fi.Length : 0, ["mtime"] = new DateTimeOffset(e.LastWriteTimeUtc).ToUnixTimeMilliseconds() / 1000.0 });
                            return arr;
                        }
                        case "read":
                        {
                            // A piece of at most 2 MB from `from`, ending at its last line end: the text, and
                            // the exact byte offset reached (next), whether there's more, or that the file is
                            // now shorter than `from` (reset: read it again from the start).
                            if (!File.Exists(path)) return null;
                            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                            var size = fs.Length;
                            if (Path.GetExtension(path).Equals(".json", StringComparison.OrdinalIgnoreCase))
                            {
                                // session.json: read whole (it's small, and needn't end with a line end).
                                var whole = new byte[(int)Math.Min(size, 2 << 20)];
                                var got = 0;
                                while (got < whole.Length) { var k = fs.Read(whole, got, whole.Length - got); if (k <= 0) break; got += k; }
                                return new JsonObject { ["text"] = System.Text.Encoding.UTF8.GetString(whole, 0, got), ["size"] = size };
                            }
                            if (from > size) return new JsonObject { ["reset"] = true, ["size"] = size };
                            fs.Seek(from, SeekOrigin.Begin);
                            const int piece = 2 << 20;
                            var buf = new byte[(int)Math.Min(piece, size - from)];
                            var n = 0;
                            while (n < buf.Length) { var k = fs.Read(buf, n, buf.Length - n); if (k <= 0) break; n += k; }
                            var nl = Array.LastIndexOf(buf, (byte)'\n', Math.Max(0, n - 1), n);
                            if (nl >= 0) return new JsonObject { ["text"] = System.Text.Encoding.UTF8.GetString(buf, 0, nl + 1), ["next"] = from + nl + 1, ["more"] = from + nl + 1 < size, ["size"] = size };
                            if (n >= piece) return new JsonObject { ["text"] = "", ["next"] = from + n, ["more"] = true, ["size"] = size }; // no line is that long: skipped
                            return new JsonObject { ["text"] = "", ["next"] = from, ["more"] = false, ["size"] = size }; // a line still being written
                        }
                        case "append":
                        case "write":
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(path));
                            var bytes = new System.Text.UTF8Encoding(false).GetBytes(text);
                            // OneDrive or an antivirus can hold the file a moment: tried again for a few seconds.
                            static void Retry(Action a) { for (var i = 0; ; i++) { try { a(); return; } catch (IOException) when (i < 20) { Thread.Sleep(150); } } }
                            if (op == "append")
                                Retry(() => { using var fs = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete); fs.Write(bytes); fs.Flush(true); });
                            else
                            {
                                // A new temporary file of its own (CreateNew: never one already there, a link
                                // included), then swapped in; removed if anything fails.
                                var tmp = Path.Combine(Path.GetDirectoryName(path), $".{Path.GetFileName(path)}.{Guid.NewGuid():N}.tmp");
                                try
                                {
                                    using (var fs = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { fs.Write(bytes); fs.Flush(true); }
                                    Retry(() => File.Move(tmp, path, true));
                                }
                                catch { try { File.Delete(tmp); } catch { } throw; }
                            }
                            return new JsonObject { ["size"] = new FileInfo(path).Length };
                        }
                        default: throw new HostError("Unknown session operation");
                    }
                });
            }

            case "pickFolder": // a folder for batch jobs
            {
                var dir = Dialogs.Folder(doc, S(b, "message", "Choose a folder"));
                return dir == null ? null : new JsonObject { ["path"] = dir, ["name"] = Path.GetFileName(dir.TrimEnd('\\')) };
            }

            case "listFolder": // the PDFs in a folder (and its subfolders, if asked)
            {
                var root = PathRules.Allowed(S(b, "path", ""), folder: true);
                if (root == null) return new JsonArray();
                var deep = B(b, "recursive");
                return await Task.Run(() =>
                {
                    var arr = new JsonArray();
                    if (!Directory.Exists(root)) return (JsonNode)arr;
                    foreach (var (f, size) in PathRules.Pdfs(root, deep).Take(20_000)) // a sane limit for one batch
                        arr.Add(new JsonObject { ["path"] = f, ["name"] = Path.GetFileName(f), ["size"] = size });
                    return arr;
                });
            }

            case "openLog":
                try
                {
                    Directory.CreateDirectory(Paths.Local);
                    File.AppendAllText(Path.Combine(Paths.Local, "open-times.log"), S(b, "line", "") + "\r\n");
                }
                catch { }
                return true;

            case "recoverySave":
            {
                // (decoded and written in the background: a big drawing set's copy took long enough
                // to make a zoom or scroll going on at the time stop for a moment)
                var b64 = S(b, "data");
                var id = S(b, "id");
                if (string.IsNullOrEmpty(b64) || id == null) throw new HostError("No data");
                await app.Files.SaveRecovery(id, b64, b["meta"] as JsonObject ?? new JsonObject());
                return true;
            }

            case "recoveryDelete":
                app.Files.DeleteRecovery(S(b, "id", ""));
                return true;

            case "recoveryReopen": // before recovery copies are opened again (Windows only: the Mac has no rule for network shares)
            {
                await Task.Yield(); // (the question is asked after the page's message has been taken in)
                var ids = (b["ids"] as JsonArray ?? new JsonArray()).Select(x => x is JsonValue v && v.TryGetValue<string>(out var s) ? s : "");
                var no = await app.Files.Reopen(ids, q =>
                {
                    // Asked here, by the app, not by the page. Everything a yes allows is named.
                    var one = q.Files.Count == 1;
                    var yes = new TaskDialogButton("Save Back There");
                    var ask = new TaskDialogPage
                    {
                        Caption = q.Parts > 1 ? $"PlanMark ({q.Part} of {q.Parts})" : "PlanMark", SizeToContent = true,
                        Heading = one ? "Save the recovered PDF back where it was?" : "Save the recovered PDFs back where they were?",
                        Text = $"PlanMark stopped while {(one ? "this PDF was" : "these PDFs were")} open:\n\n{string.Join("\n", q.Files)}\n\n"
                            + (q.Shares.Count == 0 ? $"Save Back There lets PlanMark save {(one ? "it" : "them")} there again."
                                : $"Save Back There lets PlanMark open and save PDFs in {(q.Shares.Count == 1 ? "this network folder" : "these network folders")} again, until you close PlanMark:\n\n{string.Join("\n", q.Shares)}")
                            + $"\n\nNothing is saved until you choose Save. With Not There the recovered PDF{(one ? " opens" : "s open")} too, and Save asks where to put {(one ? "it" : "them")}.",
                        Buttons = { yes, new TaskDialogButton("Not There") }, DefaultButton = yes, AllowCancel = true, // (Esc: not there)
                    };
                    return TaskDialog.ShowDialog(doc, ask) == yes;
                });
                return new JsonArray(no.Select(x => (JsonNode)x).ToArray());
            }

            case "recoveryList":
                return new JsonArray(app.Files.RecoveryList().Select(r =>
                {
                    var o = (JsonObject)r.Meta.DeepClone();
                    o["id"] = r.Id;
                    o["token"] = app.Tokens.Register(r.Path);
                    return (JsonNode)o;
                }).ToArray());

            case "backupList":
                if (PathRules.Allowed(S(b, "path", "")) is not string bp) return new JsonArray();
                return new JsonArray(app.Files.Backups(bp).Select(x => (JsonNode)new JsonObject
                {
                    ["token"] = app.Tokens.Register(x.Path),
                    ["date"] = new DateTimeOffset(x.Date).ToUnixTimeMilliseconds(),
                    ["size"] = x.Size,
                }).ToArray());

            case "fonts":
                return J(await Task.Run(Fonts.List));

            case "fontData":
                return Fonts.Data(S(b, "ps", "")) is byte[] fd ? Convert.ToBase64String(fd) : throw new HostError("Font not available");

            case "fileToken":
            {
                // Lets the page read a file it knows by path (a sheet listed in a drawing set).
                var asked = S(b, "path", "");
                var path = PathRules.Allowed(asked);
                if (path == null || !File.Exists(path)) return null;
                try { using (new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) { } } catch { return null; }
                var r = FileRef(app, path);
                r["path"] = asked; // the page knows the file by the path it asked with
                return r;
            }

            case "print":
            {
                var data = Bytes(b, "data");
                if (data == null) return false;
                var printer = S(b, "printer", "");
                if (!string.IsNullOrEmpty(printer)) // PlanMark's own Print window laid out the sheets: print as is
                    return Printing.Direct(doc, data, S(b, "title", "PlanMark"), printer, S(b, "paper", ""), I(b, "copies", 1), B(b, "collate", true));
                return Printing.Show(doc, data, S(b, "title", "PlanMark"), S(b, "scaling", "fit"));
            }

            case "printers":
                return Printing.List();

            case "printerPapers":
                return Printing.Papers(S(b, "printer", ""));

            case "openURL":
                var url = S(b, "url", "");
                await Task.Yield(); // (asked after the page's message has been taken in)
                // (a site not opened before is asked about first; the page is told whether it opened: a
                // report's draft is kept if it didn't)
                return PathRules.MayOpen(doc, url) && Shell.OpenUrl(url);

            // Microsoft sign-in and Graph (MsAuth.cs): live sessions and Projects in OneDrive.
            case "msStatus":
                return MsAuth.Status();

            case "msSignIn":
                return await MsAuth.SignIn(S(b, "clientId", ""), S(b, "tenant", ""), I(b, "level", 0));

            case "msSignOut":
                MsAuth.SignOut(B(b, "everywhere"));
                return true;

            case "graph":
                return await MsAuth.Graph(b);

            case "userName":
                return Native.FullUserName();

            case "updateFolder": // Preferences › Updates: the folder PlanMark checks
                return Install.UpdateFolder ?? "";

            case "checkUpdates": // Preferences › Updates › Check now
                Install.CheckForUpdate(app, false);
                return true;

            case "theme":
                app.ApplyTheme(S(b, "theme", "system"), S(b, "bg"));
                return true;

            case "appIcon": // the title bar and taskbar icons in the accent color (Preferences › Colors › Accent color)
                return app.SetIconColor(S(b, "color", ""));

            // Digital signatures: IDs live in the Windows certificate store (Personal); signing and
            // checking use Windows' CMS functions.
            case "idList":
                return J(Signing.List());

            case "idCreate":
            {
                string n = S(b, "name") ?? Native.FullUserName(), email = S(b, "email", ""), org = S(b, "org", "");
                var years = I(b, "years", 5);
                return new JsonObject { ["id"] = await Task.Run(() => Signing.Create(n, email, org, years)) };
            }

            case "idImport":
            {
                var p = Dialogs.Open(doc, new[] { "p12", "pfx" }, false, "Choose a digital ID file (.p12 or .pfx)");
                if (p == null || p.Length == 0) return null;
                var data = File.ReadAllBytes(p[0]);
                var pw = Ask.Text(doc, $"Password for the digital ID \"{Path.GetFileName(p[0])}\":", "", true);
                if (pw == null) return null;
                return new JsonObject { ["id"] = Signing.Import(data, pw) };
            }

            case "sign":
            {
                var data = Bytes(b, "data");
                var id = S(b, "id");
                if (data == null || id == null) throw new HostError("Nothing to sign");
                // Signing with the user's digital ID is confirmed here, by the app, not by the page.
                await Task.Yield(); // (asked after the page's message has been taken in)
                var who = Signing.List().FirstOrDefault(x => x.TryGetValue("id", out var v) && v as string == id) is Dictionary<string, object> c && c.TryGetValue("name", out var nm) ? nm as string : null;
                var yes = new TaskDialogButton("Sign");
                var ask = new TaskDialogPage { Caption = "PlanMark", Heading = $"Sign \"{doc.Text}\" as {who ?? "your digital ID"}?", Text = "PlanMark will sign this document with your digital ID.", Buttons = { yes, TaskDialogButton.Cancel } };
                if (TaskDialog.ShowDialog(doc, ask) != yes) throw new HostError("Cancelled");
                return new JsonObject { ["cms"] = Convert.ToBase64String(await Task.Run(() => Signing.Sign(data, id))) };
            }

            case "idCerts": // the ID's certificate and chain, and its key type (for a signature PlanMark builds)
                return J(Signing.Certs(S(b, "id") ?? throw new HostError("No digital ID")));

            case "signRaw": // a signature over these bytes with the ID's key (PlanMark builds the PAdES signature around it)
            {
                var data = Bytes(b, "data");
                var id = S(b, "id");
                if (data == null || id == null) throw new HostError("Nothing to sign");
                // Signing with the user's digital ID is confirmed here, by the app, not by the page.
                await Task.Yield();
                var who = Signing.List().FirstOrDefault(x => x.TryGetValue("id", out var v) && v as string == id) is Dictionary<string, object> c && c.TryGetValue("name", out var nm) ? nm as string : null;
                var yes = new TaskDialogButton("Sign");
                var ask = new TaskDialogPage { Caption = "PlanMark", Heading = $"Sign \"{doc.Text}\" as {who ?? "your digital ID"}?", Text = "PlanMark will sign this document with your digital ID.", Buttons = { yes, TaskDialogButton.Cancel } };
                if (TaskDialog.ShowDialog(doc, ask) != yes) throw new HostError("Cancelled");
                return new JsonObject { ["sig"] = Convert.ToBase64String(await Task.Run(() => Signing.SignRaw(data, id))) };
            }

            case "verifySig":
            {
                var data = Bytes(b, "data");
                var cms = Bytes(b, "cms");
                if (data == null || cms == null) throw new HostError("Nothing to check");
                return J(await Task.Run(() => Signing.Verify(data, cms)));
            }

            case "tsa": // a time stamp from a time stamp server (the page can't reach one itself)
            {
                var data = Bytes(b, "data") ?? throw new HostError("No time stamp request");
                return new JsonObject { ["data"] = Convert.ToBase64String(await Signing.Timestamp(S(b, "url", ""), data)) };
            }

            case "certTrust": // does this certificate (with the others given) chain to a root this PC trusts?
            {
                var certs = b["certs"] is JsonArray ca ? ca.Select(x => Convert.FromBase64String(x?.GetValue<string>() ?? "")).ToList() : new List<byte[]>();
                return new JsonObject { ["trusted"] = await Task.Run(() => Signing.Trusted(certs)) };
            }

            case "copyImage":
                return Clip.CopyImage(Bytes(b, "b64") ?? throw new HostError("No image"));

            case "copyPdf":
                return Clip.CopyPdf(Bytes(b, "data") ?? throw new HostError("No PDF"), S(b, "name", "Pages.pdf"));

            case "copyTable":
                return Clip.CopyTable(S(b, "text", ""), S(b, "html"));

            case "pasteboardCount":
                return Clip.Count();

            case "pasteboardImage":
                return J(Clip.Info());

            case "ocr":
            {
                var img = Bytes(b, "image") ?? throw new HostError("Couldn't read the page image");
                return J(await Ocr.Recognize(img));
            }

            default:
                throw new HostError($"Unknown command {cmd}");
        }
    }

    // Writes the whole file next to the old one, then swaps it in: a failed save never leaves half a file.
    // expect: the version it may replace. The file is looked at again once the new one is whole on the
    // disk, right before the swap: a coworker's save or a sync can land while it's being written.
    static JsonNode Write(AppHost app, byte[] data, string path, JsonNode expect = null)
    {
        try
        {
            var dir = Path.GetDirectoryName(path);
            Directory.CreateDirectory(dir!); // e.g. a batch job's output folder
            var tmp = Path.Combine(dir!, $".~{Path.GetFileName(path)}.{Guid.NewGuid():N}.tmp");
            using (var f = new FileStream(tmp, FileMode.CreateNew, FileAccess.Write))
            {
                f.Write(data, 0, data.Length);
                f.Flush(true); // on the disk before it replaces the old file
            }
            try { FileSafety.CheckUnchanged(path, expect); }
            catch { try { File.Delete(tmp); } catch { } throw; } // (the file itself wasn't touched)
            try
            {
                if (File.Exists(path))
                {
                    try { File.Replace(tmp, path, null, true); }
                    catch (IOException)
                    {
                        // Replace can fail after taking the old file away: then the new one simply goes in.
                        if (!File.Exists(path)) File.Move(tmp, path);
                        else // e.g. a network drive without Replace
                        {
                            FileSafety.CheckUnchanged(path, expect); // (or it was being changed just then)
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
        catch (UnauthorizedAccessException) { throw new HostError($"PlanMark isn't allowed to save \"{Path.GetFileName(path)}\" there. The file may be read-only."); }
        catch (IOException e) when (e.HResult == unchecked((int)0x80070020) || e.HResult == unchecked((int)0x80070021))
        {
            throw new HostError($"\"{Path.GetFileName(path)}\" is open in another program, so it can't be saved over. Close it there, then save again.");
        }
        app.Files.NoteWritten(path);
        var r = new JsonObject { ["path"] = path, ["name"] = Path.GetFileName(path) };
        if (FileSafety.Stamp(path) is Dictionary<string, object> st) foreach (var kv in st) r[kv.Key] = J(kv.Value);
        return r;
    }
}
