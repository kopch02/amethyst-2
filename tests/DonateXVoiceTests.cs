using System.Net;
using System.Text.Json;
using Amethyst;
using NAudio.Wave;

static class DonateXVoiceTests
{
    internal static byte[] Silence()
    {
        using var buffer = new MemoryStream();
        using (var wav = new WaveFileWriter(buffer, new WaveFormat(24000, 16, 1)))
            wav.Write(new byte[4800], 0, 4800);
        return buffer.ToArray();
    }

    sealed class Media : HttpMessageHandler
    {
        public int Reads;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            Reads++;
            var uri = req.RequestUri!;
            if (uri.Host != "cdn.donatex.gg" || req.Headers.Authorization != null || req.Method != HttpMethod.Get)
                throw new Exception("Unexpected DonateX media request");
            switch (uri.AbsolutePath)
            {
                case "/viewer.wav":
                    if (uri.Query != "?sig=x%2By") throw new Exception("CDN signature lost");
                    return new(HttpStatusCode.OK) { Content = new ByteArrayContent(Silence()) };
                case "/redirect.mp3": return new(HttpStatusCode.Redirect);
                case "/invalid.mp3": return new(HttpStatusCode.OK) { Content = new StringContent("<html>error</html>") };
                case "/large.mp3":
                    var content = new ByteArrayContent([]);
                    content.Headers.ContentLength = 100_000_000;
                    return new(HttpStatusCode.OK) { Content = content };
                case "/slow.mp3": await Task.Delay(-1, ct); break;
            }
            throw new Exception("Unexpected DonateX file");
        }
    }

    static void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("OK " + name);
    }
    static async Task Reject<T>(Task load, string name) where T : Exception
    {
        try { await load; }
        catch (T) { Check(true, name); return; }
        throw new Exception(name);
    }
    public static async Task Run()
    {
        const string cdn = "https://cdn.donatex.gg/";
        var files = new DonateXVoice();
        string Register(string link, string? message = null) =>
            files.Remember(JsonSerializer.SerializeToElement(new { voiceFilePath = link, voiceMessagePath = message }));
        using var handler = new Media();
        using var client = new HttpClient(handler);
        var key = Register(cdn + "tts.mp3", cdn + "viewer.wav?sig=x%2By");
        var bytes = await files.LoadAsync(client, key, default);
        using var result = new WaveFileReader(new MemoryStream(bytes));
        Check(result.Length == 4800 && result.WaveFormat.SampleRate == 24000 &&
            (await files.LoadAsync(client, key, default)).SequenceEqual(bytes),
            "DonateX prioritizes recorded voice without text and supports replay");
        Check(new[] { "", "http://cdn.donatex.gg/x.mp3", "https://cdn.donatex.gg.invalid/x.mp3",
            "https://abc@cdn.donatex.gg/x.mp3", "https://cdn.donatex.gg:8443/x.wav", cdn + "x.html",
            "https://donatex.gg/api/fake.wav" }.All(url => Register(url) == ""), "DonateX rejects non-media and untrusted links");
        await Reject<KeyNotFoundException>(files.LoadAsync(client, cdn + "viewer.wav", default), "a URL cannot act as a voice reference");
        await Reject<HttpRequestException>(files.LoadAsync(client, Register(cdn + "redirect.mp3"), default), "DonateX rejects redirects");
        await Reject<InvalidDataException>(files.LoadAsync(client, Register(cdn + "large.mp3"), default), "DonateX limits file size");
        await Reject<InvalidDataException>(files.LoadAsync(client, Register(cdn + "invalid.mp3"), default), "DonateX rejects non-audio content");
        using var cancel = new CancellationTokenSource();
        var pending = files.LoadAsync(client, Register(cdn + "slow.mp3"), cancel.Token);
        cancel.Cancel();
        await Reject<OperationCanceledException>(pending.WaitAsync(TimeSpan.FromSeconds(3)), "skipping aborts pending DonateX audio");
        for (int i = 0; i < 256; i++) Register(cdn + i + ".mp3");
        await Reject<KeyNotFoundException>(files.LoadAsync(client, key, default), "DonateX discards old voice links");
        Check(handler.Reads == 6, "only selected DonateX audio is requested");
    }
}
