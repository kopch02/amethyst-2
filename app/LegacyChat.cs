using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Amethyst;

internal static class LegacyChat
{
    static readonly Regex Declaration = new(@"(?:^|>)[ \t]*const\s+CONFIG\s*=\s*(?=\{)",
        RegexOptions.Multiline, TimeSpan.FromMilliseconds(200));
    // Older versions used bare keys and single-quoted strings. Tokenize the
    // literal only. Never run the script, interpolate strings or resolve names.
    static readonly Regex Token = new(
        """\G(?:(?<key>[a-zA-Z_$][a-zA-Z0-9_$]*)(?=\s*:)|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|//[^\r\n]*|/\*[\s\S]*?\*/|\s+|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[:,{}\[\]])""",
        RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));

    static JsonElement ReadConfig(string root)
    {
        var path = Path.Combine(root, "twitch-chat", "twitch-chat-overlay.html");
        if (!LegacyLocation.Local(path)) return default;
        using var input = File.OpenRead(path);
        if (input.Length is < 2 or > 1_000_000) return default;
        var bytes = new byte[(int)input.Length];
        input.ReadExactly(bytes);
        var html = new UTF8Encoding(false, true).GetString(bytes).TrimStart('\uFEFF');
        var start = Declaration.Match(html);
        if (!start.Success) return default;
        int offset = start.Index + start.Length;
        var literal = html.Substring(offset, Math.Min(65536, html.Length - offset));
        int depth = 0;
        var json = new StringBuilder();
        for (var token = Token.Match(literal); token.Success; token = token.NextMatch())
        {
            var value = token.Value;
            if (token.Groups["key"].Success) json.Append('"').Append(value).Append('"');
            else if (value[0] == '\'')
            {
                json.Append('"');
                for (int i = 1; i < value.Length - 1; i++)
                {
                    if (value[i] == '\\')
                    {
                        if (value[++i] != '\'') json.Append('\\');
                    }
                    else if (value[i] == '"') json.Append('\\');
                    json.Append(value[i]);
                }
                json.Append('"');
            }
            else json.Append(value);
            if (value == "{") depth++;
            if (value != "}" || --depth != 0) continue;
            var rest = html.AsSpan(offset + token.Index + 1).TrimStart();
            if (!rest.IsEmpty && rest[0] != ';' && !rest.StartsWith("</script>")) return default;
            return JsonSerializer.Deserialize<JsonElement>(json.ToString(), new JsonSerializerOptions
            {
                AllowTrailingCommas = true, AllowDuplicateProperties = false,
                ReadCommentHandling = JsonCommentHandling.Skip, MaxDepth = 8
            });
        }
        return default;
    }

    static bool ColorPart(string raw, bool alpha, out int result)
    {
        result = 0;
        bool percent = raw.EndsWith('%');
        var max = percent ? 100 : alpha ? 1 : 255;
        if (!decimal.TryParse(percent ? raw[..^1] : raw, NumberStyles.AllowDecimalPoint,
            CultureInfo.InvariantCulture, out var value) || value < 0 || value > max) return false;
        result = (int)Math.Round(value * (alpha ? 100 : 255) / max, MidpointRounding.AwayFromZero);
        return true;
    }

    static void Background(string color, JsonObject look)
    {
        if (color.Length is 0 or > 100) return;
        if (color.StartsWith('#'))
        {
            var hex = color[1..].ToLowerInvariant();
            if (hex.Length is not (3 or 4 or 6 or 8) || !hex.All(char.IsAsciiHexDigit)) return;
            if (hex.Length < 6) hex = string.Concat(hex.Select(c => new string(c, 2)));
            look["bg"] = "#" + hex[..6];
            look["opacity"] = hex.Length == 8 ? (Convert.ToInt32(hex[6..], 16) * 100 + 127) / 255 : 100;
            return;
        }
        var rgb = Regex.Match(color, @"\Argba?\(([\d.,%\s]+)\)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        if (!rgb.Success) return;
        var parts = rgb.Groups[1].Value.Split(',', StringSplitOptions.TrimEntries);
        int opacity = 100;
        if (parts.Length is not (3 or 4) || !ColorPart(parts[0], false, out var r) ||
            !ColorPart(parts[1], false, out var g) || !ColorPart(parts[2], false, out var b) ||
            (parts.Length == 4 && !ColorPart(parts[3], true, out opacity))) return;
        look["bg"] = $"#{r:x2}{g:x2}{b:x2}";
        look["opacity"] = opacity;
    }

    static string Apply(JsonElement config, JsonObject settings)
    {
        if (config.ValueKind != JsonValueKind.Object) return "";
        string Text(string key) => config.Part(key) is { ValueKind: JsonValueKind.String } value ?
            value.GetString()!.Trim() : "";
        void Flag(JsonObject target, string key, string source)
        {
            if (!target.ContainsKey(key) && config.Part(source).ValueKind is JsonValueKind.True or JsonValueKind.False)
                target[key] = config.Yes(source);
        }
        var summary = new List<string>();
        var login = Text("channel").ToLowerInvariant();
        if (login.StartsWith('#')) login = login[1..];
        if (!settings.ContainsKey("login") && Services.ValidLogin().IsMatch(login))
        {
            settings["login"] = login;
            summary.Add("Канал Twitch");
        }
        var look = new JsonObject();
        if (Text("font") is { Length: > 0 and <= 100 } family && Regex.IsMatch(family, """\A[\p{L}\p{M}\d _.,'"\-]+\z"""))
            look["family"] = family;
        if (Text("layout") is "classic" or "bubbles" or "journal" or "compact") look["layout"] = Text("layout");
        if (Text("align") is "left" or "right") look["align"] = Text("align");
        var panel = Text("bg");
        if (panel is "transparent" or "messages" or "chat" or "window" or "dark")
            look["panel"] = panel == "dark" ? "messages" : panel;
        Background(Text("bgColor"), look);
        if (config.Part("fontSize") is { ValueKind: JsonValueKind.Number } font && font.TryGetInt32(out int px) && px is >= 8 and <= 120)
        {
            look["font"] = px;
            look["size"] = Math.Clamp((int)Math.Round(px * 1.55, MidpointRounding.AwayFromZero), 12, 72);
        }
        if (config.Part("maxMsgs") is { ValueKind: JsonValueKind.Number } count && count.TryGetInt32(out int n) && n is >= 1 and <= 500)
            look["limit"] = Math.Min(150, n);
        if (config.Part("lifetime") is { ValueKind: JsonValueKind.Number } ttl && ttl.TryGetInt32(out int seconds) && seconds is >= 0 and <= 86400)
            look["lifetime"] = seconds;
        Flag(look, "badges", "badges");
        Flag(look, "outline", "outline");
        Flag(look, "fade", "fadeTop");
        Flag(look, "animate", "animation");
        if (look.Count > 0 && (settings["looks"] ??= new JsonObject()) is JsonObject looks && !looks.ContainsKey("overlay"))
        {
            looks["overlay"] = look;
            summary.Add("Оформление чата");
        }
        bool bots = false;
        if (!settings.ContainsKey("bots") && Text("botLogins") is { Length: > 0 and <= 4096 } logins)
        {
            var names = Regex.Split(logins.ToLowerInvariant(), @"[\s,;]+").Select(name => name.TrimStart('@'))
                .Where(name => Services.ValidLogin().IsMatch(name)).Distinct().Take(100).ToArray();
            if (names.Length > 0)
            {
                settings["bots"] = JsonSerializer.SerializeToNode(names);
                bots = true;
            }
        }
        var filters = settings["filters"] as JsonObject ?? new JsonObject();
        int before = filters.Count;
        Flag(filters, "bots", "hideBots");
        Flag(filters, "bang", "hideCommands");
        Flag(filters, "commands", "hidePetCommands");
        Flag(filters, "commands", "hideCommands");
        Flag(filters, "replies", "hidePetCabinet");
        if (filters.Count > before || bots)
        {
            if (filters.Count > before) settings["filters"] ??= filters;
            summary.Add("Фильтры чата");
        }
        return string.Join(", ", summary);
    }

    internal static string Import(string root, JsonObject settings)
    {
        try { return Apply(ReadConfig(root), settings); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException
            or ArgumentException or RegexMatchTimeoutException or InvalidOperationException) { return ""; }
    }
}
