using Microsoft.Win32;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;

namespace Amethyst;

internal static class CatLocator
{
    const string Exe = "BongoCat.exe";
    static readonly string[] Names = ["BongoCat-Wardrobe", "BongoCat", "BongoCat Wardrobe", "Bongo Cat", "BongoCat — Гардероб"];
    static readonly HashSet<string> Excluded = new(StringComparer.OrdinalIgnoreCase)
    {
        "Downloads", "Загрузки", "Temp", "Tmp", "SystemTemp", "build", "builds", "artifacts",
        "dist", "out", "obj", "Debug", "Release", "win-unpacked", "node_modules", ".git"
    };

    internal static string Find(string? preferred = null) =>
        Select(preferred, UsualLocations().Concat(Shortcuts()).Concat(RegistryEntries()), Installed);

    internal static bool IsInstalled(string? path) => Select(path, [], Installed) != "";

    // Keep a manually chosen local installation. Never pick a downloaded or build copy automatically.
    internal static string Select(string? preferred, IEnumerable<string> candidates, Func<string, bool> installed)
    {
        foreach (var path in candidates.Prepend(preferred))
        {
            try
            {
                if (path == null || !LocalSyntax(path) || !Path.GetFileName(path).Equals(Exe, StringComparison.OrdinalIgnoreCase)) continue;
                var full = Path.GetFullPath(path);
                if (path != preferred && full.Split('\\').Any(part => Excluded.Contains(part.TrimEnd(' ', '.')))) continue;
                if (installed(full)) return full;
            }
            catch (Exception e) when (Unavailable(e)) { }
        }
        return "";
    }

    static bool Unavailable(Exception e) => e is IOException or UnauthorizedAccessException or SecurityException
        or NotSupportedException or ArgumentException;

    static bool LocalSyntax(string? path) => path is { Length: >= 3 } && char.IsAsciiLetter(path[0]) &&
        path[1] == ':' && path[2] is '\\' or '/' && !path.AsSpan(2).Contains(':');

    // Check each parent before touching the next component. A junction can lead off the local disk.
    static bool LocalPath(string path)
    {
        if (!LocalSyntax(path) || new DriveInfo(path).DriveType is not (DriveType.Fixed or DriveType.Removable)) return false;
        var full = Path.GetFullPath(path);
        for (int i = 3; i <= full.Length; i++)
            if ((i == full.Length || full[i] == '\\') &&
                (File.GetAttributes(full[..i]) & (FileAttributes.ReparsePoint | FileAttributes.Offline)) != 0) return false;
        return true;
    }

    static bool Installed(string path)
    {
        var models = Path.Combine(Path.GetDirectoryName(path)!, "resources", "models");
        return LocalPath(path) && File.Exists(path) && LocalPath(models) && Directory.Exists(models);
    }

    static string Folder(Environment.SpecialFolder folder) =>
        Environment.GetFolderPath(folder, Environment.SpecialFolderOption.DoNotVerify);

    static IEnumerable<string> UsualLocations()
    {
        var local = Folder(Environment.SpecialFolder.LocalApplicationData);
        foreach (var root in new[] { Path.Combine(local, "Programs"), Folder(Environment.SpecialFolder.ProgramFiles),
                     Folder(Environment.SpecialFolder.ProgramFilesX86), local })
            foreach (var candidate in InstallPaths(root)) yield return candidate;
    }

    internal static IEnumerable<string> InstallPaths(string root) => Names.Select(name => Path.Combine(root, name, Exe));

    static bool CatName(string? name) => name != null && Regex.IsMatch(name,
        @"^Bongo[ -]?Cat(?:[ _–—-]*(?:Wardrobe|Гардероб))?(?: v?\d+(?:\.\d+){1,3})?(?: \(x(?:64|86)\))?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static IEnumerable<string> Shortcuts()
    {
        foreach (var folder in new[] { Environment.SpecialFolder.Programs, Environment.SpecialFolder.CommonPrograms,
                     Environment.SpecialFolder.DesktopDirectory, Environment.SpecialFolder.CommonDesktopDirectory })
            foreach (var target in ShortcutTargets(Folder(folder))) yield return target;
    }

    internal static IEnumerable<string> ShortcutTargets(string root)
    {
        var targets = new List<string>();
        try
        {
            if (!LocalPath(root)) return targets;
            var groups = Directory.EnumerateDirectories(root, "Bongo*").Take(12).Where(p => CatName(Path.GetFileName(p)));
            foreach (var dir in groups.Prepend(root))
            {
                if (!LocalPath(dir)) continue;
                foreach (var file in Directory.EnumerateFiles(dir, "Bongo*.lnk").Take(16))
                {
                    if (!CatName(Path.GetFileNameWithoutExtension(file))) continue;
                    try
                    {
                        if (LocalPath(file) && ReadTarget(file) is { } target) targets.Add(target);
                    }
                    catch (Exception e) when (Unavailable(e)) { }
                }
            }
        }
        catch (Exception e) when (Unavailable(e)) { }
        return targets;
    }

    // Read only the local path in a standard Windows Shell Link's LinkInfo block.
    // No Shell.Resolve, target execution, arguments, icon loading or network fallback.
    static string? ReadTarget(string file)
    {
        using var stream = File.OpenRead(file);
        if (stream.Length is < 104 or > 131072) return null;
        var data = new byte[stream.Length];
        stream.ReadExactly(data);
        if (BitConverter.ToInt32(data) != 0x4c || new Guid(data.AsSpan(4, 16)) != new Guid("00021401-0000-0000-C000-000000000046")) return null;
        int flags = BitConverter.ToInt32(data, 20);
        if ((flags & 2) == 0) return null;
        int offset = 0x4c + ((flags & 1) == 0 ? 0 : 2 + BitConverter.ToUInt16(data, 0x4c));
        if (offset > data.Length - 28) return null;
        var info = data.AsSpan(offset);
        int length = BitConverter.ToInt32(info), header = BitConverter.ToInt32(info[4..]);
        if (header < 28 || header > length || length > info.Length || (BitConverter.ToInt32(info[8..]) & 3) != 1) return null;
        int wide = header >= 36 ? BitConverter.ToInt32(info[28..]) : 0;
        int start = wide != 0 ? wide : BitConverter.ToInt32(info[16..]);
        if (start < header || start >= length) return null;
        var encoding = wide != 0 ? Encoding.Unicode : CodePagesEncodingProvider.Instance.GetEncoding(0) ?? Encoding.ASCII;
        var text = encoding.GetString(info[start..length]);
        int end = text.IndexOf('\0');
        return end > 0 ? text[..end] : null;
    }

    internal static IEnumerable<string> Registration(string? name, string? location, string? icon)
    {
        if (!CatName(name)) yield break;
        if (!string.IsNullOrWhiteSpace(location)) yield return Path.Combine(location.Trim().Trim('"'), Exe);
        if (!string.IsNullOrWhiteSpace(icon))
            yield return Regex.Replace(icon.Trim(), @",\s*-?\d+$", "").Trim().Trim('"');
    }

    static IEnumerable<string> RegistryEntries()
    {
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            var paths = new List<string>();
            try
            {
                using var root = RegistryKey.OpenBaseKey(hive, view);
                const string key = @"Software\Microsoft\Windows\CurrentVersion\";
                using var app = root.OpenSubKey(key + @"App Paths\" + Exe);
                if (app?.GetValue(null) is string exe) paths.Add(exe.Trim().Trim('"'));
                using var apps = root.OpenSubKey(key + "Uninstall");
                if (apps != null)
                    foreach (var id in apps.GetSubKeyNames().Take(512))
                    {
                        using var entry = apps.OpenSubKey(id);
                        if (entry?.GetValue("DisplayName") is not string name || !CatName(name)) continue;
                        paths.AddRange(Registration(name, entry.GetValue("InstallLocation") as string, entry.GetValue("DisplayIcon") as string));
                    }
            }
            catch (Exception e) when (Unavailable(e)) { }
            foreach (var path in paths) yield return path;
        }
    }
}
