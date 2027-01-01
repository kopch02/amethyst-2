using Amethyst;
using System.Diagnostics;

static class CatHostTests
{
    const string Session = "AMETHYST_CAT_TEST_SESSION";
    const string ParentMode = "--test-cat-parent";
    static string Self => Environment.ProcessPath!;
    static string Folder(Guid id) => Path.Combine(Path.GetTempPath(), "Amethyst-CatHost-" + id.ToString("N"));
    static string Cat(Guid id) => Path.Combine(Folder(id), "BongoCat.exe");

    static Process Start(ProcessStartInfo info, Guid id)
    {
        info.Verb = "";
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.Environment[Session] = id.ToString("N");
        return Process.Start(info) ?? throw new Exception("Test process failed to start");
    }

    static ICatProcess Launch(Guid id) => CatHost.Launch(Cat(id), info =>
    {
        if (!info.UseShellExecute || info.Verb != "runas" || info.FileName != Self || info.ArgumentList[0] != "--cat-host")
            throw new Exception("Unexpected BongoCat helper request");
        // Check the production request, then replace it with a hidden, non-elevated Checks.exe.
        return Start(info, id);
    });

    internal static bool Dispatch(string[] args)
    {
        bool stub = Path.GetFileName(Self).Equals("BongoCat.exe", StringComparison.OrdinalIgnoreCase);
        if (!stub && args.FirstOrDefault() is not ("--cat-host" or ParentMode)) return false;
        if (!Guid.TryParseExact(Environment.GetEnvironmentVariable(Session), "N", out var id))
        {
            Environment.ExitCode = 87;
            return true;
        }
        var root = Folder(id);
        if (stub)
        {
            // Never enter the normal test suite from the fixture, even on invalid arguments.
            if (args.Length != 0 || !Self.Equals(Cat(id), StringComparison.OrdinalIgnoreCase) ||
                !Environment.CurrentDirectory.Equals(root, StringComparison.OrdinalIgnoreCase)) Environment.ExitCode = 87;
            else
            {
                var marker = Path.Combine(root, "ready");
                File.WriteAllText(marker + ".tmp", Environment.ProcessId.ToString());
                File.Move(marker + ".tmp", marker);
                if (!SpinWait.SpinUntil(() => File.Exists(Path.Combine(root, "cleanup")), 20000))
                    Environment.ExitCode = 1460;
            }
        }
        else if (args[0] == ParentMode)
        {
            using var owned = Launch(id);
            if (!SpinWait.SpinUntil(() => File.Exists(Path.Combine(root, "leave")), 10000)) Environment.ExitCode = 1460;
            // Deliberately exit without RequestClose. The helper must notice its owner is gone.
        }
        else
        {
            Environment.ExitCode = CatHost.Run(args, () => Cat(id), info =>
            {
                if (info.UseShellExecute || info.FileName != Cat(id) || info.WorkingDirectory != root ||
                    info.Arguments != "" || info.ArgumentList.Count != 0 ||
                    !File.ReadAllBytes(Self).SequenceEqual(File.ReadAllBytes(info.FileName)))
                    throw new InvalidOperationException("Expected only the test copy of Checks.exe");
                return Start(info, id);
            });
        }
        return true;
    }

    internal static async Task Run()
    {
        foreach (bool stop in new[] { true, false })
        {
            var existing = Process.GetProcessesByName("BongoCat");
            foreach (var process in existing) process.Dispose();
            if (existing.Length != 0 || !Path.GetFileName(Self).Equals("Checks.exe", StringComparison.OrdinalIgnoreCase))
            {
                Console.WriteLine("SKIP isolated BongoCat host test: existing cat or no Checks.exe apphost");
                return;
            }
            await CheckOwnership(stop);
        }
    }

    static async Task CheckOwnership(bool stop)
    {
        var id = Guid.NewGuid();
        var root = Folder(id);
        var ready = Path.Combine(root, "ready");
        var leave = Path.Combine(root, "leave");
        var cleanup = Path.Combine(root, "cleanup");
        var models = Path.Combine(root, "resources", "models");
        var limit = TimeSpan.FromSeconds(9);
        var copied = new List<string>();
        Directory.CreateDirectory(models);
        try
        {
            foreach (var source in Directory.EnumerateFiles(AppContext.BaseDirectory, "*.dll")
                         .Concat([Self, Path.ChangeExtension(Self, ".runtimeconfig.json"), Path.ChangeExtension(Self, ".deps.json")]))
            {
                var target = source == Self ? Cat(id) : Path.Combine(root, Path.GetFileName(source));
                File.Copy(source, target);
                copied.Add(target);
            }
            using var owner = stop ? null : Start(new ProcessStartInfo(Self, ParentMode), id);
            using var owned = stop ? Launch(id) : null;
            if (!SpinWait.SpinUntil(() => File.Exists(ready) && new FileInfo(ready).Length > 0, limit))
                throw new TimeoutException("BongoCat fixture did not report its PID");
            using var child = Process.GetProcessById(int.Parse(File.ReadAllText(ready)));
            if (!string.Equals(child.MainModule?.FileName, Cat(id), StringComparison.OrdinalIgnoreCase))
                throw new Exception("Unexpected BongoCat fixture path");
            if (owner != null)
            {
                File.WriteAllText(leave, "");
                await owner.WaitForExitAsync().WaitAsync(limit);
                if (owner.ExitCode != 0) throw new Exception("Fixture owner failed");
            }
            else if (!owned!.Running || !owned.RequestClose()) throw new Exception("Stop signal failed");
            await child.WaitForExitAsync().WaitAsync(limit);
            if (child.ExitCode == 1460) throw new TimeoutException("Fixture reached its own safety timeout");
            if (owned != null && !SpinWait.SpinUntil(() => !owned.Running, limit))
                throw new TimeoutException("Cat helper did not exit");
            Console.WriteLine("OK isolated BongoCat stopped on " + (stop ? "explicit request" : "panel process exit"));
        }
        finally
        {
            File.WriteAllText(cleanup, "");
            File.WriteAllText(leave, "");
            // A failed assertion may leave the test process unwinding. Keep its markers
            // until the temporary binaries are unlocked. Never terminate a process by name.
            foreach (var file in copied.Concat([ready, ready + ".tmp", leave, cleanup]))
            {
                for (int attempt = 0; ; attempt++)
                {
                    try { File.Delete(file); break; }
                    catch (Exception e) when (attempt < 50 && e is IOException or UnauthorizedAccessException)
                    {
                        await Task.Delay(50);
                    }
                }
            }
            Directory.Delete(models);
            Directory.Delete(Path.GetDirectoryName(models)!);
            Directory.Delete(root);
        }
    }
}
