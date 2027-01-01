using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Amethyst;

static class ReadJson
{
    internal static JsonElement Part(this JsonElement j, string key) =>
        j.ValueKind == JsonValueKind.Object && j.TryGetProperty(key, out var v) ? v : default;
    internal static string Str(this JsonElement j, string key) => j.Part(key).ToString();
    internal static int Num(this JsonElement j, string key, int fallback = 0) => int.TryParse(j.Str(key), out var n) ? n : fallback;
    internal static bool Yes(this JsonElement j, string key) => j.Part(key).ValueKind == JsonValueKind.True;
    internal static string First(params string[] values) => values.FirstOrDefault(x => !string.IsNullOrWhiteSpace(x)) ?? "";
}
public sealed record Grant(string Client = "", string Secret = "", string Access = "", string Refresh = "", long Expires = 0, string Scope = "", bool Imported = false);
public sealed class Vault(Profile profile)
{
    public Grant? Read(string key)
    {
        var raw = profile.Read("auth-" + key).Str("cipher");
        if (raw == "") return null;
        var decrypted = ProtectedData.Unprotect(Convert.FromBase64String(raw), null, DataProtectionScope.CurrentUser);
        try { return JsonSerializer.Deserialize<Grant>(decrypted); }
        finally { CryptographicOperations.ZeroMemory(decrypted); }
    }
    static string Encrypt(Grant data)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(data);
        try
        {
            var cipher = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
            return JsonSerializer.Serialize(new { cipher });
        }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }
    public void Save(string key, Grant data) => profile.Save("auth-" + key, Encrypt(data));
    internal void Import(string key, Grant data)
    {
        var json = Encrypt(data);
        using var file = new FileStream(profile.FilePath("auth-" + key), FileMode.CreateNew, FileAccess.Write);
        using var writer = new StreamWriter(file);
        writer.Write(json);
    }
}
public sealed class Library(string root, Profile? profile = null)
{
    string PathAt(string path) => Path.Combine(root, path);
    string Text(string file)
    {
        try
        {
            var path = PathAt(file);
            if (!LegacyLocation.Local(path)) return "";
            var f = new FileInfo(path);
            if (f.Exists && f.Length < 1000000) return File.ReadAllText(f.FullName);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return "";
    }
    JsonElement FileJson(string path)
    {
        try { return JsonSerializer.Deserialize<JsonElement>(Text(path)); } catch (JsonException) { return default; }
    }
    string Field(string path, string key) => Regex.Match(Text(path), @"(?m)^\s*" + key + @"\s*[:=]\s*[""']([^""'\r\n]*)").Groups[1].Value;
    const string music = "music-requests/private/";
    const string audio = "reward-audio-overlay/reward-audio-config.js";
    const string voice = "tts-twitch/config.toml";
    static string Value(JsonElement obj, string key) =>
        obj.Part(key) is { ValueKind: JsonValueKind.String } value ? value.GetString()!.Trim() : "";
    static string Token(JsonElement obj, string key, int limit = 16384)
    {
        var value = Value(obj, key);
        return value.Length <= limit && value.All(c => c is >= '!' and <= '~') ? value : "";
    }
    static string Scope(JsonElement obj)
    {
        var field = obj.Part("scope");
        var value = field.ValueKind == JsonValueKind.Array
            ? string.Join(" ", field.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()))
            : Value(obj, "scope");
        return value.Length <= 4096 && !value.Any(char.IsControl) ? value.Trim() : "";
    }
    static long Expiry(JsonElement obj)
    {
        if (long.TryParse(obj.Str("expiresAt"), out var expiry) && expiry > 0) return expiry;
        // EventSub stores a relative lifetime. Never extend it from the date of import.
        var saved = obj.Part("saved_at");
        var seconds = obj.Num("expires_in");
        return seconds > 0 && saved.ValueKind == JsonValueKind.String && saved.TryGetDateTimeOffset(out var when)
            ? when.ToUnixTimeMilliseconds() + seconds * 1000L : 0;
    }
    public Grant Legacy(string key)
    {
        if (key is "da" or "dx")
        {
            var d = FileJson("stream-panel/private/donations.json").Part(key);
            return new(Token(d, "clientId", 128), Token(d, "clientSecret", 1000), Token(d, "token"),
                Token(d, "refresh"), Expiry(d), Scope(d), true);
        }
        var config = FileJson(music + "config.json");
        if (key == "spotify")
        {
            var a = FileJson(music + "spotify.json");
            return new(Token(config, "spotifyClientId", 128), "", Token(a, "access_token"), Token(a, "refresh_token"), Expiry(a), Scope(a), true);
        }
        if (key != "twitch") throw new ArgumentException();
        foreach (var prefix in new[] { music + "twitch/", "reward-audio-overlay/" })
        {
            var cfg = FileJson(prefix + "eventsub-config.json");
            var t = FileJson(prefix + "eventsub-token.json");
            var client = ReadJson.First(Token(t, "client_id", 128), Token(cfg, "clientId", 128), Token(config, "twitchClientId", 128));
            var access = Token(t, "access_token");
            if (client == "" || access == "") continue;
            var refresh = Token(t, "refresh_token");
            var expires = Expiry(t);
            if (expires > 0 && expires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() && refresh == "") continue;
            var secret = client == Token(cfg, "clientId", 128) ? Token(cfg, "clientSecret", 1000) : "";
            if (secret == "" && client == Token(config, "twitchClientId", 128))
                secret = Token(FileJson(music + "secrets.json"), "twitchClientSecret", 1000);
            return new(client, secret, access, refresh, expires, Scope(t), true);
        }
        var tts = FileJson("tts-twitch/token.json");
        var id = ReadJson.First(Token(tts, "client_id", 128), Field(voice, "client_id"),
            Field("tts-twitch/tts_twitch/config.py", "DEFAULT_CLIENT_ID"), Token(config, "twitchClientId", 128));
        return new(id, "", Token(tts, "access_token"), Token(tts, "refresh_token"), Expiry(tts), Scope(tts), true);
    }
    // The widget URL is a credential. Only the availability flag goes to the UI.
    internal string DonationWidget()
    {
        if (profile != null)
        {
            try
            {
                var saved = new Vault(profile).Read("da-widget")?.Access;
                if (saved != null && DonationAlertsWidget.ValidUrl(saved)) return saved;
            }
            catch (Exception e) when (LegacyAccess.Unavailable(e)) { }
        }
        var link = Value(FileJson("stream-panel/private/da-widget.json"), "url");
        return DonationAlertsWidget.ValidUrl(link) ? link : "";
    }
    internal string DonateXWidget()
    {
        var link = Value(FileJson("stream-panel/private/dx-widget.json"), "url");
        return link.Length <= 4096 && !link.Contains('\\') && !link.Any(char.IsControl) &&
            Uri.TryCreate(link, UriKind.Absolute, out var u) && u.Scheme == "https" && u.IsDefaultPort &&
            u.IdnHost == "donatex.gg" && u.UserInfo == "" &&
            Regex.IsMatch(u.AbsolutePath, @"^/widgets?/(?:donations?|alerts?)/[^/]+/?$") ? link : "";
    }
    public object Rules()
    {
        var m = FileJson(music + "config.json");
        return new { daWidget = DonationWidget() != "", tts = Field(voice, "reward_title"), audio = Field(audio, "rewardName"), audioId = Field(audio, "rewardId"), music = m.Str("rewardName"), musicId = m.Str("rewardId"), minutes = Math.Clamp(m.Num("maxMinutes", 10), 1, 60) };
    }
    public string Clip()
    {
        var dir = Path.GetFullPath(PathAt("reward-audio-overlay/audio")) + Path.DirectorySeparatorChar;
        var random = Field(audio, "mode") == "random";
        var file = Path.GetFullPath(PathAt("reward-audio-overlay/" + Field(audio, random ? "randomFolder" : "singleFile")));
        if (!(file + Path.DirectorySeparatorChar).StartsWith(dir, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
        bool Allowed(string f) => Path.GetExtension(f).ToLowerInvariant() is ".mp3" or ".wav" or ".m4a";
        if (random)
        {
            var items = Directory.EnumerateFiles(file).Where(Allowed).Take(1000).ToArray();
            if (items.Length == 0) throw new FileNotFoundException();
            file = items[Random.Shared.Next(items.Length)];
        }
        if (!Allowed(file) || new FileInfo(file).Length > 16 * 1024 * 1024) throw new InvalidDataException();
        return file;
    }
}
