using System.Net;
using System.Text.Json;

namespace Amethyst;

public sealed partial class Connections
{
    // Kept in this account session only. A different object also invalidates a
    // delayed retry when another order starts, even on the same song.
    sealed record SpotifyPause(string Device, string Track)
    {
        public bool Confirmed, Restoring, MissingAck;
        public int PlayingReports, LastPosition = -1;

        public bool IsPaused(JsonElement status) =>
            status.Part("device").Str("id") == Device && status.Part("item").Str("uri") == Track &&
            status.Part("is_playing").ValueKind == JsonValueKind.False;

        // A fast skip can read the same pre-pause snapshot more than once.
        // Look for progress, or allow a third poll if progress isn't reliable.
        public bool PlayingAgain(JsonElement status)
        {
            int position = status.Num("progress_ms", -1);
            bool advanced = LastPosition >= 0 && position > LastPosition;
            LastPosition = position;
            return ++PlayingReports >= 3 || advanced;
        }
    }

    static string SpotifyFailure(Exception? ex) => ex switch
    {
        HttpRequestException { StatusCode: { } code } => $" (HTTP {(int)code}).",
        HttpRequestException or OperationCanceledException => ". Нет ответа от сервиса.",
        NeedLogin => ". Проверьте подключение аккаунта.",
        _ => ". Проверьте плеер в «Музыке»."
    };

    async Task PauseForOrder(Session s, string device, string track, string url)
    {
        var pause = new SpotifyPause(device, track);
        try { await Api(s, url, method: HttpMethod.Put); }
        catch (Exception ex) when (!s.Ct.IsCancellationRequested &&
            ex is HttpRequestException { StatusCode: null } or OperationCanceledException)
        {
            // The player may already be paused when the response is lost.
            // Never infer that from /devices, only from this exact track.
            pause.MissingAck = true;
            s.AutoPause = pause;
            var state = await Api(s, Spotify);
            ObserveSpotifyPause(s, state);
            if (!pause.Confirmed) throw;
            return;
        }
        s.AutoPause = pause;
    }

    static bool ChangedPlayer(SpotifyPause pause, JsonElement status)
    {
        var device = status.Part("device").Str("id");
        var track = status.Part("item").Str("uri");
        return (device != "" && device != pause.Device) || (track != "" && track != pause.Track);
    }

    static void ObserveSpotifyPause(Session s, JsonElement status)
    {
        if (s.AutoPause is not { } pause) return;
        if (ChangedPlayer(pause, status)) { s.AutoPause = null; return; }
        if (pause.Restoring) return;
        if (status.Part("is_playing").ValueKind == JsonValueKind.False)
        {
            if (pause.IsPaused(status)) pause.Confirmed = true;
            pause.PlayingReports = 0;
            pause.LastPosition = -1;
        }
        else if (status.Yes("is_playing") && pause.PlayingAgain(status))
            s.AutoPause = null;
    }

    async Task<bool> PausedDeviceAvailable(Session s, SpotifyPause pause)
    {
        // After a long pause /me/player can go empty while the original player
        // is still available. Never transfer playback to a different device.
        var devices = (await Api(s, Spotify + "/devices")).Part("devices");
        if (devices.ValueKind != JsonValueKind.Array) return false;
        bool available = false;
        foreach (var device in devices.EnumerateArray())
        {
            if (device.Str("id") == pause.Device) available = !device.Yes("is_restricted");
            else if (device.Yes("is_active")) { s.AutoPause = null; return false; }
        }
        return available;
    }

    async Task RestoreSpotify(Session s)
    {
        SpotifyPause? pause = null;
        int commands = 0;
        Exception? failure = null;
        long retryAfter = 0;
        // Release the player lock between checks so manual commands and a new
        // queue take precedence. Always check actual playback after a PUT.
        int[] delays = [0, 400, 1100, 2500, 5000, 9000, 900];
        for (int i = 0; i < delays.Length; i++)
        {
            try
            {
                if (delays[i] != 0) await Task.Delay(delays[i], s.Ct);
                await spotifyGate.WaitAsync(s.Ct);
            }
            catch (OperationCanceledException) { return; }
            try
            {
                if (i == 0)
                {
                    if (s.AutoPause is not { Restoring: false } held) return;
                    pause = held;
                    pause.Restoring = true;
                }
                if (pause == null || !ReferenceEquals(s.AutoPause, pause)) return;
                if (!s.Online) continue;
                var now = await Api(s, Spotify);
                if (ChangedPlayer(pause, now)) { s.AutoPause = null; SpotifyState(s, now, now.Yes("is_playing")); return; }
                var device = now.Part("device");
                if (device.Yes("is_restricted")) break;
                if (now.Yes("is_playing"))
                {
                    if (commands == 0 && !pause.PlayingAgain(now)) continue;
                    s.AutoPause = null;
                    SpotifyState(s, now, true);
                    return;
                }
                pause.PlayingReports = 0;
                pause.LastPosition = -1;
                if (now.ValueKind == JsonValueKind.Object) SpotifyState(s, now, false);
                if (i == delays.Length - 1 || commands >= 2 || Environment.TickCount64 < retryAfter) continue;
                if (pause.IsPaused(now)) pause.Confirmed = true;
                else
                {
                    if (pause.MissingAck && !pause.Confirmed) continue;
                    // A sleeping client may disappear immediately after accepting
                    // the pause. Recheck twice before relying on its device list.
                    if (i == 0 || (!pause.Confirmed && i < 2)) continue;
                    if (!await PausedDeviceAvailable(s, pause))
                    {
                        if (s.AutoPause == null) return;
                        continue;
                    }
                }
                commands++;
                retryAfter = Environment.TickCount64 + 3000;
                await Api(s, Spotify + "/play?device_id=" + Uri.EscapeDataString(pause.Device), method: HttpMethod.Put);
            }
            catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException or NeedLogin)
            {
                if (s.Ct.IsCancellationRequested) return;
                failure = ex;
                if (ex is NeedLogin or HttpRequestException { StatusCode: HttpStatusCode.Forbidden or
                    HttpStatusCode.BadRequest or HttpStatusCode.Unauthorized or HttpStatusCode.TooManyRequests }) break;
            }
            finally { spotifyGate.Release(); }
        }
        if (pause != null && ReferenceEquals(s.AutoPause, pause) && !s.Ct.IsCancellationRequested)
        {
            s.AutoPause = null;
            emit(new { op = "notice", text = "Не удалось подтвердить продолжение Spotify" + SpotifyFailure(failure) });
        }
    }
}
