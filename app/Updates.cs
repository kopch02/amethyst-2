using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

namespace Amethyst;

internal sealed class Updates(HttpClient http, string cache)
{
    internal const string Repository = "kopch02/amethyst-2";
    internal const string Asset = "Amethyst-Setup.exe";
    internal const string PublicKey = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEf3v9dOVeB1PLhRQb1PfU37JMoLwIAzc2EjQ/gYa5Bwzw4t/CeIspXbW/eG4IlSMVdhz8bC/usTF/p2sBXWaJbg==";
    internal static readonly Version Current = Version.Parse(typeof(Updates).Assembly.GetName().Version!.ToString(3));
    internal static readonly HttpClient Client = new(new HttpClientHandler { UseCookies = false })
    {
        DefaultRequestHeaders = { { "User-Agent", "Amethyst-Desktop/" + Current } },
        Timeout = TimeSpan.FromMinutes(10)
    };

    internal static Version? Latest(JsonElement release, Version current)
    {
        if (release.GetProperty("draft").GetBoolean() || release.GetProperty("prerelease").GetBoolean()) return null;
        var tag = release.GetProperty("tag_name").GetString();
        if (tag is null || !tag.StartsWith('v') || !Version.TryParse(tag[1..], out var v)
            || v.Build < 0 || v.Revision >= 0 || tag != "v" + v) throw new InvalidDataException();
        return v > current ? v : null;
    }

    internal static FileStream OpenVerified(string file, Version version, byte[] signature, string publicKey)
    {
        var stream = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            using var key = ECDsa.Create();
            key.ImportSubjectPublicKeyInfo(Convert.FromBase64String(publicKey), out _);
            if (!key.VerifyHash(SHA256.HashData(stream), signature)) throw new CryptographicException();
            var info = FileVersionInfo.GetVersionInfo(file);
            if (new Version(info.FileMajorPart, info.FileMinorPart, info.FileBuildPart) != version)
                throw new InvalidDataException();
            return stream;
        }
        catch { stream.Dispose(); throw; }
    }

    internal sealed record Package(string Path, Version Version, byte[] Signature)
    {
        internal void Launch()
        {
            using var locked = OpenVerified(Path, Version, Signature, PublicKey);
            using var process = Process.Start(new ProcessStartInfo(Path)
            {
                UseShellExecute = false, ArgumentList = { "--apply-update", Environment.ProcessId.ToString() }
            });
        }
    }

    internal async Task<Package?> Check(Version current, Action<string> status, CancellationToken token)
    {
        if (Directory.Exists(cache))
        {
            foreach (var old in Directory.EnumerateFiles(cache, "Amethyst-Setup-*.exe"))
            {
                var name = Path.GetFileNameWithoutExtension(old);
                if (!Version.TryParse(name["Amethyst-Setup-".Length..], out var installed) || installed > current) continue;
                try { File.Delete(old); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(20));
        using var metadata = await http.GetAsync($"https://api.github.com/repos/{Repository}/releases/latest",
            HttpCompletionOption.ResponseHeadersRead, limit.Token);
        metadata.EnsureSuccessStatusCode();
        await metadata.Content.LoadIntoBufferAsync(2_000_000, limit.Token);
        using var doc = JsonDocument.Parse(await metadata.Content.ReadAsByteArrayAsync(limit.Token));
        var version = Latest(doc.RootElement, current);
        if (version == null) return null;
        var url = $"https://github.com/{Repository}/releases/download/v{version}/{Asset}";
        status($"Скачиваем версию {version}…");
        limit.CancelAfter(TimeSpan.FromMinutes(10));
        var ct = limit.Token;
        using var sig = await http.GetAsync(url + ".sig", HttpCompletionOption.ResponseHeadersRead, ct);
        sig.EnsureSuccessStatusCode();
        await sig.Content.LoadIntoBufferAsync(64, ct);
        var signature = await sig.Content.ReadAsByteArrayAsync(ct);
        Directory.CreateDirectory(cache);
        var path = Path.Combine(cache, $"Amethyst-Setup-{version}.exe");
        var package = new Package(path, version, signature);
        if (File.Exists(path))
        {
            try { using var valid = OpenVerified(path, version, signature, PublicKey); return package; }
            catch (Exception ex) when (ex is CryptographicException or InvalidDataException) { File.Delete(path); }
        }
        var temp = path + ".part";
        try
        {
            using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
            response.EnsureSuccessStatusCode();
            await using (var output = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None, 81920, true))
            {
                await using var input = await response.Content.ReadAsStreamAsync(ct);
                var buffer = new byte[81920];
                int n;
                while ((n = await input.ReadAsync(buffer, ct)) > 0)
                {
                    if (output.Length + n > 300_000_000) throw new InvalidDataException();
                    await output.WriteAsync(buffer.AsMemory(0, n), ct);
                }
            }
            using (OpenVerified(temp, version, signature, PublicKey)) { }
            File.Move(temp, path);
            return package;
        }
        finally { File.Delete(temp); }
    }
}
