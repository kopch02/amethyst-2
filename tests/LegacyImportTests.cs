using Amethyst;

internal static class LegacyImportTests
{
    static void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("OK " + name);
    }

    internal static void Run()
    {
        var temp = Directory.CreateTempSubdirectory("Amethyst-legacy-install-");
        try
        {
            var root = Path.Combine(temp.FullName, "Панель стримера");
            void Write(string file, string content)
            {
                var name = Path.Combine(root, file);
                Directory.CreateDirectory(Path.GetDirectoryName(name)!);
                File.WriteAllText(name, content);
            }
            Write("stream-panel/server.mjs", "throw Error()");
            Write("stream-panel/panel.js", "");
            Write("stream-panel/private/alert-styles.json", """["arcade"]""");
            Write("stream-panel/private/donations.json", """{"dx":{"token":"sample-dx-only"}}""");
            Write("twitch-chat/twitch-chat-overlay.html", "<script>const CONFIG = {channel: '#Sample'};</script>");
            Write("tts-twitch/config.toml", "reward_title = 'Прочитай'");
            Write("reward-audio-overlay/reward-audio-config.js", "rewardName: 'Мем',\nrewardId: 'audio-one'");
            Write("music-requests/private/config.json", """{"rewardName":"Трек","rewardId":"music-one","monitorVolume":42}""");
            Write("music-requests/private/queue.json", """
                [{"videoId":"TEST-id_001","redemptionId":"first-id","user":"Лиса","title":"Трек"},
                 {"videoId":"TEST-id_002","test":true},{"videoId":"invalid"}]
                """);
            Write("music-requests/private/seen.json", """["second-id","not valid"]""");
            Write("music-requests/private/settlements.json", "[{}]");
            var original = Directory.GetFiles(root, "*", SearchOption.AllDirectories).ToDictionary(f => f, File.ReadAllText);
            var target = Path.Combine(temp.FullName, "Preview");
            Directory.CreateDirectory(Path.Combine(target, "WebView"));
            LegacyImport.Install(Path.Combine(root, "stream-panel"), target);
            var profile = new Profile(target);
            var data = profile.Read("profile");
            var rewards = data.Part("legacyRewards");
            Check(data.Str("login") == "sample" && !data.Yes("configured") && !data.Yes("live") &&
                profile.Read("native").Str("root") == root && Directory.Exists(Path.Combine(target, "WebView")) &&
                LegacyAlerts.ForDesktop(profile) != null, "Install from panel folder into unused profile, offline");
            Check(rewards.Str("musicId") == "music-one" && rewards.Str("tts") == "Прочитай" &&
                rewards.Str("audioId") == "audio-one" && data.Part("services").Part("tts").Yes("enabled") &&
                data.Part("services").Part("audio").Yes("enabled"), "TTS and audio modules, reward mappings");
            Check(data.Part("levels").Part("music")[0].GetInt32() == 42 &&
                data.Part("legacyOrders").GetArrayLength() == 1 && data.Part("legacyOrders")[0].Str("by") == "Лиса" &&
                data.Part("legacySeen").EnumerateArray().Select(v => v.GetString()).ToHashSet().SetEquals(["first-id","second-id"]) &&
                data.Part("migration").EnumerateArray().Any(v => v.GetString()!.Contains("баллами")),
                "Music volume, pending orders and redemption history");
            Check(data.Part("services").Part("dx").Yes("enabled") &&
                !data.Part("readDonation").Yes("dx") && new Vault(profile).Read("dx")?.Access == "sample-dx-only" &&
                !Directory.GetFiles(target).Any(f => File.ReadAllText(f).Contains("sample-dx-only")), "No plaintext grant in migrated files");
            profile.Save("profile", """{"login":"changed"}""");
            LegacyImport.Install(root, target);
            LegacyImport.Clean(target);
            Check(profile.Read("profile").Str("login") == "changed" && profile.Read("native").Str("root") == root &&
                original.All(pair => File.ReadAllText(pair.Key) == pair.Value) &&
                Directory.GetFiles(root, "*", SearchOption.AllDirectories).Length == original.Count,
                "Repeat installation preserves edits and all legacy files");
            var empty = Path.Combine(temp.FullName, "Clean");
            LegacyImport.Clean(empty);
            LegacyImport.Install(root, empty);
            var clean = new Profile(empty);
            Check(clean.Read("native").Str("root") == Path.Combine(empty, "modules") &&
                Directory.GetFiles(empty).Length == 1, "Opt-out does not fall back to another legacy folder");
        }
        finally { temp.Delete(true); }
    }
}
