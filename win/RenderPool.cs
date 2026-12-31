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

    // One document opened by several drawers: Done gets the first page count, or -1 once none could open it.
    sealed class Opening
    {
        public byte[] Pdf;
        public int Left;
        public Action<int> Done;
        int answered;

        // Once for each drawer that was asked. (Success is noted before this drawer is counted off, or another
        // one failing just then could say that nobody opened it.)
        public void Answer(int n)
        {
            var tell = n >= 0 && Interlocked.Exchange(ref answered, 1) == 0;
            if (Interlocked.Decrement(ref Left) == 0 && n < 0) tell = Interlocked.Exchange(ref answered, 1) == 0;
            if (tell) Tell(() => Done(n));
        }
    }

    sealed class Lane
    {
        public IDrawer Drawer;
        public bool Stopped;
        public readonly Queue<(string Id, Opening Open)> Urgent = new(); // open, or close (no Open): every lane, in order
        public readonly AutoResetEvent Wake = new(false);
    }

    // Every request gets exactly one answer, also when drawers stop. For that, `gate` guards the lanes, their
    // Urgent and Stopped, and the jobs: work is only added while a lane that hasn't stopped can take it, and
    // a lane stops and hands in what it leaves behind in one go. Nobody is answered while holding it.
    readonly object gate = new();
    readonly List<Lane> lanes = new();
    readonly Stack<Job> jobs = new();

    public RenderPool(Func<int, IDrawer> make, int count)
    {
        for (var i = 0; i < count; i++)
        {
            IDrawer d;
            try { d = make(i); } catch (Exception e) { Log("Drawer " + i + ": " + e.Message); continue; }
            if (d == null) continue;
            var lane = new Lane { Drawer = d };
            lock (gate) lanes.Add(lane);
            new Thread(() => Loop(lane)) { IsBackground = true, Name = "PlanMark drawer " + i, Priority = ThreadPriority.AboveNormal }.Start();
        }
    }

    public int Count { get { lock (gate) return lanes.Count(l => !l.Stopped && l.Drawer.Alive); } }

    static void Tell(Action answer)
    {
        try { answer(); } catch (Exception e) { Log("Drawing answer: " + e.Message); }
    }

    void Loop(Lane lane)
    {
        while (lane.Drawer.Alive)
        {
            (string Id, Opening Open) u = default;
            Job j = null;
            lock (gate) if (!lane.Urgent.TryDequeue(out u)) jobs.TryPop(out j);
            if (u.Open != null)
            {
                var n = -1;
                try { n = lane.Drawer.Open(u.Id, u.Open.Pdf); } catch (Exception e) { Log("Open: " + e.Message); }
                u.Open.Answer(n);
            }
            else if (u.Id != null)
            {
                try { lane.Drawer.Close(u.Id); } catch (Exception e) { Log("Close: " + e.Message); }
            }
            else if (j != null)
            {
                byte[] px = null;
                try { px = lane.Drawer.Draw(j.Id, j.P, j.W, j.H, j.X, j.Y, j.Wi, j.Hi); } catch (Exception e) { Log("Draw: " + e.Message); }
                Tell(() => j.Done(px));
            }
            else lane.Wake.WaitOne(1000);
        }
        Stop(lane);
    }

    // This drawer stopped (its helper quit, or took far too long). The others do the drawings still waiting;
    // after the last one, those are answered without a picture, and PlanMark draws the page another way.
    void Stop(Lane lane)
    {
        List<(string Id, Opening Open)> urgent;
        var none = new List<Job>();
        int left;
        lock (gate)
        {
            lane.Stopped = true;
            urgent = lane.Urgent.ToList();
            lane.Urgent.Clear();
            left = lanes.Count(l => !l.Stopped);
            if (left == 0) { none.AddRange(jobs); jobs.Clear(); }
            else foreach (var l in lanes) l.Wake.Set();
        }
        Log($"A page drawer stopped ({left} left)");
        foreach (var u in urgent) u.Open?.Answer(-1);
        foreach (var j in none) Tell(() => j.Done(null));
        try { (lane.Drawer as IDisposable)?.Dispose(); } catch (Exception e) { Log("Drawer: " + e.Message); }
    }

    // Every drawer opens the document; the answer is the first one's page count.
    public void Open(string id, byte[] pdf, Action<int> done)
    {
        lock (gate)
        {
            var live = lanes.Where(l => !l.Stopped).ToList();
            var open = new Opening { Pdf = pdf, Left = live.Count, Done = done };
            foreach (var l in live) { l.Urgent.Enqueue((id, open)); l.Wake.Set(); }
            if (live.Count > 0) return;
        }
        done(-1);
    }

    public void Close(string id)
    {
        lock (gate) foreach (var l in lanes.Where(l => !l.Stopped)) { l.Urgent.Enqueue((id, null)); l.Wake.Set(); }
    }

    public void Draw(string id, int p, double W, double H, double x, double y, int w, int h, Action<byte[]> done)
    {
        lock (gate)
            if (lanes.Any(l => !l.Stopped))
            {
                jobs.Push(new Job { Id = id, P = p, W = W, H = H, X = x, Y = y, Wi = w, Hi = h, Done = done });
                foreach (var l in lanes) l.Wake.Set();
                return;
            }
        done(null);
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
// A helper that doesn't answer in time is stopped, so that nothing waits for it for good. The time is generous:
// a busy sheet takes seconds, and more on a slow PC.
sealed class ProcessDrawer : IDrawer, IDisposable
{
    public static readonly TimeSpan Limit = TimeSpan.FromMinutes(2);

    readonly Process proc;
    readonly TimeSpan limit;
    readonly BinaryWriter w;
    readonly BinaryReader r;
    volatile bool dead;
    readonly object gate = new(); // for `asked` and `waiting`
    long asked;                   // requests so far
    bool waiting;                 // for the answer to the last one

    public ProcessDrawer(ProcessStartInfo psi, TimeSpan? limit = null)
    {
        this.limit = limit ?? Limit;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = false;
        proc = Process.Start(psi) ?? throw new Exception("couldn't start");
        try { proc.PriorityClass = ProcessPriorityClass.AboveNormal; } catch { }
        w = new BinaryWriter(proc.StandardInput.BaseStream);
        r = new BinaryReader(proc.StandardOutput.BaseStream);
        AppDomain.CurrentDomain.ProcessExit += Quitting;
    }

    public bool Alive => !dead && !proc.HasExited;

    void Kill() { try { proc.Kill(); } catch { } } // (it may be gone already)
    void Quitting(object sender, EventArgs e) => Kill();

    // Ending the helper closes its side of the pipes, which ends the writing or reading that Ask is stuck in.
    void TooLong(long n)
    {
        lock (gate)
        {
            if (!waiting || asked != n) return; // (answered just in time: this isn't about the next request)
            dead = true;
        }
        RenderPool.Log($"Helper: no answer in {limit.TotalSeconds:0.#} s, stopped");
        Kill();
    }

    byte[] Ask(int kind, string id, Action<BinaryWriter> body)
    {
        if (!Alive) return null;
        long n;
        lock (gate) { n = ++asked; waiting = true; }
        using var clock = new System.Threading.Timer(_ => TooLong(n), null, limit, Timeout.InfiniteTimeSpan);
        try
        {
            w.Write(kind);
            w.Write(id);
            body?.Invoke(w);
            w.Flush();
            var status = r.ReadInt32();
            var len = r.ReadInt32();
            if (len < 0) throw new InvalidDataException("an answer that makes no sense");
            var data = len > 0 ? r.ReadBytes(len) : Array.Empty<byte>();
            if (data.Length < len) throw new EndOfStreamException("it quit halfway through an answer");
            return status == 0 ? data : null;
        }
        // Whatever comes next on these pipes can't be trusted, so this helper isn't asked again.
        catch (Exception e) { dead = true; RenderPool.Log("Helper: " + e.Message); Kill(); return null; }
        finally { lock (gate) waiting = false; }
    }

    public int Open(string id, byte[] pdf)
    {
        var a = Ask(1, id, b => { b.Write(pdf.Length); b.Write(pdf); });
        return a != null && a.Length == 4 ? BitConverter.ToInt32(a) : -1;
    }
    public void Close(string id) => Ask(2, id, null);
    public byte[] Draw(string id, int p, double W, double H, double x, double y, int wi, int hi) =>
        Ask(3, id, b => { b.Write(p); b.Write(W); b.Write(H); b.Write(x); b.Write(y); b.Write(wi); b.Write(hi); });

    // Once its lane has stopped: nothing of the helper is left behind.
    public void Dispose()
    {
        dead = true;
        AppDomain.CurrentDomain.ProcessExit -= Quitting;
        Kill();
        try { w.Dispose(); } catch { } // (what was still to be sent has nowhere to go)
        r.Dispose();
        proc.Dispose();
    }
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
