using NAudio.Wave;

namespace Amethyst;

// The producer is serialized by Speech. WaveOut consumes on its own thread.
internal sealed class SpeechBuffer : IWaveProvider
{
    const int Rate = 24000;
    internal const int PreRollBytes = Rate * 2 * 240 / 1000;
    internal static byte[]? TrimStart(byte[] first)
    {
        // Keep 30 ms before any activity and at least 120 ms in the device queue.
        // Ignore the short decoder impulse. If there is only silence, use the
        // next frame to shorten a pause instead of playing that silence out.
        const int block = Rate / 100; // 10 ms
        var samples = System.Runtime.InteropServices.MemoryMarshal.Cast<byte, short>(first);
        int i = block;
        for (; i + block <= samples.Length; i += block)
        {
            long energy = 0;
            foreach (int sample in samples.Slice(i, block)) energy += sample * sample;
            if (energy > block * 32 * 32) break;
        }
        if (i + block > samples.Length && samples.Length < 48 * block) return null;
        int skip = Math.Max(0, Math.Min(i - 3 * block, samples.Length - 12 * block));
        return skip == 0 ? first : first[(2 * skip)..];
    }
    readonly BufferedWaveProvider source = new(new WaveFormat(Rate, 16, 1))
    {
        BufferDuration = TimeSpan.FromSeconds(60)
    };
    public WaveFormat WaveFormat => source.WaveFormat;
    public void Add(byte[] frame)
    {
        lock (source) source.AddSamples(frame, 0, frame.Length);
    }
    public void Complete()
    {
        // Fill short gaps with silence only while generation is still active.
        lock (source) source.ReadFully = false;
    }
    public int Read(byte[] data, int offset, int count)
    {
        lock (source) return source.Read(data, offset, count);
    }
}
