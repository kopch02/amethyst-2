using Amethyst;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;

void Check(bool ok, string name) { if (!ok) throw new Exception(name); Console.WriteLine("OK " + name); }
if (CatHostTests.Dispatch(args)) return;
if (args.Contains("--update-public")) { await UpdateTests.Run(true); return; }
if (args.Length == 0) await UpdateTests.Run(false);
if (args.Contains("--cat-lifecycle"))
{
    await CatHostTests.Run();
    return;
}
if (args.Contains("--check-cat"))
{
    // Read-only check of the actual installation. Never run the EXE or request UAC.
    var file = CatLocator.Find();
    Check(CatSession.Valid(file), "automatic discovery of local BongoCat and resources/models");
    var info = CatHost.StartInfo(file, Guid.NewGuid());
    Check(info.FileName == Environment.ProcessPath && info.WorkingDirectory == Path.GetDirectoryName(Environment.ProcessPath)
        && info.UseShellExecute && info.Verb == "runas" && info.ArgumentList[0] == CatHost.Mode
        && !info.ArgumentList.Contains(file), "only the BongoCat helper requests Windows elevation");
    Console.WriteLine(new CatSession().Status(file));
    return;
}
if (args.Contains("--da-widget"))
{
    DonationAlertsWindow.Check();
    return;
}
if (args.Contains("--dx-mp3"))
{
    await DonateXMp3Tests.Run();
    return;
}
if (args.Contains("--local-speech-bench") || args.Contains("--long-speech-bench"))
{
    var folder = Directory.CreateDirectory(Path.Combine("artifacts", "speech-test", Guid.NewGuid().ToString("N")));
    using var speech = new Speech(@"C:\prikol", folder.FullName);
    var voices = (await speech.Run()).GetProperty("voices").EnumerateArray().Select(v => v.GetString()).ToArray();
    Check(voices.Contains("Осёл (локально)") && voices.Contains("Геральт (локально)"), "local voices present");
    if (args.Contains("--long-speech-bench"))
    {
        await SpeechWarmTests.MeasureLongCpu(speech);
        return;
    }
    if (voices.Contains("dmitriy")) await SpeechWarmTests.Measure(speech, "dmitriy", "cpu");
    speech.Dispose();
    foreach (var device in new[] { "cpu", "cuda" })
    {
        await SpeechWarmTests.Measure(speech, "Осёл (локально)", device);
        await SpeechWarmTests.Measure(speech, "Геральт (локально)", device);
        await SpeechWarmTests.MeasureStart(speech, device);
    }
    await SpeechWarmTests.Measure(speech, "Осёл (локально)", "cpu");
    return;
}
if (args.Contains("--warm-speech"))
{
    var folder = Directory.CreateDirectory(Path.Combine("artifacts", "speech-test", Guid.NewGuid().ToString("N")));
    using var speech = new Speech(@"C:\prikol", folder.FullName);
    var voice = args.ElementAtOrDefault(Array.IndexOf(args, "--warm-speech") + 1) ?? "";
    if (voice.Length > 0)
    {
        var catalog = (await speech.Run()).GetProperty("voices");
        Check(catalog.EnumerateArray().Any(v => v.GetString() == voice), "requested voice in local catalog");
    }
    await SpeechWarmTests.Measure(speech, voice);
    return;
}
if (args.Contains("--chat-restore"))
{
    ChatWindow.Check();
    return;
}
if (args.Contains("--watch-public"))
{
    YouTubePublic.Check(watch: true);
    return;
}
if (args.Contains("--youtube-public"))
{
    YouTubePublic.Check();
    return;
}
if (args.Contains("--twitch-chat-public"))
{
    TwitchChatPublic.Check();
    return;
}
if (args.Contains("--pet-music"))
{
    const string site = "https://pets.kopch02.ru/c/sample/";
    Check(PetPanel.MusicRoute(new Uri(site + "#rewards"), "sample", "sample"), "authenticated panel may receive a count");
    foreach (var route in new[] { "desktop", "desktop/approve", "auth/start", "login", "overlay", "?token=test", "../other/" })
        Check(!PetPanel.MusicRoute(new Uri(site + route), "sample", "sample"), "no count on another route");
    Check(!PetPanel.MusicRoute(new Uri(site), "sample", "other") &&
        !PetPanel.MusicRoute(new Uri(site), "sample", "") &&
        !PetPanel.MusicRoute(new Uri("http://pets.kopch02.ru/c/sample/"), "sample", "sample") &&
        !PetPanel.MusicRoute(new Uri("https://invalid.example/c/sample/"), "sample", "sample"),
        "only connected owner and exact HTTPS origin");
    return;
}
if (args.Contains("--pet-fx"))
{
    PetWindow.CheckEffects();
    return;
}
if (args.Contains("--pet-panel"))
{
    PetWindow.Check(args.Last());
    return;
}
if (args.Contains("--twitch-chat"))
{
    TwitchChatWindow.Check();
    return;
}
await using var server = new LocalServer(0);
await server.Start();
if (args.Contains("--rehearsal"))
{
    Console.WriteLine(server.Origin);
    // Test process only. No desktop profile, account or real port involved.
    while (await Console.In.ReadLineAsync() is { } line)
    {
        if (line == "show")
        {
            server.Publish(
                """{"history":[{"kind":"music","title":"Test order","state":"Played","text":"Video"},{"kind":"tts","title":"Test voice","state":"Played","text":"Speech"}]}""",
                """{"current":{"title":"Test 500","text":"Local preview","rule":{"color":"#7fe6c5","scale":26}},"overlay":[{"name":"Guest","text":"Test chat"}]}""");
            server.Output("""{"op":"levels","obs":43}""");
            server.Video("""{"op":"video","action":"level","volume":17}""");
            server.Track("""{"source":"Spotify","title":"Test song","artist":"Studio","cover":"","elapsed":500,"duration":2500,"paused":true}""");
        }
        else if (line is "fire" or "wind" or "combo" or "cancel")
        {
            long at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            server.Effect(line == "cancel" ? null : new PetEffect(line != "wind", line != "fire", at, at + 6500));
        }
        else if (line == "fx-scene")
        {
            server.Publish("{}", JsonSerializer.Serialize(new
            {
                current = new { title = "Лис", text = "Зажигаем!", rule = new { color = "#7fe6c5", scale = 26 } },
                overlay = new[] {
                    new { seq = 1, name = "Мята", text = "Кто позвал огонь?" },
                    new { seq = 2, name = "Фенёк", text = "Зажигаем!" },
                    new { seq = 3, name = "Астра", text = "Искры летят прямо в чат" },
                    new { seq = 4, name = "Лис", text = "!стихия огонь" },
                }
            }));
            server.Track("""{"source":"Spotify","title":"Пробная карточка","artist":"Студия","paused":true}""");
            var name1 = new { id = "name1", theme = 1, width = 300, height = 66, size = 25, text = "Счёт", x = 70, y = 55, scale = 1, opacity = 100 };
            server.Score(JsonSerializer.SerializeToElement(new { name1, stage = new { items = new { name1 }, width = 480, height = 200 } }), JsonSerializer.SerializeToElement(new { }));
        }
        else if (line == "watch")
        {
            var id = Guid.NewGuid().ToString();
            server.Watch(id, 27, false);
            var samples = new byte[16384];
            // Two isolated sample values for the muted browser's stereo decoder.
            samples[1] = 32;
            samples[3] = 192;
            server.WatchAudio(id, Convert.ToBase64String(samples));
        }
        else if (line == "watchStop") server.Video("""{"action":"stop"}""");
        else if (line == "look") server.Track(JsonSerializer.Serialize(new
        {
            source = "Spotify", title = "Test song", artist = "Studio", cover = "", elapsed = 500, duration = 2500, paused = true,
            look = new
            {
                accent = "#febc74", text = "#faf4de", background = "#241816", opacity = 80, size = 115, radius = 12,
                cover = false, artist = true, source = true, progress = false, requester = false, blur = false
            }
        }));
        else if (line == "silence") server.Track("null");
        else if (line is "short" or "wrapped") server.Publish("{}", JsonSerializer.Serialize(new
        {
            overlay = new[] {
                new { seq = 1, name = "Guest", text = "1" },
                new { seq = 2, name = "Guest", text = "1234567" },
                new { seq = 3, name = "Guest", text = new string('я', 180) }
            }.Take(line == "short" ? 2 : 3)
        }));
        else if (line == "timed") server.Publish("{}", JsonSerializer.Serialize(new
        {
            look = new { limit = 1, lifetime = 1, layout = "journal", readable = false },
            overlay = new[] {
                new { name = "Earlier", text = "Hidden line", color = "#EEEEDD", at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() },
                new { name = "Last", text = "Timed message", color = "#0000FF", at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }
            }
        }));
        else if(line=="clear") { server.Publish("{}", "{}"); server.Track("null"); }
        else break;
    }
    return;
}
if (args.Contains("--score-serve"))
{
    using var signal = new ScoreSignal((_, _) => { });
    using var wake = new System.Threading.Timer(_ => Console.WriteLine("""{"op":"scoreTick"}"""));
    // Let a headless browser stand in for the desktop WebView on the temporary test port.
    Console.InputEncoding = new UTF8Encoding(false);
    Console.OutputEncoding = new UTF8Encoding(false);
    Console.WriteLine(server.Origin);
    server.Received += (id, msg) => Console.WriteLine(JsonSerializer.Serialize(new { op = "dock", id, msg }));
    while (await Console.In.ReadLineAsync() is { Length: > 0 } line)
    {
        using var packet = JsonDocument.Parse(line);
        var m = packet.RootElement;
        switch (m.GetProperty("op").GetString())
        {
            case "publish":
                server.Publish(m.GetProperty("view").GetRawText(), m.GetProperty("overlay").GetRawText());
                break;
            case "score":
                server.Score(m.GetProperty("sources"), m.GetProperty("control"));
                wake.Change(Desktop.ScoreDelay(m), Timeout.Infinite);
                break;
            case "pair": server.Approve(m.GetProperty("id").GetString()!, m.GetProperty("accept").GetBoolean()); break;
            case "scoreSound": signal.Play(server, m); break;
        }
    }
    return;
}
if (args.Contains("--serve"))
{
    Console.WriteLine(server.Origin);
    await Console.In.ReadLineAsync();
    return;
}
Check(!Desktop.ShouldHide(false, true, false, System.Windows.Forms.CloseReason.UserClosing), "close quits by default");
var pinned = JsonSerializer.SerializeToElement(new { pin = true });
var closed = JsonSerializer.SerializeToElement(new { open = false, pin = true });
Check(Desktop.RestoreChat(pinned, true) && !Desktop.RestoreChat(closed, true) &&
      !Desktop.RestoreChat(pinned, false) && Desktop.RestoreChat(JsonSerializer.SerializeToElement(new { open = true }), true),
      "restore detached chat, respect explicit close, legacy pin and disabled service");
Check(Desktop.ShouldHide(true, true, false, System.Windows.Forms.CloseReason.UserClosing), "optional close to tray");
Check(!Desktop.ShouldHide(true, true, true, System.Windows.Forms.CloseReason.UserClosing) && !Desktop.ShouldHide(true, true, false, System.Windows.Forms.CloseReason.WindowsShutDown), "exit and shutdown never hide");
Check(PetPanel.InChannel(new Uri("https://pets.kopch02.ru/c/sample/#pets"), "sample"), "embedded pet panel route");
Check(!PetPanel.InChannel(new Uri("https://pets.kopch02.ru/c/other/"), "sample") && !PetPanel.InChannel(new Uri("https://invalid.example/c/sample/"), "sample"), "isolated channel and server");
Check(PetPanel.BrowserRoute(new Uri("https://pets.kopch02.ru/c/sample/desktop/approve?id=abc"), "sample") && !PetPanel.BrowserRoute(new Uri("https://pets.kopch02.ru/c/sample/"), "sample"), "only confirmation uses browser");
using var http = new HttpClient { BaseAddress = new Uri(server.Origin) };
Check((await http.GetStringAsync("/")).Contains("Аметист"), "embedded UI");
Check((await http.GetAsync("/private/keys.json")).StatusCode == HttpStatusCode.NotFound, "no files outside UI");
var req = new HttpRequestMessage(HttpMethod.Get, "/");
req.Headers.Host = "not-local.invalid";
Check((await http.SendAsync(req)).StatusCode == HttpStatusCode.Forbidden, "host guard");
async Task<ClientWebSocket> Connect(string type, string? origin = null)
{
    var ws = new ClientWebSocket();
    ws.Options.SetRequestHeader("Origin", origin ?? server.Origin);
    await ws.ConnectAsync(new Uri(server.Origin.Replace("http:", "ws:") + "/wire?kind=" + type), CancellationToken.None);
    return ws;
}
async Task<string> Read(ClientWebSocket ws)
{
    var bytes = new byte[98304];
    using var timeout = new CancellationTokenSource(2500);
    int total = 0;
    while (total < bytes.Length)
    {
        var part = await ws.ReceiveAsync(bytes.AsMemory(total), timeout.Token);
        if (part.MessageType != WebSocketMessageType.Text) throw new Exception("Expected a text packet");
        total += part.Count;
        if (part.EndOfMessage) return Encoding.UTF8.GetString(bytes, 0, total);
    }
    throw new Exception("Test packet too large");
}
async Task Write(ClientWebSocket ws, string msg) => await ws.SendAsync(Encoding.UTF8.GetBytes(msg).AsMemory(), WebSocketMessageType.Text, true, CancellationToken.None);
async Task CheckWatch()
{
    const string video = "TEST-id_000";
    const string url = "https://www.youtube.com/watch?v=" + video;
    Check(WatchPlayer.IsOrder(url, video) && WatchPlayer.IsOrder(url + "&t=1", video) &&
        !WatchPlayer.IsOrder(url + "&v=" + video, video) && !WatchPlayer.IsOrder(url, "TEST-id_001") &&
        !WatchPlayer.IsOrder(url.Replace("https://", "http://"), video) &&
        !WatchPlayer.IsOrder(url.Replace(".com/", ".com.example/"), video) &&
        !WatchPlayer.IsOrder(url.Replace("/watch?", "/other?"), video), "bound to a single watch page and order ID");
    const string pause = """{"op":"video","action":"pause"}""";
    const string resume = """{"op":"video","action":"resume"}""";
    const string level = """{"op":"video","action":"level","volume":38}""";
    var first = Guid.NewGuid().ToString();
    var next = Guid.NewGuid().ToString();
    var data = Convert.ToBase64String(new byte[16384]);
    var states = Channel.CreateUnbounded<string>();
    void Changed() => states.Writer.TryWrite(server.WatchReceiver);
    Task<string> State() => states.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
    async Task<bool> IsWatch(ClientWebSocket ws, string id, int volume, bool paused)
    {
        var packet = JsonSerializer.Deserialize<JsonElement>(await Read(ws));
        return packet.GetProperty("action").GetString() == "watch" && packet.GetProperty("id").GetString() == id &&
            packet.GetProperty("volume").GetInt32() == volume && packet.GetProperty("paused").GetBoolean() == paused;
    }
    async Task<bool> IsAudio(ClientWebSocket ws, string id)
    {
        var packet = JsonSerializer.Deserialize<JsonElement>(await Read(ws));
        return packet.GetProperty("action").GetString() == "pcm" && packet.GetProperty("id").GetString() == id &&
            packet.GetProperty("data").GetString() == data;
    }

    Check(server.WatchReceiver == "offline", "no page connected");
    server.Changed += Changed;
    try
    {
        server.Watch(first, 50, false);
        server.WatchAudio(first, data);
        server.Video(level);
        using var owner = await Connect("video");
        Check(await State() == "legacy" && server.ReadyVideoClient == null, "unknown video page starts in legacy mode");
        server.WatchAudio(first, data);
        server.Video(pause);
        Check(await Read(owner) == pause, "legacy page gets controls but no live audio");
        await Write(owner, "watch-ready");
        Check(await State() == "ready" && await IsWatch(owner, first, 38, true), "late audio page restores volume and pause");
        var firstClient = server.ReadyVideoClient;
        Check(firstClient != null, "ready video receiver has an identity");
        server.WatchAudio(first, data);
        server.Video(resume);
        Check(await Read(owner) == resume, "no packets during pause");
        server.WatchAudio(next, data);
        server.WatchAudio(first, data[..^4]);
        server.WatchAudio(first, new string('!', data.Length));
        server.WatchAudio(first, Convert.ToBase64String(new byte[16385]));
        server.WatchAudio(first, data);
        Check(await IsAudio(owner, first), "only a complete 16384-byte packet for the active order is accepted");

        using var standby = await Connect("video");
        Check(await State() == "ready", "a second page does not displace the owner");
        await Write(standby, "watch-ready");
        Check(await State() == "ready" && server.ReadyVideoClient == firstClient, "standby does not change the active receiver identity");
        server.Watch(next, 120, false);
        Check(await IsWatch(owner, next, 100, false), "new order replaces old one and clamps volume");
        server.WatchAudio(first, data);
        server.WatchAudio(next, data);
        Check(await IsAudio(owner, next), "old order rejected after switching");
        server.Video(level);
        server.Video(pause);
        Check(await Read(owner) == level && await Read(owner) == pause, "watch controls reach only the owner");
        owner.Dispose();
        Check(await State() == "ready" && await IsWatch(standby, next, 38, true), "handoff starts with current settings and no audio replay");
        Check(server.ReadyVideoClient is { } secondClient && secondClient != firstClient, "handoff identifies the new video receiver");
        server.Video(resume);
        server.WatchAudio(next, data);
        Check(await Read(standby) == resume && await IsAudio(standby, next), "new owner receives fresh live packets");
        // Simulate a source that is not reading while samples arrive. The exact
        // number already in the socket depends on the platform's send buffer.
        for (int i = 0; i < 80; i++) server.WatchAudio(next, data);
        server.Video(pause);
        var pending = 0;
        while (await Read(standby) != pause)
            if (++pending > 80) throw new Exception("Unexpected live packet backlog");
        Check(server.WatchReceiver == "ready", "audio burst leaves room for controls without disconnecting the source");
        foreach (var action in new[] { "stop", "start" })
        {
            server.Watch(next, -20, false);
            Check(await IsWatch(standby, next, 0, false), "watch volume cannot be negative");
            var control = JsonSerializer.Serialize(new { op = "video", action });
            server.Video(control);
            server.WatchAudio(next, data);
            server.Video(level);
            Check(await Read(standby) == control && await Read(standby) == level, "iframe " + action + " clears watch mode");
        }
        standby.Dispose();
        Check(await State() == "offline", "last audio page disconnected");
    }
    finally { server.Changed -= Changed; }
}
async Task CheckVideoClips()
{
    static string Frame(int width, int height)
    {
        using var bitmap = new System.Drawing.Bitmap(width, height);
        using var stream = new MemoryStream();
        bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Jpeg);
        return Convert.ToBase64String(stream.ToArray());
    }
    static string Clip(string id, bool showClip) => JsonSerializer.Serialize(new { action = "clip", id, showClip });
    async Task<JsonElement> Packet(ClientWebSocket socket) => JsonSerializer.Deserialize<JsonElement>(await Read(socket));
    var jpeg = Frame(640, 360);
    var id = Guid.NewGuid().ToString();
    var next = Guid.NewGuid().ToString();
    var hidden = JsonSerializer.Serialize(new { action = "start", id, video = "TEST-id_000", showClip = false });
    var visible = JsonSerializer.Serialize(new { action = "start", id, video = "TEST-id_000" });
    var changes = Channel.CreateUnbounded<bool>();
    void Changed() => changes.Writer.TryWrite(true);
    Task Change() => changes.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
    server.Changed += Changed;
    try
    {
        using var legacy = await Connect("video");
        await Change();
        server.Video(hidden);
        Check(!server.VideoClips && (await Packet(legacy)).GetProperty("action").GetString() == "stop",
            "a stale OBS page cannot show a hidden embed even before watch-ready");
        await Write(legacy, "watch-ready");
        await Change();
        server.Video(visible);
        server.Video(Clip(id, false));
        Check(await Read(legacy) == visible && (await Packet(legacy)).GetProperty("action").GetString() == "stop",
            "legacy embed stops immediately on hide");
        server.Watch(id, 50, false, true);
        Check(!(await Packet(legacy)).GetProperty("showClip").GetBoolean() && !server.WatchFrame(id, jpeg),
            "legacy watch-ready does not grant video frame support");
        server.Video(Clip(id, false));
        server.WatchAudio(id, Convert.ToBase64String(new byte[16384]));
        Check(await Read(legacy) == Clip(id, false) && (await Packet(legacy)).GetProperty("action").GetString() == "pcm",
            "hiding a watch clip preserves legacy audio");
        server.Video(Clip(id, true));
        server.Video("""{"action":"level","volume":0}""");
        using var source = await Connect("video&clips=1");
        await Change();
        await Write(source, "watch-ready");
        await Change();
        Check(!server.VideoClips && !server.WatchFrame(id, jpeg), "a clip-capable standby cannot receive frames");
        legacy.Dispose();
        await Change();
        var state = await Packet(source);
        Check(server.VideoClips && state.GetProperty("action").GetString() == "watch" &&
            state.GetProperty("showClip").GetBoolean() && state.GetProperty("volume").GetInt32() == 0,
            "handoff restores the clip setting independently of volume");
        Check(!server.WatchFrame(next, jpeg) && !server.WatchFrame(id, jpeg[..^4]) &&
            !server.WatchFrame(id, new string('!', jpeg.Length)) && !server.WatchFrame(id, new string('A', 196612)) &&
            !server.WatchFrame(id, Frame(641, 360)) && !server.WatchFrame(id, Frame(640, 361)),
            "reject stale, truncated, malformed, oversized and wrong-dimension frames");
        server.Video(Clip(next, false));
        Check(server.WatchFrame(id, jpeg), "video can play at zero OBS volume");
        var frame = await Packet(source);
        Check(frame.GetProperty("action").GetString() == "frame" && frame.GetProperty("id").GetString() == id &&
            frame.GetProperty("data").GetString() == jpeg, "valid JPEG reaches only the active watch order");
        server.Video("""{"action":"pause"}""");
        Check((await Packet(source)).GetProperty("action").GetString() == "pause" && !server.WatchFrame(id, jpeg),
            "paused orders reject frames");
        server.Video("""{"action":"resume"}""");
        server.Video(Clip(id, false));
        Check((await Packet(source)).GetProperty("action").GetString() == "resume" && await Read(source) == Clip(id, false) &&
            !server.WatchFrame(id, jpeg), "hiding an active clip blocks new frames immediately");
        source.Dispose();
        await Change();
        using var restored = await Connect("video&clips=1");
        await Change();
        Check(!server.WatchFrame(id, jpeg), "no frames before watch-ready");
        await Write(restored, "watch-ready");
        await Change();
        Check(!(await Packet(restored)).GetProperty("showClip").GetBoolean() && !server.WatchFrame(id, jpeg),
            "reconnect keeps the watch clip hidden");
        server.Video(hidden);
        server.Video(Clip(next, true));
        server.Video(Clip(id, true));
        Check(await Read(restored) == hidden && await Read(restored) == Clip(id, true) && !server.WatchFrame(id, jpeg),
            "new embed receives visibility without reload and ignores stale commands");
        server.Watch(next, 30, false, true);
        await Read(restored);
        server.Video("""{"action":"stop"}""");
        Check((await Packet(restored)).GetProperty("action").GetString() == "stop" && !server.WatchFrame(next, jpeg),
            "stop revokes watch frame delivery");
        restored.Dispose();
        await Change();
        Check(!server.VideoClips, "video capability cleared on disconnect");
    }
    finally { server.Changed -= Changed; }
}
async Task CheckVideoFast()
{
    var first = Guid.NewGuid().ToString();
    var next = Guid.NewGuid().ToString();
    var reports = Channel.CreateUnbounded<string>();
    var changes = Channel.CreateUnbounded<bool>();
    void Report(string id) => reports.Writer.TryWrite(id);
    void Changed() => changes.Writer.TryWrite(true);
    Task Change() => changes.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
    string Start(string id) => JsonSerializer.Serialize(new { action = "start", id, video = "TEST-id_000" });
    server.VideoFast += Report;
    server.Changed += Changed;
    try
    {
        using var owner = await Connect("video");
        await Change();
        server.Video(Start(first));
        Check(await Read(owner) == Start(first), "embed order sent to video owner");
        await Write(owner, "fast:" + first);
        await Write(owner, "watch-ready");
        await Change();
        using var other = await Connect("video");
        await Change();
        await Write(other, "watch-ready");
        await Change();
        await Write(other, "fast:" + first);
        // The closing frame follows the report on the same connection.
        await other.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
        await Change();
        Check(!reports.Reader.TryRead(out _), "legacy and standby pages cannot report fast playback");

        server.Video(Start(next));
        Check(await Read(owner) == Start(next), "new embed order reaches owner");
        await Write(owner, "fast:" + first);
        await Write(owner, "fast:" + next + "!");
        await Write(owner, "fast:" + next);
        Check(await reports.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3)) == next,
            "only the current embed order can report fast playback");
        await Write(owner, "fast:" + next);
        await owner.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
        await Change();
        Check(!reports.Reader.TryRead(out _), "only one fast playback report per order");

        using var page = await Connect("video");
        await Change();
        await Write(page, "watch-ready");
        await Change();
        server.Video(Start(first));
        server.Watch(first, 31, false);
        await Write(page, "fast:" + first);
        await page.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
        await Change();
        Check(!reports.Reader.TryRead(out _), "watch mode rejects an old iframe report for the same order");
    }
    finally
    {
        server.Video("""{"action":"stop"}""");
        server.VideoFast -= Report;
        server.Changed -= Changed;
    }
}
async Task CheckStage()
{
    var changed = Channel.CreateUnbounded<bool>();
    void Changed() => changed.Writer.TryWrite(true);
    Task Change() => changed.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
    var commands = 0;
    void Command(string id, string msg) => Interlocked.Increment(ref commands);
    using var signal = new ScoreSignal((_, _) => throw new Exception("Unexpected local sound"));
    bool Cue(string id) => signal.Play(server, JsonSerializer.SerializeToElement(new { id, tone = "beep", volume = 41, obs = true }));
    async Task<bool> IsCue(ClientWebSocket client, string id)
    {
        var cue = JsonSerializer.Deserialize<JsonElement>(await Read(client));
        return cue.GetProperty("op").GetString() == "scoreSound" && cue.GetProperty("id").GetString() == id &&
            cue.GetProperty("volume").GetInt32() == 41 && cue.GetProperty("url").GetString()!.StartsWith("data:audio/wav;base64,");
    }
    string Frame(string text)
    {
        var name1 = new { text };
        var stage = new { name1 };
        server.Score(JsonSerializer.SerializeToElement(new { name1, stage }), JsonSerializer.SerializeToElement(new { hidden = "dock only" }));
        return JsonSerializer.Serialize(stage);
    }
    async Task Disconnect(ClientWebSocket client)
    {
        await client.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
        await Change();
    }
    server.Changed += Changed;
    server.Received += Command;
    try
    {
        var initial = Frame("A");
        using var owner = await Connect("score&item=stage");
        await Change();
        Check(await Read(owner) == initial && server.Receivers == 0 && server.Docks == 0, "stage receives only its public snapshot");
        await Write(owner, "pair");
        await Write(owner, """score:{"op":"timer","action":"start"}""");
        var first = Guid.NewGuid().ToString();
        Check(!server.Output("voice") && Cue(first) && await IsCue(owner, first), "stage alone accepts only timer audio");

        using var player = await Connect("output");
        await Change();
        using var standby = await Connect("score&item=stage");
        await Change();
        Check(await Read(standby) == initial, "new stage receives no previous cue");
        var second = Guid.NewGuid().ToString();
        Check(Cue(second) && await IsCue(owner, second), "adding another stage and player keeps one cue owner");
        server.Output("voice");
        server.StopOutput();
        var current = Frame("B");
        Check(await Read(owner) == current && await Read(standby) == current && await Read(player) == "voice" &&
              await Read(player) == """{"op":"stop"}""", "stages share frames, voice and stop stay on the separate player");

        await Disconnect(owner);
        var third = Guid.NewGuid().ToString();
        Check(commands == 0 && Cue(third) && await IsCue(standby, third), "read-only stage hands off future cues on disconnect");
        await Disconnect(standby);
        var fourth = Guid.NewGuid().ToString();
        Check(Cue(fourth) && await IsCue(player, fourth), "last stage disconnect restores the legacy player");
        using var restored = await Connect("score&item=stage");
        await Change();
        var fifth = Guid.NewGuid().ToString();
        Check(await Read(restored) == current && Cue(fifth) && await IsCue(restored, fifth), "stage reconnect restores frame and only the next cue");
        server.StopOutput();
        Check(await Read(player) == """{"op":"stop"}""", "restored stage suppresses duplicate player cue");
        await Disconnect(restored);
        await Disconnect(player);
        Check(!Cue(Guid.NewGuid().ToString()), "no timer receiver reports failed delivery");
    }
    finally
    {
        server.Received -= Command;
        server.Changed -= Changed;
    }
}
try { using var no = await Connect("dock", "https://not-local.invalid"); throw new Exception("cross-origin"); } catch (WebSocketException) { Console.WriteLine("OK origin guard"); }
await CheckWatch();
await CheckVideoClips();
await CheckVideoFast();
await CheckStage();
using var a = await Connect("output");
using var b = await Connect("output");
using var dock = await Connect("dock");
using var overlay = await Connect("overlay");
server.Track("""{"title":"Test track"}""");
using var track = await Connect("track");
Check(await Read(track) == """{"title":"Test track"}""", "late track client receives current song");
await Task.Delay(60);
Check(server.Receivers == 2 && server.Docks == 1, "two outputs plus a dock");
server.Publish("""{"op":"state","rows":[]}""", """{"op":"filtered"}""");
Check(await Read(dock) == """{"op":"state","rows":[]}""" && await Read(overlay) == """{"op":"filtered"}""", "isolated projections");
server.Output("voice-once");
server.StopOutput();
var packets = new List<string>();
foreach (var ws in new[] { a, b })
{
    var first = await Read(ws); packets.Add(first);
    if (first == "voice-once") packets.Add(await Read(ws));
}
Check(packets.Count(x => x == "voice-once") == 1 && packets.Count(x => x.Contains("stop")) == 2, "exactly one output for this sample");
var localSamples = new List<byte[]>();
using (var sound = new ScoreSignal((data, volume) => { if (volume == .45f) localSamples.Add(data); }))
{
    foreach (var tone in new[] { "beep", "bell", "soft" })
    {
        localSamples.Clear();
        foreach (var (self, obs) in new[] { (false, false), (true, false), (false, true), (true, true) })
        {
            var id = Guid.NewGuid().ToString();
            var count = localSamples.Count;
            sound.Play(server, JsonSerializer.SerializeToElement(new { tone, volume = 45, self, obs, id }));
            server.StopOutput();
            var copies = 0;
            foreach (var client in new[] { a, b })
            {
                var part = await Read(client);
                if (part.Contains("scoreSound"))
                {
                    var packet = JsonSerializer.Deserialize<JsonElement>(part);
                    var wav = Convert.FromBase64String(packet.GetProperty("url").GetString()!.Split(',')[1]);
                    if (packet.GetProperty("id").GetString() != id || packet.GetProperty("volume").GetInt32() != 45 ||
                        !wav.SequenceEqual(localSamples.First()) || !wav.Skip(100).Any(x => x != 0)) throw new Exception("Invalid timer cue");
                    copies++;
                    part = await Read(client);
                }
                if (part != """{"op":"stop"}""") throw new Exception("Unexpected timer audio");
            }
            Check(copies == (obs ? 1 : 0) && localSamples.Count - count == (self ? 1 : 0),
                $"timer {tone}, local={self}, OBS={obs}, one notification per chosen output");
        }
    }
}
using var another = await Connect("output");
await Task.Delay(50);
server.StopOutput();
Check((await Read(another)).Contains("stop"), "no replay after reconnect");
var received = new TaskCompletionSource<(string id, string msg)>(TaskCreationOptions.RunContinuationsAsynchronously);
server.Received += (id, m) => received.TrySetResult((id, m));
var orderId = Guid.NewGuid().ToString();
await Write(dock, "skip:older");
await Write(dock, "music:pause:" + orderId);
await Write(overlay, "pair");
await Write(track, "pair");
await Task.Delay(70);
Check(!received.Task.IsCompleted, "no write from overlay or unpaired dock");
await Write(dock, "pair");
var pair = await received.Task.WaitAsync(TimeSpan.FromSeconds(2));
Check(pair.msg == "pair", "pair request");
server.Approve(pair.id, true);
Check((await Read(dock)).Contains("true"), "approval");
received = new(TaskCreationOptions.RunContinuationsAsynchronously);
await Write(dock, "music:pause:bad-id");
await Write(dock, "music:other:" + orderId);
await Write(dock, "skip:example");
Check((await received.Task.WaitAsync(TimeSpan.FromSeconds(2))).msg == "skip:example", "approved skip");
foreach (var action in new[] { "pause", "resume", "repeat", "skip" })
{
    received = new(TaskCreationOptions.RunContinuationsAsynchronously);
    var command = $"music:{action}:{orderId}";
    await Write(dock, command);
    Check(await received.Task.WaitAsync(TimeSpan.FromSeconds(2)) == (pair.id, command), "approved music " + action);
}
async Task CheckScore()
{
    using var layout = typeof(Desktop).Assembly.GetManifestResourceStream("Amethyst-Overlay.json") ?? throw new Exception("No OBS collection");
    using var sceneFile = JsonDocument.Parse(layout);
    var collection = sceneFile.RootElement;
    var entries = collection.GetProperty("sources").EnumerateArray().ToArray();
    var source = entries.Single(x => x.GetProperty("id").GetString() == "browser_source");
    var scene = entries.Single(x => x.GetProperty("id").GetString() == "scene");
    var binding = scene.GetProperty("settings").GetProperty("items").EnumerateArray().Single();
    var settings = source.GetProperty("settings");
    var resolution = collection.GetProperty("resolution");
    Check(entries.Length == 2 && collection.GetProperty("scene_order").GetArrayLength() == 1 &&
          binding.GetProperty("source_uuid").GetString() == source.GetProperty("uuid").GetString() &&
          binding.GetProperty("visible").GetBoolean() && settings.GetProperty("url").GetString() == "http://127.0.0.1:17847/score.html" &&
          settings.GetProperty("width").GetInt32() == 1920 && settings.GetProperty("height").GetInt32() == 1080 &&
          resolution.GetProperty("x").GetInt32() == 1920 && resolution.GetProperty("y").GetInt32() == 1080,
          "embedded OBS collection has one full-HD browser source in one scene");
    Check(settings.GetProperty("reroute_audio").GetBoolean() && source.GetProperty("mixers").GetInt32() == 3 &&
          !source.GetProperty("muted").GetBoolean() && source.GetProperty("monitoring_type").GetInt32() == 0 &&
          !source.GetProperty("monitoring_enabled").GetBoolean(), "stage audio is routed to OBS tracks 1 and 2 without monitoring");
    foreach (var icon in new[] { "generator", "killer" })
    {
        using var image = await http.GetAsync("/score-" + icon + ".png");
        Check(image.IsSuccessStatusCode && image.Content.Headers.ContentType?.MediaType == "image/png",
            "embedded score icon: " + icon);
    }
    foreach (var invalid in new[] { "score", "score&item=control", "score&item=name8", "score&item=name1&item=name2" })
    {
        try { using var bad = await Connect(invalid); throw new Exception("Invalid score source accepted"); }
        catch (WebSocketException) { Console.WriteLine("OK reject " + invalid); }
    }
    var events = Channel.CreateUnbounded<(string id, string msg)>();
    void Receive(string id, string msg) => events.Writer.TryWrite((id, msg));
    Task<(string id, string msg)> Next() => events.Reader.ReadAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(3));
    server.Received += Receive;
    try
    {
        var control = JsonSerializer.SerializeToElement(new { items = new { name1 = "A", name7 = "B" } });
        var sources = JsonSerializer.SerializeToElement(new { name1 = new { text = "A" }, name7 = new { text = "B" } });
        server.Score(sources, control);
        using var name = await Connect("score&item=name1");
        using var other = await Connect("score&item=name7");
        using var timer = await Connect("score&item=timer");
        using var panel = await Connect("scoreDock");
        Check(await Read(name) == """{"text":"A"}""" && await Read(other) == """{"text":"B"}""" && await Read(timer) == "null",
            "late score sources receive only their own snapshot");
        Check(await Read(panel) == control.GetRawText() && server.Docks == 2, "score dock has its own projection and is counted");
        server.Score(sources, control);
        server.Publish("""{"op":"dockOnly"}""", """{"op":"overlayOnly"}""");
        var changed = JsonSerializer.SerializeToElement(new { items = new { name7 = "C" } });
        server.Score(JsonSerializer.SerializeToElement(new { name7 = new { text = "C" }, timer = new { remaining = 4300 } }), changed);
        Check(await Read(name) == "null" && await Read(other) == """{"text":"C"}""" && await Read(timer) == """{"remaining":4300}""",
            "score updates clear missing sources and skip unchanged frames");
        Check(await Read(panel) == changed.GetRawText() && await Read(dock) == """{"op":"dockOnly"}""" &&
              await Read(overlay) == """{"op":"overlayOnly"}""", "score dock, regular dock and public overlay remain isolated");
        using var restored = await Connect("score&item=name1");
        Check(await Read(restored) == "null", "reconnect keeps a cleared slot empty");

        const string step = """score:{"op":"step","id":"hooks","delta":1}""";
        await Write(name, "pair");
        await Write(name, step);
        await Write(dock, step);
        await Write(dock, "openChat");
        Check(await Next() == (pair.id, "openChat"), "approved regular dock cannot change the score");
        await Write(panel, step);
        await Write(panel, "pair");
        var request = await Next();
        Check(request.msg == "scorePair", "score dock requests separate approval before commands");
        server.Approve(request.id, true);
        Check(await Read(panel) == """{"op":"paired","accept":true}""", "score dock approval");
        foreach (var forbidden in new[] { "openChat", "skip:sample", "score:", "score:not-json", "score:[]" })
            await Write(panel, forbidden);
        await Write(panel, step);
        Check(await Next() == (request.id, step), "only prefixed JSON commands from an approved score dock");
        using var reconnect = await Connect("scoreDock");
        Check(await Read(reconnect) == changed.GetRawText(), "score dock restores current names");
        await Write(reconnect, step);
        await Write(reconnect, "pair");
        var retry = await Next();
        Check(retry.msg == "scorePair" && retry.id != request.id, "approval does not carry over to a new connection");
    }
    finally { server.Received -= Receive; }
}
await CheckScore();
var profile = new Profile(Path.Combine(Environment.CurrentDirectory, "artifacts", "profiles", Guid.NewGuid().ToString("N")));
profile.Save("profile", """{"channel":"first"}""");
profile.Save("profile", """{"channel":"second"}""");
Check(profile.Read("profile").GetProperty("channel").GetString() == "second" && File.Exists(profile.FilePath("profile") + ".bak"), "isolated settings and backup");
Check(!CatSession.Valid("C:\\missing\\BongoCat.exe"), "reject missing cat");
CatLocatorTests.Run();
LegacyLocationTests.Run();
LegacyChatTests.Run();
LegacyAccessTests.Run();
LegacyAlertsTests.Run();
LegacyImportTests.Run();
if (args.Contains("--voices"))
{
    var library = new Library(@"C:\prikol");
    var rules = JsonSerializer.SerializeToElement(library.Rules());
    Check(new[] { "tts", "audio", "music" }.All(k => !string.IsNullOrEmpty(rules.GetProperty(k).GetString())), "local reward mappings");
    Check(File.Exists(library.Clip()), "configured reward audio path");
    using var speech = new Speech(@"C:\prikol", Path.GetTempPath());
    var list = (await speech.Run()).GetProperty("voices");
    Check(list.GetArrayLength() > 0, "local voices " + list.GetArrayLength());
    var result = (await speech.Run("Проверка голоса", list[0].GetString()!)).GetProperty("wav").GetBytesFromBase64();
    Check(result.Length > 2048 && result.AsSpan(0, 4).SequenceEqual("RIFF"u8), "speech WAV in memory");
}
if (args.Contains("--public"))
{
    var seven = await Services.Emotes("global", CancellationToken.None);
    Check(JsonSerializer.SerializeToElement(seven).GetProperty("emotes").GetArrayLength() > 0, "7TV global");
}
await Providers.Run(profile);
await DonateXVoiceTests.Run();
await DonationAlertsAudioTests.Run();
await FollowSoundTests.Run();
await SpotifyResumeTests.Run(profile);
await SpeechWarmTests.Run();
var external = true;
var launches = 0;
var fake = new TestCat();
var cat = new CatSession(path => external ? "Запущен вручную" : "Готов к запуску", path => { launches++; return fake; });
await cat.StartAsync("sample");
Check(cat.Stop() && launches == 0 && fake.CloseCount == 0, "manual BongoCat stays untouched");
external = false;
await cat.StartAsync("sample"); await cat.StartAsync("sample");
Check(launches == 1 && cat.Stop() && fake.CloseCount == 1 && cat.Stop() && fake.CloseCount == 1, "one launch and one close for owned instance");
await CatSessionTests.Run();
class TestCat : ICatProcess
{
    public int CloseCount;
    public bool Running => CloseCount == 0;
    public bool RequestClose() { CloseCount++; return true; }
    public void Dispose() { }
}
