using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Amethyst;

// A separate controller keeps the entire server UI in the desktop workspace.
// This surface never receives the desktop message bridge, host objects or Twitch grants.
public sealed class PetPanel(Form parent, Func<CoreWebView2Environment> environment, Action<string> problem,
    Func<string>? musicChannel = null, PetEffects? effects = null) : IDisposable
{
    const string Site = "https://pets.kopch02.ru";
    WebView2? panel;
    string login = "";
    bool requested, loaded, failed, needsLogin;
    System.Windows.Forms.Timer? queueTimer;
    System.Windows.Forms.Timer? effectTimer;
    bool readingEffect;
    int navigation;
    int? musicWaiting;
    Rectangle slot;
    string Dashboard => Site + "/c/" + login + "/";
    string Entry => Dashboard + "desktop";
    public static bool InChannel(Uri url, string channel) =>
        Services.ValidLogin().IsMatch(channel) && url.GetLeftPart(UriPartial.Authority) == Site &&
        url.AbsolutePath.StartsWith("/c/" + channel + "/", StringComparison.Ordinal)
        && !url.AbsolutePath.Contains('%') && url.UserInfo.Length == 0;
    public static bool BrowserRoute(Uri url, string channel) => InChannel(url, channel)
        && (url.AbsolutePath == "/c/" + channel + "/desktop/approve" || url.AbsolutePath == "/c/" + channel + "/auth/start");
    static bool PanelRoute(Uri url, string channel) => InChannel(url, channel) &&
        url.AbsolutePath == "/c/" + channel + "/" && url.Query.Length == 0;
    public static bool MusicRoute(Uri url, string channel, string connected) =>
        channel == connected && PanelRoute(url, channel);
    void StopEffects()
    {
        navigation++;
        effectTimer?.Stop();
        effects?.Update(null);
    }
    async Task ReadEffect()
    {
        if (readingEffect || effects == null || effectTimer?.Enabled != true) return;
        var version = navigation;
        readingEffect = true;
        try
        {
            var core = panel?.CoreWebView2;
            if (core == null || !Uri.TryCreate(core.Source, UriKind.Absolute, out var url) || !PanelRoute(url, login))
            {
                effects.Update(null);
                return;
            }
            // Read only the bounded projection. Keep receiving signals while another tab is in front.
            var json = await core.ExecuteScriptAsync("window.__amethystPetFx ?? null");
            if (version == navigation) effects.Update(PetEffect.Parse(json, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or OperationCanceledException)
        {
            if (version == navigation) effects.Update(null);
        }
        finally { readingEffect = false; }
    }
    public void MusicWaiting(int? count)
    {
        int? next = count is >= 0 and <= 50 ? count : null;
        if (next == musicWaiting) return;
        musicWaiting = next;
        _ = ReportWaiting();
    }
    async Task ReportWaiting()
    {
        if (failed || queueTimer?.Enabled != true || musicWaiting is not int count) return;
        try
        {
            var core = panel?.CoreWebView2;
            if (core == null || !Uri.TryCreate(core.Source, UriKind.Absolute, out var url) ||
                !MusicRoute(url, login, musicChannel?.Invoke() ?? "")) return;
            // Only a bounded integer is interpolated. No desktop API is exposed to the page.
            await core.ExecuteScriptAsync(
                "if (location.origin === 'https://pets.kopch02.ru' && !location.search && /^\\/c\\/[a-z0-9_]{1,25}\\/$/.test(location.pathname)) " +
                "window.dispatchEvent(new CustomEvent('amethyst-music-queue',{detail:" +
                count.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}))");
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Runtime.InteropServices.COMException or OperationCanceledException)
        {
            // The controller can disappear during navigation or shutdown.
        }
    }
    public Task WarmAsync(string channel) => panel != null && login == channel
        ? Task.CompletedTask : LoadAsync(channel, Rectangle.Empty, false);
    public Task ShowAsync(string channel, Rectangle area) => LoadAsync(channel, area, true);
    async Task LoadAsync(string channel, Rectangle area, bool foreground)
    {
        if (!Services.ValidLogin().IsMatch(channel)) return;
        if (login != channel || failed && !requested) Dispose();
        requested = foreground;
        login = channel;
        slot = area;
        if (panel != null)
        {
            if (needsLogin && requested)
            {
                needsLogin = false;
                panel.CoreWebView2.Navigate(Entry);
            }
            Layout();
            return;
        }
        failed = false;
        var view = panel = new WebView2 { Visible = false, DefaultBackgroundColor = parent.BackColor, TabStop = true };
        parent.Controls.Add(view);
        view.BringToFront();
        Layout();
        try
        {
            var env = environment();
            var options = env.CreateCoreWebView2ControllerOptions();
            options.ProfileName = "Pets-" + login;
            await view.EnsureCoreWebView2Async(env, options);
            if (view != panel) return;
            var core = view.CoreWebView2;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            if (effects != null)
            {
                using var reader = new StreamReader(typeof(PetPanel).Assembly.GetManifestResourceStream("PetEffects.js")!);
                await core.AddScriptToExecuteOnDocumentCreatedAsync(reader.ReadToEnd());
                if (panel != view) return;
            }
            // Redirected requests can reach WebResourceRequested before NavigationStarting.
            // Stop the login request locally so an expired background session cannot start OAuth.
            string loginPage = Dashboard + "login";
            core.AddWebResourceRequestedFilter(loginPage, CoreWebView2WebResourceContext.Document,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, e) =>
            {
                if (panel != view || requested || e.Request.Uri != loginPage) return;
                needsLogin = true;
                e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(), 204, "No Content", "");
            };
            core.PermissionRequested += (_, e) => e.State = e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead && e.IsUserInitiated && Uri.TryCreate(e.Uri, UriKind.Absolute, out var prompt) && InChannel(prompt, channel)
                ? CoreWebView2PermissionState.Default : CoreWebView2PermissionState.Deny;
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (panel != view || !requested || !e.IsUserInitiated || !Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri)) return;
                if (BrowserRoute(uri, channel) || uri.Scheme == "https" && uri.Host is "kopch02.ru" or "dev.twitch.tv") OpenBrowser(uri);
                else if (InChannel(uri, channel)) core.Navigate(uri.AbsoluteUri);
            };
            core.NavigationStarting += (_, e) =>
            {
                if (panel != view || !Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri)) { e.Cancel = true; return; }
                if (BrowserRoute(uri, channel))
                {
                    e.Cancel = true;
                    if (requested && e.IsUserInitiated) OpenBrowser(uri);
                    return;
                }
                if (!InChannel(uri, channel)) { e.Cancel = true; return; }
                queueTimer?.Stop();
                StopEffects();
                if (uri.AbsolutePath == "/c/" + channel + "/login")
                {
                    e.Cancel = true;
                    loaded = false;
                    needsLogin = true;
                    // A hidden startup must never create a pairing request or launch the browser.
                    if (requested) parent.BeginInvoke((Action)(() =>
                    {
                        if (panel != view || !requested || !needsLogin) return;
                        needsLogin = false;
                        core.Navigate(Entry);
                    }));
                }
            };
            core.NavigationCompleted += (_, e) =>
            {
                if (panel != view || needsLogin || e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                if (!e.IsSuccess || e.HttpStatusCode >= 400)
                {
                    Error(view, e.HttpStatusCode == 404 ? "Проверьте логин канала и версию панели на домашнем сервере." : "Проверьте доступ к домашней сети и сертификат pets.kopch02.ru."); return;
                }
                loaded = true;
                Layout();
                if (!Uri.TryCreate(core.Source, UriKind.Absolute, out var page) || !PanelRoute(page, channel)) return;
                if (effects != null)
                {
                    if (effectTimer == null)
                    {
                        effectTimer = new System.Windows.Forms.Timer { Interval = 200 };
                        effectTimer.Tick += (_, _) => _ = ReadEffect();
                    }
                    effectTimer.Start();
                    _ = ReadEffect();
                }
                if (musicChannel != null)
                {
                    if (queueTimer == null)
                    {
                        queueTimer = new System.Windows.Forms.Timer { Interval = 20000 };
                        queueTimer.Tick += (_, _) => _ = ReportWaiting();
                    }
                    queueTimer.Start();
                    _ = ReportWaiting();
                }
            };
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    Error(view, "Не удалось отобразить страницу. Попробуйте загрузить её ещё раз.");
            };
            // Reuse the channel's existing profile. Only an explicit visit may start pairing.
            core.Navigate(requested ? Entry : Dashboard);
        }
        catch (Exception) { Error(view, "Не удалось запустить встроенную панель. Проверьте WebView2."); }
    }
    void OpenBrowser(Uri uri)
    {
        try { Browser.Open(uri.AbsoluteUri); }
        catch { if (panel != null) Error(panel, "Не удалось открыть браузер для подтверждения."); }
    }
    void Error(WebView2 current, string text)
    {
        if (panel != current || failed) return;
        StopEffects();
        failed = true;
        current.Visible = false;
        if (requested) problem(text);
    }
    void Layout()
    {
        if (panel == null) return;
        var area = Rectangle.Intersect(slot, parent.ClientRectangle);
        if (area.Width < 10 || area.Height < 10) { panel.Visible = false; return; }
        panel.Bounds = area;
        panel.Visible = requested && loaded && !failed;
        if (panel.Visible) panel.BringToFront();
    }
    public void Hide()
    {
        requested = false;
        if (failed) { Dispose(); return; }
        if (panel != null) panel.Visible = false;
    }
    public void Home()
    {
        if (failed) { Reload(); return; }
        panel?.CoreWebView2?.Navigate(Entry);
    }
    public void Reload()
    {
        if (failed)
        {
            var name = login; Dispose(); _ = ShowAsync(name, slot); return;
        }
        panel?.CoreWebView2?.Reload();
    }
    public void Dispose()
    {
        StopEffects();
        effectTimer?.Dispose();
        effectTimer = null;
        queueTimer?.Dispose();
        queueTimer = null;
        var view = panel;
        panel = null;
        requested = loaded = failed = needsLogin = false;
        login = "";
        view?.Dispose();
    }
}
