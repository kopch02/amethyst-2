using System.Security.Cryptography;
using System.Text.Json;

namespace Amethyst;

internal static class UpdateTests
{
    internal static async Task Run(bool live)
    {
        var current = Updates.Current;
        var folder = Directory.CreateTempSubdirectory("Amethyst-check-");
        try
        {
            if (live)
            {
                var updater = new Updates(Updates.Client, folder.FullName);
                var package = await updater.Check(new Version(0, 3, 0), Console.WriteLine, default);
                if (package?.Version != current || await updater.Check(current, Console.WriteLine, default) != null)
                    throw new Exception("Unexpected GitHub release");
                Console.WriteLine("OK GitHub download, version and signature");
                return;
            }
            Version? Detect(string tag, bool draft = false, bool prerelease = false) =>
                Updates.Latest(JsonSerializer.SerializeToElement(new { tag_name = tag, draft, prerelease }), current);
            if (Detect("v0.3.0") != null || Detect("v" + current) != null || Detect("v2.0.0", true) != null ||
                Detect("v2.0.0", false, true) != null || Detect("v10.0.0") != new Version(10,0,0))
                throw new Exception("Version filter");
            try { Detect("v2.0.0-beta"); throw new Exception("Bad tag accepted"); }
            catch (InvalidDataException) { }
            var exe = Path.Combine(folder.FullName, "test.exe");
            File.Copy(typeof(Updates).Assembly.Location, exe);
            using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var pub = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());
            var sig = key.SignHash(SHA256.HashData(File.ReadAllBytes(exe)));
            using (Updates.OpenVerified(exe, current, sig, pub)) { }
            try { using var s = Updates.OpenVerified(exe, new Version(2,0,0), sig, pub); throw new Exception("Version mismatch"); }
            catch (InvalidDataException) { }
            File.AppendAllText(exe, "changed");
            try { using var s = Updates.OpenVerified(exe, current, sig, pub); throw new Exception("Bad signature accepted"); }
            catch (CryptographicException) { }
            Console.WriteLine("OK update filters, signature and tampering");
        }
        finally { folder.Delete(true); }
    }
}
