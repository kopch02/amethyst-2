using System.Buffers.Binary;
using NAudio.Wave;

namespace Amethyst;

// Each profile owns one decoded copy. No original file name or path is persisted.
internal sealed class FollowSound(string root)
{
    const int MaxSource = 8 * 1024 * 1024, MaxPcm = 24 * 1024 * 1024;
    readonly string target = Path.Combine(Path.GetFullPath(root), "follow-alert.wav");
    readonly object gate = new();
    int revision;

    internal bool Available => new FileInfo(target) is { Exists: true, Length: > 44 and <= MaxPcm + 1024 };

    static async Task<byte[]> ReadAsync(string path, int limit, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete,
            65536, FileOptions.Asynchronous | FileOptions.SequentialScan);
        if (!file.CanSeek || file.Length < 12 || file.Length > limit) throw new InvalidDataException();
        var data = new byte[(int)file.Length];
        await file.ReadExactlyAsync(data, ct).ConfigureAwait(false);
        return data;
    }

    static byte[] Decode(byte[] data, string extension)
    {
        var head = data.AsSpan(0, 12);
        bool matches = extension switch
        {
            ".wav" => head.StartsWith("RIFF"u8) && head[8..].StartsWith("WAVE"u8),
            ".mp3" => head.StartsWith("ID3"u8) || (head[0] == 0xff && (head[1] & 0xe6) == 0xe2),
            ".m4a" => head[4..].StartsWith("ftyp"u8),
            _ => false
        };
        if (!matches) throw new InvalidDataException();
        try { return AudioDecoder.ToWav(data, default); }
        catch (Exception ex) when (ex is not (InvalidDataException or OutOfMemoryException))
        {
            throw new InvalidDataException("Не удалось декодировать звук фоллова.", ex);
        }
    }

    internal async Task ImportAsync(string path)
    {
        var source = Path.GetFullPath(path);
        var extension = Path.GetExtension(source).ToLowerInvariant();
        if (extension is not (".wav" or ".mp3" or ".m4a") || source.Equals(target, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();
        int ticket;
        lock (gate) ticket = ++revision;
        var input = await ReadAsync(source, MaxSource, default).ConfigureAwait(false);
        var wav = await Task.Run(() => Decode(input, extension)).ConfigureAwait(false);
        Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        string temporary = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true);
        try
        {
            await using (output) await output.WriteAsync(wav).ConfigureAwait(false);
            lock (gate)
            {
                if (ticket != revision) throw new OperationCanceledException();
                File.Move(temporary, target, overwrite: true);
            }
        }
        finally { File.Delete(temporary); }
    }

    internal async Task<byte[]> LoadAsync(CancellationToken ct)
    {
        var data = await ReadAsync(target, MaxPcm + 1024, ct).ConfigureAwait(false);
        ct.ThrowIfCancellationRequested();
        if (BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(4)) != data.Length - 8)
            throw new InvalidDataException();
        using var wav = new WaveFileReader(new MemoryStream(data, writable: false));
        var format = wav.WaveFormat;
        if (format.Encoding != WaveFormatEncoding.Pcm || format.BitsPerSample != 16 ||
            format.Channels is < 1 or > 2 || format.SampleRate is < 8000 or > 96000 ||
            format.BlockAlign != format.Channels * 2 || wav.Length is <= 0 or > MaxPcm ||
            wav.Length % format.BlockAlign != 0) throw new InvalidDataException();
        return data;
    }

    internal void Clear()
    {
        lock (gate)
        {
            revision++;
            if (File.Exists(target)) File.Delete(target);
        }
    }

    // A single short glass tap with inharmonic resonances and a soft attack.
    internal static byte[] Chime()
    {
        const int rate = 44100, samples = rate * 32 / 100;
        using var buffer = new MemoryStream();
        using (var wav = new WaveFileWriter(buffer, new WaveFormat(rate, 16, 1)))
        {
            for (int i = 0; i < samples; i++)
            {
                double t = (double)i / rate;
                double envelope = Math.Min(1, Math.Min(i / 70d, (samples - 1 - i) / 300d));
                double tap = 0.41 * Math.Exp(-17 * t) * Math.Sin(Math.Tau * 1170 * t)
                    + 0.16 * Math.Exp(-35 * t) * Math.Sin(Math.Tau * 2798 * t)
                    + 0.08 * Math.Exp(-120 * t) * Math.Sin(Math.Tau * 4235 * t);
                wav.WriteSample((float)(tap * envelope));
            }
        }
        return buffer.ToArray();
    }
}
