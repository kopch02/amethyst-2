using System.Net;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using static Amethyst.ReadJson;

namespace Amethyst;

// Lifecycle and token writes run on the desktop context. Only one owner per provider.
public sealed partial class Connections : IDisposable
{
    const string TwitchId = "https://id.twitch.tv/oauth2/", Helix = "https://api.twitch.tv/helix/",
        Spotify = "https://api.spotify.com/v1/me/player", Da = "https://www.donationalerts.com", Dx = "https://donatex.gg";
    readonly HttpClient http;
    readonly Func<string, CancellationToken, Task<WebSocket>> connect;
    readonly Action<object> emit;
    readonly Action<string> open;
    readonly Vault vault;
    readonly Library library;
    readonly Dictionary<string, Session> jobs = new();
    bool musicForPets;
    sealed class NeedLogin(string reason = "Нужно подтвердить вход") : Exception(reason);
    sealed class Session(string key, string signature, Grant grant)
    {
        public readonly CancellationTokenSource Stop = new();
        public CancellationToken Ct => Stop.Token;
        public string Key = key, Signature = signature, User = "", Status = "Подключаем…";
        public Grant Auth = grant;
        public bool Online;
        public DateTime Checked;
        public bool Chat, Rewards, Follow;
        public bool ReadFollowers, ReadSubscriptions, CanModerate;
        public readonly HashSet<string> Moderating = new();
        public string FollowState = "off";
        public readonly HashSet<string> NotificationIds = new();
        public readonly Queue<string> NotificationOrder = new();
        public readonly Dictionary<string, (DateTime Until, object Value)> Viewers = new();
        public string Login = "";
        public string Scope => string.Join(" ", new[] {
            Chat ? "user:read:chat user:write:chat" : "",
            Rewards ? "channel:read:redemptions" : "",
            Follow ? "moderator:read:followers" : "",
            Chat ? BanScope : ""
        }.Where(x => x != ""));
        public Dictionary<string, string> Badges = new();
        public readonly SemaphoreSlim Refresh = new(1, 1);
        public SpotifyPause? AutoPause;
        public readonly DonateXVoice? Voices = key == "dx" ? new() : null;
    }
    public Connections(Profile profile, Library library, Action<object> emit, HttpMessageHandler? handler = null, Action<string>? open = null, Func<string, CancellationToken, Task<WebSocket>>? socket = null)
    {
        connect = socket ?? Socket;
        this.library = library; this.emit = emit; this.open = open ?? Browser.Open; vault = new(profile);
        http = new HttpClient(handler ?? new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.All })
        { Timeout = TimeSpan.FromSeconds(15), MaxResponseContentBufferSize = 3000000 };
    }
    void State(Session s, string text, bool online = false)
    {
        if (s.Ct.IsCancellationRequested) return;
        s.Online = online; s.Status = text;
        if (s.Key == "twitch") emit(new {
            op = "connection", key = s.Key, text, online, follow = s.FollowState,
            channelId = online && s.Chat ? s.User : "", canModerate = online && s.Chat && s.CanModerate
        });
        else emit(new { op = "connection", key = s.Key, text, online });
    }
    public void Dispose()
    {
        foreach (var job in jobs.Values) job.Stop.Cancel();
        jobs.Clear(); http.Dispose();
    }
    void Stop(string key)
    {
        if (jobs.Remove(key, out var old)) old.Stop.Cancel();
    }
    public void Configure(JsonElement msg)
    {
        bool Enabled(string key) => msg.Part("enabled").Yes(key);
        musicForPets = msg.Yes("live") && Enabled("music") && Enabled("pets");
        bool chat = Enabled("chat"), rewards = Enabled("audio") || Enabled("tts") || Enabled("music"), follow = Enabled("follow");
        var login = msg.Str("login");
        foreach (var key in new[] { "twitch", "da", "dx", "spotify" })
        {
            if (!msg.Yes("live") || !(key == "twitch" ? chat || rewards || follow : Enabled(key))) { Stop(key); continue; }
            var signature = key == "twitch" ? $"{chat}/{rewards}/{follow}/{login}" : key;
            if (jobs.TryGetValue(key, out var old) && old.Signature == signature) continue;
            Stop(key);
            var stored = vault.Read(key); var grant = stored ?? library.Legacy(key);
            if (grant.Imported && grant.Access != "" && stored == null) vault.Save(key, grant);
            var s = jobs[key] = new Session(key, signature, grant) { Chat = chat, Rewards = rewards, Follow = follow, Login = login };
            _ = Run(s, false);
        }
    }
    public bool Check(string key)
    {
        if (!jobs.TryGetValue(key, out var s)) return false;
        if (!s.Online && s.Status != "Подключаем…" && !s.Status.StartsWith("Подтвердите"))
        {
            Restart(s, false);
        }
        else State(s, s.Status, s.Online);
        return true;
    }
    void Restart(Session old, bool authorize, Grant? grant = null)
    {
        Stop(old.Key);
        var s = jobs[old.Key] = new Session(old.Key, old.Signature, grant ?? old.Auth) {
            Chat = old.Chat, Rewards = old.Rewards, Follow = old.Follow, Login = old.Login
        };
        _ = Run(s, authorize);
    }
    public void Login(JsonElement m)
    {
        string key = m.Str("key");
        if (!jobs.TryGetValue(key, out var s)) return;
        if (key == "dx" && m.Str("token").Trim() is { Length: > 0 and <= 4096 } token && !token.Any(char.IsWhiteSpace))
        {
            var g = new Grant(Access: token);
            vault.Save(key, g); Restart(s, false, g); return;
        }
        var client = First(m.Str("client").Trim(), s.Auth.Client);
        var secret = First(m.Str("secret").Trim(), client == s.Auth.Client ? s.Auth.Secret : "");
        if (client.Length is 0 or > 128 || secret.Length > 1000 || (key == "da" && secret == ""))
        {
            emit(new { op = "notice", text = "Укажите Client ID приложения" + (key == "da" ? " и API Key" : "") }); return;
        }
        Restart(s, true, new(client, secret));
    }
    static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    async Task<JsonElement> Request(string url, CancellationToken ct, Grant? grant = null, HttpContent? data = null, HttpMethod? method = null, bool pending = false, HttpStatusCode? expected = null)
    {
        using var req = new HttpRequestMessage(method ?? (data == null ? HttpMethod.Get : HttpMethod.Post), url);
        req.Content = data;
        if (grant != null)
        {
            req.Headers.Authorization = new AuthenticationHeaderValue(url == TwitchId + "validate" ? "OAuth" : "Bearer", grant.Access);
            if (url.StartsWith(Helix)) req.Headers.Add("Client-Id", grant.Client);
        }
        // A successful Player command is an acknowledgement, not a playback
        // state. As in music-requests, never wait for or parse its body.
        if ((method == HttpMethod.Put || method == HttpMethod.Post) &&
            url.StartsWith(Spotify + "/", StringComparison.Ordinal))
        {
            using var ack = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            ack.EnsureSuccessStatusCode();
            return default;
        }
        using var reply = await http.SendAsync(req, ct);
        var bytes = await reply.Content.ReadAsByteArrayAsync(ct);
        if (pending && reply.StatusCode == HttpStatusCode.BadRequest)
        {
            var reason = JsonSerializer.Deserialize<JsonElement>(bytes).Str("message");
            if (reason is "authorization_pending" or "slow_down") return default;
        }
        reply.EnsureSuccessStatusCode();
        if (expected != null && reply.StatusCode != expected) throw new HttpRequestException();
        return bytes.Length == 0 ? default : JsonSerializer.Deserialize<JsonElement>(bytes);
    }
    static string Authority(string key) => key switch
    {
        "twitch" => TwitchId.TrimEnd('/'),
        "da" => Da + "/oauth",
        "dx" => Dx + "/api/connect",
        "spotify" => "https://accounts.spotify.com",
        _ => throw new ArgumentException()
    };
    static string Scopes(string key) => key switch
    {
        "da" => "oauth-user-show oauth-donation-subscribe oauth-donation-index",
        "dx" => "offline_access donations.read donations.subscribe",
        "spotify" => "user-read-playback-state user-modify-playback-state",
        _ => ""
    };
    async Task<Grant> Exchange(Session s, Dictionary<string, string> fields, bool pending = false)
    {
        var a = s.Auth;
        fields["client_id"] = a.Client;
        if (a.Secret != "" && s.Key != "spotify" && !pending) fields["client_secret"] = a.Secret;
        var path = s.Key == "spotify" ? "/api/token" : "/token";
        var token = await Request(Authority(s.Key) + path, s.Ct, data: new FormUrlEncodedContent(fields), pending: pending);
        if (token.ValueKind == JsonValueKind.Undefined && pending) return a;
        if (token.Str("access_token") == "") throw new NeedLogin();
        return a with
        {
            Access = token.Str("access_token"),
            Refresh = First(token.Str("refresh_token"), a.Refresh),
            Expires = Now + token.Num("expires_in", 3600) * 1000L,
            Scope = First(a.Scope, Scopes(s.Key)),
            Imported = false
        };
    }
    async Task Renew(Session s, Grant old)
    {
        await s.Refresh.WaitAsync(s.Ct);
        try
        {
            if (s.Auth != old) return;
            if (old.Refresh == "") throw new NeedLogin();
            // Legacy Twitch device-code clients can refresh with a client ID alone.
            if (s.Key == "twitch" && old.Client == "") throw new NeedLogin();
            var fields = new Dictionary<string, string> { { "grant_type", "refresh_token" }, { "refresh_token", old.Refresh } };
            if (s.Key == "da") fields["scope"] = First(old.Scope, Scopes(s.Key));
            var next = await Exchange(s, fields);
            s.Ct.ThrowIfCancellationRequested();
            vault.Save(s.Key, next);
            s.Auth = next;
        }
        finally { s.Refresh.Release(); }
    }
    async Task<JsonElement> Api(Session s, string url, HttpContent? data = null, HttpMethod? method = null, HttpStatusCode? expected = null)
    {
        var a = s.Auth;
        if (a.Expires > 0 && a.Expires < Now + 60000) await Renew(s, a);
        try { return await Request(url, s.Ct, s.Auth, data, method, expected: expected); }
        catch (HttpRequestException e) when (e.StatusCode == HttpStatusCode.Unauthorized && data == null &&
            (method == null || (s.Key == "spotify" && method == HttpMethod.Put)))
        {
            await Renew(s, s.Auth); return await Request(url, s.Ct, s.Auth, method: method, expected: expected);
        }
    }
    async Task Authorize(Session s)
    {
        State(s, "Подтвердите вход в браузере");
        if (s.Key == "twitch")
        {
            var d = await Request(TwitchId + "device", s.Ct, data: new FormUrlEncodedContent(new Dictionary<string, string> { { "client_id", s.Auth.Client }, { "scopes", s.Scope } }));
            var uri = new Uri(d.Str("verification_uri"));
            if (uri.Host is not ("www.twitch.tv" or "id.twitch.tv") || d.Str("device_code") == "") throw new InvalidDataException();
            s.Ct.ThrowIfCancellationRequested();
            open(uri.AbsoluteUri);
            var end = Now + Math.Min(d.Num("expires_in"), 1800) * 1000L;
            while (Now < end)
            {
                await Task.Delay(TimeSpan.FromSeconds(Math.Clamp(d.Num("interval"), 5, 60)), s.Ct);
                var a = await Exchange(s, new() { { "device_code", d.Str("device_code") }, { "scopes", s.Scope }, { "grant_type", "urn:ietf:params:oauth:grant-type:device_code" } }, true);
                if (a.Access != "") { s.Auth = a; await Identity(s); break; }
            }
            if (s.Auth.Access == "") throw new NeedLogin("Время входа истекло");
        }
        else
        {
            int port = s.Key == "spotify" ? 8790 : 8787;
            var path = s.Key == "spotify" ? "/spotify/callback" : "/oauth/" + s.Key;
            var origin = "http://127.0.0.1:" + port;
            var state = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
            var verifier = WebEncoders.Base64UrlEncode(RandomNumberGenerator.GetBytes(48));
            var query = new Dictionary<string, string?> { { "client_id", s.Auth.Client }, { "redirect_uri", origin + path }, { "state", state }, { "scope", Scopes(s.Key) }, { "response_type", "code" } };
            if (s.Key != "da")
            {
                query["code_challenge_method"] = "S256";
                query["code_challenge"] = WebEncoders.Base64UrlEncode(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)));
            }
            var builder = WebApplication.CreateSlimBuilder(); builder.Logging.ClearProviders();
            builder.WebHost.UseUrls(origin);
            await using var callback = builder.Build();
            var done = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            callback.MapGet(path, async (HttpContext ctx) =>
            {
                var req = ctx.Request;
                ctx.Response.Headers.CacheControl = "no-store";
                ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
                if (req.Host.Value != "127.0.0.1:" + port || req.Query["state"] != state) { ctx.Response.StatusCode = 403; return; }
                ctx.Response.ContentType = "text/plain; charset=utf-8";
                await ctx.Response.WriteAsync("Аметист · Вернитесь в приложение для проверки подключения.");
                done.TrySetResult(req.Query["code"].ToString());
            });
            try { await callback.StartAsync(s.Ct); } catch (IOException) { throw new NeedLogin("Закройте старую панель. Порт " + port + " занят"); }
            string code;
            try
            {
                open(QueryHelpers.AddQueryString(Authority(s.Key) + "/authorize", query));
                code = await done.Task.WaitAsync(TimeSpan.FromMinutes(8), s.Ct);
            }
            finally { await callback.StopAsync(); }
            if (code == "") throw new NeedLogin("Вход отменён");
            var fields = new Dictionary<string, string> { { "code", code }, { "grant_type", "authorization_code" }, { "redirect_uri", origin + path } };
            if (s.Key != "da") fields["code_verifier"] = verifier;
            s.Auth = await Exchange(s, fields);
        }
        s.Ct.ThrowIfCancellationRequested();
        vault.Save(s.Key, s.Auth);
    }
    async Task Run(Session s, bool authorize)
    {
        var attempts = 0;
        while (!s.Ct.IsCancellationRequested)
        {
            try
            {
                s.FollowState = "off";
                State(s, "Подключаем…");
                if (authorize) { await Authorize(s); authorize = false; }
                if (s.Auth.Access == "") throw new NeedLogin();
                switch (s.Key)
                {
                    case "twitch": await Twitch(s); break;
                    case "da": await DaFeed(s); break;
                    case "dx": await DxFeed(s); break;
                    case "spotify":
                        while (!s.Ct.IsCancellationRequested)
                        {
                            await spotifyGate.WaitAsync(s.Ct);
                            try
                            {
                                var status = await Api(s, Spotify);
                                ObserveSpotifyPause(s, status);
                                SpotifyState(s, status, status.Yes("is_playing"));
                            }
                            finally { spotifyGate.Release(); }
                            await Task.Delay(TimeSpan.FromSeconds(5), s.Ct);
                        }
                        break;
                }
            }
            catch (Exception e)
            {
                if (s.Ct.IsCancellationRequested) return;
                if (s.FollowState == "active") s.FollowState = "off";
                if (e is NeedLogin need) { State(s, need.Message); return; }
                if (authorize || e is HttpRequestException { StatusCode: HttpStatusCode.BadRequest or HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized })
                {
                    State(s, "Проверьте вход и разрешения"); return;
                }
                if (s.Online) attempts = 0;
                State(s, "Нет связи · повторяем");
                var delay = 1500 << Math.Min(5, attempts++);
                if (e is HttpRequestException { StatusCode: HttpStatusCode.TooManyRequests }) delay = Math.Max(60000, delay);
                try { await Task.Delay(delay, s.Ct); } catch (OperationCanceledException) { return; }
            }
        }
    }
    static async Task<WebSocket> Socket(string url, CancellationToken cancel)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(15000);
        var ws = new ClientWebSocket();
        try { await ws.ConnectAsync(new Uri(url), limit.Token); return ws; }
        catch { ws.Dispose(); throw; }
    }
    static async Task<string> Read(WebSocket ws, CancellationToken ct, int seconds = 65)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(seconds));
        using var data = new MemoryStream();
        var buffer = new byte[8192];
        while (data.Length < 2000000)
        {
            var r = await ws.ReceiveAsync(buffer.AsMemory(), deadline.Token);
            if (r.MessageType != WebSocketMessageType.Text) throw new IOException();
            data.Write(buffer, 0, r.Count);
            if (r.EndOfMessage) return Encoding.UTF8.GetString(data.GetBuffer(), 0, (int)data.Length);
        }
        throw new InvalidDataException();
    }
    async Task Identity(Session s)
    {
        var identity = await Api(s, TwitchId + "validate");
        var name = identity.Str("login");
        if (s.Auth.Client != identity.Str("client_id") || !Services.ValidLogin().IsMatch(name) || !TwitchIdValid(identity.Part("user_id"))) throw new NeedLogin();
        if (s.Login != "" && name != s.Login) throw new NeedLogin("Выбран другой канал Twitch");
        var scopes = identity.Part("scopes");
        if (scopes.ValueKind != JsonValueKind.Array) throw new NeedLogin();
        var rights = scopes.EnumerateArray().Select(x => x.GetString()).ToHashSet();
        if (s.Chat && !(rights.Contains("user:read:chat") && rights.Contains("user:write:chat")) ||
            s.Rewards && !(rights.Contains("channel:read:redemptions") || rights.Contains("channel:manage:redemptions")))
            throw new NeedLogin("Подтвердите доступ к чату и наградам");
        s.Ct.ThrowIfCancellationRequested();
        s.User = identity.Str("user_id");
        s.Login = name;
        s.ReadFollowers = rights.Contains("moderator:read:followers");
        s.ReadSubscriptions = rights.Contains("channel:read:subscriptions");
        // Existing chat grants keep working without the optional moderation scope.
        s.CanModerate = s.Chat && rights.Contains(BanScope);
        s.Signature = $"{s.Chat}/{s.Rewards}/{s.Follow}/{name}";
        s.Checked = DateTime.UtcNow;
        emit(new { op = "identity", login = name, id = s.User });
    }
    async Task Badges(Session s)
    {
        async Task<Dictionary<string, string>> Fetch(string suffix)
        {
            var images = new Dictionary<string, string>();
            try
            {
                var a = await Api(s, Helix + "chat/badges" + suffix);
                foreach (var set in a.Part("data").EnumerateArray())
                    foreach (var v in set.Part("versions").EnumerateArray())
                        if (v.Str("image_url_1x").StartsWith("https://static-cdn.jtvnw.net/"))
                            images[set.Str("set_id") + "/" + v.Str("id")] = v.Str("image_url_1x");
            }
            catch { /* Missing artwork must not stop EventSub. */ }
            return images;
        }
        var sets = await Task.WhenAll(Fetch("/global"), Fetch("?broadcaster_id=" + s.User));
        foreach (var pair in sets[1]) sets[0][pair.Key] = pair.Value;
        if (!s.Ct.IsCancellationRequested) s.Badges = sets[0];
    }
    async Task Twitch(Session s)
    {
        await Identity(s);
        const string followLogin = "Подтвердите доступ к фолловерам Twitch";
        bool followOnly = s.Follow && !s.Chat && !s.Rewards;
        if (s.Follow && !s.ReadFollowers)
        {
            s.FollowState = "permission";
            if (followOnly) throw new NeedLogin(followLogin);
        }
        // Give the first message a short head start on badge lookup without stalling the chat.
        var catalog = s.Chat ? Task.WhenAny(Badges(s), Task.Delay(1500, s.Ct)) : Task.CompletedTask;
        var ws = await connect("wss://eventsub.wss.twitch.tv/ws", s.Ct);
        try
        {
            var welcome = JsonSerializer.Deserialize<JsonElement>(await Read(ws, s.Ct, 15));
            var id = welcome.Part("payload").Part("session").Str("id");
            if (id == "") throw new IOException();
            async Task Subscribe(string type, object condition, string version = "1")
            {
                var data = new { type, version, condition, transport = new { method = "websocket", session_id = id } };
                await Api(s, Helix + "eventsub/subscriptions", JsonContent.Create(data));
            }
            // Existing chat and rewards grants may predate the optional follow permission.
            var retryFollow = DateTime.MaxValue;
            async Task SubscribeFollow()
            {
                retryFollow = DateTime.MaxValue;
                try
                {
                    await Subscribe("channel.follow", new { broadcaster_user_id = s.User, moderator_user_id = s.User }, "2");
                    s.FollowState = "active";
                }
                catch (Exception ex) when (ex is NeedLogin or HttpRequestException { StatusCode: HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden })
                {
                    s.FollowState = "permission";
                    if (followOnly) throw new NeedLogin(followLogin);
                }
                catch (Exception ex) when (!s.Ct.IsCancellationRequested && ex is HttpRequestException or JsonException or OperationCanceledException)
                {
                    s.FollowState = "error";
                    if (followOnly) throw;
                    retryFollow = DateTime.UtcNow.AddMinutes(1);
                }
            }
            // Raids share the chat socket. A failed secondary subscription must not interrupt chat.
            var retryRaid = DateTime.MaxValue;
            bool raids = false;
            void Connected() => State(s, "Подключён · " + s.Login + (s.Chat && !raids ? " · рейды недоступны" : ""), true);
            async Task SubscribeRaid()
            {
                try
                {
                    await Subscribe("channel.raid", new { to_broadcaster_user_id = s.User });
                    raids = true;
                    retryRaid = DateTime.MaxValue;
                }
                catch (Exception ex) when (!s.Ct.IsCancellationRequested && ex is HttpRequestException or JsonException or OperationCanceledException)
                {
                    retryRaid = DateTime.UtcNow.AddMinutes(1);
                }
            }
            if (s.Chat) await Subscribe("channel.chat.message", new { broadcaster_user_id = s.User, user_id = s.User });
            if (s.Rewards) await Subscribe("channel.channel_points_custom_reward_redemption.add", new { broadcaster_user_id = s.User });
            if (s.Follow && s.ReadFollowers) await SubscribeFollow();
            if (s.Chat) await SubscribeRaid();
            Connected();
            while (!s.Ct.IsCancellationRequested)
            {
                if (s.Checked.AddMinutes(55) < DateTime.UtcNow)
                {
                    var couldModerate = s.CanModerate;
                    await Identity(s);
                    if (s.CanModerate != couldModerate) State(s, s.Status, true);
                    if (s.Follow && !s.ReadFollowers && s.FollowState != "permission")
                    {
                        s.FollowState = "permission";
                        if (followOnly) throw new NeedLogin(followLogin);
                        State(s, s.Status, true);
                    }
                }
                if (s.FollowState == "error" && DateTime.UtcNow >= retryFollow)
                {
                    await SubscribeFollow();
                    State(s, s.Status, true);
                }
                if (DateTime.UtcNow >= retryRaid)
                {
                    await SubscribeRaid();
                    Connected();
                }
                var frame = JsonSerializer.Deserialize<JsonElement>(await Read(ws, s.Ct, 35));
                var meta = frame.Part("metadata"); var body = frame.Part("payload");
                switch (meta.Str("message_type"))
                {
                    case "session_reconnect":
                        var uri = new Uri(body.Part("session").Str("reconnect_url"));
                        if (uri.Scheme != "wss" || !uri.Host.EndsWith(".twitch.tv", StringComparison.OrdinalIgnoreCase)) throw new IOException();
                        var next = await connect(uri.AbsoluteUri, s.Ct);
                        try
                        {
                            var hello = JsonSerializer.Deserialize<JsonElement>(await Read(next, s.Ct, 15));
                            if (hello.Part("metadata").Str("message_type") != "session_welcome") throw new IOException();
                            id = hello.Part("payload").Part("session").Str("id");
                            if (id == "") throw new IOException();
                        }
                        catch { next.Dispose(); throw; }
                        ws.Dispose(); ws = next;
                        break;
                    case "revocation":
                        if (meta.Str("subscription_type") == "channel.raid")
                        {
                            if (!s.Chat) break;
                            raids = false;
                            retryRaid = DateTime.UtcNow.AddMinutes(1);
                            Connected();
                            break;
                        }
                        if (meta.Str("subscription_type") != "channel.follow") throw new NeedLogin("Доступ отозван Twitch");
                        if (!s.Follow) break;
                        s.FollowState = body.Part("subscription").Str("status") == "version_removed" ? "error" : "permission";
                        if (followOnly) throw new NeedLogin(s.FollowState == "permission" ? followLogin : "Twitch отключил события фолловеров");
                        State(s, s.Status, true);
                        break;
                    case "notification":
                        if (meta.Str("subscription_type") == "channel.chat.message") await catalog;
                        var output = Event(frame, s.User, s.Badges);
                        if (output == null || s.Ct.IsCancellationRequested) break;
                        var type = meta.Str("subscription_type");
                        if (type is "channel.follow" or "channel.raid")
                        {
                            if (type == "channel.follow" ? s.FollowState != "active" : !raids) break;
                            // Twitch preserves message_id on redelivery, including across reconnects.
                            var key = type + "/" + meta.Str("message_id");
                            if (!s.NotificationIds.Add(key)) break;
                            s.NotificationOrder.Enqueue(key);
                            if (s.NotificationOrder.Count > 1024) s.NotificationIds.Remove(s.NotificationOrder.Dequeue());
                            if (type == "channel.follow") s.Viewers.Remove(body.Part("event").Str("user_id"));
                        }
                        emit(output);
                        break;
                }
            }
        }
        finally { ws.Dispose(); }
    }
    public static object? Event(JsonElement frame, string user, Dictionary<string, string> badges)
    {
        var e = frame.Part("payload").Part("event");
        var meta = frame.Part("metadata");
        var type = meta.Str("subscription_type");
        if (user == "" || e.Str(type == "channel.raid" ? "to_broadcaster_user_id" : "broadcaster_user_id") != user) return null;
        var eventId = meta.Str("message_id");
        switch (type)
        {
            case "channel.raid":
                var from = e.Str("from_broadcaster_user_id");
                var sender = e.Str("from_broadcaster_user_login");
                var count = e.Part("viewers");
                if (meta.Str("subscription_version") != "1" || eventId.Length is 0 or > 128 ||
                    from == user || from.Length is 0 or > 20 || !from.All(char.IsAsciiDigit) || !Services.ValidLogin().IsMatch(sender) ||
                    count.ValueKind != JsonValueKind.Number || !count.TryGetInt32(out var viewers) || viewers < 0) return null;
                return new
                {
                    op = "raid", eventId, channelId = user, userId = from, login = sender,
                    name = First(e.Str("from_broadcaster_user_name"), sender), viewers
                };
            case "channel.follow":
                var userId = e.Str("user_id");
                var login = e.Str("user_login");
                if (meta.Str("subscription_version") != "2" || eventId.Length is 0 or > 128 ||
                    userId.Length is 0 or > 20 || !userId.All(char.IsAsciiDigit) || !Services.ValidLogin().IsMatch(login)) return null;
                return new
                {
                    op = "follow", eventId, userId, login, name = First(e.Str("user_name"), login),
                    followedAt = e.Str("followed_at")
                };
            case "channel.chat.message":
                var pictures = new List<string>();
                var badgeInfo = new List<object>();
                var twitch = new Dictionary<string, string>();
                var fragments = e.Part("message").Part("fragments");
                if (fragments.ValueKind == JsonValueKind.Array)
                    foreach (var f in fragments.EnumerateArray())
                        if (f.Str("type") == "emote") twitch[f.Str("text")] = f.Part("emote").Str("id");
                if (e.Part("badges").ValueKind == JsonValueKind.Array)
                    foreach (var b in e.Part("badges").EnumerateArray())
                    {
                        var set = b.Str("set_id");
                        if (badges.TryGetValue(set + "/" + b.Str("id"), out var url)) pictures.Add(url);
                        badgeInfo.Add(new { set, url, months = set is "subscriber" or "founder" ? b.Num("info") : 0 });
                    }
                return new
                {
                    op = "message", eventId = e.Str("message_id"), userId = e.Str("chatter_user_id"),
                    name = e.Str("chatter_user_name"), login = e.Str("chatter_user_login"), color = e.Str("color"),
                    text = e.Part("message").Str("text"), badges = pictures, badgeInfo, twitch,
                    rewardId = e.Str("channel_points_custom_reward_id")
                };
            case "channel.channel_points_custom_reward_redemption.add":
                var reward = e.Part("reward");
                return new
                {
                    op = "reward", eventId = e.Str("id"), name = e.Str("user_name"),
                    login = e.Str("user_login"), userId = e.Str("user_id"), text = e.Str("user_input"),
                    title = reward.Str("title"), rewardId = reward.Str("id"), cost = reward.Num("cost")
                };
            default: return null;
        }
    }
    public void OpenCard(string login)
    {
        if (jobs.TryGetValue("twitch", out var s) && s.Online && s.Chat &&
            Services.ValidLogin().IsMatch(s.Login) && Services.ValidLogin().IsMatch(login))
            open($"https://www.twitch.tv/popout/{s.Login}/viewercard/{login}");
    }

    public string ChatChannel => jobs.TryGetValue("twitch", out var s) && s.Online && s.Chat &&
        !s.Ct.IsCancellationRequested && Services.ValidLogin().IsMatch(s.Login) ? s.Login : "";

    // Music may use Twitch rewards even when the chat module is disabled.
    public string MusicChannel => musicForPets && jobs.TryGetValue("twitch", out var s) && s.Online && s.Rewards &&
        !s.Ct.IsCancellationRequested && Services.ValidLogin().IsMatch(s.Login) ? s.Login : "";

    // Read only the fields displayed in the desktop card. No extra scopes are requested.
    public async Task<object?> Viewer(string userId)
    {
        if (userId.Length is 0 or > 20 || !userId.All(char.IsAsciiDigit) ||
            !jobs.TryGetValue("twitch", out var s) || !s.Online || !s.Chat) return null;
        if (s.Viewers.TryGetValue(userId, out var cached) && cached.Until > DateTime.UtcNow) return cached.Value;
        async Task<JsonElement> FirstRow(string path)
        {
            try
            {
                var data = (await Api(s, Helix + path)).Part("data");
                if (data.ValueKind == JsonValueKind.Array && data.GetArrayLength() > 0) return data[0];
            }
            catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException or NeedLogin) { }
            return default;
        }
        var query = $"?broadcaster_id={s.User}&user_id={userId}";
        var user = await FirstRow("users?id=" + userId);
        if (user.Str("id") != userId || s.Ct.IsCancellationRequested) return null;
        var follow = s.ReadFollowers && s.User != userId ? await FirstRow("channels/followers" + query) : default;
        var subscription = s.ReadSubscriptions ? await FirstRow("subscriptions" + query) : default;
        if (s.Ct.IsCancellationRequested) return null;
        var avatar = user.Str("profile_image_url");
        var result = new
        {
            avatar = avatar.StartsWith("https://static-cdn.jtvnw.net/", StringComparison.Ordinal) ? avatar : "",
            created = user.Str("created_at"), description = user.Str("description"), type = user.Str("broadcaster_type"),
            followed = follow.Str("user_id") == userId ? follow.Str("followed_at") : "",
            tier = subscription.Str("user_id") == userId ? subscription.Str("tier") : ""
        };
        if (s.Viewers.Count >= 150) s.Viewers.Remove(s.Viewers.Keys.First());
        s.Viewers[userId] = (DateTime.UtcNow.AddMinutes(5), result);
        return result;
    }
    public async Task PostChat(string text)
    {
        if (!jobs.TryGetValue("twitch", out var s) || !s.Online || !s.Chat || text.Length is 0 or > 500) return;
        try
        {
            var result = await Api(s, Helix + "chat/messages", JsonContent.Create(new { broadcaster_id = s.User, sender_id = s.User, message = text }));
            if (!result.Part("data")[0].Yes("is_sent")) throw new InvalidOperationException();
        }
        catch { if (!s.Ct.IsCancellationRequested) emit(new { op = "notice", text = "Twitch не принял сообщение" }); }
    }
    internal static bool ValidVideo(string video) =>
        video.Length == 11 && video.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    public void OpenVideo(string video)
    {
        if (ValidVideo(video)) open("https://www.youtube.com/watch?v=" + video);
    }

    public async Task<object?> VideoInfo(string video)
    {
        if (!ValidVideo(video)) return null;
        try
        {
            // Manual and viewer orders use the same public metadata, without Twitch credentials.
            var data = await Request("https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D" + video, CancellationToken.None);
            return new { op = "videoInfo", video, title = data.Str("title"), artist = data.Str("author_name") };
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException) { return null; }
    }

    // Keep account, device and playback identifiers out of browser sources.
    public static object? SpotifyTrack(JsonElement status, bool playing)
    {
        var item = status.Part("item");
        if (!playing || item.Str("name").Trim() == "" || status.Part("device").Yes("is_private_session") ||
            status.Str("currently_playing_type") == "ad" || item.Yes("is_local")) return null;
        var artists = item.Part("artists");
        var artist = artists.ValueKind == JsonValueKind.Array
            ? string.Join(", ", artists.EnumerateArray().Select(a => a.Str("name")).Where(n => n != ""))
            : item.Part("show").Str("name");
        var images = item.Part("album").Part("images");
        if (images.ValueKind != JsonValueKind.Array) images = item.Part("images");
        const string prefix = "https://i.scdn.co/image/";
        var cover = images.ValueKind == JsonValueKind.Array
            ? images.EnumerateArray().Select(i => i.Str("url")).FirstOrDefault(url =>
                url.StartsWith(prefix, StringComparison.Ordinal) && url.Length > prefix.Length && url.Length <= 200 &&
                url[prefix.Length..].All(char.IsAsciiLetterOrDigit)) ?? "" : "";
        return new { title = item.Str("name"), artist, cover, elapsed = status.Num("progress_ms"), duration = item.Num("duration_ms") };
    }
    void SpotifyState(Session s, JsonElement status, bool playing)
    {
        if (s.Ct.IsCancellationRequested) return;
        var label = status.ValueKind == JsonValueKind.Undefined ? "Вход выполнен · нет плеера" : playing ? "Играет" : "На паузе";
        if (!s.Online || label != s.Status) State(s, label, true);
        var device = status.Part("device");
        var hasPlayer = device.Yes("is_active") && !device.Yes("is_restricted");
        emit(new { op = "spotifyTrack", playing, hasPlayer, canSkip = CanSkipSpotify(status, playing), track = SpotifyTrack(status, playing) });
    }
    static bool CanSkipSpotify(JsonElement status, bool playing)
    {
        var device = status.Part("device");
        return playing && device.Str("id") != "" && device.Yes("is_active") && !device.Yes("is_restricted") &&
            !status.Part("actions").Part("disallows").Yes("skipping_next");
    }
    async Task SkipSpotify(Session s)
    {
        var now = await Api(s, Spotify);
        bool playing = now.Yes("is_playing");
        if (!CanSkipSpotify(now, playing))
        {
            SpotifyState(s, now, playing);
            return;
        }
        s.AutoPause = null;
        var device = Uri.EscapeDataString(now.Part("device").Str("id"));
        await Api(s, Spotify + "/next?device_id=" + device, method: HttpMethod.Post);
        // A 204 acknowledges the command. Spotify Connect may still report the old item briefly.
        try
        {
            var updated = await Api(s, Spotify);
            if (updated.Yes("is_playing") && updated.Part("item").Str("uri") == now.Part("item").Str("uri"))
            {
                await Task.Delay(350, s.Ct);
                updated = await Api(s, Spotify);
            }
            SpotifyState(s, updated, updated.Yes("is_playing"));
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException or NeedLogin)
        {
            if (!s.Ct.IsCancellationRequested)
                emit(new { op = "notice", text = "Spotify принял команду. Ждём обновления трека." });
        }
    }
    readonly SemaphoreSlim spotifyGate = new(1, 1);
    public async Task SpotifyPlayer(string action)
    {
        if (!jobs.TryGetValue("spotify", out var s)) return;
        if (action == "restore") { await RestoreSpotify(s); return; }
        await spotifyGate.WaitAsync();
        try
        {
            if (s.Ct.IsCancellationRequested) return;
            if (action is "pause" or "play") s.AutoPause = null;
            if (action == "duck" && s.AutoPause is { } held)
            {
                if (!held.Restoring) return;
                // A new queue takes ownership of a pause still pending from the previous one.
                s.AutoPause = held with { Restoring = false };
            }
            if (!s.Online) return;
            if (action == "next") { await SkipSpotify(s); return; }
            if (action is not ("pause" or "duck" or "play")) return;
            var now = await Api(s, Spotify);
            string device = now.Part("device").Str("id"), track = now.Part("item").Str("uri");
            bool playing = now.Yes("is_playing");
            if (action == "duck" && (!playing || device == "" || track == "" || now.Part("device").Yes("is_restricted")))
            {
                ObserveSpotifyPause(s, now);
                SpotifyState(s, now, playing);
                return;
            }
            bool pause = action is "pause" or "duck";
            var url = Spotify + (pause ? "/pause" : "/play") + (device != "" ? "?device_id=" + Uri.EscapeDataString(device) : "");
            if (action == "duck") await PauseForOrder(s, device, track, url);
            else await Api(s, url, method: HttpMethod.Put);
            SpotifyState(s, now, !pause);
        }
        catch (Exception ex)
        {
            if (!s.Ct.IsCancellationRequested)
                emit(new { op = "notice", text = (action == "duck" ? "Не удалось подтвердить паузу Spotify" :
                    "Spotify не принял команду") + SpotifyFailure(ex) });
        }
        finally { spotifyGate.Release(); }
    }
    internal async Task<byte[]> LoadDonateXVoice(string voiceRef, CancellationToken ct)
    {
        if (!jobs.TryGetValue("dx", out var session) || session.Voices == null) throw new KeyNotFoundException();
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct, session.Ct);
        limit.CancelAfter(TimeSpan.FromSeconds(15));
        var wav = await session.Voices.LoadAsync(http, voiceRef, limit.Token);
        limit.Token.ThrowIfCancellationRequested();
        return wav;
    }
    public static object? Donation(string key, JsonElement raw, bool rerun = false) =>
        Donation(key, raw, rerun, null);
    static object? Donation(string key, JsonElement raw, bool rerun, DonateXVoice? voices)
    {
        if (key == "dx" && raw.Yes("isPotentiallyUnsafe") && !raw.Yes("isTest")) return null;
        static string Limit(string text, int n) => text[..Math.Min(n, text.Length)];
        var id = First(raw.Str("id"), raw.Str("_id"));
        var amount = First(raw.Str("amount"), raw.Str("amountInRub"), raw.Str("price"));
        if (id == "" || amount == "") return null;
        var name = First(raw.Str("username"), raw.Part("sender").Str("name"), raw.Part("sender").Str("username"), raw.Str("senderName"), raw.Str("userName"), "Аноним");
        return new
        {
            op = "donation",
            key,
            rerun = key == "dx" && rerun,
            voiceRef = voices?.Remember(raw) ?? "",
            eventId = Limit(id, 120),
            amount,
            currency = Limit(First(raw.Str("currency"), raw.Str("currencyCode"), raw.Str("priceCurrency"), "RUB"), 12),
            name = Limit(name, 70),
            // DA may put a recording URL in message. Only the official widget plays that audio.
            text = key == "da" && raw.Str("message_type") == "audio" ? "" :
                Limit(First(raw.Str("message"), raw.Str("text"), raw.Str("stickerName")), 360)
        };
    }
    async Task DaFeed(Session s)
    {
        var profile = (await Api(s, Da + "/api/v1/user/oauth")).Part("data");
        var token = profile.Str("socket_connection_token");
        if (token == "" || profile.Str("id") == "") throw new NeedLogin();
        using var ws = await connect("wss://centrifugo.donationalerts.com/connection/websocket", s.Ct);
        await ReceiveDonations(s, ws, token, "$alerts:donation_" + profile.Str("id"));
    }
    async Task DxFeed(Session s)
    {
        const string hub = Dx + "/api/public-donations-hub";
        var data = await Api(s, hub + "/negotiate?negotiateVersion=1", method: HttpMethod.Post);
        if (data.Str("connectionToken") == "") throw new NeedLogin();
        var url = QueryHelpers.AddQueryString(hub.Replace("https:", "wss:"), new Dictionary<string, string?> { { "id", data.Str("connectionToken") }, { "access_token", s.Auth.Access } });
        using var ws = await connect(url, s.Ct);
        await ReceiveDonations(s, ws, "", "");
    }
    async Task ReceiveDonations(Session s, WebSocket ws, string token, string channel)
    {
        bool da = s.Key == "da";
        const string sep = "\u001e";
        async Task Send(string text) => await ws.SendAsync(Encoding.UTF8.GetBytes(text + (da ? "" : sep)).AsMemory(), WebSocketMessageType.Text, true, s.Ct);
        if (da) await Send(JsonSerializer.Serialize(new { id = 1, @params = new { token } }));
        else await Send("{\"protocol\":\"json\",\"version\":1}");
        var last = Now;
        int ticket = 2;
        var read = Read(ws, s.Ct, da ? 80 : 50);
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(da ? 25 : 15));
        var beat = timer.WaitForNextTickAsync(s.Ct).AsTask();
        while (!s.Ct.IsCancellationRequested)
        {
            if (await Task.WhenAny(read, beat) == beat)
            {
                if (!await beat) return;
                await Send(da ? JsonSerializer.Serialize(new { id = ++ticket, method = 7, @params = new { } }) : "{\"type\":6}");
                if (!s.Online && Now - last > 30000) throw new IOException();
                beat = timer.WaitForNextTickAsync(s.Ct).AsTask();
                continue;
            }
            var raw = await read;
            foreach (var part in raw.Split(da ? "\n" : sep, StringSplitOptions.RemoveEmptyEntries))
            {
                var msg = JsonSerializer.Deserialize<JsonElement>(part);
                if (msg.Part("error").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null)) throw new NeedLogin();
                object? item = null;
                if (da)
                {
                    var result = msg.Part("result");
                    if (!msg.EnumerateObject().Any()) { await Send("{}"); continue; }
                    if (msg.Num("id") == 1)
                    {
                        var request = new { channels = new[] { channel }, client = result.Str("client") };
                        var sub = await Api(s, Da + "/api/v1/centrifuge/subscribe", JsonContent.Create(request));
                        string sig = sub.Part("channels").EnumerateArray().FirstOrDefault(n => n.Str("channel") == channel).Str("token");
                        if (sig == "") throw new NeedLogin();
                        await Send(JsonSerializer.Serialize(new { id = 2, method = 1, @params = new { channel, token = sig } }));
                    }
                    else if (msg.Num("id") == 2) State(s, "Принимаем донаты", true);
                    else if (s.Online && result.Str("channel") == channel && result.Num("type") == 0) item = Donation(s.Key, result.Part("data").Part("data"));
                }
                else if (!s.Online) State(s, "Принимаем донаты", true);
                else if (msg.Num("type") == 7) throw new IOException();
                else if (msg.Num("type") == 1)
                {
                    var target = msg.Str("target");
                    var args = msg.Part("arguments");
                    if (target is "DonationCreated" or "DonationRerun" &&
                        args.ValueKind == JsonValueKind.Array && args.GetArrayLength() > 0)
                        item = Donation(s.Key, args[0], target == "DonationRerun", s.Voices);
                }
                if (item != null && !s.Ct.IsCancellationRequested) emit(item);
            }
            read = Read(ws, s.Ct, da ? 80 : 50);
        }
    }
}
