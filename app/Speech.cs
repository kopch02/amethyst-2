using System.Diagnostics;
using System.Text;
using System.Text.Json;

[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("Checks")]

namespace Amethyst;

public sealed class Speech(string root, string workingDirectory) : IDisposable
{
    // Signed little-endian PCM16, mono, 24 kHz. Count bytes before handing them to the player.
    const int MaxPcmBytes = 24000 * 2 * 60;

    internal interface IWorker : IDisposable
    {
        bool Running { get; }
        Task<string> Request(string line, CancellationToken ct);
        Task<string> ReadNext(CancellationToken ct) => throw new EndOfStreamException();
    }

    sealed class PythonWorker(Process process) : IWorker
    {
        public bool Running => !process.HasExited;
        public async Task<string> Request(string line, CancellationToken ct)
        {
            await process.StandardInput.WriteLineAsync(line.AsMemory(), ct).ConfigureAwait(false);
            return await ReadNext(ct).ConfigureAwait(false);
        }
        public async Task<string> ReadNext(CancellationToken ct) =>
            await process.StandardOutput.ReadLineAsync(ct).ConfigureAwait(false) ?? throw new EndOfStreamException();
        public void Dispose()
        {
            try { if (Running) process.Kill(true); }
            catch (InvalidOperationException) { }
            finally { process.Dispose(); }
        }
    }

    readonly SemaphoreSlim gate = new(1, 1);
    readonly object sync = new();
    readonly HashSet<(string Voice, string Pool)> warmed = [];
    readonly Func<IWorker>? factory;
    IWorker? engine;
    CancellationTokenSource? active;
    string device = "cpu";
    int generation;
    internal Speech(Func<IWorker> factory) : this("", "") => this.factory = factory;

    readonly string folder = Path.Combine(root, "tts-twitch");
    string Python => Path.Combine(folder, ".venv", "Scripts", "python.exe");
    public bool Exists => File.Exists(Python) && File.Exists(Path.Combine(folder, "config.toml"));
    IWorker Launch()
    {
        if (!Exists) throw new FileNotFoundException();
        using var source = new StreamReader(typeof(Speech).Assembly.GetManifestResourceStream("speech.py")!);
        var start = new ProcessStartInfo(Python)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = workingDirectory,
            RedirectStandardInput = true,
            StandardInputEncoding = new UTF8Encoding(false),
            RedirectStandardOutput = true,
            StandardOutputEncoding = Encoding.UTF8,
            RedirectStandardError = true
        };
        foreach (var arg in new[] { "-I", "-B", "-u", "-X", "utf8", "-c", source.ReadToEnd(), folder }) start.ArgumentList.Add(arg);
        var p = Process.Start(start)!;
        p.BeginErrorReadLine();
        return new PythonWorker(p);
    }

    public Task<JsonElement> Run(string text = "", string voice = "", string name = "", string pool = "old") =>
        Exchange(text, voice, name, false, CancellationToken.None, pool);

    public Task WarmAsync(string voice, CancellationToken ct, string pool = "old") =>
        Exchange("", voice, "", true, ct, pool);

    public void SetDevice(string device)
    {
        if (device is not ("cpu" or "cpu_fast" or "cuda")) throw new ArgumentOutOfRangeException(nameof(device));
        lock (sync)
        {
            if (this.device == device) return;
            bool changeHardware = this.device == "cuda" || device == "cuda";
            this.device = device;
            // Both CPU modes share one model. Only subsequent requests change affinity.
            if (!changeHardware) return;
            generation++;
            Reset();
        }
    }

    public Task<JsonElement> StreamAsync(string text, string voice, string name, Action<byte[]> onPcm, CancellationToken ct,
                                         string pool = "old")
    {
        ArgumentNullException.ThrowIfNull(onPcm);
        return Exchange(text, voice, name, false, ct, pool, onPcm);
    }

    // Keep ownership of the pipe until the last reply, including while the listener consumes a frame.
    static async Task<JsonElement> Receive(IWorker worker, string line, Action<byte[]>? onPcm, CancellationToken ct)
    {
        var response = await worker.Request(line, ct).WaitAsync(ct).ConfigureAwait(false);
        int total = 0;
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            var reply = JsonSerializer.Deserialize<JsonElement>(response);
            if (reply.ValueKind != JsonValueKind.Object) throw new InvalidDataException("Некорректный ответ озвучки.");
            if (onPcm is null)
            {
                if (reply.TryGetProperty("pcm", out _) || reply.TryGetProperty("done", out _))
                    throw new InvalidDataException("Неожиданный поток озвучки.");
                return reply;
            }

            if (reply.EnumerateObject().Count() != 1) throw new InvalidDataException("Некорректный ответ озвучки.");
            if (reply.Yes("error") || reply.Yes("blocked")) return reply;
            if (total == 0 && reply.Part("wav").ValueKind == JsonValueKind.String) return reply;
            if (total > 0 && reply.Yes("done")) return reply;

            var pcm = reply.Part("pcm");
            if (pcm.ValueKind != JsonValueKind.String || response.Length > MaxPcmBytes / 3 * 4 + 128 ||
                !pcm.TryGetBytesFromBase64(out var bytes) || bytes.Length == 0 ||
                (bytes.Length & 1) != 0 || bytes.Length > MaxPcmBytes - total)
                throw new InvalidDataException("Некорректный размер или формат блока PCM.");

            total += bytes.Length;
            ct.ThrowIfCancellationRequested();
            onPcm(bytes);
            ct.ThrowIfCancellationRequested();
            response = await worker.ReadNext(ct).WaitAsync(ct).ConfigureAwait(false);
        }
    }

    async Task<JsonElement> Exchange(string text, string voice, string name, bool warm, CancellationToken ct,
                                     string pool, Action<byte[]>? onPcm = null)
    {
        if (voice != "" || pool is not ("new" or "all")) pool = "old";
        var key = (voice, pool);
        var epoch = Volatile.Read(ref generation);
        await gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            // Reserve the pipe first, then launch Python away from the desktop thread.
            if (warm) await Task.CompletedTask.ConfigureAwait(ConfigureAwaitOptions.ForceYielding);
            IWorker worker;
            string requestedDevice;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            lock (sync)
            {
                ct.ThrowIfCancellationRequested();
                if (epoch != generation) throw new OperationCanceledException();
                if (engine is { Running: false }) Reset();
                if (warm && warmed.Contains(key)) return default;
                worker = engine ??= factory?.Invoke() ?? Launch();
                requestedDevice = device;
                active = timeout;
            }
            JsonElement reply;
            try
            {
                timeout.CancelAfter(90000);
                var line = JsonSerializer.Serialize(new { text, voice, pool, name, warm, stream = onPcm is not null, device = requestedDevice });
                reply = await Receive(worker, line, onPcm, timeout.Token).ConfigureAwait(false);
                timeout.Token.ThrowIfCancellationRequested();
            }
            catch
            {
                // A cancelled read can leave a late reply in the pipe. Never use it for the next phrase.
                lock (sync)
                {
                    if (epoch != generation) throw new OperationCanceledException();
                    if (engine == worker) Reset();
                }
                throw;
            }
            finally
            {
                lock (sync) active = null;
            }
            lock (sync)
            {
                if (epoch != generation) throw new OperationCanceledException();
                if (warm && !reply.Yes("warmed")) throw new InvalidDataException("Не удалось подготовить голос.");
                if (onPcm is not null && reply.Yes("error")) Reset();
                // A single mixed-pool phrase may have used only one of the two engines.
                else if (warm || (pool != "all" && (reply.Yes("done") || reply.TryGetProperty("wav", out _)))) warmed.Add(key);
            }
            return reply;
        }
        finally { gate.Release(); }
    }

    void Reset()
    {
        var old = engine;
        engine = null;
        warmed.Clear();
        if (active is not null) _ = active.CancelAsync();
        old?.Dispose();
    }

    public void Dispose()
    {
        // The desktop also uses Dispose to stop a disabled module, then reuses this instance.
        lock (sync) { generation++; Reset(); }
    }
}
