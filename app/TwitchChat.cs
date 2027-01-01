using System.Diagnostics;
using Microsoft.Win32;

namespace Amethyst;

// Only the public chat address crosses into the browser. The browser chooses
// its normal profile and keeps the Twitch website session entirely to itself.
public static class TwitchChat
{
    public static string Address(string login) =>
        Services.ValidLogin().IsMatch(login) && !login.Contains('\n')
            ? $"https://www.twitch.tv/popout/{login}/chat?popout="
            : throw new ArgumentException("Invalid channel", nameof(login));

    public static string? BrowserPath(string? id, string? command)
    {
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(command)) return null;
        var expected = id.StartsWith("ChromeHTML", StringComparison.OrdinalIgnoreCase) ? "chrome.exe" :
            id.StartsWith("MSEdgeHTM", StringComparison.OrdinalIgnoreCase) ? "msedge.exe" :
            id.StartsWith("BraveHTML", StringComparison.OrdinalIgnoreCase) ? "brave.exe" : null;
        if (expected == null || command.Contains("--profile-directory", StringComparison.OrdinalIgnoreCase) ||
            command.Contains("--user-data-dir", StringComparison.OrdinalIgnoreCase)) return null;
        var path = command.StartsWith('"') ? command.Split('"').ElementAtOrDefault(1) : command.Split(' ')[0];
        return path != null && Path.IsPathFullyQualified(path) && expected.Equals(Path.GetFileName(path), StringComparison.OrdinalIgnoreCase)
            ? path : null;
    }

    public static string? DefaultBrowser()
    {
        try
        {
            const string choice = @"HKEY_CURRENT_USER\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice";
            if (Registry.GetValue(choice, "ProgId", null) is not string id) return null;
            var command = Registry.GetValue($@"HKEY_CLASSES_ROOT\{id}\shell\open\command", "", null) as string;
            var path = BrowserPath(id, command);
            return File.Exists(path) ? path : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException) { return null; }
    }

    public static ProcessStartInfo Launch(string browser, string login) =>
        new(browser) { UseShellExecute = false, ArgumentList = { "--app=" + Address(login) } };

    public static void Open(string login)
    {
        var url = Address(login);
        if (DefaultBrowser() is { } exe)
        {
            try
            {
                using var process = Process.Start(Launch(exe, login));
                if (process != null) return;
            }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException) { }
        }
        Browser.Open(url);
    }
}
