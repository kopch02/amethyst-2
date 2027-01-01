using Amethyst;

static class LegacyLocationTests
{
    static void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("OK " + name);
    }

    static string Bundle(string folder, string companion = "panel.js")
    {
        var panel = Directory.CreateDirectory(Path.Combine(folder, "stream-panel")).FullName;
        File.WriteAllText(Path.Combine(panel, "server.mjs"), "test marker");
        File.WriteAllText(Path.Combine(panel, companion), "test marker");
        return folder;
    }

    internal static void Run()
    {
        // Supply all search roots here so the installed panel is never inspected.
        var temp = Directory.CreateTempSubdirectory("Amethyst-LegacyLocation-");
        try
        {
            var home = temp.FullName;
            var inbox = Directory.CreateDirectory(Path.Combine(home, "Загрузки")).FullName;
            var setup = Path.Combine(inbox, "Amethyst-Setup.exe");
            File.WriteAllText(setup, "");
            Check(LegacyLocation.Local(inbox) && LegacyLocation.Local(setup) &&
                !LegacyLocation.Local(setup + ".missing"), "Legacy discovery accepts only existing directories and files");
            string[] unsafePaths = ["", "stream-panel", @"C:relative", @"\\server\share", @"\\?\C:\prikol",
                @"\\.\C:\prikol", @"//server/share", setup + ":data", @"C:\Users\Public"];
            Check(unsafePaths.All(path => !LegacyLocation.Local(path) && LegacyLocation.Resolve(path) == ""),
                "Legacy discovery excludes relative paths, devices, network shares, streams and other profiles");

            var partial = Path.Combine(inbox, "Пример");
            var panel = Directory.CreateDirectory(Path.Combine(partial, "stream-panel")).FullName;
            File.WriteAllText(Path.Combine(panel, "server.mjs"), "");
            File.WriteAllText(Path.Combine(panel, "start.bat.lnk"), "");
            Directory.CreateDirectory(Path.Combine(panel, "panel.js"));
            Bundle(Path.Combine(inbox, "Архив", "Старая сборка"));
            Check(LegacyLocation.Find(setup, []) == "" && LegacyLocation.Resolve(partial) == "",
                "No recursion, shortcut activation or incomplete legacy app detection");
            File.WriteAllText(Path.Combine(panel, "start.bat"), "");
            Check(LegacyLocation.Resolve(panel + "\\") == partial && LegacyLocation.Resolve(partial) == partial &&
                LegacyLocation.Find(setup, []) == partial, "Portable legacy bundle, manual parent and stream-panel selection");

            var documents = Directory.CreateDirectory(Path.Combine(home, "Мои документы")).FullName;
            var complete = Bundle(Path.Combine(documents, "Панель для стрима"));
            Directory.CreateDirectory(Path.Combine(complete, "music-requests"));
            Check(LegacyLocation.Find(setup, [documents]) == complete,
                "Prefer the bundle with adjacent modules among unpacked copies");
            var adjacent = Bundle(inbox);
            Check(LegacyLocation.Find(setup, [documents]) == adjacent &&
                LegacyLocation.Find(Path.Combine(inbox, "stream-panel", "Setup.exe"), [documents]) == adjacent,
                "Explicit installer location takes precedence over unrelated copies");

            // Unprivileged symlinks require Developer Mode on Windows.
            var link = Path.Combine(home, "link");
            try { Directory.CreateSymbolicLink(link, complete); }
            catch (Exception e) when (e is UnauthorizedAccessException or IOException) { return; }
            try
            {
                Check(!LegacyLocation.Local(link) && !LegacyLocation.Local(Path.Combine(link, "stream-panel", "server.mjs"))
                    && LegacyLocation.Resolve(link) == "", "Do not follow a reparse point at any level");
            }
            finally { Directory.Delete(link); }
        }
        finally { temp.Delete(true); }
    }
}
