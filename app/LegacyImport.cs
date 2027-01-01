using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Amethyst;

// Setup runs this on the recipient's Windows account, before opening the desktop.
// The old installation remains the read-only library for speech and sound files.
internal static class LegacyImport
{
    internal static bool HasSettings(string destination) =>
        Directory.Exists(destination) && Directory.EnumerateFiles(destination, "*.json").Any();

    // An explicit opt-out must also suppress the old default C:\prikol lookup.
    internal static void Clean(string destination)
    {
        if (!HasSettings(destination))
            new Profile(destination).Save("native", JsonSerializer.Serialize(new { root = Path.Combine(destination, "modules") }));
    }

    static JsonElement Read(string root, string relative)
    {
        var path = Path.Combine(root, relative);
        try
        {
            if (LegacyLocation.Local(path) && new FileInfo(path).Length <= 2_000_000)
                return JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(path));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { }
        return default;
    }

    static string Plain(JsonElement item, string key, int limit)
    {
        var value = item.Part(key);
        if (value.ValueKind != JsonValueKind.String) return "";
        var text = value.GetString()!.Trim();
        return text.Length <= limit && !text.Any(char.IsControl) ? text : "";
    }

    static void Music(string root, JsonObject settings, List<string> report)
    {
        const string dir = "music-requests/private/";
        var config = Read(root, dir + "config.json");
        if (config.ValueKind == JsonValueKind.Object)
        {
            int volume = config.Num("monitorVolume", -1);
            if (volume is >= 0 and <= 100)
                settings["levels"] = new JsonObject { ["music"] = new JsonArray(volume, 55, 1) };
            settings["pauseSpotify"] = true;
            report.Add("Настройки музыкальных заказов");
        }

        // Keep only playback metadata. Never replay a redemption, refund points
        // or resume an old Spotify session as a side effect of installation.
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var history = Read(root, dir + "seen.json");
        if (history.ValueKind == JsonValueKind.Array)
            foreach (var item in history.EnumerateArray().TakeLast(2048))
                if (item.ValueKind == JsonValueKind.String && item.GetString() is { } id &&
                    Regex.IsMatch(id, @"\A[a-zA-Z0-9_-]{1,100}\z")) seen.Add(id);
        var tracks = new JsonArray();
        var queue = Read(root, dir + "queue.json");
        if (queue.ValueKind == JsonValueKind.Array)
            foreach (var item in queue.EnumerateArray().Take(50))
            {
                var video = Plain(item, "videoId", 11);
                if (item.Yes("test") || !Regex.IsMatch(video, @"\A[A-Za-z0-9_-]{11}\z")) continue;
                var redemption = Plain(item, "redemptionId", 100);
                if (Regex.IsMatch(redemption, @"\A[a-zA-Z0-9_-]+\z")) seen.Add(redemption);
                tracks.Add(new JsonObject
                {
                    ["video"] = video, ["by"] = Plain(item, "user", 100),
                    ["title"] = Plain(item, "title", 300), ["artist"] = Plain(item, "artist", 160),
                    ["manual"] = item.Str("source") == "manual"
                });
            }
        if (seen.Count != 0) settings["legacySeen"] = JsonSerializer.SerializeToNode(seen);
        if (tracks.Count != 0)
        {
            settings["legacyOrders"] = tracks;
            report.Add($"Очередь YouTube · {tracks.Count}. Продолжить можно в «Музыке»");
        }
        if (Read(root, dir + "settlements.json") is { ValueKind: JsonValueKind.Array } operations && operations.GetArrayLength() > 0)
            report.Add("Незавершённые операции с баллами остались в прежней панели");
    }

    static void Modules(string root, Profile staging, JsonObject settings, List<string> report)
    {
        var services = new JsonObject();
        foreach (var key in new[] { "da", "dx" })
        {
            var widget = Read(root, $"stream-panel/private/{key}-widget.json");
            bool active = widget.Yes("active") && File.Exists(staging.FilePath("auth-" + key + "-widget"));
            // The old donation worker connects saved accounts independently of
            // the toggle for the provider's own sound widget.
            if (active || File.Exists(staging.FilePath("auth-" + key)))
                services[key] = new JsonObject { ["enabled"] = true, ["mode"] = 3 };
            if (key == "da") settings["daWidget"] = active;
            else if (active) settings["readDonation"] = new JsonObject { ["dx"] = true };
        }
        var rules = JsonSerializer.SerializeToElement(new Library(root, staging).Rules());
        var rewards = new JsonObject();
        foreach (var key in new[] { "tts", "audio", "music" })
        {
            var title = Plain(rules, key, 100);
            if (title != "") rewards[key] = title;
            var id = Plain(rules, key + "Id", 100);
            if (Regex.IsMatch(id, @"\A[A-Za-z0-9_-]+\z")) rewards[key + "Id"] = id;
        }
        if (rewards.Count > 0)
        {
            settings["legacyRewards"] = rewards;
            report.Add("Названия и привязки наград Twitch");
        }
        bool speech = LegacyLocation.Local(Path.Combine(root, "tts-twitch/config.toml"));
        bool audio = LegacyLocation.Local(Path.Combine(root, "reward-audio-overlay/reward-audio-config.js"));
        services["tts"] = new JsonObject { ["enabled"] = speech };
        services["audio"] = new JsonObject { ["enabled"] = audio };
        if (speech) report.Add("Настройки и голоса из tts-twitch");
        if (audio) report.Add("Библиотека аудионаград");
        settings["services"] = services;
    }

    internal static void Install(string root, string destination)
    {
        root = LegacyLocation.Resolve(root);
        if (root == "") throw new InvalidDataException("Папка старой панели недоступна. Выберите её заново.");
        if (HasSettings(destination)) return;
        var parent = Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        var path = Path.Combine(parent.FullName, ".import-" + Guid.NewGuid().ToString("N"));
        var staging = new Profile(path);
        try
        {
            var data = new JsonObject { ["configured"] = false, ["live"] = false };
            var report = new List<string>();
            var chat = LegacyChat.Import(root, data);
            if (chat != "") report.Add(chat);
            report.AddRange(LegacyAccess.Import(root, staging));
            Modules(root, staging, data, report);
            Music(root, data, report);
            report.AddRange(LegacyAlerts.Import(root, staging));
            if (report.Count == 0) report.Add("Найдена папка панели без сохранённых настроек");
            data["migration"] = JsonSerializer.SerializeToNode(report);
            staging.Save("native", JsonSerializer.Serialize(new { root }));
            staging.Save("profile", data.ToJsonString());
            if (staging.Read("profile").Yes("live") || staging.Read("native").Str("root") != root)
                throw new InvalidDataException("Не удалось проверить перенос настроек.");

            if (!Directory.Exists(destination)) Directory.Move(path, destination);
            else
            {
                // A never-configured WebView may already have created its cache.
                // Move the settings last, never replace an existing file.
                if (HasSettings(destination)) return;
                var moved = new List<string>();
                try
                {
                    foreach (var file in Directory.GetFiles(path).OrderBy(f => f == staging.FilePath("profile")))
                    {
                        var target = Path.Combine(destination, Path.GetFileName(file));
                        File.Move(file, target);
                        moved.Add(target);
                    }
                }
                catch
                {
                    foreach (var file in moved) File.Move(file, Path.Combine(path, Path.GetFileName(file)));
                    throw;
                }
            }
        }
        finally
        {
            if (Directory.Exists(path))
            {
                foreach (var file in Directory.EnumerateFiles(path)) File.Delete(file);
                Directory.Delete(path);
            }
        }
    }
}
