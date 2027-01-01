using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Amethyst;

// The official alerts widget owns the sound selection and speech synthesis.
// It has a separate, muted WebView and never gets the desktop message handler.
internal sealed class DonationAlertsWidget(string root, string url, Action<JsonElement> receive, Action<string> status,
    Action<CoreWebView2>? prepare = null) : IDisposable
{
    sealed class BackgroundWindow : Form
    {
        protected override bool ShowWithoutActivation => true;
    }

    static readonly Lazy<string> Script = new(() =>
    {
        using var reader = new StreamReader(typeof(DonationAlertsWidget).Assembly.GetManifestResourceStream("DonationAlertsWidget.js")!);
        return reader.ReadToEnd();
    });

    readonly System.Windows.Forms.Timer timer = new();
    BackgroundWindow? window;
    WebView2? view;
    bool disposed, ready;
    string cycle = "";
    int failures;

    static string? Token(string source)
    {
        if (string.IsNullOrWhiteSpace(source) || source.Length > 4096 || source.Contains('\\') || source.Any(char.IsControl) ||
            !Uri.TryCreate(source, UriKind.Absolute, out var u) || u.Scheme != "https" || !u.IsDefaultPort ||
            u.IdnHost is not ("www.donationalerts.com" or "donationalerts.com") ||
            u.UserInfo.Length != 0 || u.Fragment.Length != 0 || u.AbsolutePath != "/widget/alerts") return null;
        var q = QueryHelpers.ParseQuery(u.Query);
        if (!q.TryGetValue("token", out var value) || value.Count != 1 || string.IsNullOrWhiteSpace(value[0]) ||
            q.TryGetValue("group_id", out var group) && (group.Count != 1 || group[0] != "1")) return null;
        return value[0];
    }

    internal static bool ValidUrl(string url) => Token(url) != null;

    internal async Task Start()
    {
        if (disposed || window != null) return;
        if (!ValidUrl(url)) { status("error"); return; }
        window = new BackgroundWindow
        {
            ClientSize = new Size(1024, 576), ShowInTaskbar = false, Opacity = 0,
            FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual,
            Location = new Point(-32000, -32000)
        };
        timer.Tick += async (_, _) =>
        {
            timer.Stop();
            if (view != null) Failed(view); // Navigation or widget startup timed out.
            else if (!disposed) await Connect();
        };
        window.Show();
        await Connect();
    }

    void Schedule(int milliseconds)
    {
        timer.Stop();
        timer.Interval = milliseconds;
        timer.Start();
    }

    void Failed(WebView2 current)
    {
        if (view != current) return;
        view = null;
        ready = false;
        // Dispose after the WebView event handler returns.
        window!.BeginInvoke((Action)current.Dispose);
        Schedule(Math.Min(60, 5 << Math.Min(failures++, 4)) * 1000);
        status("error");
    }

    async Task Connect()
    {
        var current = view = new WebView2 { Dock = DockStyle.Fill, TabStop = false };
        window!.Controls.Add(current);
        Schedule(45000);
        status("starting");
        try
        {
            var options = new CoreWebView2EnvironmentOptions(
                "--mute-audio --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding");
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, "DonationAlertsWidget"), options);
            if (current != view) return;
            var controller = env.CreateCoreWebView2ControllerOptions();
            controller.IsInPrivateModeEnabled = true;
            await current.EnsureCoreWebView2Async(env, controller);
            if (current != view) return;
            var core = current.CoreWebView2;
            core.IsMuted = true;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.FrameNavigationStarting += (_, e) => e.Cancel = true;
            var expected = Token(url);
            ulong navigation = 0;
            core.NavigationStarting += (_, e) =>
            {
                if (current != view || Token(e.Uri) != expected) { e.Cancel = true; return; }
                navigation = e.NavigationId;
                core.IsMuted = true;
                ready = false;
                Schedule(45000);
            };
            core.NavigationCompleted += (_, e) =>
            {
                if (e.NavigationId == navigation && (!e.IsSuccess || e.HttpStatusCode >= 400)) Failed(current);
            };
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    Failed(current);
            };
            core.WebMessageReceived += (_, e) =>
            {
                if (current != view || Token(e.Source) != expected) return;
                Packet(e.WebMessageAsJson);
            };
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Script.Value);
            if (view == current) prepare?.Invoke(core);
            if (view == current) core.Navigate(url);
        }
        catch (Exception) { Failed(current); }
    }

    // Narrow the untrusted web message to the fields consumed by the donation queue.
    // Never pass the widget URL, provider state, or arbitrary web commands along.
    void Packet(string json)
    {
        if (json.Length is < 2 or > 11200000) return;
        JsonElement data;
        try { data = JsonSerializer.Deserialize<JsonElement>(json); }
        catch (JsonException) { return; }
        string Field(string key, int limit) =>
            data.Part(key) is { ValueKind: JsonValueKind.String } v && v.GetString() is string s && s.Length <= limit ? s : "";
        var op = Field("op", 10);
        if (op == "ready")
        {
            if (ready) return;
            ready = true;
            failures = 0;
            timer.Stop();
            status("online");
            return;
        }
        if (!ready || op is not ("activity" or "clip" or "end")) return;
        var eventId = Field("eventId", 120);
        var kind = Field("kind", 10);
        if (kind is not ("donation" or "follow") || eventId.Length == 0 ||
            eventId.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('_' or '-' or '.' or ':'))) return;
        var name = Field("name", 70);
        var currency = Field("currency", 8);
        var text = Field("text", 360);
        if (!Number(data.Part("amount"), out var amount) ||
            (kind == "donation" && (amount is <= 0 or > 1e12 || currency.Length < 3 || !currency.All(char.IsAsciiLetter)))) return;
        if (op != "clip")
        {
            if (op == "activity") cycle = Guid.NewGuid().ToString("N");
            receive(JsonSerializer.SerializeToElement(new { op, eventId, kind, name, amount, currency, text,
                cycle, startup = op == "activity" && data.Yes("startup") }));
            return;
        }
        var source = Field("source", 11184900);
        if (!ValidSource(source) || !Number(data.Part("volume"), out var volume) || volume is <= 0 or > 1 ||
            !Number(data.Part("rate"), out var rate) || rate is < .25 or > 4) return;
        receive(JsonSerializer.SerializeToElement(new
        {
            op, eventId, kind, name, amount, currency, text, cycle, source, volume, rate, voice = data.Yes("voice")
        }));
    }

    static bool Number(JsonElement value, out double number)
    {
        number = 0;
        return value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out number) && double.IsFinite(number);
    }

    static bool ValidSource(string source)
    {
        if (source.StartsWith("data:audio/", StringComparison.Ordinal))
        {
            var sep = source.IndexOf(";base64,", StringComparison.Ordinal);
            return sep is > 11 and < 64 && source.Length - sep - 8 is > 0 and <= 11184812;
        }
        return source.Length <= 4096 && Uri.TryCreate(source, UriKind.Absolute, out var u) &&
            u.Scheme == "https" && u.IsDefaultPort && u.UserInfo.Length == 0 && u.Fragment.Length == 0 &&
            (u.IdnHost == "donationalerts.com" || u.IdnHost.EndsWith(".donationalerts.com", StringComparison.Ordinal)) &&
            !u.AbsolutePath.StartsWith("/widget/", StringComparison.OrdinalIgnoreCase) &&
            !u.AbsolutePath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase);
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        view = null;
        timer.Dispose();
        window?.Dispose();
        window = null;
    }
}
