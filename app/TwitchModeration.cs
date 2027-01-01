using System.Net;
using System.Text.Json;
using static Amethyst.ReadJson;

namespace Amethyst;

public sealed partial class Connections
{
    const string BanScope = "moderator:manage:banned_users";
    const string ModerationLogin = "В «Сервисах» войдите в Twitch заново и разрешите управление банами.";
    const string ModerationUnknown = "Нет подтверждения от Twitch. Проверьте статус зрителя перед повтором.";

    static bool TwitchIdValid(JsonElement value) =>
        value.ValueKind == JsonValueKind.String && value.GetString() is { Length: > 0 and <= 20 } id &&
        id[0] != '0' && id.All(char.IsAsciiDigit);

    public async Task<(bool Ok, string Text)> Moderate(JsonElement msg)
    {
        if (!jobs.TryGetValue("twitch", out var s) || !s.Online || !s.Chat || s.Ct.IsCancellationRequested)
            return (false, "Сначала подключите чат Twitch.");
        var channel = s.User;
        if (!TwitchIdValid(msg.Part("channelId")) || msg.Str("channelId") != channel)
            return (false, "Канал изменился. Откройте карточку заново.");
        if (!s.CanModerate) return (false, ModerationLogin);
        var user = msg.Str("userId");
        if (!TwitchIdValid(msg.Part("userId")) || user == channel)
            return (false, "Для этого зрителя действие недоступно.");

        var action = msg.Str("action");
        var duration = msg.Part("duration");
        var reason = msg.Part("reason");
        if (action is not ("ban" or "timeout" or "unban") ||
            action != "timeout" && duration.ValueKind != JsonValueKind.Undefined ||
            action == "unban" && reason.ValueKind != JsonValueKind.Undefined)
            return (false, "Неверная команда модерации.");

        var data = new Dictionary<string, object> { ["user_id"] = user };
        if (action == "timeout")
        {
            // A missing duration or zero would turn a timeout into a permanent ban.
            if (duration.ValueKind != JsonValueKind.Number || !duration.TryGetInt32(out var seconds) ||
                seconds is < 1 or > 1_209_600)
                return (false, "Выберите срок от 1 секунды до 14 дней.");
            data["duration"] = seconds;
        }
        if (reason.ValueKind != JsonValueKind.Undefined)
        {
            if (reason.ValueKind != JsonValueKind.String || reason.GetString() is not { Length: <= 500 } text)
                return (false, "Причина должна быть текстом до 500 символов.");
            if (!string.IsNullOrWhiteSpace(text)) data["reason"] = text.Trim();
        }

        // Both desktop chat windows share a session. Never enqueue a second
        // command for this viewer behind an operation with an unknown outcome.
        lock (s.Moderating)
            if (!s.Moderating.Add(user)) return (false, "Уже ждём ответ Twitch по этому зрителю.");
        try
        {
            var url = $"{Helix}moderation/bans?broadcaster_id={channel}&moderator_id={channel}";
            if (action == "unban")
            {
                await Api(s, url + "&user_id=" + user, method: HttpMethod.Delete, expected: HttpStatusCode.NoContent);
                return s.Ct.IsCancellationRequested ? (false, ModerationUnknown) : (true, "Ограничение снято");
            }

            var result = await Api(s, url, JsonContent.Create(new { data }), HttpMethod.Post, HttpStatusCode.OK);
            var rows = result.Part("data");
            if (s.Ct.IsCancellationRequested || rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() != 1)
                return (false, ModerationUnknown);
            var row = rows[0];
            var end = row.Part("end_time");
            if (row.Str("broadcaster_id") != channel || row.Str("moderator_id") != channel || row.Str("user_id") != user ||
                (action == "ban" ? end.ValueKind != JsonValueKind.Null :
                    end.ValueKind != JsonValueKind.String || !end.TryGetDateTimeOffset(out _)))
                return (false, ModerationUnknown);
            return (true, action == "ban" ? "Зритель забанен навсегда" : "Тайм-аут установлен");
        }
        catch (NeedLogin) { return (false, ModerationLogin); }
        catch (HttpRequestException ex)
        {
            return (false, ex.StatusCode switch
            {
                HttpStatusCode.BadRequest when action == "unban" => "Twitch не нашёл активного бана или тайм-аута.",
                HttpStatusCode.BadRequest => "Twitch отклонил запрос. Проверьте статус зрителя и причину.",
                HttpStatusCode.Unauthorized => ModerationLogin,
                HttpStatusCode.Forbidden => "Недостаточно прав для модерации этого канала.",
                HttpStatusCode.Conflict => "Другой модератор уже меняет ограничение. Проверьте статус зрителя.",
                HttpStatusCode.TooManyRequests => "Слишком много запросов к Twitch. Попробуйте позже.",
                _ => ModerationUnknown
            });
        }
        catch (Exception ex) when (ex is JsonException or OperationCanceledException or IOException)
        {
            return (false, ModerationUnknown);
        }
        finally { lock (s.Moderating) s.Moderating.Remove(user); }
    }
}
