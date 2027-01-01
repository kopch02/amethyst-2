using System.Text.Json;

namespace Amethyst;

// Each DonateX session owns its media references. Only the opaque key reaches
// the WebView, never a signed CDN link. Loading is deferred until the alert plays.
internal sealed class DonateXVoice
{
    const int MaxFiles = 256, MaxBytes = 8 * 1024 * 1024;
    readonly Dictionary<string, Uri> files = new();
    readonly Queue<string> order = new();

    static Uri? AudioUrl(string source)
    {
        if (source.Length is 0 or > 4096 || source.Contains('\\')) return null;
        if (source.StartsWith('/') && !source.StartsWith("//")) source = "https://donatex.gg" + source;
        if (!Uri.TryCreate(source, UriKind.Absolute, out var url) || url.Scheme != "https" ||
            !url.IsDefaultPort || url.UserInfo != "" || url.Fragment != "" ||
            url.IdnHost is not ("cdn.donatex.gg" or "donatex.gg")) return null;
        if (url.IdnHost == "donatex.gg" && url.AbsolutePath.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
            return null;
        return Path.GetExtension(url.AbsolutePath).ToLowerInvariant() is
            ".mp3" or ".wav" or ".m4a" or ".mp4" or ".webm" or ".ogg" or ".opus" or ".aac" ? url : null;
    }

    internal string Remember(JsonElement donation)
    {
        var uri = AudioUrl(donation.Str("voiceMessagePath")) ?? AudioUrl(donation.Str("voiceFilePath"));
        if (uri == null) return "";
        var key = Guid.NewGuid().ToString("N");
        files.Add(key, uri);
        order.Enqueue(key);
        if (order.Count > MaxFiles) files.Remove(order.Dequeue());
        return key;
    }

    internal async Task<byte[]> LoadAsync(HttpClient client, string key, CancellationToken ct)
    {
        if (!files.TryGetValue(key, out var uri)) throw new KeyNotFoundException();
        // The shared client rejects redirects and cookies. Bypass Api() so that
        // an OAuth Authorization header is never sent with a media request.
        using var response = await client.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentLength is > MaxBytes or 0) throw new InvalidDataException();
        await response.Content.LoadIntoBufferAsync(MaxBytes, ct).ConfigureAwait(false);
        var bytes = await response.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
        return await Task.Run(() => AudioDecoder.ToWav(bytes, ct), ct).ConfigureAwait(false);
    }
}
