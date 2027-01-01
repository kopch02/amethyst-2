using System.ComponentModel;
using Amethyst;

static class CatSessionTests
{
    sealed class Process : ICatProcess
    {
        public bool Exited, Disposed, CloseDenied;
        public int CloseCount;
        public bool Running => Disposed ? throw new InvalidOperationException("Stale handle") : !Exited;
        public bool RequestClose()
        {
            CloseCount++;
            if (CloseDenied) throw new Win32Exception(5);
            return true;
        }
        public void Dispose() => Disposed = true;
    }

    static void Check(bool success, string title)
    {
        if (!success) throw new Exception(title);
        Console.WriteLine("OK " + title);
    }

    internal static async Task Run()
    {
        var old = new Process();
        var next = new Process();
        int attempt = 0;
        var cat = new CatSession(_ => "Готов к запуску", _ => ++attempt switch
        {
            1 => old,
            2 => throw new Win32Exception(1223),
            3 => throw new InvalidOperationException("Launch failed", new Win32Exception(740)),
            4 => throw new InvalidOperationException(),
            _ => next
        });
        await cat.StartAsync("sample");
        old.Exited = true;
        Check((await cat.StartAsync("sample")).Contains("отменён") && old.Disposed && cat.Status("sample") == "Готов к запуску",
            "cancelling Windows consent releases the exited cat and permits retry");
        Check((await cat.StartAsync("sample")).Contains("администратора"), "wrapped elevation error is actionable");
        Check((await cat.StartAsync("sample")).Contains("Проверьте") && cat.Stop(), "failed launch leaves no stale cat process");
        Check(await cat.StartAsync("sample") == "Запущен панелью" && attempt == 5, "cat can start after a failed retry");
        next.CloseDenied = true;
        Check(!cat.Stop() && !next.Disposed, "blocked elevated cat close is reported without terminating the process");
        next.Exited = true;
        Check(cat.Stop() && next.Disposed && next.CloseCount == 1, "manually exited cat is released");

        using var proceed = new ManualResetEventSlim();
        var pending = new Process();
        int launches = 0;
        var waiting = new CatSession(_ => "Готов к запуску", _ =>
        {
            Interlocked.Increment(ref launches);
            if (!proceed.Wait(TimeSpan.FromSeconds(5))) throw new TimeoutException();
            return pending;
        });
        var start = waiting.StartAsync("sample");
        Check((await waiting.StartAsync("sample")).Contains("подтверждения"), "overlapping cat requests share one Windows prompt");
        waiting.Stop();
        proceed.Set();
        await start;
        Check(launches == 1 && pending.CloseCount == 1 && pending.Disposed, "stop during launch closes the owned cat only");
    }
}
