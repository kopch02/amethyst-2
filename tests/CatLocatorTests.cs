using Amethyst;
using System.Text;

static class CatLocatorTests
{
    static void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("OK " + name);
    }

    // Minimal local LinkInfo for reading only. No shell, registry, or installed applications.
    static byte[] Shortcut(string target, bool wide)
    {
        var path = (wide ? Encoding.Unicode : Encoding.ASCII).GetBytes(target + '\0');
        int header = wide ? 36 : 28;
        using var buffer = new MemoryStream();
        using var data = new BinaryWriter(buffer);
        data.Write(0x4c);
        data.Write(new Guid("00021401-0000-0000-C000-000000000046").ToByteArray());
        data.Write(3); // HasLinkTargetIDList and HasLinkInfo
        buffer.Position = 0x4c;
        data.Write((ushort)2);
        data.Write((ushort)0);
        var start = buffer.Position;
        data.Write(header + path.Length);
        data.Write(header);
        data.Write(1); // VolumeIDAndLocalBasePath
        buffer.Position = start + (wide ? 28 : 16);
        data.Write(header);
        buffer.Position = start + header;
        data.Write(path);
        return buffer.ToArray();
    }

    internal static void Run()
    {
        const string local = @"C:\Users\Test\AppData\Local\Programs\BongoCat-Wardrobe\BongoCat.exe";
        const string manual = @"D:\Games\Гардероб\BongoCat.exe";
        Check(CatLocator.InstallPaths(@"C:\Users\Test\AppData\Local\Programs").First() == local,
            "BongoCat-Wardrobe is the first default install directory");
        Check(CatLocator.Select(manual, [local], _ => true) == manual, "prefer the selected BongoCat installation");
        Check(CatLocator.Select(manual, [local], p => p == local) == local, "recover from a stale BongoCat path");
        string[] ignored = [@"\\server\share\BongoCat.exe", @"\\?\C:\BongoCat.exe", @"C:BongoCat.exe",
            @"C:\Apps\AnotherBongoCat.exe", @"C:\Downloads\BongoCat.exe", @"C:\Work\dist\win-unpacked\BongoCat.exe",
            @"D:\Temp\BongoCat.exe", @"C:\Projects\bin\Release\BongoCat.exe", @"D:\Games\BongoCat.exe:other"];
        Check(CatLocator.Select(null, ignored, _ => true) == "", "ignore network paths, wrong names, downloads, temp and builds");
        Check(CatLocator.Select(null, [manual, local], p => p == manual ? throw new UnauthorizedAccessException() : true) == local,
            "an inaccessible installation does not prevent BongoCat discovery");
        var registered = CatLocator.Registration("BongoCat-Wardrobe 1.2.3", Path.GetDirectoryName(local), $"\"{manual}\",0");
        Check(registered.SequenceEqual(new[] { local, manual }) &&
              !CatLocator.Registration("BongoCat Uninstaller", null, local).Any(), "only BongoCat registry entries yield candidates");

        var root = Directory.CreateTempSubdirectory("Amethyst-CatLocator-");
        var exe = Path.Combine(root.FullName, "BongoCat.exe");
        var models = Path.Combine(root.FullName, "resources", "models");
        var group = Path.Combine(root.FullName, "BongoCat-Wardrobe");
        var link = Path.Combine(group, "BongoCat — Гардероб.lnk");
        var plain = Path.Combine(root.FullName, "BongoCat.lnk");
        var unrelated = Path.Combine(root.FullName, "BongoCat Setup.lnk");
        try
        {
            File.WriteAllBytes(exe, Array.Empty<byte>());
            Check(!CatLocator.IsInstalled(exe), "BongoCat needs a models folder");
            Directory.CreateDirectory(models);
            Check(CatLocator.IsInstalled(exe), "manual BongoCat path with adjacent resources/models");
            Directory.CreateDirectory(group);
            File.WriteAllBytes(plain, Shortcut(local, false));
            File.WriteAllBytes(link, Shortcut(manual, true));
            File.WriteAllBytes(unrelated, Shortcut(local, false));
            Check(CatLocator.ShortcutTargets(root.FullName).SequenceEqual(new[] { local, manual }),
                "read only ordinary BongoCat shortcuts, including the Unicode Start menu group");
            File.WriteAllBytes(plain, new byte[] { 1, 2, 3 });
            Check(CatLocator.ShortcutTargets(root.FullName).Single() == manual, "skip a truncated shortcut");
        }
        finally
        {
            foreach (var file in new[] { exe, link, plain, unrelated }) File.Delete(file);
            foreach (var dir in new[] { group, models, Path.GetDirectoryName(models)! })
                if (Directory.Exists(dir)) Directory.Delete(dir);
            root.Delete();
        }
    }
}
