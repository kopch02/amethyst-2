using System.Text.Json;
using Amethyst;

static class LegacyAccessTests
{
    static void Check(bool ok, string detail)
    {
        if (!ok) throw new Exception("Legacy access: " + detail);
    }

    sealed class DeviceFlow : HttpMessageHandler
    {
        internal bool Refreshed, Validated;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            string reply;
            if (req.RequestUri?.AbsoluteUri == "https://id.twitch.tv/oauth2/token" && req.Method == HttpMethod.Post)
            {
                var form = await req.Content!.ReadAsStringAsync(ct);
                Refreshed = form.Contains("client_id=fallback") && form.Contains("refresh_token=device") &&
                    form.Contains("grant_type=refresh_token") && !form.Contains("client_secret");
                reply = """{"access_token":"renewed","refresh_token":"rotated","expires_in":3600}""";
            }
            else if (req.RequestUri?.AbsoluteUri == "https://id.twitch.tv/oauth2/validate")
            {
                Validated = req.Headers.Authorization?.ToString() == "OAuth renewed";
                reply = """{"client_id":"fallback","login":"sample","user_id":"4","scopes":["channel:read:redemptions"]}""";
            }
            else throw new Exception("Unexpected simulated request");
            return new HttpResponseMessage { Content = new StringContent(reply) };
        }
    }

    internal static void Run()
    {
        var temp = Directory.CreateTempSubdirectory("Amethyst-grants-");
        try
        {
            var root = temp.CreateSubdirectory("source").FullName;
            Profile ProfileAt(string name) => new(Path.Combine(temp.FullName, name));
            void Write(string file, string text)
            {
                var path = Path.Combine(root, file);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, text);
            }
            void Json(string file, object data) => Write(file, JsonSerializer.Serialize(data));
            const string panel = "stream-panel/private/", music = "music-requests/private/";
            const string daLink = "https://www.donationalerts.com/widget/alerts?token=sample-private-da&group_id=1";
            const string dxLink = "https://donatex.gg/widgets/donations/sample-private-dx";
            var profile = ProfileAt("profile");
            Check(LegacyAccess.Import(root, profile).Length == 0, "empty source");
            Check(LegacyAccess.Import(@"\\invalid.example\share", profile).Length == 0, "network source rejected");
            Json(panel + "donations.json", new
            {
                da = new { clientId = "da", clientSecret = "sample-private-api", token = "sample-private-da",
                    refresh = "sample-private-refresh", expiresAt = 1234L, scope = "oauth-user-show oauth-donation-subscribe" },
                dx = new { token = "sample-private-dx" }, extra = new { token = "ignored" }
            });
            Json(panel + "da-widget.json", new { url = daLink, active = true });
            Json(panel + "dx-widget.json", new { url = dxLink, active = false });
            Json(music + "config.json", new { spotifyClientId = "music", twitchClientId = "event" });
            Json(music + "secrets.json", new { twitchClientSecret = "sample-private-match", unrelated = "ignored" });
            Json(music + "spotify.json", new { access_token = "sample-private-spotify", refresh_token = "refresh",
                expiresAt = 5000L, scope = "user-read-playback-state user-modify-playback-state" });
            Json(music + "twitch/eventsub-config.json", new { clientId = "other", clientSecret = "wrong" });
            var savedAt = DateTimeOffset.FromUnixTimeMilliseconds(1700000000000);
            var rights = new[] { "channel:manage:redemptions", "user:read:chat", "user:write:chat" };
            Json(music + "twitch/eventsub-token.json", new { client_id = "event", access_token = "sample-private-twitch",
                refresh_token = "refresh", scope = rights, saved_at = savedAt, expires_in = 3600 });
            Json("reward-audio-overlay/eventsub-token.json", new { client_id = "fallback", access_token = "second",
                refresh_token = "device", scope = new[] { "channel:read:redemptions" }, saved_at = savedAt, expires_in = 3600 });
            var labels = LegacyAccess.Import(root, profile);
            var vault = new Vault(profile);
            Check(labels.Length == 6 && labels.Distinct().Count() == 6 &&
                labels.All(x => !x.Contains("sample-private") && !x.Contains("https://")), "neutral labels only");
            Check(vault.Read("da") is { Access: "sample-private-da", Secret: "sample-private-api", Expires: 1234,
                Refresh: "sample-private-refresh", Scope: "oauth-user-show oauth-donation-subscribe", Imported: true }, "DonationAlerts OAuth");
            Check(vault.Read("dx") is { Client: "", Access: "sample-private-dx" }, "DonateX API token");
            Check(vault.Read("spotify") is { Client: "music", Expires: 5000, Access: "sample-private-spotify" }, "Spotify");
            Check(vault.Read("twitch") == new Grant("event", "sample-private-match", "sample-private-twitch", "refresh",
                savedAt.AddHours(1).ToUnixTimeMilliseconds(), string.Join(" ", rights), true), "EventSub expiry, permissions and matching client");
            Check(vault.Read("da-widget")?.Access == daLink && vault.Read("dx-widget")?.Access == dxLink, "widget URL storage");
            var files = Directory.GetFiles(profile.Root);
            Check(files.Length == 6 && files.All(file => !File.ReadAllText(file).Contains("sample-private") &&
                profile.Read(Path.GetFileNameWithoutExtension(file)).GetProperty("cipher").ValueKind == JsonValueKind.String), "DPAPI only");
            var previous = File.ReadAllText(profile.FilePath("auth-da"));
            Check(LegacyAccess.Import(root, profile).Length == 0 && File.ReadAllText(profile.FilePath("auth-da")) == previous &&
                Directory.GetFiles(profile.Root).Length == 6, "no replacement or backups");

            Write(music + "twitch/eventsub-token.json", "{bad");
            Json(music + "spotify.json", new { access_token = "expired", expiresAt = 1L });
            Json(panel + "donations.json", new { da = new { token = new { invalid = true } }, dx = new { token = "bad value" } });
            Json(panel + "da-widget.json", new { url = daLink.Replace("donationalerts.com", "donationalerts.com.invalid") });
            Json(panel + "dx-widget.json", new { url = "https://guest@donatex.gg/widget/alerts/private" });
            var partial = ProfileAt("partial");
            var limited = LegacyAccess.Import(root, partial);
            Check(limited.Length == 1 && limited[0].StartsWith("Twitch") && new Vault(partial).Read("twitch")
                is { Access: "second", Client: "fallback", Secret: "", Refresh: "device", Scope: "channel:read:redemptions" },
                "partial data and public client fallback");
            var mock = new DeviceFlow();
            var status = "";
            using (var links = new Connections(partial, new Library(root), e => status = JsonSerializer.SerializeToElement(e).Str("text"),
                mock, _ => throw new Exception("Unexpected browser"), (_, _) => throw new Exception("Unexpected socket")))
            {
                links.Configure(JsonSerializer.SerializeToElement(new { live = true, enabled = new { chat = true } }));
                Check(mock.Refreshed && mock.Validated && status.Contains("чату") &&
                    new Vault(partial).Read("twitch") is { Access: "renewed", Refresh: "rotated" },
                    "simulated public-client refresh does not grant chat rights");
            }
            var restored = new Library(root, profile);
            Check(restored.DonationWidget() == daLink && !JsonSerializer.Serialize(restored.Rules()).Contains("sample-private"),
                "saved DA URL works without the original and never reaches the UI");
            Write("reward-audio-overlay/eventsub-token.json", "{}");
            Write("tts-twitch/config.toml", "client_id = \"voice\"");
            Json("tts-twitch/token.json", new { access_token = "voice-token", expires_in = 100, scope = "channel:read:redemptions" });
            var voice = ProfileAt("voice");
            Check(LegacyAccess.Import(root, voice).Length == 1 && new Vault(voice).Read("twitch")
                is { Client: "voice", Access: "voice-token", Expires: 0 }, "no invented expiry without saved_at");
            Console.WriteLine("OK Legacy access offline import, DPAPI, permissions, widget URLs and partial data");
        }
        finally { temp.Delete(true); }
    }
}
