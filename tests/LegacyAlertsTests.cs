using System.Security.Cryptography;
using System.Text.Json;
using Amethyst;

internal static class LegacyAlertsTests
{
    static void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("OK " + name);
    }

    internal static void Run()
    {
        var root = Directory.CreateTempSubdirectory("Amethyst-LegacyAlerts-");
        try
        {
            var profile = new Profile(Path.Combine(root.FullName, "stage"));
            Check(LegacyAlerts.Import(root.FullName, profile).Length == 0 &&
                LegacyAlerts.ForDesktop(profile) == null, "Missing legacy alert config is optional");
            string home = Path.Combine(root.FullName, "stream-panel", "private");
            string media = Directory.CreateDirectory(Path.Combine(home, "donation-media")).FullName;
            var image = Convert.FromBase64String("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==");
            var file = Convert.ToHexStringLower(SHA256.HashData(image)) + ".gif";
            File.WriteAllBytes(Path.Combine(media, file), image);
            var wrong = new string('b', 64) + ".gif";
            File.WriteAllBytes(Path.Combine(media, wrong), image);
            var disguised = Convert.ToHexStringLower(SHA256.HashData(image)) + ".png";
            File.WriteAllBytes(Path.Combine(media, disguised), image);
            File.WriteAllText(Path.Combine(home, "alert-styles.json"), """["folio","glass"]""");
            object Rule(string path, decimal amount, string match = "exact", string currency = "RUB",
                int seconds = 7) => new { amount, match, currency, seconds,
                    image = new { file = path, name = "ignored" }, music = new { file = "ignored.mp3" } };
            string source = JsonSerializer.Serialize(new[] {
                Rule(file, 0, "from", seconds: 1), Rule(file, 1.23m, seconds: 60), Rule(file, 1.23m, "from"),
                Rule(file, 1.23m), Rule(file, 2, currency: "USD"), Rule(file, 5.005m), Rule(wrong, 6),
                Rule(disguised, 7), Rule("../" + file, 8), Rule(new string('f', 64) + ".webm", 9)
            });
            var config = Path.Combine(media, "rules.json");
            File.WriteAllText(config, source);
            var status = LegacyAlerts.Import(root.FullName, profile);
            var batch = JsonSerializer.SerializeToElement(LegacyAlerts.ForDesktop(profile));
            var rules = batch.GetProperty("rules");
            Check(status.Length > 0 && batch.Str("style") == "folio" && rules.GetArrayLength() == 3 &&
                rules[0].Num("type") == 0 && rules[0].Num("duration") == 3 &&
                rules[1].Num("type") == 2 && rules[1].Num("amount") == 123 && rules[1].Num("duration") == 20 &&
                rules[2].Num("type") == 1 && rules[2].Num("amount") == 123,
                "Only supported images and distinct ruble rules are migrated in kopecks");
            Check(!batch.ToString().Contains("ignored") && !batch.ToString().Contains("base64") &&
                !batch.ToString().Contains(root.Name) && File.ReadAllText(config) == source &&
                LegacyAlerts.Import(root.FullName, profile).Length == 0 &&
                Directory.GetFiles(profile.Root, "legacy-alert-*").Length == 1,
                "No source paths or unrelated fields in init, original rules untouched, images deduplicated");
            JsonElement Data(string name) =>
                JsonSerializer.SerializeToElement(LegacyAlerts.ImageForDesktop(profile, name)).GetProperty("data");
            File.Delete(Path.Combine(media, file));
            Check(Data(file).GetBytesFromBase64().SequenceEqual(image) &&
                Data("../" + file).ValueKind == JsonValueKind.Null && Data(wrong).ValueKind == JsonValueKind.Null,
                "Only an image named in the pending local manifest can be read after installation");
            profile.Save("profile", """{"rules":{"version":2}}""");
            Check(LegacyAlerts.ForDesktop(profile) == null && Data(file).ValueKind == JsonValueKind.Null,
                "Saved rules suppress replay on restart");
            var other = new Profile(Path.Combine(root.FullName, "other"));
            File.WriteAllText(config, "{");
            LegacyAlerts.Import(root.FullName, other);
            Check(JsonSerializer.SerializeToElement(LegacyAlerts.ForDesktop(other)).Str("style") == "folio",
                "A malformed optional media file does not discard the style");
        }
        finally { root.Delete(true); }
    }
}
