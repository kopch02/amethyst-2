using System.Collections.Concurrent;
using System.Net;
using System.Net.WebSockets;
using System.Text.Json;
using Amethyst;
using Microsoft.AspNetCore.WebUtilities;

static partial class Providers
{
    static async Task Moderation(Profile root)
    {
        const string scope = "moderator:manage:banned_users";
        var profile = new Profile(Path.Combine(root.Root, Guid.NewGuid().ToString("N")));
        var vault = new Vault(profile);
        // A stored scope string is not proof of the token's current permissions.
        vault.Save("twitch", new Grant("test", Access: "sample-private-twitch", Scope: scope, Imported: true));
        var events = new ConcurrentQueue<JsonElement>();
        var mock = new ProviderHttp();
        var calls = new List<(HttpMethod Method, JsonElement Data)>();
        HttpStatusCode? failure = null;
        TaskCompletionSource? hold = null;
        bool wrongTarget = false;
        mock.Bans = async (request, body, cancel) =>
        {
            var uri = request.RequestUri!;
            var query = QueryHelpers.ParseQuery(uri.Query);
            bool remove = request.Method == HttpMethod.Delete;
            if (uri.GetLeftPart(UriPartial.Path) != "https://api.twitch.tv/helix/moderation/bans" ||
                request.Headers.Authorization?.ToString() != "Bearer sample-private-twitch" ||
                request.Headers.GetValues("Client-Id").Single() != "test" ||
                query.Count != (remove ? 3 : 2) || query["broadcaster_id"] != "4" || query["moderator_id"] != "4")
                throw new Exception("Invalid Twitch moderation destination, identity or credentials");
            if (remove ? query["user_id"] != "22" || request.Content != null :
                request.Method != HttpMethod.Post || request.Content?.Headers.ContentType?.MediaType != "application/json")
                throw new Exception("Unexpected moderation method, body or target");
            var data = remove ? default : Json(body).GetProperty("data");
            calls.Add((request.Method, data));
            if (hold != null) await hold.Task.WaitAsync(cancel);
            if (failure is { } status)
                return new HttpResponseMessage(status) { Content = new StringContent("""{"message":"private-error"}""") };
            if (remove) return new HttpResponseMessage(HttpStatusCode.NoContent);
            var start = new DateTime(2026, 12, 28, 15, 0, 0, DateTimeKind.Utc);
            var response = new { broadcaster_id = "4", moderator_id = "4", user_id = wrongTarget ? "23" : "22",
                created_at = start, end_time = data.TryGetProperty("duration", out var seconds)
                    ? start.AddSeconds(seconds.GetInt32()).ToString("O") : null };
            return new HttpResponseMessage(HttpStatusCode.OK)
                { Content = new StringContent(JsonSerializer.Serialize(new { data = new[] { response } })) };
        };
        using var links = new Connections(profile, new Library(profile.Root), x => events.Enqueue(JsonSerializer.SerializeToElement(x)),
            mock, _ => throw new Exception("Unexpected browser"), (_, _) =>
            {
                var ws = new Wire();
                ws.Frame("""{"metadata":{"message_type":"session_welcome"},"payload":{"session":{"id":"session-mod"}}}""");
                return Task.FromResult<WebSocket>(ws);
            });
        var chat = Json("""{"live":true,"login":"sample","enabled":{"chat":true}}""");
        var off = Json("""{"live":false}""");
        var login = Json("""{"key":"twitch"}""");
        var ban = Json("""{"action":"ban","channelId":"4","userId":"22","reason":"Спам & ссылки"}""");
        var unban = Json("""{"action":"unban","channelId":"4","userId":"22"}""");
        JsonElement Timeout(object duration) => JsonSerializer.SerializeToElement(new { action = "timeout", channelId = "4", userId = "22", duration });
        async Task<JsonElement> Connect(JsonElement config)
        {
            links.Configure(off);
            events.Clear();
            links.Configure(config);
            await Until(() => events.Any(m => m.Str("key") == "twitch" && m.Yes("online")));
            return events.Last(m => m.Str("key") == "twitch" && m.Yes("online"));
        }

        var old = await Connect(chat);
        await links.PostChat("test");
        Check(old.Str("channelId") == "4" && !old.GetProperty("canModerate").GetBoolean() &&
            !(await links.Moderate(ban)).Ok && mock.Messages == 1 && calls.Count == 0 && mock.DeviceRequest == "",
            "old Twitch grants keep chat working without forcing login or allowing bans");
        links.Login(login);
        await Until(() => mock.DeviceRequest != "");
        Check(DeviceScopes(mock.DeviceRequest).SetEquals(["user:read:chat", "user:write:chat", scope]),
            "chat-only device authorization asks for ban management");
        mock.BanPermission = true;
        var rewards = await Connect(Json("""{"live":true,"login":"sample","enabled":{"tts":true}}"""));
        Check(!rewards.Yes("canModerate") && !(await links.Moderate(ban)).Ok && calls.Count == 0,
            "a rewards-only connection cannot moderate even with a privileged token");
        mock.DeviceRequest = "";
        links.Login(login);
        await Until(() => mock.DeviceRequest != "");
        Check(DeviceScopes(mock.DeviceRequest).SetEquals(["channel:read:redemptions"]), "no ban scope requested without chat");

        var current = await Connect(chat);
        Check(current.Yes("canModerate") && current.Str("channelId") == "4", "verified channel and moderation permission reach chat");
        foreach (var invalid in new[] {
            """{"action":"ban","channelId":"99","userId":"22"}""", """{"action":"delete","channelId":"4","userId":"22"}""",
            """{"action":"ban","userId":"22"}""", """{"action":"timeout","channelId":"4","userId":"22"}""",
            """{"action":"ban","channelId":4,"userId":"22"}""", """{"action":"ban","channelId":"4","userId":"22","reason":12}""",
            """{"action":"ban","channelId":"4","userId":"22","duration":10}""",
            """{"action":"unban","channelId":"4","userId":"22","reason":"test"}"""
        })
            if ((await links.Moderate(Json(invalid))).Ok) throw new Exception("Accepted a malformed moderation command");
        foreach (var target in new object[] { "4", "0", "022", "", "2&user_id=4", "２２", new string('1', 21), 22 })
            if ((await links.Moderate(JsonSerializer.SerializeToElement(new { action = "ban", channelId = "4", userId = target }))).Ok)
                throw new Exception("Accepted an invalid moderation target");
        foreach (var seconds in new object[] { 0, -1, 1209601, 1.5, "60", true })
            if ((await links.Moderate(Timeout(seconds))).Ok) throw new Exception("Accepted an invalid timeout");
        JsonElement Reason(int length) => JsonSerializer.SerializeToElement(new { action = "ban", channelId = "4", userId = "22", reason = new string('я', length) });
        Check(!(await links.Moderate(Reason(501))).Ok && calls.Count == 0, "foreign channels, self, bad IDs, actions, durations and long reasons rejected before HTTP");

        hold = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var pending = links.Moderate(ban);
        await Until(() => calls.Count == 1);
        var duplicate = await links.Moderate(unban).WaitAsync(TimeSpan.FromSeconds(2));
        hold.SetResult();
        Check(!duplicate.Ok && (await pending).Ok && calls.Count == 1 && calls[0].Method == HttpMethod.Post &&
            calls[0].Data.Str("user_id") == "22" && calls[0].Data.Str("reason") == "Спам & ссылки" &&
            !calls[0].Data.TryGetProperty("duration", out _), "one in-flight command per viewer and permanent ban with reason, no duration");
        hold = null;
        Check((await links.Moderate(unban)).Ok && calls.Count == 2 && calls[^1].Method == HttpMethod.Delete,
            "unban uses DELETE with viewer ID in the query and accepts 204");
        foreach (var seconds in new[] { 1, 1209600 })
            Check((await links.Moderate(Timeout(seconds))).Ok && calls[^1].Method == HttpMethod.Post &&
                calls[^1].Data.Str("user_id") == "22" && calls[^1].Data.GetProperty("duration").GetInt32() == seconds,
                $"timeout accepts {seconds} seconds and sends a JSON integer");
        Check((await links.Moderate(Reason(500))).Ok && calls[^1].Data.Str("reason").Length == 500, "500-character reason preserved");
        wrongTarget = true;
        Check(!(await links.Moderate(ban)).Ok, "a Twitch response for another viewer cannot confirm a ban");
        wrongTarget = false;
        failure = HttpStatusCode.OK;
        Check(!(await links.Moderate(unban)).Ok, "unban requires the documented 204 response");
        foreach (var code in new[] { HttpStatusCode.BadRequest, HttpStatusCode.Conflict, HttpStatusCode.TooManyRequests,
            HttpStatusCode.Forbidden, HttpStatusCode.Unauthorized })
        {
            failure = code;
            var before = calls.Count;
            var result = await links.Moderate(code == HttpStatusCode.BadRequest ? unban : ban);
            Check(!result.Ok && result.Text.Length > 0 && !result.Text.Contains("private-error") &&
                calls.Count == before + 1 && links.ChatChannel == "sample", $"moderation HTTP {(int)code} is private, not retried and preserves chat");
        }
        failure = null;
        hold = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var outstanding = calls.Count;
        var interrupted = links.Moderate(ban);
        await Until(() => calls.Count == outstanding + 1);
        links.Configure(off);
        Check(!(await interrupted.WaitAsync(TimeSpan.FromSeconds(2))).Ok, "disconnect cancels in-flight moderation without confirming a ban");
        int sent = calls.Count;
        Check(!(await links.Moderate(unban)).Ok && calls.Count == sent, "offline moderation cannot send");
    }
}
