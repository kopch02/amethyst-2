using System.Text.Json;

namespace Amethyst;

public sealed record PetEffect(bool Fire, bool Wind, long At, long Until)
{
    public bool Active(long now) => At > 0 && At <= now && now < Until && Until - At <= 6500 && (Fire || Wind);

    public static PetEffect? Parse(string json, long now)
    {
        if (json.Length is < 7 or > 64 || json[0] != '[') return null;
        try
        {
            // WebView2 can serialize a Unix millisecond timestamp in exponential notation.
            if (JsonSerializer.Deserialize<decimal[]>(json) is not [>= 1 and <= 3 and var flags, var at, var until] ||
                !decimal.IsInteger(flags) || !decimal.IsInteger(at) || !decimal.IsInteger(until) ||
                at <= 0 || at > now || until <= now || until > long.MaxValue) return null;
            var value = new PetEffect(((int)flags & 1) != 0, ((int)flags & 2) != 0, (long)at, (long)until);
            return value.Active(now) ? value : null;
        }
        catch (JsonException) { return null; }
    }
}

// The optional OBS filter needs just two local deadlines. Never write chat, channel, keys or video.
public sealed class PetEffects(string folder, Action<PetEffect?> publish)
{
    PetEffect? previous;
    public void Update(PetEffect? effect)
    {
        var old = previous;
        if (old == effect) return;
        previous = effect;
        publish(effect);
        bool burn = effect?.Fire == true;
        if (!burn && (old?.Fire != true || old.Until <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())) return;
        var path = Path.Combine(folder, "pet-fire.txt");
        var temp = path + ".tmp";
        try
        {
            File.WriteAllText(temp, burn ? FormattableString.Invariant($"{effect!.At} {effect.Until}") : "0 0");
            File.Move(temp, path, true);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // A read-only profile or locked file cannot interfere with browser sources.
            try { File.Delete(temp); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
    }
}
