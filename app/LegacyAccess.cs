using System.Security.Cryptography;
using System.Text.Json;

namespace Amethyst;

internal static class LegacyAccess
{
    internal static bool Unavailable(Exception e) => e is IOException or UnauthorizedAccessException
        or CryptographicException or JsonException or FormatException or ArgumentException or InvalidOperationException;

    // This step only copies credentials. Identity, scopes and refresh are checked
    // by Connections when the user actually chooses to connect.
    internal static string[] Import(string root, Profile staging)
    {
        if (!LegacyLocation.Local(root)) return [];
        var source = new Library(root);
        var vault = new Vault(staging);
        var found = new List<string>();
        void Copy(string key, string label, Func<Grant> read)
        {
            try
            {
                if (File.Exists(staging.FilePath("auth-" + key))) return;
                var grant = read();
                if (grant.Access == "") return;
                if (key is "spotify" or "twitch" && (grant.Client.Length is 0 or > 128 ||
                    grant.Client.Any(c => c is < '!' or > '~'))) return;
                if (grant.Expires > 0 && grant.Expires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() &&
                    (grant.Refresh == "" || grant.Client == "" || (key == "da" && grant.Secret == ""))) return;
                if (key == "twitch")
                {
                    var rights = grant.Scope.Split(' ', StringSplitOptions.RemoveEmptyEntries);
                    if (!rights.Contains("user:read:chat") || !rights.Contains("user:write:chat") ||
                        !(rights.Contains("channel:read:redemptions") || rights.Contains("channel:manage:redemptions")))
                        label += " · может потребоваться подтверждение прав";
                }
                vault.Import(key, grant);
                found.Add(label);
            }
            catch (Exception e) when (Unavailable(e)) { }
        }

        Copy("twitch", "Twitch", () => source.Legacy("twitch"));
        Copy("spotify", "Spotify", () => source.Legacy("spotify"));
        Copy("da", "DonationAlerts", () => source.Legacy("da"));
        Copy("dx", "DonateX", () => source.Legacy("dx"));
        Copy("da-widget", "Ссылка виджета DonationAlerts", () => new(Access: source.DonationWidget(), Imported: true));
        Copy("dx-widget", "Ссылка виджета DonateX · сохранена отдельно", () => new(Access: source.DonateXWidget(), Imported: true));
        return found.ToArray();
    }
}
