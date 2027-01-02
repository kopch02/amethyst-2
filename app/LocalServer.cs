using System.Buffers;
using System.Buffers.Binary;
using System.Buffers.Text;
using System.Collections.Concurrent;
using System.Net;
using System.Net.WebSockets;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;

namespace Amethyst;

// Only projections intended for local OBS docks leave the desktop process.
// Native commands and persisted preferences never pass through HTTP.
public sealed class LocalServer : IAsyncDisposable
{
    readonly WebApplication web;
    readonly ConcurrentDictionary<Guid, Peer> clients = new();
    readonly object gate = new();
    static readonly string[] ScoreItems = ["stage", "name1", "name2", "name3", "name4", "name5", "name6", "name7",
        "generators", "hooks", "escapes", "timer"];
    Dictionary<string, string> lastScore = new();
    string? last, lastOverlay, lastTrack;
    PetEffect? effect;
    Peer? audioOwner, videoOwner, stageOwner;
    WatchState? watch;
    EmbedState? embed;
    public string Origin { get; private set; } = "";
    public event Action<string, string>? Received;
    public event Action<string>? VideoFast;
    public event Action? Changed;
    public int Receivers => clients.Values.Count(x => x.Kind == "output");
    public int Docks => clients.Values.Count(x => x.Kind is "dock" or "scoreDock");
    public string WatchReceiver
    {
        get { lock (gate) return videoOwner == null ? "offline" : videoOwner.WatchReady ? "ready" : "legacy"; }
    }
    // Older video.html pages reconnect after a desktop update and still send
    // watch-ready. Their iframe ignores the new visibility flag.
    public bool VideoClips
    {
        get { lock (gate) return videoOwner?.Clips == true; }
    }
    // The panel needs to distinguish an actual receiver handoff from a dock
    // connecting, even when both the old and new receivers report "ready".
    public Guid? ReadyVideoClient
    {
        get { lock (gate) return videoOwner is { WatchReady: true } owner ? owner.Id : null; }
    }

    sealed record WatchState(string Id, int Volume, bool Paused, bool ShowClip);
    sealed record EmbedState(string Id, Guid? Receiver, bool Paused, bool Reported);
    readonly record struct Packet(ReadOnlyMemory<byte> Data, WatchState? Live = null, long QueuedAt = 0, bool Frame = false);

    sealed class Peer(string kind, bool clips, string? scoreKey)
    {
        public readonly Guid Id = Guid.NewGuid();
        public string Kind => kind;
        public bool Clips => clips;
        public string? ScoreKey => scoreKey;
        public volatile bool Approved;
        public bool WatchReady;
        public long LastRequest = -30000;
        public readonly Channel<Packet> Outbox = Channel.CreateBounded<Packet>(16);
        public readonly CancellationTokenSource Stop = new();
        public void Send(string packet)
        {
            if (!Outbox.Writer.TryWrite(new Packet(Encoding.UTF8.GetBytes(packet)))) Stop.Cancel();
        }
    }

    public LocalServer(int port)
    {
        var b = WebApplication.CreateSlimBuilder(new WebApplicationOptions
        {
            Args = [],
            ContentRootPath = AppContext.BaseDirectory,
            ApplicationName = typeof(LocalServer).Assembly.GetName().Name
        });
        b.Logging.ClearProviders();
        b.WebHost.UseKestrel(o => { o.AddServerHeader = false; o.Listen(IPAddress.Loopback, port); o.Limits.MaxRequestBodySize = 0; });
        web = b.Build();
        web.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(20) });
        web.Run(Serve);
    }

    public async Task Start()
    {
        await web.StartAsync().ConfigureAwait(false);
        Origin = web.Urls.Single().TrimEnd('/');
    }

    async Task Serve(HttpContext c)
    {
        var req = c.Request;
        var res = c.Response;
        if ("http://" + req.Host.Value != Origin || !HttpMethods.IsGet(req.Method))
        { res.StatusCode = 403; return; }
        res.Headers.CacheControl = "no-store";
        res.Headers["X-Content-Type-Options"] = "nosniff";
        res.Headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
        res.Headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://cdn.7tv.app https://static-cdn.jtvnw.net https://i.scdn.co https://i.ytimg.com; media-src 'self' data: blob:; connect-src 'self' " + Origin.Replace("http:", "ws:") + " wss://events.7tv.io; base-uri 'none'; frame-src https://www.youtube.com; frame-ancestors 'none'; form-action 'none'";
        var path = (req.Path.Value ?? "").TrimStart('/');
        if (path == "wire")
        {
            var kind = req.Query["kind"].ToString();
            if (req.Headers.Origin != Origin || !c.WebSockets.IsWebSocketRequest || clients.Count >= 64 ||
                kind is not ("output" or "dock" or "overlay" or "video" or "track" or "score" or "scoreDock" or "petfx"))
            { res.StatusCode = 403; return; }
            // A read-only source gets either the stage or a legacy item, never the dock's control data.
            string? scoreKey = kind == "scoreDock" ? "control" : null;
            if (kind == "score")
            {
                scoreKey = req.Query["item"].ToString();
                if (!ScoreItems.Contains(scoreKey)) { res.StatusCode = 403; return; }
            }
            using var socket = await c.WebSockets.AcceptWebSocketAsync();
            await Handle(socket, kind, kind == "video" && req.Query["clips"] == "1", scoreKey, c.RequestAborted);
            return;
        }
        if (path.Length == 0) path = "index.html";
        if (path.Contains('/') || path.Contains('\\') || path.Contains("..")) { res.StatusCode = 404; return; }
        using var stream = typeof(LocalServer).Assembly.GetManifestResourceStream("ui/" + path);
        if (stream == null) { res.StatusCode = 404; return; }
        res.ContentType = Path.GetExtension(path) switch
        {
            ".html" => "text/html; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".js" or ".mjs" => "text/javascript; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".txt" => "text/plain; charset=utf-8",
            _ => "application/octet-stream"
        };
        await stream.CopyToAsync(res.Body, c.RequestAborted);
    }

    async Task Handle(WebSocket socket, string kind, bool clips, string? scoreKey, CancellationToken cancel)
    {
        var client = new Peer(kind, clips, scoreKey);
        var id = client.Id;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel, client.Stop.Token);
        var token = timeout.Token;
        lock (gate)
        {
            clients[id] = client;
            if (kind == "output") audioOwner ??= client;
            if (kind == "video") videoOwner ??= client;
            if (scoreKey == "stage") stageOwner ??= client;
            if (kind == "dock" && last != null) client.Send(last);
            if (kind == "overlay" && lastOverlay != null) client.Send(lastOverlay);
            if (kind == "track" && lastTrack != null) client.Send(lastTrack);
            if (kind == "petfx" && effect?.Active(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) == true)
                client.Send(EffectPacket(effect));
            if (scoreKey != null && lastScore.TryGetValue(scoreKey, out var score)) client.Send(score);
        }
        if (kind != "petfx") Changed?.Invoke();
        async Task Write()
        {
            try
            {
                await foreach (var packet in client.Outbox.Reader.ReadAllAsync(token))
                {
                    if (packet.Live != null)
                    {
                        lock (gate)
                            if (videoOwner != client || !ReferenceEquals(watch, packet.Live) ||
                                Environment.TickCount64 - packet.QueuedAt > 250 ||
                                (packet.Frame && client.Outbox.Reader.Count > 0)) continue;
                    }
                    await socket.SendAsync(packet.Data, WebSocketMessageType.Text, true, token);
                }
            }
            finally { timeout.Cancel(); }
        }
        var send = Write();
        try
        {
            var buffer = new byte[kind == "scoreDock" ? 2048 : 512];
            while (!token.IsCancellationRequested)
            {
                var part = await socket.ReceiveAsync(buffer.AsMemory(), token);
                if (part.MessageType != WebSocketMessageType.Text || !part.EndOfMessage) break;
                if (kind == "video" && !client.WatchReady && buffer.AsSpan(0, part.Count).SequenceEqual("watch-ready"u8))
                {
                    lock (gate)
                    {
                        client.WatchReady = true;
                        if (videoOwner == client) SendWatch();
                    }
                    Changed?.Invoke();
                }
                if (kind == "video" && client.WatchReady && part.Count == 41 && buffer.AsSpan(0, 5).SequenceEqual("fast:"u8))
                {
                    var order = Encoding.UTF8.GetString(buffer, 5, 36);
                    lock (gate)
                    {
                        // A promoted standby must receive its own start before it can report.
                        if (videoOwner != client || embed is not { Paused: false, Reported: false } active ||
                            active.Receiver != client.Id || active.Id != order) continue;
                        embed = active with { Reported = true };
                    }
                    VideoFast?.Invoke(order);
                }
                if (kind is not ("dock" or "scoreDock")) continue;
                string msg = Encoding.UTF8.GetString(buffer, 0, part.Count);
                if (msg == "pair" && !client.Approved && Environment.TickCount64 - client.LastRequest >= 30000)
                {
                    client.LastRequest = Environment.TickCount64;
                    Received?.Invoke(id.ToString(), kind == "scoreDock" ? "scorePair" : "pair");
                }
                else if (client.Approved && kind == "scoreDock" && msg.StartsWith("score:", StringComparison.Ordinal))
                {
                    try
                    {
                        using var command = JsonDocument.Parse(msg.AsMemory(6));
                        if (command.RootElement.ValueKind == JsonValueKind.Object) Received?.Invoke(id.ToString(), msg);
                    }
                    catch (JsonException) { }
                }
                else if (client.Approved && kind == "dock" && msg.Length <= 100 &&
                    (msg == "openChat" || msg.StartsWith("skip:", StringComparison.Ordinal) ||
                     (msg.Split(':') is ["music", "pause" or "resume" or "repeat" or "skip", var orderId] &&
                      Guid.TryParseExact(orderId, "D", out _))))
                    Received?.Invoke(id.ToString(), msg);
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or IOException) { }
        finally
        {
            lock (gate)
            {
                clients.TryRemove(id, out _);
                if (videoOwner == client)
                {
                    videoOwner = clients.Values.FirstOrDefault(x => x.WatchReady) ?? clients.Values.FirstOrDefault(x => x.Kind == "video");
                    SendWatch();
                }
                if (audioOwner == client) audioOwner = clients.Values.FirstOrDefault(x => x.Kind == "output");
                if (stageOwner == client) stageOwner = clients.Values.FirstOrDefault(x => x.ScoreKey == "stage");
            }
            timeout.Cancel();
            try { await send; } catch (Exception ex) when (ex is WebSocketException or IOException or OperationCanceledException) { }
            if (kind != "petfx") Changed?.Invoke();
        }
    }
    // Separate read-only subscription. Older OBS pages never receive an unfamiliar packet.
    static string EffectPacket(PetEffect? value) =>
        JsonSerializer.Serialize(value, JsonSerializerOptions.Web);
    public void Effect(PetEffect? value)
    {
        lock (gate)
        {
            effect = value?.Active(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) == true ? value : null;
            var packet = EffectPacket(effect);
            foreach (var client in clients.Values)
                if (client.Kind == "petfx") client.Send(packet);
        }
    }
    // Send only current settings on reconnect. Live audio and frames are never replayed.
    void SendWatch()
    {
        if (watch is { } w && videoOwner is { WatchReady: true } owner)
            owner.Send(JsonSerializer.Serialize(new { action = "watch", id = w.Id, volume = w.Volume, paused = w.Paused,
                showClip = w.ShowClip && owner.Clips }));
    }
    public void Watch(string id, int volume, bool paused, bool showClip = false)
    {
        if (!Guid.TryParse(id, out _)) return;
        lock (gate)
        {
            embed = null;
            watch = new WatchState(id, Math.Clamp(volume, 0, 100), paused, showClip);
            SendWatch();
        }
    }
    public void WatchAudio(string id, string data)
    {
        const int bytes = 16384;
        if (data.Length != (bytes + 2) / 3 * 4) return;
        lock (gate)
        {
            if (watch is not { Paused: false } w || w.Id != id || videoOwner is not { WatchReady: true } owner) return;
            // Drop samples instead of disconnecting a slow source or filling the control queue.
            if (owner.Outbox.Reader.Count >= 3 || !Base64.IsValid(data, out var length) || length != bytes) return;
            var message = JsonSerializer.SerializeToUtf8Bytes(new { action = "pcm", id, data });
            owner.Outbox.Writer.TryWrite(new Packet(message, w, Environment.TickCount64));
        }
    }
    // Only the fixed-size baseline JPEG emitted by the watch canvas is expected.
    // Check dimensions before the browser allocates a decoded image.
    static bool IsWatchJpeg(ReadOnlySpan<byte> jpeg)
    {
        if (jpeg.Length < 4 || jpeg[0] != 0xff || jpeg[1] != 0xd8 || jpeg[^2] != 0xff || jpeg[^1] != 0xd9) return false;
        var segments = jpeg[2..^2];
        bool sized = false;
        while (segments.Length >= 4 && segments[0] == 0xff)
        {
            int end = 2 + BinaryPrimitives.ReadUInt16BigEndian(segments[2..]);
            if (end < 4 || end > segments.Length) return false;
            var marker = segments[1];
            if (marker == 0xc0)
            {
                if (sized || end != 19 || segments[4] != 8 || segments[9] != 3 ||
                    BinaryPrimitives.ReadUInt16BigEndian(segments[5..]) != 360 ||
                    BinaryPrimitives.ReadUInt16BigEndian(segments[7..]) != 640) return false;
                sized = true;
            }
            else if (marker == 0xda) return sized && end == 14 && end < segments.Length;
            else if (marker is not (0xdb or 0xc4 or 0xdd or >= 0xe0 and <= 0xef)) return false;
            segments = segments[end..];
        }
        return false;
    }
    public bool WatchFrame(string id, string data)
    {
        if (data.Length is < 64 or > 196608 || data.Length % 4 != 0) return false;
        lock (gate)
        {
            // A frame may only occupy an empty queue. Controls and PCM take priority.
            if (watch is not { Paused: false, ShowClip: true } w || w.Id != id ||
                videoOwner is not { WatchReady: true, Clips: true } owner || owner.Outbox.Reader.Count != 0) return false;
            var buffer = ArrayPool<byte>.Shared.Rent(data.Length / 4 * 3);
            try
            {
                if (!Convert.TryFromBase64Chars(data, buffer, out int size) || !IsWatchJpeg(buffer.AsSpan(0, size))) return false;
                var message = JsonSerializer.SerializeToUtf8Bytes(new { action = "frame", id, data = buffer.AsMemory(0, size) });
                return owner.Outbox.Writer.TryWrite(new Packet(message, w, Environment.TickCount64, Frame: true));
            }
            finally { ArrayPool<byte>.Shared.Return(buffer); }
        }
    }
    public void Video(string message)
    {
        var command = JsonSerializer.Deserialize<JsonElement>(message);
        var action = command.Str("action");
        lock (gate)
        {
            var showClip = command.Part("showClip").ValueKind;
            if (action == "clip" && (command.Str("id") != (watch?.Id ?? embed?.Id) ||
                showClip is not (JsonValueKind.True or JsonValueKind.False))) return;
            // A stale OBS source would display a hidden embed. Keep watch audio
            // working on those clients, but withhold the iframe until refreshed.
            var hideLegacy = videoOwner is { Clips: false } && showClip == JsonValueKind.False &&
                (action == "start" || (action == "clip" && embed != null));
            if (action == "start")
            {
                var id = command.Str("id");
                embed = id.Length == 36 && Guid.TryParseExact(id, "D", out _)
                    ? new EmbedState(id, hideLegacy ? null : videoOwner?.Id, command.Yes("paused"), embed is { Reported: true } old && old.Id == id)
                    : null;
            }
            else if (action == "stop") embed = null;
            else if (hideLegacy && embed != null) embed = embed with { Receiver = null };
            else if (embed != null && action is "pause" or "resume") embed = embed with { Paused = action == "pause" };
            if (watch is { } w)
            {
                watch = action switch
                {
                    "start" or "stop" => null,
                    "level" => w with { Volume = Math.Clamp(command.Num("volume", w.Volume), 0, 100) },
                    "clip" => w with { ShowClip = showClip == JsonValueKind.True },
                    "pause" => w with { Paused = true },
                    "resume" => w with { Paused = false },
                    _ => w
                };
            }
            videoOwner?.Send(hideLegacy ? """{"op":"video","action":"stop"}""" : message);
        }
    }
    // This read-only source can be duplicated across scenes without starting a player.
    public void Track(string snapshot)
    {
        lock (gate)
        {
            lastTrack = snapshot;
            foreach (var client in clients.Values)
                if (client.Kind == "track") client.Send(snapshot);
        }
    }
    public void Score(JsonElement sources, JsonElement control)
    {
        if (sources.ValueKind != JsonValueKind.Object || control.ValueKind != JsonValueKind.Object) return;
        // A missing item clears the previous frame, even when its source remains connected.
        var next = ScoreItems.ToDictionary(key => key,
            key => sources.TryGetProperty(key, out var item) ? item.GetRawText() : "null");
        next["control"] = control.GetRawText();
        lock (gate)
        {
            foreach (var peer in clients.Values)
                if (peer.ScoreKey is { } key && lastScore.GetValueOrDefault(key) != next[key]) peer.Send(next[key]);
            lastScore = next;
        }
    }
    public void Approve(string id, bool accept)
    {
        if (Guid.TryParse(id, out var key) && clients.TryGetValue(key, out var peer) && peer.Kind is "dock" or "scoreDock")
        {
            peer.Approved = accept;
            peer.Send(JsonSerializer.Serialize(new { op = "paired", accept }));
        }
    }
    public void Publish(string packet, string overlay)
    {
        lock (gate)
        {
            last = packet; lastOverlay = overlay;
            foreach (var p in clients.Values)
            {
                if (p.Kind == "dock") p.Send(packet);
                else if (p.Kind == "overlay") p.Send(overlay);
            }
        }
    }
    // Never replay audio on a new socket, even if a source was refreshed mid-alert.
    // Timer cues go to one stage. Older scenes with separate sources still use player.html.
    internal bool ScoreSound(string packet)
    {
        lock (gate)
        {
            var receiver = stageOwner ?? audioOwner;
            receiver?.Send(packet);
            return receiver != null;
        }
    }
    public bool Output(string packet)
    {
        lock (gate)
        {
            audioOwner?.Send(packet);
            return audioOwner != null;
        }
    }
    public void StopOutput()
    {
        foreach (var c in clients.Values) if (c.Kind == "output") c.Send("""{"op":"stop"}""");
    }
    public async ValueTask DisposeAsync()
    {
        foreach (var c in clients.Values) c.Stop.Cancel();
        await web.StopAsync(TimeSpan.FromSeconds(3)).ConfigureAwait(false);
        await web.DisposeAsync().ConfigureAwait(false);
    }
}
