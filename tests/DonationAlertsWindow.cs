using System.Text;
using System.Text.Json;
using Amethyst;
using Microsoft.Web.WebView2.Core;

// Offline WebView2 integration. Intercept the whole document, including the
// favicon, before navigation. Never open a real widget or touch user settings.
static class DonationAlertsWindow
{
    sealed class Runner : Form { protected override bool ShowWithoutActivation => true; }

    public static void Check()
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
            using var form = new Runner { Opacity = 0, ShowInTaskbar = false };
            form.Shown += async (_, _) =>
            {
                try { await Run(); }
                catch (Exception ex) { error = ex; }
                finally { form.Close(); }
            };
            Application.Run(form);
        }) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        if (!thread.Join(30000)) throw new TimeoutException("DA widget WebView2");
        if (error != null) throw error;
    }

    static async Task Run()
    {
        const string url = "https://www.donationalerts.com/widget/alerts?token=fixture-only&group_id=1";
        if (!DonationAlertsWidget.ValidUrl(url) || DonationAlertsWidget.ValidUrl(url.Replace(".com/", ".com.example/")) ||
            DonationAlertsWidget.ValidUrl(url.Replace("group_id=1", "group_id=2")) ||
            DonationAlertsWidget.ValidUrl(url.Replace("token=", "invalid="))) throw new Exception("URL check");
        string fixture = """
        <!doctype html><meta charset="utf-8"><div id="donation-alert"></div><script>
        window.available_alert_types_map = {1:'donation', 2:'follow'}
        window.current_alert = {id:123, username:'Sample', amount:123, currency:'RUB', alert_type:1}
        window.is_alerting = true
        const wav = Uint8Array.from(atob('WAVE_DATA'), c => c.charCodeAt(0))
        const sample = new Audio(URL.createObjectURL(new Blob([wav], {type:'audio/wav'})))
        sample.onended = () => {
          window.is_alerting = false
          setTimeout(() => {
            window.current_alert = {id:124, username:'Viewer', alert_type:2}
            window.is_alerting = true
            setTimeout(() => {
              window.is_alerting = false
              setTimeout(() => {
                window.current_alert = {id:124, username:'Viewer', alert_type:2}
                window.is_alerting = true
              }, 400)
            }, 400)
          }, 300)
        }
        sample.play()
        </script>
        """.Replace("WAVE_DATA", Convert.ToBase64String(DonateXVoiceTests.Silence()));
        string folder = Path.GetFullPath(Path.Combine("artifacts", "native-test-da", Guid.NewGuid().ToString("N")));
        var fixtureDir = Directory.CreateDirectory(Path.Combine(folder, "stream-panel", "private"));
        File.WriteAllText(Path.Combine(fixtureDir.FullName, "da-widget.json"), JsonSerializer.Serialize(new { url, active = false }));
        var library = new Library(folder);
        var rules = JsonSerializer.SerializeToElement(library.Rules());
        if (library.DonationWidget() != url || !rules.GetProperty("daWidget").GetBoolean() ||
            rules.GetRawText().Contains("fixture-only")) throw new Exception("Widget import");
        var message = Connections.Donation("da", JsonSerializer.SerializeToElement(new
        {
            id = "11", amount = 5, message_type = "audio", message = "https://cdn.donationalerts.com/recording.wav"
        }));
        if (message == null || JsonSerializer.SerializeToElement(message).GetProperty("text").GetString() != "")
            throw new Exception("Voice message URL reached the UI");
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var phases = new List<string>();
        var follows = new List<(string? cycle, bool startup)>();
        var clipKey = "";
        var intercepted = false;
        using var audio = new DonationAlertsAudio();
        using var widget = new DonationAlertsWidget(folder, url, packet =>
        {
            DonationAlertsSession.Forward(packet, audio, message =>
            {
                var m = JsonSerializer.SerializeToElement(message);
                var phase = m.GetProperty("phase").GetString();
                phases.Add(m.GetProperty("kind").GetString() + "." + phase);
                if (phase == "clip") clipKey = m.GetProperty("clipRef").GetString();
                if (m.GetProperty("kind").GetString() == "follow" && phase == "activity")
                {
                    follows.Add((m.GetProperty("cycle").GetString(), m.GetProperty("startup").GetBoolean()));
                    if (follows.Count == 2) done.TrySetResult();
                }
            });
        }, status =>
        {
            if (status == "error") done.TrySetException(new Exception("Widget startup failed"));
        }, core =>
        {
            if (!core.IsMuted || core.Settings.AreHostObjectsAllowed || !core.Profile.IsInPrivateModeEnabled)
                throw new Exception("WebView isolation");
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, e) =>
            {
                bool document = e.Request.Uri == url;
                intercepted |= document;
                e.Response = core.Environment.CreateWebResourceResponse(
                    new MemoryStream(Encoding.UTF8.GetBytes(document ? fixture : "")),
                    document ? 200 : 404, document ? "OK" : "Not Found", "Content-Type: text/html");
            };
        });
        await widget.Start();
        await done.Task.WaitAsync(TimeSpan.FromSeconds(15));
        if (!intercepted || !phases.SequenceEqual(["donation.activity", "donation.clip", "donation.end", "follow.activity", "follow.end", "follow.activity"]) ||
            !follows[0].startup || follows[1].startup || follows[0].cycle == follows[1].cycle ||
            string.IsNullOrEmpty(clipKey) || (await audio.LoadAsync(clipKey, default)).Length < 4800)
            throw new Exception("Unexpected DA messages: " + string.Join(", ", phases));
        Console.WriteLine("OK muted private WebView2, DA blob audio, initial follow backlog and explicit replay of the same ID");
    }
}
