using System.Security;

namespace Amethyst;

// Locate a bundle by its public program files. Do not execute a launcher, open
// credentials or follow a shortcut while deciding which folder to suggest.
internal static class LegacyLocation
{
    const StringComparison IgnoreCase = StringComparison.OrdinalIgnoreCase;
    const FileAttributes Skip = FileAttributes.ReparsePoint | FileAttributes.Offline;
    static readonly string[] Modules = ["music-requests", "tts-twitch", "twitch-chat", "reward-audio-overlay"];
    static readonly string Home = Folder(Environment.SpecialFolder.UserProfile);

    static string Folder(Environment.SpecialFolder folder) =>
        Environment.GetFolderPath(folder, Environment.SpecialFolderOption.DoNotVerify);

    static bool Unavailable(Exception e) => e is IOException or UnauthorizedAccessException
        or SecurityException or ArgumentException or NotSupportedException;

    static bool Inside(string path, string folder) => folder.Length > 0 &&
        (path.Equals(folder, IgnoreCase) || path.StartsWith(folder + '\\', IgnoreCase));

    static bool Permitted(string path)
    {
        if (Inside(path, Home)) return true;
        // Exclude the profiles directory itself as well as other accounts, even
        // when the current user's home has been relocated to another drive.
        var profiles = Path.GetDirectoryName(Home);
        return !Inside(path, path[..3] + "Users") &&
            !(profiles is { Length: > 3 } && Inside(path, profiles));
    }

    static bool Absolute(string path) => path is { Length: >= 3 } && char.IsAsciiLetter(path[0]) &&
        path[1] == ':' && path[2] is '\\' or '/' && !path.AsSpan(2).Contains(':');

    internal static bool Local(string path)
    {
        try
        {
            if (!Absolute(path) || new DriveInfo(path[..3]).DriveType is not (DriveType.Fixed or DriveType.Removable))
                return false;
            var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            if (!Permitted(full)) return false;
            // Check each parent before probing its child. A junction on a local
            // drive can still point to another profile or a network location.
            for (int i = 3; i <= full.Length; i++)
                if ((i == full.Length || full[i] == '\\') &&
                    (full[i - 1] is ' ' or '.' || (File.GetAttributes(full[..i]) & Skip) != 0)) return false;
            return true;
        }
        catch (Exception e) when (Unavailable(e)) { return false; }
    }

    static bool IsFolder(string path) => Local(path) && Directory.Exists(path);
    static bool IsFile(string path) => Local(path) && File.Exists(path);

    internal static string Resolve(string folderChosen)
    {
        if (!IsFolder(folderChosen)) return "";
        var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(folderChosen));
        if (Path.GetFileName(root).Equals("stream-panel", IgnoreCase)) root = Path.GetDirectoryName(root)!;
        var panel = Path.Combine(root, "stream-panel");
        return IsFile(Path.Combine(panel, "server.mjs")) &&
            (IsFile(Path.Combine(panel, "panel.js")) || IsFile(Path.Combine(panel, "start.bat"))) ? root : "";
    }

    static IEnumerable<string> KnownFolders()
    {
        yield return @"C:\prikol";
        yield return Home;
        yield return Folder(Environment.SpecialFolder.DesktopDirectory);
        yield return Folder(Environment.SpecialFolder.MyDocuments);
        yield return Path.Combine(Home, "Downloads");
        yield return Path.Combine(Home, "Загрузки");
        yield return Path.Combine(Folder(Environment.SpecialFolder.LocalApplicationData), "Programs");
    }

    internal static string Find(string setupFile) => Find(setupFile, KnownFolders());

    // The setup file may be inside the bundle or next to its unpacked folder.
    // Limit discovery to the named locations and one bounded level below them.
    internal static string Find(string setupFile, IEnumerable<string> knownFolders)
    {
        var near = Absolute(setupFile) ? Path.GetDirectoryName(setupFile) : null;
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (near != null && IsFolder(near))
        {
            near = Path.TrimEndingDirectorySeparator(Path.GetFullPath(near));
            var direct = Resolve(near);
            if (direct != "") return direct;
            var parent = Path.GetDirectoryName(near);
            if (parent != null && Resolve(parent) is { Length: > 0 } adjacent) return adjacent;
            folders.Add(near);
        }
        foreach (var path in knownFolders)
            if (IsFolder(path)) folders.Add(Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)));

        string best = "";
        int bestCount = -1;
        void Consider(string folder)
        {
            var candidate = Resolve(folder);
            if (candidate == "") return;
            var count = Modules.Count(module => IsFolder(Path.Combine(candidate, module)));
            if (count > bestCount) { best = candidate; bestCount = count; }
        }
        foreach (var folder in folders) Consider(folder);
        foreach (var folder in folders)
        {
            if (folder.Length <= 3 || bestCount == Modules.Length) continue;
            try
            {
                var options = new EnumerationOptions { AttributesToSkip = Skip | FileAttributes.Hidden | FileAttributes.System };
                foreach (var child in Directory.EnumerateDirectories(folder, "*", options).Take(128))
                    Consider(child);
            }
            catch (Exception e) when (Unavailable(e)) { }
        }
        return best;
    }
}
