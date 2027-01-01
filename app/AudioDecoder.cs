using NAudio.Wave;

namespace Amethyst;

internal static class AudioDecoder
{
    // Both the local player and OBS receive the same verified PCM audio.
    // No files or provider URLs are written to the profile.
    internal static byte[] ToWav(byte[] bytes, CancellationToken ct, double rate = 1)
    {
        if (bytes.Length < 12) throw new InvalidDataException();
        using var input = new MemoryStream(bytes, writable: false);
        var head = bytes.AsSpan(0, 12);
        using WaveStream reader =
            head.StartsWith("RIFF"u8) && head[8..].StartsWith("WAVE"u8) ? new WaveFileReader(input) :
            head.StartsWith("ID3"u8) || (head[0] == 0xff && (head[1] & 0xe6) == 0xe2) ? new Mp3FileReader(input) :
            head[4..].StartsWith("ftyp"u8) || head.StartsWith("OggS"u8) || (head[0] == 0xff && (head[1] & 0xf6) == 0xf0) ||
            head.StartsWith((ReadOnlySpan<byte>)[0x1a, 0x45, 0xdf, 0xa3])
                ? new StreamMediaFoundationReader(input, new MediaFoundationReader.MediaFoundationReaderSettings { SingleReaderObject = true }) :
            throw new InvalidDataException();
        var format = reader.WaveFormat;
        if (format.Channels is < 1 or > 2 || format.SampleRate is < 8000 or > 96000)
            throw new InvalidDataException();
        var pcm = reader.ToSampleProvider().ToWaveProvider16();
        using var output = new MemoryStream();
        var speed = double.IsFinite(rate) ? Math.Clamp(rate, .25, 4) : 1;
        var sampleRate = Math.Clamp((int)Math.Round(format.SampleRate * speed), 8000, 96000);
        using (var wav = new WaveFileWriter(output, new WaveFormat(sampleRate, 16, format.Channels)))
        {
            var chunk = new byte[16384];
            int count, total = 0;
            while ((count = pcm.Read(chunk, 0, chunk.Length)) > 0)
            {
                ct.ThrowIfCancellationRequested();
                total += count;
                if (total > 24 * 1024 * 1024) throw new InvalidDataException();
                wav.Write(chunk, 0, count);
            }
            if (total == 0) throw new InvalidDataException();
        }
        return output.ToArray();
    }
}
