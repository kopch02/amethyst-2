using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Amethyst;

internal static class LegacyAlerts
{
    const string Manifest = "legacy-alerts";
    const int MaxImage = 8 * 1024 * 1024;
    static readonly string[] Styles = ["glass", "folio", "signal", "ticket", "orbit", "arcade"];
    static readonly Regex ImageName = new(@"\A[a-f0-9]{64}\.(png|jpg|gif|webp)\z");
    sealed record Rule(int type, int amount, int duration, string file);
    sealed record Batch(string style, Rule[] rules);

    static byte[]? Read(string path, int max)
    {
        if (!LegacyLocation.Local(path)) return null;
        try
        {
            using var input = File.OpenRead(path);
            if (input.Length < 1 || input.Length > max) return null;
            var bytes = new byte[(int)input.Length];
            input.ReadExactly(bytes);
            return bytes;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }

    static JsonElement Json(string path)
    {
        if (Read(path, 256 * 1024) is not { } bytes) return default;
        try { return JsonSerializer.Deserialize<JsonElement>(bytes); }
        catch (JsonException) { return default; }
    }

    // The old application names each upload after its content. Never copy a
    // user-supplied path, display name, video, audio file or unrelated upload.
    static byte[]? Image(string folder, string file, string prefix = "")
    {
        if (!ImageName.IsMatch(file) || Read(Path.Combine(folder, prefix + file), MaxImage) is not { Length: >= 12 } bytes ||
            Convert.ToHexStringLower(SHA256.HashData(bytes)) != file[..64]) return null;
        var data = bytes.AsSpan();
        bool valid = file[65..] switch
        {
            "png" => data.StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }),
            "jpg" => data.StartsWith(new byte[] { 255, 216, 255 }),
            "webp" => data.StartsWith("RIFF"u8) && data[8..].StartsWith("WEBP"u8),
            "gif" => data.StartsWith("GIF87a"u8) || data.StartsWith("GIF89a"u8),
            _ => false
        };
        return valid ? bytes : null;
    }

    static bool Applied(Profile profile) => profile.Read("profile").Part("rules").ValueKind
        is not (JsonValueKind.Undefined or JsonValueKind.Null);

    internal static string[] Import(string root, Profile staging)
    {
        if (Applied(staging) || File.Exists(staging.FilePath(Manifest))) return [];
        var folder = Path.Combine(root, "stream-panel", "private");
        var media = Path.Combine(folder, "donation-media");
        var styles = Json(Path.Combine(folder, "alert-styles.json"));
        var style = styles.ValueKind == JsonValueKind.Array
            ? styles.EnumerateArray().Select(v => v.ToString()).FirstOrDefault(Styles.Contains) ?? "" : "";
        var old = Json(Path.Combine(media, "rules.json"));
        var rules = new List<Rule>();
        var copied = new HashSet<string>();
        var summary = new List<string>();
        bool partial = false;
        int remaining = 64 * 1024 * 1024;
        if (old.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in old.EnumerateArray().Take(100))
            {
                var type = item.Str("match") switch { "from" => 1, "exact" => 2, _ => -1 };
                var amount = item.Part("amount");
                var file = item.Part("image").Str("file");
                if (item.Part("music").ValueKind == JsonValueKind.Object) partial = true;
                if (type < 0 || item.Str("currency") != "RUB" ||
                    amount.ValueKind != JsonValueKind.Number || !amount.TryGetDecimal(out var sum) ||
                    sum is < 0 or > 9999999.99m || sum * 100 != decimal.Truncate(sum * 100) ||
                    (sum == 0 && type == 2)) { partial = true; continue; }
                if (sum == 0) type = 0; // «От 0» is the fallback in the new editor.
                int cents = (int)(sum * 100);
                if (rules.Any(r => r.type == type && r.amount == cents)) { partial = true; continue; }
                if (!copied.Contains(file))
                {
                    if (Image(media, file) is not { } bytes || bytes.Length > remaining)
                    { partial = true; continue; }
                    File.WriteAllBytes(Path.Combine(staging.Root, "legacy-alert-" + file), bytes);
                    remaining -= bytes.Length;
                    copied.Add(file);
                }
                rules.Add(new(type, cents, Math.Clamp(item.Num("seconds", 5), 3, 20), file));
            }
        }
        if (style != "" || rules.Count > 0)
            staging.Save(Manifest, JsonSerializer.Serialize(new Batch(style, rules.ToArray())));
        if (style != "") summary.Add("Оформление донатов приближено к первому выбранному стилю.");
        if (rules.Count > 0) summary.Add($"Донаты в рублях · правил {rules.Count}, картинок {copied.Count}. Показ от 3 до 20 секунд.");
        if (partial) summary.Add("Неподдерживаемые правила, музыка и видео останутся в старой панели.");
        return summary.ToArray();
    }

    static Batch? Pending(Profile profile)
    {
        if (!File.Exists(profile.FilePath(Manifest)) || Applied(profile)) return null;
        var raw = Json(profile.FilePath(Manifest));
        if (raw.Part("rules").ValueKind != JsonValueKind.Array) return null;
        try
        {
            var batch = raw.Deserialize<Batch>();
            if (batch is null || (batch.style != "" && !Styles.Contains(batch.style)) ||
                batch.rules.Length > 100 || !batch.rules.All(r => r is { type: >= 0 and <= 2,
                    amount: >= 0 and <= 999999999, duration: >= 3 and <= 20, file: not null } &&
                    ImageName.IsMatch(r.file))) return null;
            return batch;
        }
        catch (JsonException) { return null; }
    }

    internal static object? ForDesktop(Profile profile) => Pending(profile);

    // One bounded reply per unique image. Never put base64 data in init, the
    // settings JSON, the OBS server or a URL accessible to browser sources.
    internal static object ImageForDesktop(Profile profile, string file)
    {
        var data = Pending(profile)?.rules.Any(r => r.file == file) == true
            ? Image(profile.Root, file, "legacy-alert-") : null;
        return new { op = "legacyAlertImage", file, data };
    }
}
