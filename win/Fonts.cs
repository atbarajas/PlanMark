using System.Text;

namespace PlanMark;

// Installed fonts that can be embedded in a PDF: .ttf/.otf files and the fonts inside .ttc
// collections (the web app copies the one it needs out), for everyone and for this user. Names
// come from each font's name table.
static class Fonts
{
    static List<Dictionary<string, string>> list;
    static readonly Dictionary<string, string> files = new(StringComparer.Ordinal); // PostScript name → file
    static readonly object gate = new();

    public static List<Dictionary<string, string>> List()
    {
        lock (gate)
        {
            if (list != null) return list;
            var dirs = new[]
            {
                Environment.GetFolderPath(Environment.SpecialFolder.Fonts),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\Windows\Fonts"),
            };
            list = new();
            foreach (var dir in dirs.Where(Directory.Exists))
            {
                foreach (var f in Directory.EnumerateFiles(dir))
                {
                    var ext = Path.GetExtension(f).ToLowerInvariant();
                    if (ext != ".ttf" && ext != ".otf" && ext != ".ttc") continue;
                    foreach (var n in Names(f))
                    {
                        if (string.IsNullOrEmpty(n.ps) || files.ContainsKey(n.ps)) continue;
                        files[n.ps] = f;
                        list.Add(new() { ["ps"] = n.ps, ["family"] = n.family, ["style"] = n.style });
                    }
                }
            }
            return list;
        }
    }

    public static byte[] Data(string ps)
    {
        List();
        lock (gate) return files.TryGetValue(ps, out var f) ? File.ReadAllBytes(f) : null;
    }

    // The names of each font in a file: one for a .ttf/.otf, several for a .ttc collection.
    static List<(string ps, string family, string style)> Names(string path)
    {
        var res = new List<(string, string, string)>();
        try
        {
            using var fs = File.OpenRead(path);
            using var r = new BinaryReader(fs);
            uint U32() { var b = r.ReadBytes(4); return (uint)(b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]); }
            var starts = new List<uint> { 0 };
            if (U32() == 0x74746366 /* ttcf */)
            {
                U32();
                var count = U32();
                starts.Clear();
                for (var i = 0; i < count && i < 64; i++) starts.Add(U32());
            }
            foreach (var at in starts)
                if (FontNames(fs, r, at) is { } n) res.Add(n);
        }
        catch { }
        return res;
    }

    // PostScript name (6), family (16, else 1) and style (17, else 2), Windows-platform English first,
    // of the font whose table directory starts at `at`.
    static (string ps, string family, string style)? FontNames(FileStream fs, BinaryReader r, uint at)
    {
        try
        {
            uint U32() { var b = r.ReadBytes(4); return (uint)(b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]); }
            ushort U16() { var b = r.ReadBytes(2); return (ushort)(b[0] << 8 | b[1]); }
            fs.Seek(at, SeekOrigin.Begin);
            var tag = U32();
            if (tag != 0x00010000 && tag != 0x4F54544F /* OTTO */ && tag != 0x74727565 /* true */) return null;
            var numTables = U16();
            fs.Seek(at + 12, SeekOrigin.Begin);
            uint nameOff = 0;
            for (var i = 0; i < numTables; i++)
            {
                var t = U32(); U32(); var off = U32(); U32();
                if (t == 0x6E616D65 /* name */) nameOff = off;
            }
            if (nameOff == 0) return null;
            fs.Seek(nameOff, SeekOrigin.Begin);
            U16();
            var count = U16();
            var strOff = U16();
            var found = new Dictionary<int, (int rank, string s)>();
            for (var i = 0; i < count; i++)
            {
                ushort plat = U16(), enc = U16(), lang = U16(), id = U16(), len = U16(), off = U16();
                if (id is not (1 or 2 or 6 or 16 or 17)) continue;
                int rank = plat == 3 && lang == 0x409 ? 0 : plat == 3 ? 1 : plat == 1 && lang == 0 ? 2 : 9;
                if (rank == 9 || (found.TryGetValue(id, out var have) && have.rank <= rank)) continue;
                var pos = fs.Position;
                fs.Seek(nameOff + strOff + off, SeekOrigin.Begin);
                var bytes = r.ReadBytes(len);
                fs.Seek(pos, SeekOrigin.Begin);
                var s = plat == 3 ? Encoding.BigEndianUnicode.GetString(bytes) : Encoding.Latin1.GetString(bytes);
                found[id] = (rank, s.Trim('\0', ' '));
            }
            string Get(int a, int b) => found.TryGetValue(a, out var x) && x.s != "" ? x.s : found.TryGetValue(b, out var y) ? y.s : "";
            return (Get(6, 6), Get(16, 1), Get(17, 2));
        }
        catch { return null; }
    }
}
