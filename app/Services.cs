using System.Text.Json;
using System.Text.RegularExpressions;

namespace Amethyst;

public sealed class Profile(string root)
{
    internal static string DefaultFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Amethyst", "Preview");
    public readonly string Root = Directory.CreateDirectory(root).FullName;
    public string FilePath(string name) => Path.Combine(Root, name + ".json");
    public JsonElement Read(string name)
    {
        var path = FilePath(name);
        if (!File.Exists(path)) return JsonSerializer.SerializeToElement(new { });
        return JsonSerializer.Deserialize<JsonElement>(File.ReadAllBytes(path));
    }
    public void Save(string name, string json)
    {
        if (json.Length > 2_000_000) throw new IOException("Слишком большой профиль");
        using var doc = JsonDocument.Parse(json);
        if (doc.RootElement.ValueKind != JsonValueKind.Object) throw new InvalidDataException();
        var dest = FilePath(name);
        File.WriteAllText(dest + ".new", json);
        if (File.Exists(dest)) File.Replace(dest + ".new", dest, dest + ".bak");
        else File.Move(dest + ".new", dest);
    }
}

public static partial class Services
{
    static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false, AutomaticDecompression = System.Net.DecompressionMethods.All })
    { Timeout = TimeSpan.FromSeconds(7), MaxResponseContentBufferSize = 8_000_000 };
    public static readonly Dictionary<string, string> Targets = new()
    {
        ["chat"] = "https://www.twitch.tv/",
        ["seven"] = "https://api.7tv.app/v3/emote-sets/global",
        ["da"] = "https://www.donationalerts.com/",
        ["dx"] = "https://donatex.gg/",
        ["music"] = "https://www.youtube.com/",
        ["spotify"] = "https://accounts.spotify.com/",
        ["pets"] = "https://pets.kopch02.ru/"
    };
    public static async Task<string> Probe(string key, string channel, CancellationToken cancel)
    {
        if (!Targets.TryGetValue(key, out string? url)) return "Без сетевой проверки";
        if (key == "pets" && ValidLogin().IsMatch(channel)) url += "c/" + channel + "/desktop/pair.js";
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        using var reply = await Http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cancel);
        int code = (int)reply.StatusCode;
        return code is >= 200 and < 400 ? "Сайт доступен" : $"Ответ HTTP {code}";
    }
    [GeneratedRegex(@"^[a-z0-9_]{1,25}$")]
    public static partial Regex ValidLogin();

    public static async Task<object> Emotes(string id, CancellationToken cancel)
    {
        if (id != "global" && !Regex.IsMatch(id, @"^[0-9]{1,20}$")) throw new InvalidDataException();
        var uri = id == "global" ? "emote-sets/global" : "users/twitch/" + id;
        async Task<JsonElement> Get(string path) => JsonSerializer.Deserialize<JsonElement>(
            await Http.GetByteArrayAsync("https://api.7tv.app/v3/" + path, cancel));
        var set = await Get(uri);
        if (id != "global")
        {
            if (set.TryGetProperty("emote_set", out var embedded) && embedded.ValueKind == JsonValueKind.Object) set = embedded;
            else if (set.TryGetProperty("emote_set_id", out var name) && Regex.IsMatch(name.GetString() ?? "", "^[A-Za-z0-9]{24,26}$"))
                set = await Get("emote-sets/" + name.GetString());
            else throw new InvalidDataException();
        }
        var emotes = set.GetProperty("emotes").EnumerateArray().Take(3000).Select(e => new { id = e.GetProperty("id").GetString(), name = e.GetProperty("name").GetString() }).ToArray();
        return new { id = set.GetProperty("id").GetString(), emotes };
    }
}
