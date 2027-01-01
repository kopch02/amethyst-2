using Amethyst;

static class TwitchChatWindow
{
    public static void Check()
    {
        const string exe = @"C:\Program Files\Google\Chrome\Application\chrome.exe";
        const string chat = "https://www.twitch.tv/popout/sample/chat?popout=";
        const string cmd = "\"" + exe + "\" --single-argument \"%1\"";
        var launch = TwitchChat.Launch(exe, "sample");
        if (TwitchChat.Address("sample") != chat || launch.FileName != exe ||
            launch.UseShellExecute || !launch.ArgumentList.SequenceEqual(["--app=" + chat]))
            throw new Exception("The browser must receive only the public popout URL");
        foreach (var login in new[] { "", "../sample", "user@example", "sample?login", "sample\n", "sample/other", "--help" })
        {
            try { TwitchChat.Launch(exe, login); }
            catch (ArgumentException) { continue; }
            throw new Exception("Unexpected channel accepted");
        }
        if (TwitchChat.BrowserPath("ChromeHTML", cmd) != exe ||
            TwitchChat.BrowserPath("MSEdgeHTM", @"C:\Edge\msedge.exe %1") != @"C:\Edge\msedge.exe" ||
            TwitchChat.BrowserPath("BraveHTML", @"C:\Brave\brave.exe %1") != @"C:\Brave\brave.exe" ||
            TwitchChat.BrowserPath("ChromeHTML", "chrome.exe %1") != null ||
            TwitchChat.BrowserPath("ChromeHTML", @"C:\Other\unknown.exe %1") != null ||
            TwitchChat.BrowserPath("ChromeHTML", cmd + " --profile-directory=Default") != null ||
            TwitchChat.BrowserPath("ChromeHTML", cmd + " --user-data-dir=Example") != null ||
            TwitchChat.BrowserPath("FirefoxURL", cmd) != null ||
            TwitchChat.BrowserPath(null, null) != null)
            throw new Exception("Unexpected HTTPS handler selection");
        Console.WriteLine("OK Twitch chat URL, standalone browser window, regular profile and HTTPS fallback");
    }
}
