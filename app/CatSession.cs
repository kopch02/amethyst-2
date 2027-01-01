using System.ComponentModel;
using System.Diagnostics;

namespace Amethyst;

public interface ICatProcess : IDisposable
{
    bool Running { get; }
    bool RequestClose();
}

public sealed class CatSession
{
    internal const string Ready = "Готов к запуску";
    const string Waiting = "Ожидаем подтверждения Windows";
    internal const string CloseManually = "Закройте BongoCat через его меню в трее";
    readonly Func<string, string> probe;
    readonly Func<string, ICatProcess> launch;
    ICatProcess? owned;
    bool starting, stopRequested;

    public CatSession() : this(Inspect, path => CatHost.Launch(path,
        info => Process.Start(info) ?? throw new InvalidOperationException())) { }
    public CatSession(Func<string, string> probe, Func<string, ICatProcess> launch)
    {
        this.probe = probe;
        this.launch = launch;
    }

    public static bool Valid(string path) => CatLocator.IsInstalled(path);

    internal static string Inspect(string path)
    {
        if (!Valid(path)) return "BongoCat не найден. Выберите BongoCat.exe вручную";
        var others = Process.GetProcessesByName("BongoCat");
        try
        {
            bool another = false;
            foreach (var process in others)
            {
                try
                {
                    if (process.HasExited) continue;
                    if (string.Equals(process.MainModule?.FileName, path, StringComparison.OrdinalIgnoreCase))
                        return "Запущен вручную";
                    another = true;
                }
                catch (InvalidOperationException) { } // Exited between enumeration and inspection.
                catch (Win32Exception) { return "BongoCat уже запущен"; } // Elevated process.
            }
            return another ? "Уже открыт другой BongoCat" : Ready;
        }
        finally { foreach (var process in others) process.Dispose(); }
    }

    void Release()
    {
        var previous = owned;
        owned = null;
        previous?.Dispose();
    }

    public string Status(string path)
    {
        if (starting) return Waiting;
        if (owned != null)
        {
            try { if (owned.Running) return "Запущен панелью"; }
            catch (InvalidOperationException) { }
            catch (Win32Exception) { }
            Release();
        }
        return probe(path);
    }

    // Called on the desktop UI thread. The consent and startup waits run off-thread
    // so the panel, docks and timer keep working during the Windows prompt.
    public async Task<string> StartAsync(string path)
    {
        var status = Status(path);
        if (status != Ready) return status;
        starting = true;
        stopRequested = false;
        try
        {
            owned = await Task.Run(() => launch(path));
        }
        catch (Exception ex) when (ex is Win32Exception or InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            return ex.GetBaseException() switch
            {
                Win32Exception { NativeErrorCode: 1223 } => "Запуск BongoCat отменён в Windows",
                Win32Exception { NativeErrorCode: 183 } => "BongoCat уже запущен",
                Win32Exception { NativeErrorCode: 13 } => "Файл BongoCat изменился. Проверьте его и повторите запуск",
                Win32Exception { NativeErrorCode: 1460 } => "BongoCat не успел запуститься. Повторите запуск",
                Win32Exception { NativeErrorCode: 2 or 3 } or FileNotFoundException => "BongoCat не найден. Выберите файл заново",
                Win32Exception { NativeErrorCode: 5 or 740 } or UnauthorizedAccessException => "Windows не разрешила запуск BongoCat от администратора",
                Win32Exception { NativeErrorCode: 193 } => "Файл BongoCat.exe повреждён или несовместим с Windows",
                Win32Exception e => $"Не удалось запустить BongoCat · ошибка Windows {e.NativeErrorCode}",
                _ => "Не удалось запустить BongoCat. Проверьте выбранный файл"
            };
        }
        finally { starting = false; }
        if (stopRequested) return Stop() ? "Запуск отменён" : CloseManually;
        return Status(path);
    }

    public bool Stop()
    {
        if (starting) stopRequested = true;
        if (owned == null) return true;
        try
        {
            if (owned.Running && !owned.RequestClose()) return false;
        }
        catch (InvalidOperationException) { } // The owned process has already ended.
        catch (Win32Exception) { return false; }
        Release();
        return true;
    }
}
