using System.Net;
using System.Text.Json;
using Amethyst;
using NAudio.Wave;

static class DonationAlertsAudioTests
{
    const string Cdn = "https://static.donationalerts.com/";

    sealed class Media : HttpMessageHandler
    {
        internal int Reads;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            Reads++;
            var uri = req.RequestUri!;
            if (uri.Host != "static.donationalerts.com" || req.Headers.Authorization != null ||
                req.Headers.Contains("Cookie") || req.Method != HttpMethod.Get)
                throw new Exception("Unexpected DonationAlerts request");
            switch (uri.AbsolutePath)
            {
                case "/voice.wav":
                    if (uri.Query != "?sig=x%2By") throw new Exception("DonationAlerts signature lost");
                    var wav = new ByteArrayContent(DonateXVoiceTests.Silence());
                    wav.Headers.ContentType = new("audio/x-wav");
                    return new(HttpStatusCode.OK) { Content = wav };
                case "/redirect.mp3": return new(HttpStatusCode.Redirect);
                case "/invalid.mp3": return new(HttpStatusCode.OK) { Content = new StringContent("<html>error</html>") };
                case "/large.wav":
                    var large = new ByteArrayContent([]);
                    large.Headers.ContentLength = 8 * 1024 * 1024 + 1;
                    return new(HttpStatusCode.OK) { Content = large };
                case "/slow.wav": await Task.Delay(-1, ct); break;
            }
            throw new Exception("Unexpected DonationAlerts file");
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

    internal static async Task Run()
    {
        var handler = new Media();
        using var audio = new DonationAlertsAudio(handler);
        var payload = Convert.ToBase64String(DonateXVoiceTests.Silence());
        var key = audio.Remember("data:audio/wav;base64," + payload);
        var raw = audio.Remember("data:application/octet-stream;base64," + payload);
        var bytes = await audio.LoadAsync(key, default);
        using var wave = new WaveFileReader(new MemoryStream(bytes));
        Check(Guid.TryParseExact(key, "N", out _) && raw != key && wave.Length == 4800 &&
            (await audio.LoadAsync(raw, default)).SequenceEqual(bytes) && handler.Reads == 0,
            "DonationAlerts widget audio stays in memory under opaque keys");
        JsonElement packet = default;
        DonationAlertsSession.Forward(JsonSerializer.SerializeToElement(new
        {
            op = "clip", kind = "follow", eventId = "test", source = "data:audio/x-wav;base64," + payload,
            rate = 1.5, volume = .7
        }), audio, forwarded => packet = JsonSerializer.SerializeToElement(forwarded));
        Check(packet.GetProperty("kind").GetString() == "follow" && packet.GetProperty("volume").GetDouble() == .7 &&
            !packet.TryGetProperty("source", out _) && !packet.GetRawText().Contains(payload),
            "DonationAlerts forwards clip metadata without sharing the audio source");
        var faster = packet.GetProperty("clipRef").GetString()!;
        using var fastWave = new WaveFileReader(new MemoryStream(await audio.LoadAsync(faster, default)));
        Check(Math.Abs(fastWave.TotalTime.TotalSeconds * 1.5 - wave.TotalTime.TotalSeconds) < .005,
            "DonationAlerts keeps the widget playback rate");
        var remote = audio.Remember(Cdn + "voice.wav?sig=x%2By");
        Check((await audio.LoadAsync(remote, default)).SequenceEqual(bytes) &&
            (await audio.LoadAsync(remote, default)).SequenceEqual(bytes) && handler.Reads == 1,
            "DonationAlerts replays a downloaded clip without a second request");
        Check(audio.Remember("https://donationalerts.com/audio/clip.mp3") != "" &&
            new[] { "", "http://donationalerts.com/voice.wav", "https://donationalerts.com.invalid/audio.mp3",
                "https://fakedonationalerts.com/voice.wav", "https://user@donationalerts.com/a.wav",
                "https://donationalerts.com:8443/a.wav", "https://api.donationalerts.com/voice.wav",
                Cdn + "api/v1/test.wav", Cdn + "%61pi/v1/clip.mp3", Cdn + "index.html",
                "data:text/html;base64," + payload, "data:audio/mpeg;base64,!!!!", "data:audio/wav;base64," }
            .All(source => audio.Remember(source) == ""), "DonationAlerts rejects untrusted or non-media sources");
        await Reject<KeyNotFoundException>(audio.LoadAsync(Cdn + "voice.wav", default),
            "DonationAlerts rejects a URL used as a clip key");
        await Reject<HttpRequestException>(audio.LoadAsync(audio.Remember(Cdn + "redirect.mp3"), default),
            "DonationAlerts rejects media redirects");
        await Reject<InvalidDataException>(audio.LoadAsync(audio.Remember(Cdn + "large.wav"), default),
            "DonationAlerts limits download size");
        await Reject<InvalidDataException>(audio.LoadAsync(audio.Remember(Cdn + "invalid.mp3"), default),
            "DonationAlerts rejects non-audio responses");
        using var cancel = new CancellationTokenSource();
        var slow = audio.Remember(Cdn + "slow.wav");
        var pending = audio.LoadAsync(slow, cancel.Token);
        cancel.Cancel();
        await Reject<OperationCanceledException>(pending.WaitAsync(TimeSpan.FromSeconds(3)),
            "Skipping cancels pending DonationAlerts audio");
        for (int i = 0; i < 128; i++) audio.Remember(Cdn + i + ".mp3");
        await Reject<KeyNotFoundException>(audio.LoadAsync(key, default), "DonationAlerts evicts old clips");
        var last = audio.Remember(Cdn + "slow.wav");
        var loading = audio.LoadAsync(last, default);
        audio.Dispose();
        await Reject<OperationCanceledException>(loading.WaitAsync(TimeSpan.FromSeconds(3)),
            "Disposing the DonationAlerts widget cancels active transfers");
        await Reject<KeyNotFoundException>(audio.LoadAsync(last, default),
            "Disposing the DonationAlerts widget invalidates all keys");
        Check(audio.Remember(Cdn + "voice.wav") == "" && handler.Reads == 6,
            "DonationAlerts fetches only requested widget clips");
    }
}
