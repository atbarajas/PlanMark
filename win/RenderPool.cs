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

    // A drawer busy with one request this long may be frozen. The page stops waiting for it then, and PlanMark
    // draws that page another way. (As in the Mac app. A busy sheet takes seconds.)
    public static readonly TimeSpan Patience = TimeSpan.FromSeconds(20);

    sealed class Job
    {
        public string Id;
        public int P, Wi, Hi;
        public double W, H, X, Y;
        public Action<byte[]> Done;
        // The first answer counts: no picture once it takes too long, and then the picture after all is nobody's.
        public void Answer(byte[] px)
        {
            var done = Interlocked.Exchange(ref Done, null);
            if (done != null) Tell(() => done(px));
        }
    }

    // One document opened by several drawers: Done gets the first page count, or -1 once none could open it.
    sealed class Opening
    {
        public byte[] Pdf;
        public int Left;
        public Action<int> Done;
        // Decided once: opened, or not (nobody could, or not in time, and PlanMark does without).
        const int Waiting = 0, Opened = 1, Not = 2;
        int state;
        bool Decide(int to) => Interlocked.CompareExchange(ref state, to, Waiting) == Waiting;
        public bool GivenUp => Volatile.Read(ref state) == Not;

        // Once for each drawer that was asked. (Success is noted before this drawer is counted off, or another
        // one failing just then could say that nobody opened it.)
        public void Answer(int n)
        {
            var tell = n >= 0 && Decide(Opened);
            if (Interlocked.Decrement(ref Left) == 0 && n < 0) tell = Decide(Not);
            if (tell) Tell(() => Done(n));
        }

        public void GiveUp() { if (Decide(Not)) Tell(() => Done(-1)); }
    }

    sealed class Lane
    {
        public IDrawer Drawer;
        public bool Stopped;
        public bool Slow;        // busy with one request for longer than `patience`
        public long Turn;        // requests so far
        public Job Drawing;      // what it's busy with
        public Opening Opening;
        public readonly Queue<(string Id, Opening Open)> Urgent = new(); // open, or close (no Open): every lane, in order
        public readonly AutoResetEvent Wake = new(false);
        public bool Free => !Stopped && !Slow;
    }

    // Every request gets exactly one answer, also when drawers stop or freeze. For that, `gate` guards the lanes
    // and all in them, the jobs and the bad pages:
    //  - work is only added while a lane is free to get to it;
    //  - when a lane stops or turns slow, what nobody can do any more is collected in the same go (Lost);
    //  - a page that a lane is slow on, or stopped on, isn't given to another one: it could stop them all.
    // Nobody is answered while holding it.
    readonly object gate = new();
    readonly List<Lane> lanes = new();
    readonly List<Job> jobs = new(); // the newest last
    readonly HashSet<(string Id, int P)> bad = new(); // pages a drawer stopped on, until their document is closed
    readonly TimeSpan patience;

    public RenderPool(Func<int, IDrawer> make, int count, TimeSpan? patience = null)
    {
        this.patience = patience ?? Patience;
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

    public int Count { get { lock (gate) return lanes.Count(l => l.Free && l.Drawer.Alive); } }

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
            long turn;
            lock (gate)
            {
                if (!lane.Urgent.TryDequeue(out u) && jobs.Count > 0) { j = jobs[^1]; jobs.RemoveAt(jobs.Count - 1); }
                turn = ++lane.Turn;
                lane.Drawing = j;
                lane.Opening = u.Open;
            }
            if (u.Id == null && j == null) { lane.Wake.WaitOne(1000); continue; }
            using (new System.Threading.Timer(_ => TurnsSlow(lane, turn), null, patience, Timeout.InfiniteTimeSpan))
            {
                if (u.Open != null) Open(lane.Drawer, u.Id, u.Open);
                else if (j == null) Close(lane.Drawer, u.Id);
                else
                {
                    byte[] px = null;
                    try { px = lane.Drawer.Draw(j.Id, j.P, j.W, j.H, j.X, j.Y, j.Wi, j.Hi); } catch (Exception e) { Log("Draw: " + e.Message); }
                    j.Answer(px);
                }
            }
            List<Action> lost = null;
            lock (gate)
            {
                lane.Turn++; // (its clock, if that's just going off, isn't about what comes next)
                lane.Drawing = null;
                lane.Opening = null;
                lane.Slow = false; // it answered after all, or it stopped
                if (j != null && !lane.Drawer.Alive) { bad.Add((j.Id, j.P)); lost = Lost(j); }
            }
            lost?.ForEach(tell => tell());
        }
        Stop(lane);
    }

    static void Open(IDrawer d, string id, Opening open)
    {
        var n = -1;
        if (!open.GivenUp) try { n = d.Open(id, open.Pdf); } catch (Exception e) { Log("Open: " + e.Message); }
        open.Answer(n);
        if (n >= 0 && open.GivenUp) Close(d, id); // (too late: nobody will ask for it)
    }

    static void Close(IDrawer d, string id)
    {
        try { d.Close(id); } catch (Exception e) { Log("Close: " + e.Message); }
    }

    void TurnsSlow(Lane lane, long turn)
    {
        List<Action> lost;
        int left;
        lock (gate)
        {
            if (lane.Turn != turn || lane.Stopped) return;
            lane.Slow = true;
            lost = Lost(lane.Drawing);
            left = lanes.Count(l => l.Free);
        }
        Log($"A page drawer is busy for {patience.TotalSeconds:0.#} s with one request ({left} others free)");
        lost.ForEach(tell => tell());
    }

    // Under `gate`: who to tell that there won't be a picture, or a document. That's every drawing of the page
    // `j` is of, whether it waits or is being drawn (the page asks for a view in strips, and draws it another way
    // once all have answered), and everything that waits once no lane is free.
    List<Action> Lost(Job j)
    {
        var tell = new List<Action>();
        void Give(Job x) => tell.Add(() => x.Answer(null));
        var none = !lanes.Any(l => l.Free);
        bool Of(Job x) => x != null && j != null && x.Id == j.Id && x.P == j.P;
        foreach (var l in lanes) if (Of(l.Drawing)) Give(l.Drawing);
        foreach (var x in jobs) if (none || Of(x)) Give(x);
        jobs.RemoveAll(x => none || Of(x));
        if (none)
            foreach (var o in lanes.SelectMany(l => l.Urgent.Select(u => u.Open).Append(l.Opening)).Where(o => o != null).Distinct())
                tell.Add(o.GiveUp);
        return tell;
    }

    // This drawer stopped (its helper quit, or took far too long). The others do the drawings still waiting;
    // after the last one, those are answered without a picture, and PlanMark draws the page another way.
    void Stop(Lane lane)
    {
        List<(string Id, Opening Open)> urgent;
        List<Action> lost;
        int left;
        lock (gate)
        {
            lane.Stopped = true;
            urgent = lane.Urgent.ToList();
            lane.Urgent.Clear();
            lost = Lost(null);
            left = lanes.Count(l => !l.Stopped);
            foreach (var l in lanes) l.Wake.Set();
        }
        Log($"A page drawer stopped ({left} left)");
        foreach (var u in urgent) u.Open?.Answer(-1);
        lost.ForEach(tell => tell());
        try { (lane.Drawer as IDisposable)?.Dispose(); } catch (Exception e) { Log("Drawer: " + e.Message); }
    }

    // Every drawer opens the document (a slow one when it gets to it); the answer is the first one's page count.
    public void Open(string id, byte[] pdf, Action<int> done)
    {
        lock (gate)
            if (lanes.Any(l => l.Free))
            {
                var live = lanes.Where(l => !l.Stopped).ToList();
                var open = new Opening { Pdf = pdf, Left = live.Count, Done = done };
                foreach (var l in live) { l.Urgent.Enqueue((id, open)); l.Wake.Set(); }
                return;
            }
        done(-1);
    }

    public void Close(string id)
    {
        lock (gate)
        {
            bad.RemoveWhere(b => b.Id == id);
            foreach (var l in lanes.Where(l => !l.Stopped)) { l.Urgent.Enqueue((id, null)); l.Wake.Set(); }
        }
    }

    public void Draw(string id, int p, double W, double H, double x, double y, int w, int h, Action<byte[]> done)
    {
        lock (gate)
            if (lanes.Any(l => l.Free) && !bad.Contains((id, p)) && !lanes.Any(l => l.Slow && l.Drawing?.Id == id && l.Drawing.P == p))
            {
                jobs.Add(new Job { Id = id, P = p, W = W, H = H, X = x, Y = y, Wi = w, Hi = h, Done = done });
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
// A helper that doesn't answer in time is stopped, and so is one whose answer isn't what was asked for. (Nobody waits
// this long: see RenderPool.Patience. It may still come back until then, and be used again.)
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
        Pid = proc.Id;
        try { proc.PriorityClass = ProcessPriorityClass.AboveNormal; } catch { }
        w = new BinaryWriter(proc.StandardInput.BaseStream);
        r = new BinaryReader(proc.StandardOutput.BaseStream);
        AppDomain.CurrentDomain.ProcessExit += Quitting;
    }

    public int Pid { get; } // (for the tests)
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

    // size: how many bytes the answer is when it goes well. Nothing else is read, or trusted.
    byte[] Ask(int kind, string id, long size, Action<BinaryWriter> body)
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
            if (status is not (0 or 1) || len != (status == 0 ? size : 0)) throw new InvalidDataException("an answer that makes no sense");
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
        var a = Ask(1, id, 4, b => { b.Write(pdf.Length); b.Write(pdf); });
        return a != null ? BitConverter.ToInt32(a) : -1;
    }
    public void Close(string id) => Ask(2, id, 0, null);
    public byte[] Draw(string id, int p, double W, double H, double x, double y, int wi, int hi) =>
        Ask(3, id, 4L * wi * hi, b => { b.Write(p); b.Write(W); b.Write(H); b.Write(x); b.Write(y); b.Write(wi); b.Write(hi); });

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
