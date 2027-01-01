using System.Collections.Concurrent;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Amethyst;
using Microsoft.AspNetCore.WebUtilities;

static partial class Providers
{
    static void Check(bool flag, string message) { if (!flag) throw new Exception(message); Console.WriteLine("OK " + message); }
    static JsonElement Json(string raw) => JsonSerializer.Deserialize<JsonElement>(raw);
    static async Task Until(Func<bool> ready)
    {
        using var limit = new CancellationTokenSource(4000);
        while (!ready()) await Task.Delay(10, limit.Token);
    }
    public static async Task Run(Profile p)
    {
        var vault = new Vault(p);
        var library = new Library(p.Root);
        var mock = new ProviderHttp();
        var events = new ConcurrentQueue<JsonElement>();
        var sockets = new ConcurrentDictionary<string, Wire>();
        var spotifyDir = Directory.CreateDirectory(Path.Combine(p.Root, "music-requests", "private"));
        File.WriteAllText(Path.Combine(spotifyDir.FullName, "spotify.json"), """{"access_token":"sample-private-spotify","refresh_token":"sample-refresh","expiresAt":100}""");
        File.WriteAllText(Path.Combine(spotifyDir.FullName, "config.json"), """{"spotifyClientId":"test","rewardName":"song"}""");
        foreach (var name in new[] { "twitch", "da", "dx" }) vault.Save(name, new Grant("test", "", "sample-private-" + name));
        Check(!File.ReadAllText(p.FilePath("auth-da")).Contains("sample-private") && vault.Read("da")!.Access == "sample-private-da", "DPAPI roundtrip");
        var browser = new List<string>();
        using var links = new Connections(p, library, x => events.Enqueue(JsonSerializer.SerializeToElement(x)), mock, browser.Add,
           (url, ct) =>
           {
               var key = new Uri(url).Host switch { "eventsub.wss.twitch.tv" => "twitch", "centrifugo.donationalerts.com" => "da", "donatex.gg" => "dx", _ => throw new ArgumentException() };
               var ws = sockets[key] = new Wire();
               return Task.FromResult<WebSocket>(ws);
           });
        links.Configure(Json("""{"live":true,"login":"other","enabled":{"chat":true}}"""));
        await Until(() => events.Any(x => x.GetProperty("op").GetString() == "connection" && x.GetProperty("text").GetString()!.Contains("другой")));
        Check(sockets.IsEmpty, "wrong channel blocked before subscribe");
        Check(links.ChatChannel == "" && browser.Count == 0, "wrong channel is not a verified chat session");
        links.Configure(Json("""{"live":true,"login":"sample","enabled":{"chat":true,"follow":true,"audio":true,"tts":true,"da":true,"dx":true,"spotify":true}}"""));
        await Until(() => sockets.Count == 3);
        sockets["da"].Frame("""{"id":1,"result":{"client":"a"}}""");
        sockets["da"].Frame("""{"id":2,"result":{}}""");
        sockets["dx"].Frame("{}\u001e");
        sockets["twitch"].Frame("""{"metadata":{"message_type":"session_welcome"},"payload":{"session":{"id":"session-1"}}}""");
        await Until(() => events.Count(m => m.TryGetProperty("online", out var b) && b.GetBoolean()) == 4);
        Check(mock.Subs.Count == 3 && mock.Subs.All(m => m.Contains("session-1")), "one Twitch session for chat, raids and rewards");
        Check(events.Any(m => m.Str("key") == "twitch" && m.Yes("online") && m.Str("follow") == "permission"),
            "missing follower permission preserves existing chat and reward subscriptions");
        Check(vault.Read("spotify")!.Access == "replacement" && mock.Refreshes == 1, "Spotify refresh and re-encryption");
        JsonElement Player() => events.Last(m => Is(m, "spotifyTrack"));
        var spotify = Player().GetProperty("track");
        Check(Player().GetProperty("playing").GetBoolean() && Player().GetProperty("canSkip").GetBoolean(), "Spotify active device allows skip");
        Check(spotify.GetProperty("artist").GetString() == "One, Two" &&
            spotify.GetProperty("title").GetString() == "Demo" &&
            spotify.GetProperty("cover").GetString() == "https://i.scdn.co/image/sample" &&
            !spotify.TryGetProperty("device", out _), "Spotify public track fields only");
        Check(Connections.SpotifyTrack(Json("""{"device":{"is_private_session":true},"item":{"name":"private"}}"""), true) == null &&
            Connections.SpotifyTrack(default, true) == null, "private and empty players hidden");
        Check(await links.VideoInfo("bad/input") == null &&
            JsonSerializer.SerializeToElement(await links.VideoInfo("TEST-id_000")).GetProperty("artist").GetString() == "Video author", "YouTube metadata only for validated video IDs");
        Check(sockets["da"].Sent.Any(m => m.Contains("$alerts:donation_3")) && sockets["dx"].Sent.Any(m => m.EndsWith("\u001e")), "provider handshakes");
        sockets["da"].Frame("""{"result":{"channel":"$alerts:donation_3","data":{"data":{"amount":"100.50","id":"7","username":"First"}}}}""");
        sockets["dx"].Frame("""{"type":1,"target":"DonationCreated","arguments":[{"id":"7","sender":{"name":"Second"},"amount":40}]}""" + "\u001e");
        sockets["dx"].Frame("""{"type":1,"target":"DonationCreated","arguments":[{"id":"8","isPotentiallyUnsafe":true,"amount":99}]}""" + "\u001e");
        sockets["twitch"].Frame("""{"metadata":{"message_type":"notification","subscription_type":"channel.chat.message"},"payload":{"event":{"broadcaster_user_id":"4","chatter_user_name":"Sender","chatter_user_login":"sender","chatter_user_id":"22","color":"#0000FF","badges":[{"set_id":"subscriber","id":"3","info":"5"}],"message":{"text":"hello"},"message_id":"test","channel_points_custom_reward_id":"123"}}}""");
        sockets["twitch"].Frame("""{"metadata":{"message_type":"notification","subscription_type":"channel.channel_points_custom_reward_redemption.add"},"payload":{"event":{"broadcaster_user_id":"4","user_name":"Sender","user_login":"sender","user_id":"22","id":"reward-1","reward":{"id":"123","title":"voice","cost":250},"user_input":"hello"}}}""");
        bool Is(JsonElement m, string op) => m.GetProperty("op").GetString() == op;
        await Until(() => events.Count(m => Is(m, "donation")) >= 2 && events.Any(m => Is(m, "reward")) && events.Any(m => Is(m, "message")));
        Check(events.Count(m => Is(m, "donation")) == 2 && events.Any(m => Is(m, "message") && m.GetProperty("text").GetString() == "hello"), "DA DX chat and reward events");
        const string replay = """{"type":1,"target":"DonationRerun","arguments":[{"id":"7","username":"Second","amount":40,"currency":"RUB","message":"Снова","wasShown":false,"voiceFilePath":"https://cdn.donatex.gg/default-donation-voices/voice.mp3?sig=private-url"}]}""" + "\u001e";
        sockets["dx"].Frame(
            """{"type":1,"target":"DonationRerun","arguments":[]}""" + "\u001e" +
            """{"type":1,"target":"GoalUpdated","arguments":[{"id":"8","amount":99}]}""" + "\u001e" +
            """{"type":1,"target":"DonationRerun","arguments":[{"id":"8","amount":99,"isPotentiallyUnsafe":true}]}""" + "\u001e" +
            replay + replay);
        await Until(() => events.Count(m => Is(m, "donation")) >= 4);
        var dx = events.Where(m => Is(m, "donation") && m.GetProperty("key").GetString() == "dx").ToList();
        Check(dx.Count == 3 && !dx[0].GetProperty("rerun").GetBoolean() &&
            dx.Skip(1).All(m => m.GetProperty("rerun").GetBoolean() && m.GetProperty("eventId").GetString() == "7" &&
                m.GetProperty("name").GetString() == "Second" && m.GetProperty("text").GetString() == "Снова"),
            "DonateX routes two requested reruns for one payment and filters unsafe, unrelated and malformed events");
        var voiceKey = dx[1].Str("voiceRef");
        Check(dx[0].Str("voiceRef") == "" && Guid.TryParse(voiceKey, out _) &&
            dx[2].Str("voiceRef") != voiceKey && !dx.Any(m => m.GetRawText().Contains("private-url")),
            "DonateX reruns carry opaque voice references without exposing signed links");
        Check((await links.LoadDonateXVoice(voiceKey, default)).Length > 44, "DonateX voice reaches local PCM decoder without credentials");
        var chat = events.Single(m => Is(m, "message"));
        Check(chat.GetProperty("badgeInfo")[0].GetProperty("months").GetInt32() == 5 &&
            chat.GetProperty("userId").GetString() == "22" && chat.GetProperty("badges").GetArrayLength() == 1, "EventSub badge months and user identity");
        var reward = events.Single(m => Is(m, "reward"));
        Check(reward.GetProperty("cost").GetInt32() == 250 && reward.GetProperty("login").GetString() == "sender" &&
            reward.GetProperty("userId").GetString() == "22" && reward.GetProperty("rewardId").GetString() == "123" &&
            chat.GetProperty("rewardId").GetString() == "123", "reward and associated chat message carry matching IDs");
        var card = JsonSerializer.SerializeToElement(await links.Viewer("22"));
        Check(card.GetProperty("created").GetString()!.StartsWith("2017-06-27") &&
            card.GetProperty("avatar").GetString()!.StartsWith("https://static-cdn.jtvnw.net/") &&
            !card.TryGetProperty("email", out _) && await links.Viewer("22") != null && mock.Views == 1 &&
            await links.Viewer("22&other=1") == null, "safe Twitch profile, cache and parameter validation");
        links.OpenCard("somebody/other");
        links.OpenCard("sender");
        Check(browser.SequenceEqual(["https://www.twitch.tv/popout/sample/viewercard/sender"]), "validated viewer card URL");
        Check(links.ChatChannel == "sample", "chat uses the verified Twitch channel");
        Check(TwitchChat.Address(links.ChatChannel) == "https://www.twitch.tv/popout/sample/chat?popout=", "official popout chat address");
        await links.PostChat("test");
        await links.SpotifyPlayer("duck");
        Check(Player().GetProperty("track").ValueKind == JsonValueKind.Null && !Player().GetProperty("canSkip").GetBoolean(), "pause hides track and disables skip");
        await links.SpotifyPlayer("next");
        await links.SpotifyPlayer("restore");
        Check(mock.Skips == 0 && Player().GetProperty("track").GetProperty("title").GetString() == "Demo", "blocked skip preserves automatic restore");
        Check(mock.Messages == 1 && mock.Controls == 2, "chat send, pause and restore");
        await links.SpotifyPlayer("duck");
        mock.Device = "another";
        await links.SpotifyPlayer("restore");
        mock.Device = "device";
        await links.SpotifyPlayer("duck");
        await links.SpotifyPlayer("restore");
        Check(mock.Controls == 3, "device change cancels restore and a later queue respects an existing pause");
        await links.SpotifyPlayer("play");
        mock.Device = "device/a+b";
        await links.SpotifyPlayer("next");
        Check(mock.Skips == 1 && mock.Controls == 4 && Player().GetProperty("track").GetProperty("title").GetString() == "Next",
            "Spotify skip targets the active device once and refreshes the track after a stale response");
        mock.Restricted = true;
        await links.SpotifyPlayer("next");
        Check(mock.Skips == 1 && !Player().GetProperty("canSkip").GetBoolean(), "restricted device blocks skip");
        mock.Restricted = false;
        mock.DisallowSkip = true;
        await links.SpotifyPlayer("next");
        Check(mock.Skips == 1 && !Player().GetProperty("canSkip").GetBoolean(), "Spotify playback context blocks skip");
        mock.DisallowSkip = false;
        await links.SpotifyPlayer("pause");
        await links.SpotifyPlayer("next");
        await links.SpotifyPlayer("restore");
        Check(mock.Skips == 1 && mock.Controls == 5 && !Player().GetProperty("playing").GetBoolean() &&
            Player().GetProperty("track").ValueKind == JsonValueKind.Null, "skip and restore respect manual pause");
        mock.Device = "";
        await links.SpotifyPlayer("next");
        Check(mock.Skips == 1 && !Player().GetProperty("hasPlayer").GetBoolean() && !Player().GetProperty("canSkip").GetBoolean() &&
            events.Last(m => Is(m, "connection") && m.GetProperty("key").GetString() == "spotify").GetProperty("online").GetBoolean(),
            "Spotify stays connected without an active player");
        links.Configure(Json("""{"live":false}"""));
        try { await links.LoadDonateXVoice(voiceKey, default); throw new Exception("Stale DonateX voice reference"); }
        catch (KeyNotFoundException) { Check(true, "disconnect invalidates DonateX media"); }
        Check(await links.VideoInfo("TEST-id_002") != null, "manual YouTube orders can resolve metadata without Twitch");
        await links.SpotifyPlayer("next");
        Check(mock.Skips == 1, "offline Spotify cannot skip");
        Check(links.ChatChannel == "" && browser.Count == 1, "disconnect clears the verified Twitch chat channel");
        links.OpenVideo("https://example.org/");
        links.OpenVideo("123456789&x");
        links.OpenVideo("TEST-id_000");
        Check(browser.Count == 2 && browser.Last() == "https://www.youtube.com/watch?v=TEST-id_000",
            "open only a canonical YouTube watch page for a validated video ID");
        Check(await links.Viewer("22") == null, "viewer profile unavailable after disconnect");
        await links.PostChat("off");
        Check(mock.Messages == 1 && vault.Read("da") != null && events.All(m => !m.GetRawText().Contains("sample-private")), "off preserves storage and prevents send, secrets absent from UI");
        Check(Connections.Donation("dx", Json("""{"id":"8","isPotentiallyUnsafe":true,"amount":99}""")) == null, "unsafe donation ignored");
        await Followers(p, library);
        await Moderation(p);
    }

    static HashSet<string> DeviceScopes(string request) =>
        QueryHelpers.ParseQuery(request)["scopes"].ToString().Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet();

    static async Task Followers(Profile p, Library library)
    {
        var mock = new ProviderHttp();
        var events = new ConcurrentQueue<JsonElement>();
        var wires = new ConcurrentQueue<Wire>();
        using var links = new Connections(p, library, x => events.Enqueue(JsonSerializer.SerializeToElement(x)), mock,
            _ => throw new Exception("Unexpected OAuth browser"),
            (_, _) => {
                var ws = new Wire();
                wires.Enqueue(ws);
                ws.Frame("""{"metadata":{"message_type":"session_welcome"},"payload":{"session":{"id":"session-follows"}}}""");
                return Task.FromResult<WebSocket>(ws);
            });
        var only = Json("""{"live":true,"login":"sample","enabled":{"follow":true}}""");
        var all = Json("""{"live":true,"login":"sample","enabled":{"chat":true,"follow":true,"tts":true}}""");
        bool Status(string status, bool online) => events.Any(m => m.Str("op") == "connection" && m.Str("key") == "twitch"
            && m.Yes("online") == online && m.Str("follow") == status);
        links.Configure(only);
        await Until(() => Status("permission", false));
        Check(wires.IsEmpty && mock.Subs.IsEmpty, "follow-only grant missing scope gives an actionable status without opening a socket");
        mock.FollowPermission = true;
        links.Configure(all);
        await Until(() => Status("active", true));
        var sub = mock.Subs.Select(Json).Single(x => x.Str("type") == "channel.follow");
        Check(wires.Count == 1 && mock.Subs.Count == 4 && sub.Str("version") == "2" &&
            sub.Part("condition").Str("broadcaster_user_id") == "4" && sub.Part("condition").Str("moderator_user_id") == "4" &&
            sub.Part("transport").Str("session_id") == "session-follows", "channel.follow v2 uses the authenticated owner and shared Twitch socket");
        var raidSub = mock.Subs.Select(Json).Single(x => x.Str("type") == "channel.raid");
        Check(raidSub.Str("version") == "1" && raidSub.Part("condition").EnumerateObject().Count() == 1 &&
            raidSub.Part("condition").Str("to_broadcaster_user_id") == "4" && raidSub.Part("transport").Str("session_id") == "session-follows",
            "incoming raids use only the authenticated destination and the shared Twitch socket");
        var socket = wires.Single();
        const string raid = """{"metadata":{"message_type":"notification","message_id":"raid-0","subscription_type":"channel.raid","subscription_version":"1"},"payload":{"event":{"from_broadcaster_user_id":"77","from_broadcaster_user_login":"guest","from_broadcaster_user_name":"Гость","to_broadcaster_user_id":"4","viewers":0}}}""";
        socket.Frame(raid.Replace("\"4\"", "\"99\"").Replace("raid-0", "other-channel"));
        socket.Frame(raid.Replace("\"4\"", "\"77\"").Replace("\"from_broadcaster_user_id\":\"77\"", "\"from_broadcaster_user_id\":\"4\"").Replace("raid-0", "outgoing"));
        socket.Frame(raid.Replace("\"77\"", "\"4\"").Replace("raid-0", "self"));
        socket.Frame(raid.Replace("\"guest\"", "\"invalid login\"").Replace("raid-0", "bad-login"));
        socket.Frame(raid.Replace("\"1\"", "\"2\"").Replace("raid-0", "unsupported"));
        socket.Frame(raid.Replace("\"raid-0\"", "\"\""));
        foreach (var value in new[] { "null", "-1", "1.5", "\"0\"" })
            socket.Frame(raid.Replace("\"viewers\":0", "\"viewers\":" + value).Replace("raid-0", "invalid-" + value.Length));
        socket.Frame(raid);
        socket.Frame(raid);
        const string frame = """{"metadata":{"message_type":"notification","message_id":"follow-1","subscription_type":"channel.follow","subscription_version":"2"},"payload":{"event":{"broadcaster_user_id":"4","user_id":"22","user_name":"Зритель","user_login":"sender","followed_at":"2026-12-27T16:00:00Z"}}}""";
        socket.Frame(frame.Replace("\"4\"", "\"99\"").Replace("follow-1", "other-channel"));
        socket.Frame(frame.Replace("\"sender\"", "\"invalid login\"").Replace("follow-1", "other-login"));
        socket.Frame(frame.Replace("\"2\"", "\"1\"").Replace("follow-1", "old-version"));
        socket.Frame(frame.Replace("\"follow-1\"", "\"\""));
        socket.Frame(frame);
        socket.Frame(frame);
        socket.Frame("""{"metadata":{"message_type":"session_reconnect"},"payload":{"session":{"reconnect_url":"wss://eventsub.wss.twitch.tv/ws?test"}}}""");
        await Until(() => wires.Count == 2);
        socket = wires.Last();
        socket.Frame(raid);
        socket.Frame(raid.Replace("raid-0", "raid-23").Replace("\"viewers\":0", "\"viewers\":23").Replace("Гость", ""));
        socket.Frame("""{"metadata":{"message_type":"revocation","subscription_type":"channel.raid"},"payload":{"subscription":{"status":"version_removed"}}}""");
        socket.Frame(raid.Replace("raid-0", "raid-revoked"));
        socket.Frame(frame);
        socket.Frame("""{"metadata":{"message_type":"revocation","subscription_type":"channel.follow"},"payload":{"subscription":{"status":"authorization_revoked"}}}""");
        socket.Frame(frame.Replace("follow-1", "follow-revoked"));
        socket.Frame("""{"metadata":{"message_type":"notification","subscription_type":"channel.chat.message"},"payload":{"event":{"broadcaster_user_id":"4","message_id":"after-revocation"}}}""");
        await Until(() => events.Any(m => m.Str("eventId") == "after-revocation"));
        var raids = events.Where(m => m.Str("op") == "raid").ToArray();
        Check(raids.Length == 2 && raids[0].Str("eventId") == "raid-0" && raids[0].Str("name") == "Гость" &&
            raids[0].Str("channelId") == "4" && raids[0].Str("userId") == "77" && raids[0].Num("viewers", -1) == 0 &&
            raids[1].Str("eventId") == "raid-23" && raids[1].Str("name") == "guest" && raids[1].Num("viewers") == 23,
            "raids keep zero and multiple viewers, reject malformed or foreign events and deduplicate through reconnect");
        Check(events.Any(m => m.Yes("online") && m.Str("text").Contains("рейды недоступны")),
            "raid revocation leaves chat online and visible in connection status");
        var follow = events.Single(m => m.Str("op") == "follow");
        Check(follow.Str("eventId") == "follow-1" && follow.Str("name") == "Зритель" && follow.Str("login") == "sender" &&
            follow.Str("userId") == "22" && follow.Str("followedAt") == "2026-12-27T16:00:00Z" && mock.Subs.Count == 4,
            "follow event identity, channel filtering and redelivery across reconnects");
        Check(Status("permission", true) && links.ChatChannel == "sample", "follow revocation keeps Twitch chat online");

        events.Clear();
        mock.Subs.Clear();
        links.Configure(only);
        await Until(() => Status("active", true));
        Check(mock.Subs.Count == 1 && Json(mock.Subs.Single()).Str("type") == "channel.follow", "followers work independently of chat and rewards");
        mock.RaidFailure = HttpStatusCode.ServiceUnavailable;
        links.Configure(Json("""{"live":true,"login":"sample","enabled":{"chat":true}}"""));
        await Until(() => events.Any(m => m.Yes("online") && m.Str("text").Contains("рейды недоступны")));
        Check(links.ChatChannel == "sample", "raid subscription failure keeps ordinary chat connected");
        mock.RaidFailure = null;
        foreach (var code in new[] { HttpStatusCode.Forbidden, HttpStatusCode.ServiceUnavailable })
        {
            links.Configure(Json("""{"live":false}"""));
            events.Clear();
            mock.FollowFailure = code;
            links.Configure(all);
            await Until(() => Status(code == HttpStatusCode.Forbidden ? "permission" : "error", true));
            Check(links.ChatChannel == "sample", $"Twitch follow error {(int)code} does not disconnect chat");
        }
        links.Login(Json("""{"key":"twitch"}"""));
        await Until(() => mock.DeviceRequest != "");
        Check(DeviceScopes(mock.DeviceRequest).SetEquals(["user:read:chat", "user:write:chat", "channel:read:redemptions",
            "moderator:read:followers", "moderator:manage:banned_users"]),
            "Twitch login requests moderation together with enabled chat, follows and rewards");
    }
}
sealed class ProviderHttp : HttpMessageHandler
{
    public int Messages, Refreshes, Controls, Views, Skips;
    public string Device = "device";
    public bool Restricted, DisallowSkip;
    public bool FollowPermission, BanPermission;
    public Func<HttpRequestMessage, string, CancellationToken, Task<HttpResponseMessage>>? Bans;
    public HttpStatusCode? FollowFailure, RaidFailure;
    public string DeviceRequest = "";
    bool playing = true, skipPending;
    public ConcurrentQueue<string> Subs = new();
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken cancel)
    {
        string path = req.RequestUri!.AbsolutePath;
        if (req.RequestUri.Host == "cdn.donatex.gg")
        {
            if (path != "/default-donation-voices/voice.mp3" || req.RequestUri.Query != "?sig=private-url" ||
                req.Headers.Authorization != null || req.Method != HttpMethod.Get) throw new Exception("Unexpected media request");
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(DonateXVoiceTests.Silence()) };
        }
        string data = req.Content == null ? "" : await req.Content.ReadAsStringAsync(cancel);
        if (path == "/oauth2/device")
        {
            DeviceRequest = data;
            return new HttpResponseMessage(HttpStatusCode.BadRequest);
        }
        if (path == "/helix/moderation/bans" && Bans != null) return await Bans(req, data, cancel);
        if (path == "/helix/eventsub/subscriptions" && data.Contains("channel.follow") && FollowFailure is { } failure)
            return new HttpResponseMessage(failure);
        if (path == "/helix/eventsub/subscriptions" && data.Contains("channel.raid") && RaidFailure is { } raidFailure)
            return new HttpResponseMessage(raidFailure);
        if (path == "/v1/me/player/next")
        {
            Skips++;
            if (req.Method != HttpMethod.Post || req.RequestUri.Query != "?device_id=device%2Fa%2Bb" ||
                req.Headers.Authorization?.ToString() != "Bearer replacement" || data != "")
                throw new ArgumentException("Unexpected Spotify skip request");
            skipPending = true;
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("opaque-acknowledgement") };
        }
        if (path == "/v1/me/player" && Device == "") return new HttpResponseMessage(HttpStatusCode.NoContent);
        var title = Skips == 0 || skipPending ? "Demo" : "Next";
        var result = path switch
        {
            "/oauth2/validate" => JsonSerializer.Serialize(new {
                client_id = "test", login = "sample", user_id = "4",
                scopes = new[] { "user:read:chat", "user:write:chat", "channel:manage:redemptions",
                    FollowPermission ? "moderator:read:followers" : null, BanPermission ? "moderator:manage:banned_users" : null
                }.OfType<string>()
            }),
            "/helix/chat/badges/global" => """{"data":[]}""",
            "/helix/chat/badges" => """{"data":[{"set_id":"subscriber","versions":[{"id":"3","image_url_1x":"https://static-cdn.jtvnw.net/sub.png"}]}]}""",
            "/helix/users" when req.RequestUri.Query == "?id=22" => """{"data":[{"id":"22","profile_image_url":"https://static-cdn.jtvnw.net/sample.jpg","created_at":"2017-06-27T14:00:00Z","email":"filtered"}]}""",
            "/helix/chat/messages" => """{"data":[{"is_sent":true}]}""",
            "/api/v1/user/oauth" => """{"data":{"id":"3","socket_connection_token":"sample"}}""",
            "/api/v1/centrifuge/subscribe" => """{"channels":[{"channel":"$alerts:donation_3","token":"ok"}]}""",
            "/api/public-donations-hub/negotiate" => """{"connectionToken":"test"}""",
            "/api/token" => """{"access_token":"replacement","expires_in":3600}""",
            "/oembed" => """{"author_name":"Video author","title":"Video title"}""",
            "/v1/me/player" => JsonSerializer.Serialize(new { is_playing = playing,
                device = new { id = Device, is_active = true, is_restricted = Restricted },
                actions = new { disallows = new { skipping_next = DisallowSkip } }, item = new {
                uri = "spotify:track:" + title, name = title, artists = new[] { new { name = "One" }, new { name = "Two" } },
                album = new { images = new[] { new { url = "https://i.scdn.co/image/sample" } } } } }),
            "/helix/eventsub/subscriptions" or "/v1/me/player/pause" or "/v1/me/player/play" => "{}",
            _ => throw new ArgumentException(path)
        };
        if (path == "/helix/eventsub/subscriptions") Subs.Enqueue(data);
        if (path == "/helix/chat/messages") Messages++;
        if (path == "/helix/users") Views++;
        if (path == "/api/token") Refreshes++;
        if (path == "/v1/me/player") skipPending = false;
        if (req.Method == HttpMethod.Put)
        {
            Controls++;
            playing = path == "/v1/me/player/play";
        }
        return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(result) };
    }
}
sealed class Wire : WebSocket
{
    public readonly ConcurrentQueue<string> Sent = new();
    readonly Channel<byte[]> inbox = Channel.CreateUnbounded<byte[]>();
    public void Frame(string data) => inbox.Writer.TryWrite(Encoding.UTF8.GetBytes(data));
    public override WebSocketCloseStatus? CloseStatus => null;
    public override string? CloseStatusDescription => null;
    public override string? SubProtocol => null;
    public override WebSocketState State => WebSocketState.Open;
    public override void Abort() { }
    public override void Dispose() { }
    public override Task CloseAsync(WebSocketCloseStatus status, string? desc, CancellationToken ct) => Task.CompletedTask;
    public override Task CloseOutputAsync(WebSocketCloseStatus status, string? desc, CancellationToken ct) => Task.CompletedTask;
    public override async Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken ct)
    {
        var bytes = await inbox.Reader.ReadAsync(ct);
        bytes.AsSpan().CopyTo(buffer.AsSpan());
        return new WebSocketReceiveResult(bytes.Length, WebSocketMessageType.Text, true);
    }
    public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType type, bool end, CancellationToken ct)
    {
        Sent.Enqueue(Encoding.UTF8.GetString(buffer)); return Task.CompletedTask;
    }
}
