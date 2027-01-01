using System.Text.Json;

namespace Amethyst;

// Keep the credentialed document and media entirely on the native side.
internal sealed class DonationAlertsSession(Action<object> emit) : IDisposable
{
    DonationAlertsWidget? widget;
    DonationAlertsAudio? audio;
    int generation;

    public void Configure(bool enabled, Library library, string root)
    {
        if (!enabled) { Dispose(); return; }
        if (widget != null) return;
        var link = library.DonationWidget();
        if (link == "") { emit(new { op = "daStatus", status = "missing" }); return; }
        var current = ++generation;
        audio = new();
        widget = new(root, link,
            packet => { if (generation == current && audio != null) Forward(packet, audio, emit); },
            status => { if (generation == current) emit(new { op = "daStatus", status }); });
        _ = widget.Start();
    }

    internal static void Forward(JsonElement packet, DonationAlertsAudio cache, Action<object> emit)
    {
        var phase = packet.Str("op");
        var kind = packet.Str("kind");
        var eventId = packet.Str("eventId");
        if (phase is not ("activity" or "clip" or "end") || kind is not ("donation" or "follow") ||
            eventId.Length is 0 or > 120 || packet.Str("name").Length > 70 ||
            packet.Str("currency").Length > 12 || packet.Str("text").Length > 360) return;
        double Number(string key, double fallback)
        {
            var value = packet.Part(key);
            return value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var n) &&
                double.IsFinite(n) ? n : fallback;
        }
        var clipRef = phase == "clip" ? cache.Remember(packet.Str("source"), Number("rate", 1)) : "";
        emit(new
        {
            op = "daWidget", phase, eventId, kind, name = packet.Str("name"), text = packet.Str("text"),
            cycle = packet.Str("cycle"), startup = packet.Yes("startup"),
            amount = Number("amount", 0), currency = packet.Str("currency"),
            voice = packet.Yes("voice"), volume = Math.Clamp(Number("volume", 1), 0, 1), clipRef
        });
    }

    public Task<byte[]> LoadAsync(string clipRef, CancellationToken ct) =>
        (audio ?? throw new KeyNotFoundException()).LoadAsync(clipRef, ct);

    public void Dispose()
    {
        generation++;
        widget?.Dispose();
        widget = null;
        audio?.Dispose();
        audio = null;
    }
}
