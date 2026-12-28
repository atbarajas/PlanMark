using System.Collections.Concurrent;
using System.Diagnostics;

namespace PlanMark;

// Several page drawers at once, as the Mac app draws with several copies of each document. PDFium
// can only be used from one thread per process, so each extra drawer is a copy of PlanMark started
// with --render-worker (no window): it gets every document the page opens and draws whichever page
// part is next. The newest request goes first (the part of the sheet just scrolled to). If the
// helpers can't start, one drawer runs inside PlanMark itself.
// No WebView2 or WinForms here, so win/pdfium-check can run it on a Mac.
interface IDrawer
{
    int Open(string id, byte[] pdf);    // pages, or -1
    void Close(string id);
    byte[] Draw(string id, int p, double W, double H, double x, double y, int w, int h);
    bool Alive { get; }
}

sealed class RenderPool
{
    public static Action<string> Log = _ => { };

    sealed class Job
    {
        public string Id;
        public int P, Wi, Hi;
        public double W, H, X, Y;
        public Action<byte[]> Done;
    }

    sealed class Lane
    {
        public IDrawer Drawer;
        public readonly ConcurrentQueue<Action<IDrawer>> Urgent = new(); // open / close: every lane, in order
        public readonly AutoResetEvent Wake = new(false);
    }

    readonly List<Lane> lanes = new();
    readonly ConcurrentStack<Job> jobs = new();

    public RenderPool(Func<int, IDrawer> make, int count)
    {
        for (var i = 0; i < count; i++)
        {
            IDrawer d;
            try { d = make(i); } catch (Exception e) { Log("Drawer " + i + ": " + e.Message); continue; }
            if (d == null) continue;
            var lane = new Lane { Drawer = d };
            lanes.Add(lane);
            new Thread(() => Loop(lane)) { IsBackground = true, Name = "PlanMark drawer " + i, Priority = ThreadPriority.AboveNormal }.Start();
        }
    }

    public int Count => lanes.Count(l => l.Drawer.Alive);

    void Loop(Lane lane)
    {
        while (lane.Drawer.Alive)
        {
            if (lane.Urgent.TryDequeue(out var u))
            {
                try { u(lane.Drawer); } catch (Exception e) { Log("Drawer: " + e.Message); }
                continue;
            }
            if (jobs.TryPop(out var j))
            {
                byte[] px = null;
                try { px = lane.Drawer.Draw(j.Id, j.P, j.W, j.H, j.X, j.Y, j.Wi, j.Hi); } catch (Exception e) { Log("Draw: " + e.Message); }
                j.Done(px);
                continue;
            }
            lane.Wake.WaitOne(1000);
        }
        // This drawer stopped (its helper quit): what's left goes to the others.
        Log("A page drawer stopped");
        foreach (var l in lanes) l.Wake.Set();
    }

    // Every drawer opens the document; the answer is the first one's page count.
    public void Open(string id, byte[] pdf, Action<int> done)
    {
        var live = lanes.Where(l => l.Drawer.Alive).ToList();
        if (live.Count == 0) { done(-1); return; }
        var answered = 0;
        var left = live.Count;
        foreach (var l in live)
        {
            l.Urgent.Enqueue(d =>
            {
                var n = d.Open(id, pdf);
                var last = Interlocked.Decrement(ref left) == 0;
                if (n >= 0 && Interlocked.Exchange(ref answered, 1) == 0) done(n);
                else if (last && Interlocked.Exchange(ref answered, 1) == 0) done(-1);
            });
            l.Wake.Set();
        }
    }

    public void Close(string id)
    {
        foreach (var l in lanes.Where(l => l.Drawer.Alive)) { l.Urgent.Enqueue(d => d.Close(id)); l.Wake.Set(); }
    }

    public void Draw(string id, int p, double W, double H, double x, double y, int w, int h, Action<byte[]> done)
    {
        if (Count == 0) { done(null); return; }
        jobs.Push(new Job { Id = id, P = p, W = W, H = H, X = x, Y = y, Wi = w, Hi = h, Done = done });
        foreach (var l in lanes) l.Wake.Set();
    }
}

// A drawer inside this process (the fallback, and for tests).
sealed class LocalDrawer : IDrawer
{
    readonly Dictionary<string, Pdfium.Doc> docs = new();
    public bool Alive => true;
    public LocalDrawer() { Pdfium.EnsureInit(); }
    public int Open(string id, byte[] pdf)
    {
        lock (Pdfium.Gate)
        {
            if (docs.Remove(id, out var old)) Pdfium.Close(old);
            var d = Pdfium.Open(pdf, null);
            if (d == null) return -1;
            docs[id] = d;
            return d.Pages;
        }
    }
    public void Close(string id) { lock (Pdfium.Gate) if (docs.Remove(id, out var d)) Pdfium.Close(d); }
    public byte[] Draw(string id, int p, double W, double H, double x, double y, int w, int h)
    {
        lock (Pdfium.Gate) return docs.TryGetValue(id, out var d) ? Pdfium.Draw(d, p, W, H, x, y, w, h) : null;
    }
}

// A drawer in a helper process (PlanMark --render-worker). Messages over its stdin / stdout:
//   request:  kind (1 open, 2 close, 3 draw), id, then for open the PDF, for draw p W H x y w h
//   answer:   status (0 = fine), length, bytes (open: 4 bytes of page count; draw: the pixels)
sealed class ProcessDrawer : IDrawer
{
    readonly Process proc;
    readonly BinaryWriter w;
    readonly BinaryReader r;
    bool dead;

    public ProcessDrawer(ProcessStartInfo psi)
    {
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = false;
        proc = Process.Start(psi) ?? throw new Exception("couldn't start");
        try { proc.PriorityClass = ProcessPriorityClass.AboveNormal; } catch { }
        w = new BinaryWriter(proc.StandardInput.BaseStream);
        r = new BinaryReader(proc.StandardOutput.BaseStream);
        AppDomain.CurrentDomain.ProcessExit += (_, _) => { try { proc.Kill(); } catch { } };
    }

    public bool Alive => !dead && !proc.HasExited;

    byte[] Ask(int kind, string id, Action<BinaryWriter> body)
    {
        if (!Alive) return null;
        try
        {
            w.Write(kind);
            w.Write(id);
            body?.Invoke(w);
            w.Flush();
            var status = r.ReadInt32();
            var len = r.ReadInt32();
            var data = len > 0 ? r.ReadBytes(len) : Array.Empty<byte>();
            return status == 0 ? data : null;
        }
        catch (Exception e) { dead = true; RenderPool.Log("Helper: " + e.Message); try { proc.Kill(); } catch { } return null; }
    }

    public int Open(string id, byte[] pdf)
    {
        var a = Ask(1, id, b => { b.Write(pdf.Length); b.Write(pdf); });
        return a != null && a.Length == 4 ? BitConverter.ToInt32(a) : -1;
    }
    public void Close(string id) => Ask(2, id, null);
    public byte[] Draw(string id, int p, double W, double H, double x, double y, int wi, int hi) =>
        Ask(3, id, b => { b.Write(p); b.Write(W); b.Write(H); b.Write(x); b.Write(y); b.Write(wi); b.Write(hi); });
}

// The helper's side: one PDFium, documents by id, until PlanMark goes away (stdin closes).
static class RenderWorker
{
    public static void Run()
    {
        var drawer = new LocalDrawer();
        using var input = new BinaryReader(Console.OpenStandardInput());
        using var output = new BinaryWriter(Console.OpenStandardOutput());
        void Answer(byte[] data)
        {
            output.Write(data == null ? 1 : 0);
            output.Write(data?.Length ?? 0);
            if (data != null) output.Write(data);
            output.Flush();
        }
        while (true)
        {
            int kind;
            try { kind = input.ReadInt32(); } catch { return; } // PlanMark quit
            var id = input.ReadString();
            switch (kind)
            {
                case 1:
                    var pdf = input.ReadBytes(input.ReadInt32());
                    var n = drawer.Open(id, pdf);
                    Answer(n >= 0 ? BitConverter.GetBytes(n) : null);
                    break;
                case 2:
                    drawer.Close(id);
                    Answer(Array.Empty<byte>());
                    break;
                case 3:
                    int p = input.ReadInt32();
                    double W = input.ReadDouble(), H = input.ReadDouble(), x = input.ReadDouble(), y = input.ReadDouble();
                    int w = input.ReadInt32(), h = input.ReadInt32();
                    byte[] px = null;
                    try { px = drawer.Draw(id, p, W, H, x, y, w, h); } catch { }
                    Answer(px);
                    break;
                default:
                    return;
            }
        }
    }
}
