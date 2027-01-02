using Amethyst;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class PetWindow
{
    public static void CheckEffects()
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            using var form = new ProbeForm { Opacity = 0, ShowInTaskbar = false, ClientSize = new Size(800, 600) };
            var path = Path.GetFullPath(Path.Combine("artifacts", "native-test-pets", Guid.NewGuid().ToString("N")));
            var signal = Path.Combine(path, "pet-fire.txt");
            int visits = 0, pairings = 0, externalLogin = 0;
            bool signedIn = false;
            form.ControlAdded += (_, e) =>
            {
                if (e.Control is not WebView2 view) return;
                view.CoreWebView2InitializationCompleted += (_, _) =>
                {
                    var core = view.CoreWebView2;
                    core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                        CoreWebView2WebResourceRequestSourceKinds.All);
                    core.WebResourceRequested += (_, request) =>
                    {
                        // This test must never contact the actual pets server.
                        var uri = request.Request.Uri;
                        if (uri.EndsWith("/desktop")) pairings++;
                        if (uri.EndsWith("/c/sample/"))
                        {
                            visits++;
                            if (!signedIn)
                            {
                                request.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(), 302,
                                    "Found", "Location: https://pets.kopch02.ru/c/sample/login");
                                return;
                            }
                        }
                        var html = uri.EndsWith("/desktop") ?
                            "<script>localStorage.setItem('test-login','yes'); location.replace('/c/sample/')</script>" :
                            "<script>document.title=localStorage.getItem('test-login')==='yes'?'Fixture':'Wrong profile'</script>";
                        request.Response = core.Environment.CreateWebResourceResponse(
                            new MemoryStream(System.Text.Encoding.UTF8.GetBytes(html)), 200, "OK", "Content-Type: text/html");
                    };
                };
            };
            form.Shown += async (_, _) =>
            {
                try
                {
                    long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    foreach (var json in new[] { "{}", "[1,2,3]", $"[1,{now},{now + 6501}]", $"[5,{now},{now + 6000}]", $"[2,{now + 1},{now + 6000}]" })
                        if (PetEffect.Parse(json, now) != null) throw new Exception("Invalid signal accepted");
                    var data = new List<PetEffect?>();
                    var options = new CoreWebView2EnvironmentOptions("--host-resolver-rules=\"MAP * ~NOTFOUND\"");
                    var env = await CoreWebView2Environment.CreateAsync(null, path, options);
                    using var pets = new PetPanel(form, () => env, text => error = new Exception(text),
                        effects: new PetEffects(path, data.Add));
                    static async Task Wait(Func<bool> done)
                    {
                        for (int i = 0; i < 80 && !done(); i++) await Task.Delay(100);
                        if (!done()) throw new TimeoutException("Local WebView2 fixture");
                    }
                    var area = new Rectangle(0, 0, 780, 560);
                    await Task.WhenAll(pets.WarmAsync("sample"), pets.WarmAsync("sample"));
                    var view = form.Controls.OfType<WebView2>().Single();
                    view.CoreWebView2.WebResourceRequested += (_, e) =>
                    {
                        if (e.Request.Uri.EndsWith("/login") && e.Response?.StatusCode != 204) externalLogin++;
                    };
                    await Wait(() => visits == 1);
                    await Task.Delay(550);
                    if (view.Visible || pairings != 0 || externalLogin != 0)
                        throw new Exception("Unpaired background startup triggered login");
                    signedIn = true;
                    await pets.ShowAsync("sample", area);
                    await Wait(() => view.Visible && view.CoreWebView2.DocumentTitle == "Fixture");
                    if (pairings != 1 || visits != 2 || externalLogin != 0) throw new Exception("Explicit login opened more than once");
                    // Recreate the controller with the same profile. A signed-in launch goes straight to the panel.
                    pets.Dispose();
                    await pets.WarmAsync("sample");
                    view = form.Controls.OfType<WebView2>().Single();
                    var core = view.CoreWebView2;
                    await Wait(() => core.DocumentTitle == "Fixture");
                    await pets.WarmAsync("sample");
                    if (view.Visible || visits != 3 || pairings != 1 || externalLogin != 0 ||
                        core.Settings.IsWebMessageEnabled || core.Settings.AreHostObjectsAllowed)
                        throw new Exception("Isolated WebView2 fixture did not load");
                    const string emit = """
                        (id,elements) => window.dispatchEvent(new CustomEvent("amethyst-pet-fx",
                          {detail:{now:3000,events:id?[{id,elements,type:'combo',at:2000,until:8500}]:[]}}))
                        """;
                    await core.ExecuteScriptAsync($"({emit})('fresh',['wind'])");
                    await Task.Delay(650);
                    if (view.Visible || data.Count != 1 || data[0] is not { Wind: true, Fire: false } || File.Exists(signal))
                        throw new Exception("Wind in hidden panel. Visible " + view.Visible + " count " + data.Count +
                            " fixture " + await core.ExecuteScriptAsync("[location.pathname, typeof window.__amethystPetFx, window.__amethystPetFx]"));
                    await pets.ShowAsync("sample", area);
                    if (!view.Visible || view.Bounds != area || visits != 3 || pairings != 1)
                        throw new Exception("Opening the tab created a duplicate connection");
                    pets.Hide();
                    await core.ExecuteScriptAsync($"({emit})('second',['fire','wind'])");
                    await Task.Delay(650);
                    await core.ExecuteScriptAsync($"({emit})('second',['fire','wind'])");
                    await Task.Delay(400);
                    if (data.Count != 2 || data[1] is not { Wind: true, Fire: true } fx ||
                        fx.Until - fx.At != 6500 || File.ReadAllText(signal) != $"{fx.At} {fx.Until}")
                        throw new Exception("Local clock mapping, signal or deduplication");
                    await core.ExecuteScriptAsync($"({emit})(null,[])");
                    await Task.Delay(650);
                    if (data.Count != 3 || data[2] != null || File.ReadAllText(signal) != "0 0")
                        throw new Exception("Fire cancelled");
                    Console.WriteLine("OK automatic hidden WebView2, profile reuse, no unsolicited pairing, one panel, synthetic timestamps, duplicate, cancellation and local OBS data");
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
