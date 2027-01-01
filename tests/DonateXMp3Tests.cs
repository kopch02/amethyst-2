using System.Net;
using System.Text.Json;
using Amethyst;
using NAudio.MediaFoundation;
using NAudio.Wave;

// Opt-in Windows codec check. All bytes stay in memory, no network or playback.
static class DonateXMp3Tests
{
    sealed class Media(byte[] mp3) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            if (req.Method != HttpMethod.Get || req.RequestUri?.Host != "cdn.donatex.gg" || req.Headers.Authorization != null)
                throw new InvalidOperationException();
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(mp3) });
        }
    }

    public static async Task Run()
    {
        MediaFoundationApi.Startup();
        try
        {
            // A short burst of low-level noise distinguishes decoded PCM from padding.
            var data = new byte[44100 * 2];
            var random = new Random(23);
            for (var i = 4000; i < 16000; i += 2)
                BitConverter.TryWriteBytes(data.AsSpan(i, 2), (short)random.Next(-2000, 2001));
            using var raw = new RawSourceWaveStream(new MemoryStream(data), new WaveFormat(44100, 16, 1));
            using var mp3 = new MemoryStream();
            MediaFoundationEncoder.EncodeToMp3(raw, mp3, 96000);
            var bytes = mp3.ToArray();
            var voices = new DonateXVoice();
            var key = voices.Remember(JsonSerializer.SerializeToElement(new {
                voiceFilePath = "https://cdn.donatex.gg/default-donation-voices/sample.mp3"
            }));
            using var http = new HttpClient(new Media(bytes));
            var first = await voices.LoadAsync(http, key, default);
            var replay = await voices.LoadAsync(http, key, default);
            using var wav = new WaveFileReader(new MemoryStream(first));
            var samples = new float[wav.SampleCount];
            var count = wav.ToSampleProvider().Read(samples, 0, samples.Length);
            if (count < 35000 || !samples.Any(s => Math.Abs(s) > 0.005f) || !first.SequenceEqual(replay))
                throw new InvalidDataException("MP3 did not survive the DonateX audio path");
            Console.WriteLine($"OK DonateX MP3 decoded and replayed in memory: {bytes.Length} bytes, {count} PCM samples");
        }
        finally { MediaFoundationApi.Shutdown(); }
    }
}
