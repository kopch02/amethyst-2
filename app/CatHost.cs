using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;

namespace Amethyst;

// Only this mode runs elevated. There is no WebView, server, or command channel.
// The panel can signal a stop, never supply a command or a process to terminate.
internal sealed class CatHost(Process helper, EventWaitHandle stop) : ICatProcess
{
    // Both Process instances outlive their wait handles. Pin the original
    // processes so even a fast restart with a reused PID cannot change the owner.
    sealed class ExitSignal : WaitHandle
    {
        internal ExitSignal(Process process) => SafeWaitHandle = new(process.Handle, ownsHandle: false);
    }

    internal const string Mode = "--cat-host";
    static string EventName(Guid key, string kind) => $@"Local\Amethyst.Cat.{key:N}.{kind}";
    public bool Running => !helper.WaitForExit(0);
    public bool RequestClose() => stop.Set();
    public void Dispose() { stop.Dispose(); helper.Dispose(); }

    internal static ProcessStartInfo StartInfo(string file, Guid key)
    {
        if (!CatLocator.IsInstalled(file)) throw new FileNotFoundException();
        using var owner = Process.GetCurrentProcess();
        using var input = File.OpenRead(file);
        var executable = Environment.ProcessPath!;
        return new ProcessStartInfo(executable)
        {
            UseShellExecute = true,
            Verb = "runas",
            WorkingDirectory = Path.GetDirectoryName(executable)!,
            ArgumentList =
            {
                Mode, Environment.ProcessId.ToString(CultureInfo.InvariantCulture),
                owner.StartTime.ToFileTimeUtc().ToString(CultureInfo.InvariantCulture),
                key.ToString("N"), Convert.ToHexString(SHA256.HashData(input))
            }
        };
    }

    internal static ICatProcess Launch(string file, Func<ProcessStartInfo, Process> startHost)
    {
        var key = Guid.NewGuid();
        using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, EventName(key, "ready"));
        var end = new EventWaitHandle(false, EventResetMode.ManualReset, EventName(key, "stop"));
        Process? host = null;
        try
        {
            host = startHost(StartInfo(file, key));
            var watch = Stopwatch.StartNew();
            while (!ready.WaitOne(100))
            {
                if (host.WaitForExit(0)) throw new Win32Exception(host.ExitCode == 0 ? 1 : host.ExitCode);
                if (watch.Elapsed > TimeSpan.FromSeconds(15)) throw new Win32Exception(1460);
            }
            return new CatHost(host, end);
        }
        catch
        {
            end.Set();
            end.Dispose();
            host?.Dispose();
            throw;
        }
    }

    internal static int RunElevated(string[] args)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator)) return 740;
        return Run(args, () =>
        {
            var saved = new Profile(Profile.DefaultFolder).Read("native");
            return CatLocator.Find(saved.Str("cat"));
        });
    }

    internal static int Run(string[] args, Func<string> findCat, Func<ProcessStartInfo, Process>? startCat = null)
    {
        if (args.Length != 5 || args[0] != Mode || !int.TryParse(args[1], out var pid) || pid <= 0 ||
            pid == Environment.ProcessId || !long.TryParse(args[2], out var started) ||
            !Guid.TryParseExact(args[3], "N", out var key) || args[4].Length != 64) return 87;
        try
        {
            using var owner = Process.GetProcessById(pid);
            using var ownerExit = new ExitSignal(owner);
            using var self = Process.GetCurrentProcess();
            if (owner.HasExited || owner.SessionId != self.SessionId || owner.StartTime.ToFileTimeUtc() != started ||
                !string.Equals(owner.MainModule?.FileName, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase)) return 87;
            using var end = EventWaitHandle.OpenExisting(EventName(key, "stop"));
            using var ready = EventWaitHandle.OpenExisting(EventName(key, "ready"));

            // Repeat discovery after consent and verify the selected binary has not changed.
            var file = findCat();
            if (!CatLocator.IsInstalled(file)) return 2;
            var info = new ProcessStartInfo(file) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(file)! };
            Process child;
            using (var input = File.OpenRead(file))
            {
                if (Convert.ToHexString(SHA256.HashData(input)) != args[4]) return 13;
                if (CatSession.Inspect(file) != CatSession.Ready) return 183;
                if (owner.HasExited || end.WaitOne(0)) return 1223;
                if (startCat != null) child = startCat(info);
                else child = Process.Start(info) ?? throw new InvalidOperationException();
            }
            using (child)
            {
                try
                {
                    using var childExit = new ExitSignal(child);
                    if (childExit.WaitOne(150)) return 1;
                    ready.Set();
                    WaitHandle.WaitAny([end, ownerExit, childExit]);
                }
                finally { CloseOwned(child); }
            }
            return 0;
        }
        catch (Win32Exception e) { return e.NativeErrorCode; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException
            or ArgumentException or WaitHandleCannotBeOpenedException or JsonException) { return 1; }
    }

    static void CloseOwned(Process child)
    {
        // The original process handle is the only shutdown target, even if a
        // different copy has since been launched by the user.
        if (child.HasExited) return;
        try
        {
            child.Refresh();
            child.CloseMainWindow();
        }
        catch (InvalidOperationException) when (child.HasExited) { return; }
        catch (Win32Exception) { }
        if (child.WaitForExit(3000)) return;
        child.Kill();
        child.WaitForExit(3000);
    }
}
