using Amethyst;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class PetWindow
{
    // A new browser profile. Only the public pairing page is opened, no confirmation or user data.
    public static void Check(string channel)
    {
        if (!Services.ValidLogin().IsMatch(channel)) throw new ArgumentException();
        Exception? error = null;
        var thread = new Thread(() =>
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            using var form = new ProbeForm { Opacity = 0, ShowInTaskbar = false, ClientSize = new Size(1110, 760) };
            var folder = Path.GetFullPath(Path.Combine("artifacts", "native-test-pets", Guid.NewGuid().ToString("N")));
            form.Shown += async (_, _) =>
            {
                try
                {
                    var env = await CoreWebView2Environment.CreateAsync(null, folder);
                    using var pets = new PetPanel(form, () => env, text => error = new Exception(text));
                    var bounds = new Rectangle(190, 90, 900, 612);
                    await pets.ShowAsync(channel, bounds);
                    var view = form.Controls.OfType<WebView2>().Single();
                    for (var i = 0; i < 100 && !view.Visible && error == null; i++) await Task.Delay(100);
                    if (error != null) return;
                    if (view.Bounds != bounds || !view.Visible) throw new Exception("Panel visibility or bounds");
                    var ready = await view.CoreWebView2.ExecuteScriptAsync("!!(document.querySelector('a[href^=\u0022desktop/approve\u0022]')&&document.querySelector('#status'))");
                    if (ready != "true") throw new Exception("Unexpected server page");
                    if (view.CoreWebView2.Settings.IsWebMessageEnabled || view.CoreWebView2.Settings.AreHostObjectsAllowed) throw new Exception("Native bridge exposed");
                    await Task.Delay(2600);
                    if (await view.CoreWebView2.ExecuteScriptAsync("document.querySelector('#status')?.textContent.includes('Ожидаем')") != "true") throw new Exception("Pairing not polling");
                    pets.Hide();
                    if (view.Visible) throw new Exception("Tab not hidden");
                    var adjusted = new Rectangle(168, 80, 600, 405);
                    await pets.ShowAsync(channel, adjusted);
                    if (!view.Visible || view.Bounds != adjusted || form.Controls.OfType<WebView2>().Count() != 1) throw new Exception("Reopen or resize");
                    pets.Dispose();
                    if (!view.IsDisposed) throw new Exception("Did not close");
                    Console.WriteLine("OK isolated native WebView, trusted HTTPS, device confirmation, polling, switching, resizing and closing");
                }
                catch (Exception e) { error = e; }
                finally { form.Close(); }
            };
            Application.Run(form);
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        if (!thread.Join(22000)) throw new TimeoutException();
        if (error != null) throw error;
    }
    sealed class ProbeForm : Form { protected override bool ShowWithoutActivation => true; }
}
