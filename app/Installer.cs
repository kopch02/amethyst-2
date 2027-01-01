using System.Diagnostics;
using Microsoft.Web.WebView2.Core;

namespace Amethyst;

// The executable and shortcut belong to the current Windows user.
internal sealed class Installer(string programRoot, string menuRoot)
{
    const string Marker = "Amethyst Preview desktop app 0.1";
    readonly string folder = Path.Combine(programRoot, "AmethystPreview");
    readonly string shortcut = Path.Combine(menuRoot, "Аметист Preview.lnk");
    string Binary => Path.Combine(folder, "Amethyst.exe");
    string Tag => Path.Combine(folder, ".installed");
    bool Installed => File.Exists(Tag) && File.ReadAllText(Tag) == Marker;
    dynamic Shell() => Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")!)!;
    bool OwnedShortcut() => File.Exists(shortcut) && string.Equals((string)Shell().CreateShortcut(shortcut).TargetPath, Binary, StringComparison.OrdinalIgnoreCase);
    void Install()
    {
        if (Directory.Exists(folder) && !Installed && Directory.EnumerateFileSystemEntries(folder).Any())
            throw new InvalidOperationException("Папка занята. Установка отменена.");
        if (File.Exists(shortcut) && !OwnedShortcut()) throw new InvalidOperationException("В меню уже есть другой ярлык с таким именем.");
        Directory.CreateDirectory(folder); Directory.CreateDirectory(menuRoot);
        string staging = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".tmp");
        string backup = Binary + ".previous";
        var had = File.Exists(Binary);
        try
        {
            File.Copy(Environment.ProcessPath!, staging);
            if (had) File.Replace(staging, Binary, backup);
            else File.Move(staging, Binary);
            try
            {
                dynamic link = Shell().CreateShortcut(shortcut);
                link.TargetPath = Binary; link.WorkingDirectory = folder; link.Description = "Аметист · панель стримера"; link.Save();
                File.WriteAllText(Tag, Marker);
            }
            catch
            {
                if (had) File.Replace(backup, Binary, null);
                else { File.Delete(Binary); if (OwnedShortcut()) File.Delete(shortcut); }
                throw;
            }
        }
        finally { if (File.Exists(staging)) File.Delete(staging); }
    }
    void Remove()
    {
        if (!Installed) return;
        if (OwnedShortcut()) File.Delete(shortcut);
        File.Delete(Binary); File.Delete(Binary + ".previous"); File.Delete(Tag);
        if (!Directory.EnumerateFileSystemEntries(folder).Any()) Directory.Delete(folder);
    }
    public static int Verify()
    {
        var path = Path.Combine(Environment.CurrentDirectory, "artifacts", "setup-test", Guid.NewGuid().ToString("N"));
        var inst = new Installer(Path.Combine(path, "Программы"), Path.Combine(path, "Меню"));
        try
        {
            var source = Path.Combine(path, "Набор");
            string panel = Directory.CreateDirectory(Path.Combine(source, "stream-panel")).FullName;
            File.WriteAllText(Path.Combine(panel, "server.mjs"), "");
            File.WriteAllText(Path.Combine(panel, "panel.js"), "");
            string chat = Directory.CreateDirectory(Path.Combine(source, "twitch-chat")).FullName;
            File.WriteAllText(Path.Combine(chat, "twitch-chat-overlay.html"), "<script>const CONFIG = {channel: 'sample'};</script>");
            var target = Path.Combine(path, "Профиль");
            var detected = LegacyLocation.Find(Path.Combine(path, "Amethyst-Setup.exe"), []);
            if (detected != source) throw new InvalidDataException("Discovery failed");
            inst.Dialog(target, detected, Path.Combine(path, "setup.png"));
            inst.Install();
            LegacyImport.Install(detected, target);
            var test = new Profile(target);
            if (test.Read("profile").Str("login") != "sample" || test.Read("profile").Yes("live"))
                throw new InvalidDataException("Migration failed");
            test.Save("profile", """{"login":"updated"}""");
            File.WriteAllText(inst.Binary, "old");
            if (!inst.Upgrade() || inst.Upgrade() || File.ReadAllText(inst.Binary + ".previous") != "old")
                throw new InvalidDataException("Automatic upgrade failed");
            LegacyImport.Install(detected, target);
            if (test.Read("profile").Str("login") != "updated") throw new InvalidDataException("Overwrite");
            if (!inst.OwnedShortcut() || !File.Exists(inst.Binary + ".previous")) throw new IOException();
            var other = Path.Combine(inst.folder, "keep.txt");
            File.WriteAllText(other, "keep");
            inst.Remove();
            if (File.Exists(inst.Binary) || File.Exists(inst.shortcut) || !File.Exists(other)) throw new IOException();
            File.WriteAllText(Path.Combine(path, "success.txt"), "OK");
            return 0;
        }
        catch (Exception e) { Directory.CreateDirectory(path); File.WriteAllText(Path.Combine(path, "error.txt"), e.ToString()); return 1; }
    }
    internal static Installer Default => new(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs"),
        Environment.GetFolderPath(Environment.SpecialFolder.Programs));
    internal bool IsCurrent => Installed && string.Equals(Binary, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase);

    bool Upgrade()
    {
        if (!Installed || !File.Exists(Binary)) return false;
        var old = FileVersionInfo.GetVersionInfo(Binary);
        if (new Version(old.FileMajorPart, old.FileMinorPart, old.FileBuildPart) >= Updates.Current) return false;
        Install();
        return true;
    }

    internal int Apply(int pid)
    {
        try
        {
            try
            {
                using var parent = Process.GetProcessById(pid);
                if (!parent.WaitForExit(60000)) return 1;
            }
            catch (ArgumentException) { } // Already exited
            using var guard = new Mutex(true, @"Local\Amethyst.Preview.2", out bool first);
            return first && Upgrade() ? 0 : 1;
        }
        catch
        {
            MessageBox.Show("Не удалось обновить Аметист. Попробуйте запустить установщик вручную.", "Аметист");
            return 1;
        }
    }

    public static int Run()
    {
        var inst = Default;
        var target = Profile.DefaultFolder;
        return inst.Dialog(target, LegacyImport.HasSettings(target) ? "" : LegacyLocation.Find(Environment.ProcessPath!));
    }
    int Dialog(string target, string source, string? preview = null)
    {
        bool fresh = !LegacyImport.HasSettings(target);
        using var form = new Form
        {
            Text = "Установка · Аметист",
            AutoScaleMode = AutoScaleMode.Dpi,
            AutoScaleDimensions = new SizeF(96, 96),
            ClientSize = new Size(600, 421),
            StartPosition = FormStartPosition.CenterScreen,
            BackColor = Color.FromArgb(23, 27, 31),
            ForeColor = Color.White,
            Font = new Font("Segoe UI", 10),
            Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false
        };
        var head = new Label { Text = "Аметист  ·  0.4.0", Font = new Font("Segoe UI Semibold", 18), AutoSize = true, Location = new Point(24, 18) };
        var note = new Label { Text = "Для текущего пользователя Windows. Ярлык появится в меню «Пуск».", Location = new Point(28, 69), Size = new Size(544, 25) };
        var dest = new Label { Text = folder, Location = new Point(28, 96), Size = new Size(544, 25), AutoEllipsis = true, ForeColor = Color.LightGray };
        var transfer = new CheckBox { Text = "Перенести данные старой стрим-панели на этом ПК", Checked = source != "", Enabled = fresh, AutoSize = true, Location = new Point(28, 139) };
        var path = new Label { Location = new Point(28, 185), Size = new Size(360, 43), AutoEllipsis = true, ForeColor = Color.FromArgb(127, 230, 197) };
        var choose = new Button { Text = "Выбрать папку…", Enabled = fresh, FlatStyle = FlatStyle.Flat, Location = new Point(400, 174), Size = new Size(170, 37) };
        var hint = new Label { Location = new Point(28, 230), Size = new Size(544, 70), ForeColor = Color.LightGray };
        var go = new Button { Text = Installed ? "Обновить" : "Установить", BackColor = Color.FromArgb(127, 230, 197), ForeColor = form.BackColor, FlatStyle = FlatStyle.Flat, Location = new Point(406, 355), Size = new Size(164, 40) };
        var remove = new Button { Text = "Удалить приложение", Visible = Installed, ForeColor = Color.LightGray, FlatStyle = FlatStyle.Flat, Location = new Point(28, 355), Size = new Size(207, 40) };
        var launch = new CheckBox { Text = "Открыть после установки", Checked = true, Location = new Point(28, 307), AutoSize = true };
        void Describe()
        {
            path.Text = !fresh ? "Профиль «Аметиста» уже настроен" : source == "" ? "Папка старой панели не найдена" : source;
            hint.Text = !fresh ? "Существующие настройки и подключения останутся без изменений." :
                transfer.Checked && source != "" ? "Убедитесь, что это ваша папка, и закройте старую панель. Настройки и доступы сохранятся на этом ПК. Для озвучки и аудионаград оставьте папки старых модулей на месте." :
                "Для переноса выберите папку stream-panel или общую папку с модулями. Укажите только свою доверенную установку. Без переноса откроется обычная настройка.";
        }
        bool SelectFolder()
        {
            using var picker = new FolderBrowserDialog
            {
                Description = "Папка stream-panel или общая папка старой стрим-панели",
                UseDescriptionForTitle = true, ShowNewFolderButton = false,
                SelectedPath = source
            };
            if (picker.ShowDialog(form) != DialogResult.OK) return false;
            var selected = LegacyLocation.Resolve(picker.SelectedPath);
            if (selected == "")
            {
                MessageBox.Show(form, "Не найдены файлы старой панели. Выберите локальную папку stream-panel с server.mjs или её родительскую папку.");
                return false;
            }
            source = selected;
            transfer.Checked = true;
            Describe();
            return true;
        }
        transfer.CheckedChanged += (_, _) => Describe();
        choose.Click += (_, _) => SelectFolder();
        Describe();
        void Apply(bool uninstall)
        {
            try
            {
                if (Mutex.TryOpenExisting(@"Local\Amethyst.Preview.2", out var mutex))
                {
                    mutex.Dispose(); MessageBox.Show(form, "Сначала выберите «Выйти» в открытом Аметисте."); return;
                }
                if (uninstall)
                {
                    if (MessageBox.Show(form, "Удалить приложение и ярлык? Ваши настройки останутся на этом ПК.", "Аметист", MessageBoxButtons.YesNo) != DialogResult.Yes) return;
                    Remove();
                }
                else
                {
                    if (transfer.Checked && source == "" && !SelectFolder()) return;
                    CoreWebView2Environment.GetAvailableBrowserVersionString();
                    form.UseWaitCursor = true;
                    go.Enabled = false;
                    Install();
                    if (fresh && !LegacyImport.HasSettings(target))
                    {
                        if (transfer.Checked) LegacyImport.Install(source, target);
                        else if (source != "") LegacyImport.Clean(target);
                    }
                    if (launch.Checked) Process.Start(new ProcessStartInfo(Binary) { WorkingDirectory = folder, UseShellExecute = false });
                }
                form.Close();
            }
            catch (WebView2RuntimeNotFoundException) { MessageBox.Show(form, "Сначала установите Microsoft Edge WebView2 Runtime."); }
            catch (InvalidDataException e) { MessageBox.Show(form, e.Message); }
            catch (Exception) { MessageBox.Show(form, "Операция не завершена. Проверьте доступ к папкам, свободное место и повторите установку."); }
            finally { if (!form.IsDisposed) { form.UseWaitCursor = false; go.Enabled = true; } }
        }
        go.Click += (_, _) => Apply(false); remove.Click += (_, _) => Apply(true);
        Control[] controls = [head, note, dest, transfer, path, choose, hint, launch, remove, go];
        if (preview != null)
        {
            using var surface = new Panel { Size = form.ClientSize, Font = form.Font, ForeColor = form.ForeColor, BackColor = form.BackColor };
            surface.Controls.AddRange(controls);
            surface.CreateControl();
            using var image = new Bitmap(surface.Width, surface.Height);
            surface.DrawToBitmap(image, new Rectangle(Point.Empty, image.Size));
            image.Save(preview, System.Drawing.Imaging.ImageFormat.Png);
            return 0;
        }
        form.Controls.AddRange(controls);
        form.AcceptButton = go;
        Application.Run(form); return 0;
    }
}
