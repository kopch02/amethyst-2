namespace Amethyst;

// Each widget owns one cache. The application and OBS receive no provider URLs.
internal sealed class DonationAlertsAudio : IDisposable
{
    const int MaxClips = 128, MaxBytes = 8 * 1024 * 1024, MaxCacheBytes = 64 * 1024 * 1024;
    sealed record Clip(Uri? Url, byte[]? Bytes, double Rate);
    readonly Dictionary<string, Clip> clips = new();
    readonly Queue<string> order = new();
    readonly CancellationTokenSource stop = new();
    readonly HttpClient http;
    int totalBytes;
    bool disposed;

    internal DonationAlertsAudio(HttpMessageHandler? handler = null)
    {
        http = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false });
    }

    static Uri? MediaUri(string source)
    {
        if (source.Length > 4096 || source.Contains('\\') || source.Any(char.IsControl) ||
            !Uri.TryCreate(source, UriKind.Absolute, out var url) || url.Scheme != "https" ||
            !url.IsDefaultPort || url.UserInfo != "" || url.Fragment != "") return null;
        var host = url.IdnHost;
        if (host != "donationalerts.com" && !host.EndsWith(".donationalerts.com", StringComparison.Ordinal)) return null;
        var path = Uri.UnescapeDataString(url.AbsolutePath).ToLowerInvariant();
        if (host.Split('.').Any(part => part is "api" or "oauth" or "auth") ||
            path.Contains('%') || path.Contains('\\') || path.Split('/').Any(part =>
                part is ".." or "api" or "auth" or "oauth" or "private" or "dashboard" or "widget" or "widgets"))
            return null;
        return Path.GetExtension(path) is
            ".mp3" or ".wav" or ".m4a" or ".mp4" or ".webm" or ".ogg" or ".opus" or ".aac" ? url : null;
    }

    static bool IsAudio(string type) =>
        type.Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase) ||
        (type.StartsWith("audio/", StringComparison.OrdinalIgnoreCase) && type.Length > 6 &&
         type[6..].All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '+' or '-' or '_'));

    static byte[]? InlineAudio(string source)
    {
        var comma = source.IndexOf(',');
        if (comma is < 13 or > 100 || !source.AsSpan(0, comma).EndsWith(";base64", StringComparison.OrdinalIgnoreCase)
            || !IsAudio(source[5..(comma - 7)])) return null;
        var data = source.AsSpan(comma + 1);
        if (data.IsEmpty || data.Length % 4 != 0) return null;
        var length = data.Length / 4 * 3 - (data.EndsWith("==") ? 2 : data.EndsWith("=") ? 1 : 0);
        if (length is < 1 or > MaxBytes) return null;
        var bytes = new byte[length];
        return Convert.TryFromBase64Chars(data, bytes, out var written) && written == length ? bytes : null;
    }

    internal string Remember(string source, double rate = 1)
    {
        if (string.IsNullOrEmpty(source)) return "";
        var inline = source.StartsWith("data:", StringComparison.OrdinalIgnoreCase);
        var data = inline ? InlineAudio(source) : null;
        var url = inline ? null : MediaUri(source);
        if (data == null && url == null) return "";
        lock (clips)
        {
            if (disposed) return "";
            var key = Guid.NewGuid().ToString("N");
            clips.Add(key, new Clip(url, data, rate));
            order.Enqueue(key);
            totalBytes += data?.Length ?? 0;
            Trim();
            return key;
        }
    }

    void Trim()
    {
        while (order.Count > MaxClips || totalBytes > MaxCacheBytes)
        {
            clips.Remove(order.Dequeue(), out var old);
            totalBytes -= old?.Bytes?.Length ?? 0;
        }
    }

    async Task<byte[]> Download(Uri url, CancellationToken ct)
    {
        using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        var headers = response.Content.Headers;
        if (headers.ContentLength is > MaxBytes or 0 ||
            (headers.ContentType?.MediaType is string type && !IsAudio(type))) throw new InvalidDataException();
        await response.Content.LoadIntoBufferAsync(MaxBytes, ct).ConfigureAwait(false);
        return await response.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
    }

    internal async Task<byte[]> LoadAsync(string key, CancellationToken ct)
    {
        Clip clip;
        CancellationTokenSource limit;
        lock (clips)
        {
            if (!clips.TryGetValue(key, out var found)) throw new KeyNotFoundException();
            clip = found;
            limit = CancellationTokenSource.CreateLinkedTokenSource(ct, stop.Token);
        }
        using (limit)
        {
            limit.CancelAfter(TimeSpan.FromSeconds(15));
            var token = limit.Token;
            token.ThrowIfCancellationRequested();
            var bytes = clip.Bytes ?? await Download(clip.Url!, token).ConfigureAwait(false);
            var wav = await Task.Run(() => AudioDecoder.ToWav(bytes, token, clip.Rate), token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            // A replay can outlive a signed URL. Keep the smaller source bytes after successful decoding.
            if (clip.Bytes == null)
            {
                lock (clips)
                {
                    if (clips.TryGetValue(key, out var current) && current.Bytes == null)
                    {
                        clips[key] = clip with { Url = null, Bytes = bytes };
                        totalBytes += bytes.Length;
                        Trim();
                    }
                }
            }
            return wav;
        }
    }

    public void Dispose()
    {
        lock (clips)
        {
            if (disposed) return;
            disposed = true;
            clips.Clear();
            order.Clear();
            totalBytes = 0;
        }
        stop.Cancel();
        stop.Dispose();
        http.Dispose();
    }
}
