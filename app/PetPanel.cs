using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Amethyst;

// A separate controller keeps the entire server UI in the desktop workspace.
// This surface never receives the desktop message bridge, host objects or Twitch grants.
public sealed class PetPanel(Form parent, Func<CoreWebView2Environment> environment, Action<string> problem) : IDisposable
{
    const string Site = "https://pets.kopch02.ru";
    WebView2? panel;
    string login = "";
    bool requested, loaded, failed;
    Rectangle slot;
    string Entry => Site + "/c/" + login + "/desktop";
    public static bool InChannel(Uri url, string channel) =>
        Services.ValidLogin().IsMatch(channel) && url.GetLeftPart(UriPartial.Authority) == Site &&
        url.AbsolutePath.StartsWith("/c/" + channel + "/", StringComparison.Ordinal)
        && !url.AbsolutePath.Contains('%') && url.UserInfo.Length == 0;
    public static bool BrowserRoute(Uri url, string channel) => InChannel(url, channel)
        && (url.AbsolutePath == "/c/" + channel + "/desktop/approve" || url.AbsolutePath == "/c/" + channel + "/auth/start");
    public async Task ShowAsync(string channel, Rectangle area)
    {
        if (!Services.ValidLogin().IsMatch(channel)) return;
        if (login != channel) Dispose();
        requested = true;
        login = channel;
        slot = area;
        if (panel != null) { Layout(); return; }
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
                if (uri.AbsolutePath == "/c/" + channel + "/login")
                {
                    e.Cancel = true;
                    parent.BeginInvoke((Action)(() => { if (panel == view) core.Navigate(Entry); }));
                }
            };
            core.NavigationCompleted += (_, e) =>
            {
                if (panel != view || e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                if (!e.IsSuccess || e.HttpStatusCode >= 400)
                {
                    Error(view, e.HttpStatusCode == 404 ? "Проверьте логин канала и версию панели на домашнем сервере." : "Проверьте доступ к домашней сети и сертификат pets.kopch02.ru."); return;
                }
                loaded = true;
                Layout();
            };
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    Error(view, "Не удалось отобразить страницу. Попробуйте загрузить её ещё раз.");
            };
            core.Navigate(Entry);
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
        var view = panel;
        panel = null;
        requested = loaded = failed = false;
        login = "";
        view?.Dispose();
    }
}
