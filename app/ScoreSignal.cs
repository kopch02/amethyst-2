using System.Text.Json;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace Amethyst;

// Keep timer notifications independent of the current voice/alert and its Stop button.
internal sealed class ScoreSignal(Action<byte[], float>? localSink = null) : IDisposable
{
    readonly HashSet<WaveOutEvent> playing = [];
    static readonly Dictionary<string, byte[]> tones = new()
    {
        ["bell"] = FollowSound.Chime(),
        ["beep"] = Pulse(920, 180),
        ["soft"] = Pulse(520, 440)
    };

    static byte[] Pulse(double hz, int milliseconds)
    {
        const int rate = 44100;
        using var buffer = new MemoryStream();
        using (var wav = new WaveFileWriter(buffer, new WaveFormat(rate, 16, 1)))
        {
            double duration = milliseconds / 1000d;
            for (int i = 0; i < rate * milliseconds / 1000; i++)
            {
                double t = (double)i / rate;
                double envelope = Math.Min(1, t / .008) * Math.Min(1, (duration - t) / .04);
                wav.WriteSample((float)(.36 * envelope * Math.Exp(-3 * t) * Math.Sin(Math.Tau * hz * t)));
            }
        }
        return buffer.ToArray();
    }

    public bool Play(LocalServer server, JsonElement message)
    {
        var id = message.Str("id");
        int level = Math.Clamp(message.Num("volume"), 0, 100);
        if (level == 0 || !Guid.TryParse(id, out _) || !tones.TryGetValue(message.Str("tone"), out var data)) return true;
        bool delivered = !message.Yes("obs") || server.ScoreSound(JsonSerializer.Serialize(new
        {
            op = "scoreSound", id, volume = level, url = "data:audio/wav;base64," + Convert.ToBase64String(data)
        }));
        if (!message.Yes("self") || playing.Count >= 3) return delivered;
        if (localSink != null) localSink(data, level / 100f);
        else PlayLocal(data, level / 100f);
        return delivered;
    }

    void PlayLocal(byte[] data, float level)
    {
        var source = new WaveFileReader(new MemoryStream(data, writable: false));
        var output = new WaveOutEvent { DesiredLatency = 80 };
        void Release()
        {
            playing.Remove(output);
            output.Dispose();
            source.Dispose();
        }
        try
        {
            output.Init(new VolumeSampleProvider(source.ToSampleProvider()) { Volume = level });
            output.PlaybackStopped += (_, _) => Release();
            playing.Add(output);
            output.Play();
        }
        catch { Release(); throw; }
    }

    public void Dispose()
    {
        foreach (var output in playing.ToArray()) output.Stop();
    }
}
