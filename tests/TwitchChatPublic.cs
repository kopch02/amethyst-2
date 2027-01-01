using System.Diagnostics;
using Amethyst;

// Optional public check. Only inspect the chat rendered by an isolated browser.
static class TwitchChatPublic
{
    public static void Check()
    {
        var exe = Environment.GetEnvironmentVariable("CHROME") ?? TwitchChat.DefaultBrowser();
        if (string.IsNullOrEmpty(exe) || !Path.IsPathFullyQualified(exe) || !File.Exists(exe))
            throw new Exception("Set CHROME to the absolute path of a Chromium browser");
        var folder = Path.GetFullPath(Path.Combine("artifacts", "native-test-chat", Guid.NewGuid().ToString("N")));
        var launch = new ProcessStartInfo(exe)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            ArgumentList =
            {
                "--user-data-dir=" + folder, "--headless=new", "--no-first-run", "--no-default-browser-check",
                "--disable-sync", "--disable-extensions", "--disable-background-networking",
                "--virtual-time-budget=15000", "--dump-dom", TwitchChat.Address("twitch")
            }
        };
        using var browser = Process.Start(launch) ?? throw new Exception("Failed to start isolated browser");
        var output = browser.StandardOutput.ReadToEndAsync();
        if (!browser.WaitForExit(45000))
        {
            browser.Kill(entireProcessTree: true);
            throw new TimeoutException("Public Twitch chat");
        }
        var html = output.WaitAsync(TimeSpan.FromSeconds(5)).GetAwaiter().GetResult();
        if (browser.ExitCode != 0 || !(html.Contains("data-a-target=\"chat-input\"") ||
            html.Contains("data-a-target=\"chat-scroller\"") || html.Contains("data-test-selector=\"chat-room-component-layout\"")))
            throw new Exception("Public Twitch chat was not rendered");
        Console.WriteLine("OK public Twitch popout chat in an isolated browser");
    }
}
