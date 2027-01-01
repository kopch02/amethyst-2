using Amethyst;
using System.Text.Json;
using System.Net.WebSockets;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Optional real-player check. Fresh profile, loopback and no account or OBS.
// The only allowed sample is the non-musical YouTube clip "Me at the zoo".
static class YouTubePublic
{
    sealed class ProbeForm : Form { protected override bool ShowWithoutActivation => true; }
    public static void Check(bool watch = false)
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            using var form = new ProbeForm { Opacity = 0, ShowInTaskbar = false, ClientSize = new Size(640, 380) };
            form.Shown += async (_, _) =>
            {
                try { if (watch) await Watch(); else await Run(form); }
                catch (Exception ex) { error = ex; }
                finally { form.Close(); }
            };
            Application.Run(form);
        }) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        if (!thread.Join(65000)) throw new TimeoutException("YouTube WebView");
        if (error != null) throw error;
    }

    static async Task Watch()
    {
        await using var server = new LocalServer(0);
        await server.Start();
        using var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Origin", server.Origin);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(53));
        var ct = timeout.Token;
        await socket.ConnectAsync(new Uri(server.Origin.Replace("http:", "ws:") + "/wire?kind=video&clips=1"), ct);
        await socket.SendAsync("watch-ready"u8.ToArray().AsMemory(), WebSocketMessageType.Text, true, ct);
        var folder = Path.GetFullPath(Path.Combine("artifacts", "native-test-video", Guid.NewGuid().ToString("N")));
        var id = Guid.NewGuid().ToString();
        const int offset = 4;
        var order = JsonSerializer.SerializeToElement(new { id, video = "jNQXAC9IVRw", local = 0, volume = 50, offset });
        string state = "", audio = "", clip = "";
        int elapsed = 0, firstPosition = 0;
        long firstPlaying = 0;
        using var player = new WatchPlayer(server, folder, order, obj =>
        {
            var m = JsonSerializer.SerializeToElement(obj);
            state = m.GetProperty("state").GetString()!;
            if (m.TryGetProperty("elapsed", out var ms)) elapsed = ms.GetInt32();
            if (m.TryGetProperty("audio", out var output)) audio = output.GetString()!;
            if (m.TryGetProperty("clip", out var image)) clip = image.GetString()!;
            if (state != "playing" || m.GetProperty("ad").GetBoolean() || m.GetProperty("seeking").GetBoolean()) firstPlaying = 0;
            else if (firstPlaying == 0 || elapsed < firstPosition)
            {
                firstPlaying = Environment.TickCount64;
                firstPosition = elapsed;
            }
            Console.WriteLine($"Watch {state}, output {audio}, clip {clip}, elapsed {elapsed}ms");
        }, silent: true);
        await player.Start();
        var buffer = new byte[200000];
        bool signal = false;
        int frames = 0, blocks = 0;
        var sizes = new HashSet<int>();
        void SetClip(bool showClip)
        {
            player.Clip(id, showClip);
            server.Video(JsonSerializer.Serialize(new { action = "clip", id, showClip }));
        }
        async Task<string> Receive()
        {
            int total = 0;
            ValueWebSocketReceiveResult part;
            do
            {
                part = await socket.ReceiveAsync(buffer.AsMemory(total), ct);
                total += part.Count;
            } while (!part.EndOfMessage);
            using var packet = JsonDocument.Parse(buffer.AsMemory(0, total));
            var msg = packet.RootElement;
            var action = msg.GetProperty("action").GetString()!;
            if (action == "pcm")
            {
                var samples = msg.GetProperty("data").GetBytesFromBase64();
                if (msg.GetProperty("id").GetString() != id || samples.Length != 16384) throw new Exception("Invalid audio block");
                signal |= samples.Any(b => b != 0);
                blocks++;
            }
            if (action == "frame")
            {
                var jpeg = msg.GetProperty("data").GetBytesFromBase64();
                if (msg.GetProperty("id").GetString() != id || jpeg.Length < 64 || jpeg.Length > 147456)
                    throw new Exception("Invalid video packet");
                using var stream = new MemoryStream(jpeg);
                using var image = Image.FromStream(stream);
                if (image.Width != 640 || image.Height != 360) throw new Exception("Unexpected frame size");
                frames++;
                sizes.Add(jpeg.Length);
            }
            return action;
        }
        if (await Receive() != "watch") throw new Exception("Missing watch state");
        async Task Until(Func<bool> done)
        {
            while (!done())
            {
                if (state is "error" or "ended" or "blocked" or "timeout" || audio == "unavailable")
                    throw new Exception("Watch failed: " + state + " / " + audio);
                await Task.Delay(100, ct);
            }
        }
        await Until(() => state == "playing" && firstPlaying != 0 && elapsed - firstPosition > 2300 && audio == "ok");
        // Buffering can slow progress. Only reject sustained fast playback here.
        var wallMs = Environment.TickCount64 - firstPlaying;
        Console.WriteLine($"Watch advanced {elapsed - firstPosition}ms in {wallMs}ms");
        if (firstPosition < offset * 1000 - 500) throw new Exception("Recovery position missing");
        if (elapsed - firstPosition > wallMs * 1.4 + 250) throw new Exception("Watch playback too fast");
        while (!signal)
            if (await Receive() != "pcm") throw new Exception("Missing audio block");
        SetClip(true);
        while (await Receive() != "clip")
            if (frames != 0) throw new Exception("Frame before opt-in");
        int before = blocks;
        long start = Environment.TickCount64;
        while (frames < 12 || blocks - before < 26)
        {
            await Receive();
            if (clip == "unavailable" || Environment.TickCount64 - start > 4500)
                throw new Exception($"Missing video or audio: {frames} frames, {blocks - before} audio packets, {clip}");
        }
        if (sizes.Count < 2) throw new Exception("No change in decoded clip");
        Console.WriteLine($"OK {frames} frames, {sizes.Count} sizes, {blocks - before} audio packets over {Environment.TickCount64 - start}ms");
        player.Pause(true);
        server.Video("""{"action":"pause"}""");
        await Until(() => state == "paused");
        int at = elapsed;
        while (await Receive() != "pause") { }
        SetClip(false);
        if (await Receive() != "clip") throw new Exception("Unexpected media during pause");
        frames = 0;
        await Task.Delay(540, ct);
        player.Pause(false);
        server.Video("""{"action":"resume"}""");
        await Until(() => state == "playing" && elapsed > at + 250);
        if (await Receive() != "resume" || await Receive() != "pcm") throw new Exception("Audio did not resume");
        // Let this short non-musical clip finish naturally. A pause near the
        // end and the actual end must remain distinguishable to the queue.
        player.Level(0, 0);
        server.Video("""{"action":"level","volume":0}""");
        while (await Receive() != "level")
            if (frames > 0) throw new Exception("Clip still enabled");
        SetClip(true);
        if (await Receive() != "clip" || await Receive() != "frame") throw new Exception("Missing silent clip");
        SetClip(false);
        await Until(() => state == "ended");
        Console.WriteLine("OK watch page, opt-in video, independent OBS mute, pause, audio-only resume and natural end");
    }

    static async Task Run(Form form)
    {
        await using var server = new LocalServer(0);
        await server.Start();
        var folder = Path.GetFullPath(Path.Combine("artifacts", "native-test-video", Guid.NewGuid().ToString("N")));
        var env = await CoreWebView2Environment.CreateAsync(null, folder);
        using var view = new WebView2 { Dock = DockStyle.Fill };
        form.Controls.Add(view);
        await view.EnsureCoreWebView2Async(env);
        var core = view.CoreWebView2;
        core.IsMuted = true;
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        core.AddWebResourceRequestedFilter("https://www.youtube.com/embed/*", CoreWebView2WebResourceContext.Document, CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (_, e) =>
        {
            var valid = e.Request.Headers.GetHeader("Referer") == server.Origin + "/";
            Console.WriteLine("YouTube embed sent local origin as referer: " + valid);
        };
        var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        core.NavigationCompleted += (_, e) => loaded.TrySetResult(e.IsSuccess);
        core.Navigate(server.Origin + "/video.html");
        if (!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(6))) throw new Exception("Cannot load video page");
        await core.ExecuteScriptAsync("""
            document.body.classList.add('audio-only')
            window.probe = { events: [], code: null, saw2x: false }
            let sample
            window.addEventListener('message', e => {
              if (!['https://www.youtube.com', 'https://www.youtube-nocookie.com'].includes(e.origin)) return
              if (e.source !== document.querySelector('iframe')?.contentWindow) return
              let m
              try { m = JSON.parse(e.data) } catch { return }
              if (m.event === 'onError') probe.code = Number(m.info)
              if (['onError','initialDelivery','onReady','onStateChange','onAutoplayBlocked'].includes(m.event))
                probe.events.push(m.event + (m.event === 'onStateChange' ? Number(m.info) : ''))
              const state = m.event === 'onStateChange' ? m.info : m.info?.playerState
              const rate = m.event === 'onPlaybackRateChange' ? m.info : m.info?.playbackRate
              if (Number.isFinite(state)) probe.state = state
              if (Number.isFinite(rate)) probe.rate = rate
              if (Number.isFinite(m.info?.volume)) probe.level = m.info.volume
              if (typeof m.info?.muted === 'boolean') probe.muted = m.info.muted
              if (probe.requested2x && rate === 2) probe.saw2x = true
              if (probe.state !== 1 || probe.rate !== 1) {
                sample = null
                probe.ok = false
                return
              }
              // Use the iframe's actual position, never the UI's extrapolated time.
              const seconds = m.info?.currentTime
              if (!Number.isFinite(seconds) || seconds < .25) return
              const now = performance.now()
              sample ??= { now, seconds }
              if (now - sample.now < 2000) return
              probe.wallMs = Math.round(now - sample.now)
              probe.mediaMs = Math.round((seconds - sample.seconds) * 1000)
              sample = null
              const normal = Math.abs(probe.mediaMs - probe.wallMs) < probe.wallMs * .25
              if (!probe.requested2x) {
                if (!normal || probe.level !== 1 || probe.muted !== false) return
                if (getComputedStyle(document.querySelector('iframe')).visibility !== 'hidden') return
                probe.quiet = { mediaMs: probe.mediaMs, wallMs: probe.wallMs, level: probe.level }
                document.body.classList.remove('audio-only')
                // Some players ignore this request. If accepted, require a return to 1x.
                probe.requested2x = true
                player.level(51)
                e.source.postMessage(JSON.stringify({
                  event: 'command', func: 'setPlaybackRate', args: [2], id: 'amethyst'
                }), e.origin)
              } else probe.ok = normal && probe.level === 51 && probe.muted === false &&
                getComputedStyle(document.querySelector('iframe')).visibility === 'visible'
            })
            import('./video.js').then(({ youtube }) => {
              window.player = youtube(document.body, status => probe.done = status, d => {
                if (!d.paused && d.elapsed > 500) probe.started = true
              }, () => probe.done = 'fast')
              player.start('jNQXAC9IVRw', 1, 1)
            })
            """);
        for (var i = 0; i < 205; i++)
        {
            await Task.Delay(250);
            if (await core.ExecuteScriptAsync("!!(probe.ok && probe.started || probe.done)") != "true") continue;
            Console.WriteLine(await core.ExecuteScriptAsync("probe"));
            if (await core.ExecuteScriptAsync("!!probe.ok && !probe.done && probe.rate === 1") != "true") throw new Exception("Normal playback not confirmed");
            await core.ExecuteScriptAsync("player.stop()");
            Console.WriteLine("OK muted WebView2 player confirmed 1x playback and normal progress");
            return;
        }
        throw new TimeoutException(await core.ExecuteScriptAsync("probe"));
    }
}
