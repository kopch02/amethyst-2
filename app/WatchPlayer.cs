using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Amethyst;

// One order owns one ordinary watch document. Never install the desktop bridge
// in this view. Only bounded audio blocks and opt-in video frames may pass.
public sealed class WatchPlayer : IDisposable
{
    sealed class PlayerForm : Form { protected override bool ShowWithoutActivation => true; }
    static readonly Lazy<string> Script = new(() =>
    {
        using var reader = new StreamReader(typeof(WatchPlayer).Assembly.GetManifestResourceStream("WatchPage.js")!);
        return reader.ReadToEnd().Trim().TrimEnd(';');
    });
    readonly LocalServer server;
    readonly Action<object> notify;
    readonly string id, video, folder;
    readonly int offset;
    readonly bool silent;
    readonly PlayerForm window;
    readonly WebView2 view = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(23, 27, 31) };
    readonly System.Windows.Forms.Timer timer = new() { Interval = 350 };
    readonly Stopwatch clock = new();
    readonly TimeSpan limit;
    bool disposed, ready, polling, started, paused, showClip;
    int volume, obs, command;
    ulong navigation;
    long lastMessage, lastPacket, lastFrame, waitingForFrame;
    string lastState = "", lastAudio = "", lastClip = "";

    public WatchPlayer(LocalServer server, string root, JsonElement order, Action<object> notify, bool silent = false)
    {
        this.server = server;
        this.notify = notify;
        this.silent = silent;
        id = order.Str("id");
        video = order.Str("video");
        offset = Math.Clamp(order.Num("offset"), 0, 86400);
        if (!Guid.TryParseExact(id, "D", out _) || !Connections.ValidVideo(video))
            throw new ArgumentException("Invalid order");
        folder = Path.Combine(root, "YouTube");
        volume = Math.Clamp(order.Num("local"), 0, 100);
        obs = Math.Clamp(order.Num("volume"), 0, 100);
        paused = order.Yes("paused");
        showClip = order.Yes("showClip");
        limit = TimeSpan.FromMinutes(Math.Clamp(order.Num("minutes", 10), 1, 60));
        window = new PlayerForm
        {
            Text = "YouTube · Аметист", ClientSize = new Size(960, 600), MinimumSize = new Size(480, 320),
            WindowState = FormWindowState.Minimized, StartPosition = FormStartPosition.CenterScreen,
            ShowInTaskbar = !silent, Opacity = silent ? 0 : 1, BackColor = view.DefaultBackgroundColor
        };
        window.Controls.Add(view);
        window.FormClosing += (_, e) =>
        {
            if (disposed || e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            window.BeginInvoke(() => Finish("closed"));
        };
        timer.Tick += async (_, _) => await Tick();
    }

    public static bool IsOrder(string source, string video) =>
        Connections.ValidVideo(video) && Uri.TryCreate(source, UriKind.Absolute, out var u) &&
        u.GetLeftPart(UriPartial.Authority) == "https://www.youtube.com" && u.UserInfo.Length == 0 &&
        u.AbsolutePath == "/watch" && Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(u.Query)
            .TryGetValue("v", out var value) && value.Count == 1 && value[0] == video;

    public async Task Start()
    {
        try
        {
            server.Watch(id, obs, paused, showClip);
            if (!paused) clock.Start();
            timer.Start();
            window.Show();
            var options = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
            var env = await CoreWebView2Environment.CreateAsync(null, folder, options);
            if (disposed) return;
            await view.EnsureCoreWebView2Async(env);
            if (disposed) return;
            var core = view.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.IsMuted = true;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.NavigationStarting += (_, e) =>
            {
                if (!IsOrder(e.Uri, video)) { e.Cancel = true; return; }
                navigation = e.NavigationId;
                ready = false;
                core.IsMuted = true;
            };
            core.DOMContentLoaded += (_, e) =>
            {
                if (!disposed && navigation == e.NavigationId) ready = IsOrder(core.Source, video);
            };
            core.NavigationCompleted += (_, e) =>
            {
                // The watch page may replace an in-flight navigation on first load.
                if (disposed || e.NavigationId != navigation || ready || e.IsSuccess ||
                    e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                var failed = e.NavigationId;
                window.BeginInvoke(() => { if (!ready && navigation == failed) Finish("error"); });
            };
            core.SourceChanged += (_, _) =>
            {
                if (!disposed && ready && !IsOrder(core.Source, video))
                {
                    core.IsMuted = true;
                    window.BeginInvoke(() => Finish(started ? "ended" : "error"));
                }
            };
            core.WebMessageReceived += (_, e) => MediaPacket(e);
            core.Navigate("https://www.youtube.com/watch?v=" + video + (offset > 0 ? $"&t={offset}s" : ""));
        }
        catch (Exception ex) { if (silent) Console.WriteLine("Watch setup: " + ex.GetType().Name); Finish("error"); }
    }

    bool Relay => !disposed && obs > 0 && server.WatchReceiver == "ready";
    bool RelayClip => !disposed && showClip && server.VideoClips && server.WatchReceiver == "ready";
    void MediaPacket(CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!ready || paused || (!Relay && !RelayClip) || !IsOrder(e.Source, video)) return;
        var json = e.WebMessageAsJson;
        if (json.Length > (RelayClip ? 196608 + 256 : 22100)) return;
        try
        {
            using var packet = JsonDocument.Parse(json);
            var obj = packet.RootElement;
            if (obj.ValueKind != JsonValueKind.Object || obj.Str("id") != id) return;
            if (obj.TryGetProperty("frame", out var frame))
            {
                var now = Environment.TickCount64;
                if (RelayClip && now - lastFrame >= 25 && frame.ValueKind == JsonValueKind.String &&
                    server.WatchFrame(id, frame.GetString()!)) lastFrame = now;
                return;
            }
            if (!Relay || json.Length is < 21848 or > 22100) return;
            var data = obj.Str("data");
            if (data.Length != 21848 || !data.EndsWith("==", StringComparison.Ordinal)) return;
            lastPacket = Environment.TickCount64;
            server.WatchAudio(id, data);
        }
        catch (JsonException) { }
    }

    public void Show()
    {
        if (disposed || silent) return;
        window.WindowState = FormWindowState.Normal;
        window.Activate();
    }
    public void Level(int local, int output)
    {
        var old = volume;
        volume = Math.Clamp(local, 0, 100);
        obs = Math.Clamp(output, 0, 100);
        if (!disposed && volume == 0 && view.CoreWebView2 != null) view.CoreWebView2.IsMuted = true;
        if (volume != old) _ = Tick();
    }
    public void Clip(string order, bool value)
    {
        if (disposed || order != id || showClip == value) return;
        showClip = value;
        lastFrame = waitingForFrame = 0;
        _ = Tick();
    }
    public void Pause(bool value)
    {
        if (disposed || paused == value) return;
        paused = value;
        if (paused) clock.Stop(); else clock.Start();
        command++;
        if (paused && view.CoreWebView2 != null) view.CoreWebView2.IsMuted = true;
        _ = Tick();
    }

    async Task Tick()
    {
        if (disposed) return;
        if (clock.Elapsed >= limit) { Finish("limit"); return; }
        if (!started && clock.Elapsed >= TimeSpan.FromSeconds(45)) { Finish("timeout"); return; }
        if (polling || !ready) return;
        polling = true;
        try
        {
            var core = view.CoreWebView2;
            if (!IsOrder(core.Source, video)) return;
            var sent = command;
            var sentVolume = volume;
            var sentNavigation = navigation;
            var args = JsonSerializer.Serialize(new { id, video, volume, paused, command, relay = Relay, showClip = RelayClip });
            var json = await core.ExecuteScriptAsync("(" + Script.Value + ")(" + args + ")").WaitAsync(TimeSpan.FromSeconds(6));
            if (disposed || sent != command || sentVolume != volume || sentNavigation != navigation ||
                !ready || !IsOrder(core.Source, video)) return;
            var result = JsonSerializer.Deserialize<JsonElement>(json);
            string state = result.Str("state");
            if (state is "ended" or "error") { Finish(state); return; }
            if (state is not ("playing" or "paused" or "loading" or "buffering" or "blocked")) return;
            if (state == "playing") started = true;
            if (!started && state == "paused" && !paused) state = "blocked";
            core.IsMuted = silent || volume == 0 || paused || state is "loading" or "blocked" || !result.Yes("levelReady");
            var now = Environment.TickCount64;
            var audio = !Relay ? "off" : result.Str("audio") == "unavailable" ? "unavailable" :
                lastPacket > 0 && now - lastPacket < 1600 ? "ok" : "waiting";
            var sending = RelayClip && state == "playing" && !result.Yes("ad");
            if (!sending || lastFrame > 0 && now - lastFrame < 1200) waitingForFrame = 0;
            else if (waitingForFrame == 0) waitingForFrame = now;
            var clip = !sending ? "off" : result.Str("clip") == "unavailable" ||
                waitingForFrame > 0 && now - waitingForFrame > 4000 ? "unavailable" :
                waitingForFrame == 0 ? "ok" : "waiting";
            if (state == lastState && audio == lastAudio && clip == lastClip && now - lastMessage < 1400) return;
            lastMessage = now;
            lastState = state;
            lastAudio = audio;
            lastClip = clip;
            notify(new { op = "watchState", id, state, audio, clip, ad = result.Yes("ad"), seeking = result.Yes("seeking"),
                elapsed = Math.Max(0, result.Num("elapsed")), duration = Math.Max(0, result.Num("duration")) });
        }
        catch (Exception ex) { if (silent) Console.WriteLine("Watch poll: " + ex.GetType().Name); Finish("error"); }
        finally { polling = false; }
    }
    void Finish(string state)
    {
        if (disposed) return;
        Dispose();
        notify(new { op = "watchState", id, state });
    }
    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        timer.Dispose();
        window.Dispose();
    }
}
