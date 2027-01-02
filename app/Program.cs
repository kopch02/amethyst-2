using System.Diagnostics;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Amethyst;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.FirstOrDefault() == CatHost.Mode) return CatHost.RunElevated(args);
        ApplicationConfiguration.Initialize();
        if (args is ["--apply-update", var id] && int.TryParse(id, out int pid)) return Installer.Default.Apply(pid);
        if (args.Contains("--verify-install")) return Installer.Verify();
        if (!args.Contains("--smoke") && Path.GetFileNameWithoutExtension(Environment.ProcessPath)!.StartsWith("Amethyst-Setup", StringComparison.OrdinalIgnoreCase))
            return Installer.Run();
        var smoke = args.Contains("--smoke");
        string home = smoke ? Path.Combine(Environment.CurrentDirectory, "artifacts", "native-test", Guid.NewGuid().ToString("N"))
            : Profile.DefaultFolder;
        using var mutex = new Mutex(true, smoke ? null : @"Local\Amethyst.Preview.2", out bool first);
        using var signal = new EventWaitHandle(false, EventResetMode.AutoReset, smoke ? null : @"Local\Amethyst.Preview.2.Show");
        if (!first) { signal.Set(); return 0; }
        var host = new LocalServer(smoke ? 0 : 17847);
        try
        {
            host.Start().GetAwaiter().GetResult();
            using var form = new Desktop(host, new Profile(home), smoke);
            var watcher = ThreadPool.RegisterWaitForSingleObject(signal, (_, _) => form.Wake(), null, -1, false);
            Application.Run(form);
            watcher.Unregister(null);
            return form.Failed ? 1 : 0;
        }
        catch (Exception ex)
        {
            var msg = ex is IOException ? "Не удалось открыть локальный порт или профиль. Проверьте порт 17847 и права на папку профиля." : "Не удалось запустить приложение. Проверьте наличие Microsoft Edge WebView2.";
            if (!smoke) MessageBox.Show(msg + "\n" + ex.GetType().Name, "Аметист");
            else File.WriteAllText(Path.Combine(home, "error.txt"), ex.ToString());
            return 1;
        }
        finally { host.DisposeAsync().AsTask().GetAwaiter().GetResult(); }
    }
}

public sealed class Desktop : Form
{
    sealed class ChatForm(bool silent) : Form
    {
        protected override bool ShowWithoutActivation => silent;
    }
    readonly LocalServer server;
    readonly Profile profile;
    readonly bool smoke;
    readonly WebView2 main = new() { Dock = DockStyle.Fill };
    readonly CatSession cat = new();
    readonly NotifyIcon tray;
    Speech speech;
    CancellationTokenSource? speechLife;
    CancellationTokenSource? readingVoice;
    readonly DonationAlertsSession daSession;
    readonly FollowSound followSound;
    readonly ScoreSignal scoreSignal = new();
    readonly System.Threading.Timer scoreWake;
    CancellationTokenSource? alertDownload;
    JsonElement alertLevels;
    Connections links;
    Library library;
    string root = @"C:\prikol";
    readonly Dictionary<string, CancellationTokenSource> jobs = new();
    readonly Stopwatch lifetime = Stopwatch.StartNew();
    WaveOutEvent? output;
    WaveStream? stream;
    VolumeSampleProvider? volume;
    readonly Queue<string> traces = new();
    Form? chat;
    WebView2? chatView;
    CoreWebView2Environment? environment;
    bool chatReady, loaded, exit, startHidden, closeToTray, checkedChatRestore;
    readonly PetPanel pets;
    WatchPlayer? watch;
    string catPath = "";
    Task<string>? catLookup;
    int catRequest;
    string? playing;
    string? chatState;
    IntPtr focus;
    volatile bool changedFocus;
    bool smokePlaying;
    System.Threading.Timer? focusWatch;
    public bool Failed { get; private set; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    protected override bool ShowWithoutActivation => smoke || startHidden;

    public Desktop(LocalServer server, Profile profile, bool smoke)
    {
        this.server = server; this.profile = profile; this.smoke = smoke;
        scoreWake = new(_ => Ui(() => Post(main, new { op = "scoreTick" })));
        if (profile.Read("native").TryGetProperty("root", out var path)) root = path.GetString() ?? root;
        speech = new Speech(root, profile.Root);
        library = new Library(root, profile);
        daSession = new(m => Post(main, m));
        followSound = new(profile.Root);
        links = new Connections(profile, library, m => Post(main, m));
        Text = $"Аметист  ·  {Updates.Current}"; ClientSize = new Size(1130, 760); MinimumSize = new Size(840, 600);
        Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(23, 27, 31);
        Controls.Add(main);
        pets = new PetPanel(this, () => environment!, msg => Post(main, new { op = "pet-error", text = msg }),
            () => links.MusicChannel, new PetEffects(profile.Root, server.Effect));
        closeToTray = profile.Read("profile").Yes("closeToTray");
        if (profile.Read("native").TryGetProperty("cat", out var saved)) catPath = saved.GetString() ?? "";
        if (profile.Read("profile").TryGetProperty("tray", out var hidden)) startHidden = hidden.ValueKind == JsonValueKind.True;
        if (smoke || startHidden) { ShowInTaskbar = false; Opacity = 0; }
        var menu = new ContextMenuStrip();
        menu.Items.Add("Открыть Аметист", null, (_, _) => Wake());
        menu.Items.Add("Выйти", null, (_, _) => Quit());
        tray = new NotifyIcon { Icon = Icon, Text = "Аметист", Visible = !smoke, ContextMenuStrip = menu };
        tray.DoubleClick += (_, _) => Wake();
        server.Changed += () => Ui(Counts);
        server.VideoFast += id => Ui(() => Post(main, new { op = "videoFast", id }));
        server.Received += (id, msg) => Ui(() => Post(main, new { op = "dock", id, msg }));
        Shown += async (_, _) => await Initialize();
        FormClosing += (_, e) =>
        {
            if (ShouldHide(closeToTray, loaded, exit, e.CloseReason)) { Hide(); e.Cancel = true; }
        };
        FormClosed += (_, e) =>
        {
            exit = true;
            checking?.Cancel();
            if (pendingUpdate != null && e.CloseReason == CloseReason.UserClosing)
            {
                try { pendingUpdate.Launch(); }
                catch { MessageBox.Show("Не удалось запустить обновление. Повторите проверку при следующем запуске.", "Аметист"); }
            }
            scoreWake.Dispose();
            scoreSignal.Dispose();
            foreach (var job in jobs.Values) job.Cancel();
            focusWatch?.Dispose(); watch?.Dispose(); pets.Dispose(); links.Dispose(); StopAudio(); daSession.Dispose(); StopSpeech(); cat.Stop(); chat?.Close();
            tray.Visible = false; tray.Dispose(); menu.Dispose();
        };
    }
    Updates.Package? pendingUpdate;
    CancellationTokenSource? checking;
    async Task CheckUpdates()
    {
        if (smoke || checking != null || exit) return;
        using var cancel = new CancellationTokenSource();
        checking = cancel;
        void Status(string text, bool busy = true)
        {
            if (!exit) Post(main, new { op = "updateStatus", text, busy });
        }
        try
        {
            if (!Installer.Default.IsCurrent)
            {
                Status("Для автообновлений установите Аметист через Amethyst-Setup.exe.", false);
                return;
            }
            Status("Проверяем GitHub…");
            var updater = new Updates(Updates.Client, Path.Combine(profile.Root, "Updates"));
            var result = await updater.Check(Updates.Current, s => Status(s), cancel.Token);
            if (exit) return;
            pendingUpdate = result;
            Status(result == null ? "Установлена последняя версия." :
                $"Версия {result.Version} готова. Установится при выходе из приложения.", false);
        }
        catch (System.Security.Cryptography.CryptographicException) { Status("Неверная подпись. Установка отменена.", false); }
        catch { Status("Не удалось проверить или скачать обновление. Повторите позже.", false); }
        finally { checking = null; }
    }

    public static bool ShouldHide(bool closeToTray, bool loaded, bool quitting, CloseReason reason) =>
        closeToTray && loaded && !quitting && reason == CloseReason.UserClosing;
    internal static long ScoreDelay(JsonElement message)
    {
        var due = message.Part("wakeAt");
        return due.ValueKind == JsonValueKind.Number && due.TryGetInt64(out var at) && at > 0
            ? Math.Clamp(at - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), 1, int.MaxValue) : Timeout.Infinite;
    }
    void Ui(Action fn)
    {
        if (exit || !IsHandleCreated) return;
        try { BeginInvoke((Action)(() => { if (!exit) fn(); })); } catch (InvalidOperationException) { }
    }
    public void Wake() => Ui(() => { ShowInTaskbar = true; Opacity = 1; Show(); WindowState = FormWindowState.Normal; Activate(); });
    void Quit() { exit = true; Close(); }
    void StopSpeech()
    {
        speechLife?.Cancel();
        speechLife?.Dispose();
        speechLife = null;
        speech.Dispose();
    }

    async Task PrepareSpeech(string request, string voice, string pool)
    {
        var ct = (speechLife ??= new CancellationTokenSource()).Token;
        var status = "Не найдена библиотека tts-twitch";
        if (speech.Exists)
        {
            try
            {
                await speech.WarmAsync(voice, ct, pool);
                status = "Голос готов";
            }
            catch (Exception) { status = "Не удалось подготовить голос. Проверьте модель."; }
        }
        if (!exit && !ct.IsCancellationRequested)
            Post(main, new { op = "voiceReady", request, text = status });
    }
    void Fail(string why)
    {
        Failed = true;
        if (smoke) File.WriteAllText(profile.FilePath("result"), JsonSerializer.Serialize(new { error = why, traces }));
        else MessageBox.Show(this, why, "Аметист");
        Quit();
    }
    async Task Initialize()
    {
        try
        {
            if (smoke) _ = Watchdog();
            environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(profile.Root, "Browser"));
            await Prepare(main, "index.html", "main");
            if (startHidden && !smoke) { Hide(); Opacity = 1; ShowInTaskbar = true; }
        }
        catch (Exception ex) { if (!exit) Fail("Для окна нужен WebView2. " + ex.GetType().Name); }
    }
    async Task Watchdog()
    {
        await Task.Delay(25000);
        if (!exit) Fail("Timeout");
    }
    void Counts() => Post(main, new { op = "counts", outputs = server.Receivers, docks = server.Docks,
        video = server.WatchReceiver, videoClient = server.ReadyVideoClient, videoClips = server.VideoClips });
    static void Post(WebView2? view, object message) => Raw(view, JsonSerializer.Serialize(message));
    static void Raw(WebView2? view, string data)
    {
        if (view != null && !view.IsDisposed && view.CoreWebView2 != null)
            try { view.CoreWebView2.PostWebMessageAsJson(data); } catch (InvalidOperationException) { }
    }
    async Task Prepare(WebView2 view, string path, string role)
    {
        view.DefaultBackgroundColor = BackColor;
        await view.EnsureCoreWebView2Async(environment);
        if (exit || view.IsDisposed) return;
        string url = server.Origin + "/" + path;
        var core = view.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.NavigationStarting += (_, e) => { if (e.Uri != url) e.Cancel = true; };
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        core.WebMessageReceived += async (_, e) =>
        {
            if (exit || e.Source != url) return;
            try { await Receive(role, JsonSerializer.Deserialize<JsonElement>(e.WebMessageAsJson)); }
            catch (OperationCanceledException) { }
            catch (Exception ex)
            {
                if (smoke && !exit) Fail(role + " " + ex.GetType().Name);
                else Post(main, new { op = "problem", text = "Действие не выполнено · " + ex.GetType().Name });
            }
        };
        core.Navigate(url);
    }
    async Task Receive(string role, JsonElement msg)
    {
        string S(string key) => msg.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : "";
        string VoiceDevice() => S("device") switch { "cpu_fast" => "cpu_fast", "cuda" => "cuda", _ => "cpu" };
        var op = S("op");
        if (smoke) traces.Enqueue(role + "." + op);
        if (op == "moderationLogin")
        {
            if (smoke || links.ChatChannel == "") return;
            if (role == "chat") Wake();
            Post(main, new { op });
            return;
        }
        if (op == "moderate")
        {
            var target = role == "chat" ? chatView : main;
            var request = S("request");
            if (target == null || target.IsDisposed || smoke || !Guid.TryParseExact(request, "D", out _)) return;
            var (ok, text) = await links.Moderate(msg);
            if (!exit) Post(target, new { op = "moderationResult", request, ok, text });
            return;
        }
        if (op == "viewer")
        {
            var target = role == "chat" ? chatView : main;
            var details = smoke ? null : await links.Viewer(S("userId"));
            if (!exit) Post(target, new { op = "viewer", request = S("request"), details });
            return;
        }
        if (op == "twitchCard")
        {
            if (!smoke) links.OpenCard(S("login"));
            return;
        }
        if (op == "twitchChat")
        {
            var target = role == "chat" ? chatView : main;
            if (target == null || target.IsDisposed || smoke) return;
            var login = links.ChatChannel;
            if (login == "") login = profile.Read("profile").Str("login").Trim().ToLowerInvariant();
            if (!Services.ValidLogin().IsMatch(login))
                Post(target, new { op = "twitchChatError", text = "Укажите логин канала Twitch в «Настройках»." });
            else
            {
                try { TwitchChat.Open(login); }
                catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException or IOException)
                {
                    Post(target, new { op = "twitchChatError", text = "Не удалось открыть Twitch. Проверьте браузер по умолчанию в Windows." });
                }
            }
            return;
        }
        if (role == "chat")
        {
            if (op == "ready")
            {
                chatReady = true;
                if (chatState != null) Raw(chatView, chatState);
                Post(chatView, new { op = "pinned", value = chat?.TopMost ?? false });
            }
            if (op == "rendered" && chatReady && chat is { Visible: false })
            {
                chat.Show();
                if (smoke) Post(main, new { op = "chat-ready" });
            }
            if (op == "pin" && chat != null) chat.TopMost = msg.GetProperty("value").GetBoolean();
            if (op == "chatAction") Post(main, msg);
            return;
        }
        switch (op)
        {
            case "ready":
                if (!smoke) await LocateCat();
                if (exit) break;
                loaded = true;
                Post(main, new { op = "init", data = profile.Read("profile"), cat = Path.GetFileName(catPath),
                    legacyAlerts = smoke ? null : LegacyAlerts.ForDesktop(profile),
                    smoke, root, rules = smoke ? null : library.Rules(), followFile = !smoke && followSound.Available });
                if (!smoke) _ = CheckUpdates();
                Counts(); break;
            case "checkUpdates": await CheckUpdates(); break;
            case "legacyAlertImage":
                if (!smoke) Post(main, LegacyAlerts.ImageForDesktop(profile, S("file")));
                break;
            case "configure":
                if (!smoke)
                {
                    links.Configure(msg);
                    daSession.Configure(msg.Yes("live") && msg.Part("enabled").Yes("da") && msg.Yes("daWidget"), library, profile.Root);
                    if (msg.Yes("live") && msg.Part("enabled").Yes("pets")) await pets.WarmAsync(S("login"));
                    else pets.Dispose();
                }
                break;
            case "authorize": if (!smoke) links.Login(msg); break;
            case "postChat": if (!smoke) await links.PostChat(S("text")); break;
            case "spotify": if (!smoke) await links.SpotifyPlayer(S("action")); break;
            case "video":
                if (smoke) break;
                var action = S("action");
                if (action is "watch" or "start" or "stop")
                {
                    watch?.Dispose();
                    watch = null;
                }
                if (action == "watch")
                {
                    watch = new WatchPlayer(server, profile.Root, msg, state => Post(main, state));
                    await watch.Start();
                    break;
                }
                if (action == "show") { watch?.Show(); break; }
                if (action == "clip") watch?.Clip(S("id"), msg.Yes("showClip"));
                if (action == "level") watch?.Level(msg.Num("local"), msg.Num("volume"));
                if (action is "pause" or "resume") watch?.Pause(action == "pause");
                if (action is "start" or "stop" or "pause" or "resume" or "level" or "clip") server.Video(msg.GetRawText());
                break;
            case "openYouTube":
                if (!smoke)
                {
                    try { links.OpenVideo(S("video")); }
                    catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException or IOException)
                    {
                        Post(main, new { op = "problem", text = "Не удалось открыть YouTube. Проверьте браузер по умолчанию в Windows." });
                    }
                }
                break;
            case "track": server.Track(msg.GetProperty("track").GetRawText()); break;
            case "score":
                server.Score(msg.Part("sources"), msg.Part("control"));
                // Wake the owner even when the WebView is hidden in the tray.
                scoreWake.Change(ScoreDelay(msg), Timeout.Infinite);
                break;
            case "scoreSound":
                if (!smoke && !scoreSignal.Play(server, msg))
                    Post(main, new { op = "notice", text = "Сигнал таймера · источник «Оверлей» не подключён" });
                break;
            case "scoreLayout":
                if (smoke) break;
                using (var dialog = new SaveFileDialog { Title = "Сохранить отдельную коллекцию для OBS",
                    FileName = "Amethyst-Overlay.json", DefaultExt = "json", Filter = "Коллекция сцен OBS|*.json" })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) break;
                    using var layout = typeof(Desktop).Assembly.GetManifestResourceStream("Amethyst-Overlay.json")
                        ?? throw new InvalidDataException();
                    using var file = dialog.OpenFile();
                    layout.CopyTo(file);
                    Post(main, new { op = "notice", text = "Коллекция сохранена. Импортируйте её через «Коллекция сцен» в OBS." });
                }
                break;
            case "videoInfo":
                if (!smoke && await links.VideoInfo(S("video")) is { } videoInfo) Post(main, videoInfo);
                break;
            case "chooseRoot":
                if (smoke || profile.Read("profile").Yes("live")) break;
                using (var dialog = new FolderBrowserDialog { Description = "Общая папка со stream-panel, tts-twitch и music-requests", UseDescriptionForTitle = true })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) break;
                    var folder = dialog.SelectedPath;
                    if (Path.GetFileName(folder).Equals("stream-panel", StringComparison.OrdinalIgnoreCase)) folder = Path.GetDirectoryName(folder)!;
                    if (!new[] { "stream-panel", "tts-twitch", "music-requests", "reward-audio-overlay" }.Any(k => Directory.Exists(Path.Combine(folder, k))))
                    {
                        Post(main, new { op = "notice", text = "В выбранной папке нет модулей старой панели" }); break;
                    }
                    root = folder; profile.Save("native", JsonSerializer.Serialize(new { cat = catPath, root }));
                    links.Dispose(); StopSpeech();
                    library = new Library(root, profile);
                    links = new Connections(profile, library, m => Post(main, m));
                    speech = new Speech(root, profile.Root);
                    Post(main, new { op = "library", root, rules = library.Rules() });
                }
                break;
            case "save":
                profile.Save("profile", msg.GetProperty("data").GetRawText());
                closeToTray = msg.Part("data").Yes("closeToTray"); break;
            case "hide": Hide(); break;
            case "exit": Quit(); break;
            case "chatWindow": await OpenChat(); break;
            case "chatState":
                chatState = msg.GetRawText();
                if (chatReady) Raw(chatView, chatState);
                if (!checkedChatRestore)
                {
                    checkedChatRestore = true;
                    if (RestoreChat(ChatSettings(), msg.Yes("enabled"))) await OpenChat(true);
                }
                break;
            case "closeChat": chat?.Close(); break;
            case "pets":
                if (!smoke && Services.ValidLogin().IsMatch(S("channel")))
                    await pets.ShowAsync(S("channel"), new Rectangle(msg.Num("x"), msg.Num("y"), msg.Num("w"), msg.Num("h")));
                break;
            case "petsHide": pets.Hide(); break;
            case "petsDispose": pets.Dispose(); break;
            case "petsReload": pets.Reload(); break;
            case "petsHome": pets.Home(); break;
            case "publish":
                server.Publish(msg.GetProperty("view").GetRawText(), msg.GetProperty("overlay").GetRawText());
                var waiting = msg.Part("petMusicWaiting");
                pets.MusicWaiting(waiting.ValueKind == JsonValueKind.Number && waiting.TryGetInt32(out var count) ? count : null);
                break;
            case "pair": server.Approve(S("id"), msg.GetProperty("accept").GetBoolean()); break;
            case "findCat":
                if (smoke) break;
                await LocateCat();
                CatState(cat.Status(catPath), quiet: true);
                break;
            case "chooseCat":
                if (smoke) break;
                // Open modal dialogs after the WebView2 callback has returned.
                await Task.Yield();
                if (exit) break;
                using (var dialog = new OpenFileDialog
                {
                    Title = "Выберите BongoCat с Гардеробом", Filter = "BongoCat|BongoCat.exe",
                    RestoreDirectory = true, AddToRecent = false
                })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) break;
                    if (!CatLocator.IsInstalled(dialog.FileName)) { CatState("Выберите локальный BongoCat.exe с папкой resources/models"); break; }
                    catRequest++;
                    catPath = dialog.FileName;
                    profile.Save("native", JsonSerializer.Serialize(new { cat = catPath, root }));
                    CatState(cat.Status(catPath));
                }
                break;
            case "startCat":
                if (smoke) break;
                var request = catRequest;
                await LocateCat();
                if (!exit && request == catRequest) CatState(await cat.StartAsync(catPath));
                break;
            case "stopCat":
                if (smoke) break;
                catRequest++;
                CatState(cat.Stop() ? "Управление BongoCat выключено" : CatSession.CloseManually);
                break;
            case "cancel": if (jobs.TryGetValue(S("key"), out var job)) job.Cancel(); break;
            case "check":
            case "emotes":
                if (!smoke) await Check(S("key"), S("channel"), S("id"), op == "emotes");
                break;
            case "voices":
                if (!smoke) try { Post(main, new { op = "voices", voices = (await speech.Run()).GetProperty("voices") }); }
                    catch { Post(main, new { op = "notice", text = "Не удалось загрузить голоса. Проверьте папку tts-twitch и модели." }); }
                break;
            case "warmVoice":
                if (!smoke)
                {
                    speech.SetDevice(VoiceDevice());
                    await PrepareSpeech(S("request"), S("voice"), S("pool"));
                }
                break;
            case "stopVoice": StopSpeech(); break;
            case "importFollowSound":
            case "clearFollowSound":
                if (!smoke) await UpdateFollowFile(op == "clearFollowSound");
                break;
            case "followSound":
            case "dxVoice":
            case "daAudio":
                if (!smoke) await PlayAlertAudio(S("id"), msg, op);
                break;
            case "voice":
                var id = S("id");
                playing = id;
                string sentence = S("text");
                try
                {
                    if (sentence.Length is < 1 or > 500) throw new InvalidDataException();
                    speech.SetDevice(VoiceDevice());
                    await ReadVoice(id, sentence, S("voice"), S("name"), S("pool"), msg);
                }
                catch
                {
                    if (playing != id || exit) return;
                    StopAudio();
                    server.StopOutput();
                    Post(main, new { op = "blocked", id, text = speech.Exists ? "Озвучка пропущена. Проверьте фильтр, устройство и модель." : "Не найдена папка с голосами tts-twitch" });
                }
                break;
            case "clip":
                if (smoke) break;
                playing = S("id");
                try
                {
                    var clip = library.Clip();
                    var clipMime = Path.GetExtension(clip).ToLowerInvariant() switch { ".wav" => "wav", ".mp3" => "mpeg", _ => "mp4" };
                    var bytes = await File.ReadAllBytesAsync(clip);
                    if (playing == S("id")) Play(playing, bytes, clipMime, msg, clip);
                }
                catch { Post(main, new { op = "blocked", id = S("id"), text = "Не удалось открыть аудионаграду" }); }
                break;
            case "local":
                if (smoke) break;
                using (var dialog = new OpenFileDialog { Title = "Добавить локальную запись", Filter = "Аудио|*.wav;*.mp3;*.m4a" })
                {
                    if (dialog.ShowDialog(this) != DialogResult.OK) { Post(main, new { op = "cancelled", id = S("id") }); break; }
                    try
                    {
                        var info = new FileInfo(dialog.FileName);
                        if (info.Length > 16 * 1024 * 1024) { Post(main, new { op = "blocked", id = S("id"), text = "Для этой сборки выберите аудио до 16 МБ" }); break; }
                        var mime = info.Extension.ToLowerInvariant() switch { ".wav" => "wav", ".mp3" => "mpeg", ".m4a" => "mp4", _ => throw new InvalidDataException() };
                        playing = S("id");
                        var data = await File.ReadAllBytesAsync(info.FullName);
                        if (playing == S("id")) Play(playing, data, mime, msg, info.FullName);
                    }
                    catch { Post(main, new { op = "blocked", id = S("id"), text = "Не удалось открыть запись" }); }
                }
                break;
            case "stop":
                playing = null; StopAudio();
                server.StopOutput();
                break;
            case "levels":
                if (alertDownload != null)
                    alertLevels = JsonSerializer.SerializeToElement(new { local = msg.Num("local"), obs = msg.Num("obs"), live = alertLevels.Yes("live") });
                if (volume != null) volume.Volume = Math.Clamp(msg.GetProperty("local").GetInt32(), 0, 100) / 100f;
                server.Output(msg.GetRawText());
                break;
            case "smoke":
                if (smoke && chatReady && !smokePlaying)
                {
                    smokePlaying = true;
                    focus = GetForegroundWindow();
                    focusWatch = new System.Threading.Timer(_ => { if (GetForegroundWindow() != focus) changedFocus = true; }, null, 0, 15);
                    Play("smoke", TestWave(), "wav", msg);
                }
                break;
        }
    }
    async Task LocateCat()
    {
        var previous = catPath;
        if (CatLocator.IsInstalled(previous)) return;
        var lookup = catLookup ??= Task.Run(() => CatLocator.Find(previous));
        try
        {
            var path = await lookup;
            if (catPath == previous) catPath = path;
        }
        finally { if (catLookup == lookup) catLookup = null; }
    }

    void CatState(string text, bool quiet = false)
    {
        if (!exit) Post(main, new { op = "cat", name = Path.GetFileName(catPath), text, quiet });
    }

    string AudioStatus()
    {
        try { return "Готово · " + Path.GetFileName(library.Clip()); }
        catch { return "Аудиофайл не найден"; }
    }
    async Task Check(string key, string channel, string id, bool emotes)
    {
        if (jobs.TryGetValue(key, out var old)) old.Cancel();
        using var stop = new CancellationTokenSource();
        jobs[key] = stop;
        try
        {
            if (emotes)
            {
                var set = await Services.Emotes(channel, stop.Token);
                if (!stop.IsCancellationRequested) Post(main, new { op = "emotes", key, set, id });
            }
            else if (key == "cat")
            {
                await LocateCat();
                if (!exit && !stop.IsCancellationRequested)
                    Post(main, new { op = "checked", key, name = Path.GetFileName(catPath), text = cat.Status(catPath), id });
            }
            else
            {
                if (links.Check(key)) return;
                string text = key == "audio" ? AudioStatus() : key == "tts" ? (speech.Exists ? "Библиотека установлена" : "Укажите папку с tts-twitch") : await Services.Probe(key, channel, stop.Token);
                if (!stop.IsCancellationRequested) Post(main, new { op = "checked", key, text, id });
            }
        }
        catch (Exception) when (!stop.IsCancellationRequested)
        {
            Post(main, new { op = "checked", key, text = "Нет ответа", id });
        }
        finally { if (jobs.GetValueOrDefault(key) == stop) jobs.Remove(key); }
    }
    static byte[] TestWave()
    {
        using var s = new MemoryStream(); using var w = new BinaryWriter(s);
        w.Write("RIFF"u8); w.Write(16036); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1);
        w.Write((short)1); w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16);
        w.Write("data"u8); w.Write(16000); w.Write(new byte[16000]);
        return s.ToArray();
    }
    async Task UpdateFollowFile(bool clear)
    {
        bool imported = false, cleared = false;
        string? text = null;
        try
        {
            if (clear)
            {
                followSound.Clear();
                cleared = true;
            }
            else
            {
                // Let WebView2 finish dispatching before opening a modal Windows dialog.
                await Task.Yield();
                if (exit) return;
                using var dialog = new OpenFileDialog
                {
                    Title = "Звук нового фолловера",
                    Filter = "Звук до 8 МБ (WAV, MP3, M4A)|*.wav;*.mp3;*.m4a",
                    RestoreDirectory = true,
                    AddToRecent = false
                };
                if (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    await followSound.ImportAsync(dialog.FileName);
                    imported = true;
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (InvalidDataException) { text = "Выберите аудиофайл WAV, MP3 или M4A до 8 МБ."; }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or
            NotSupportedException or System.Runtime.InteropServices.COMException or System.ComponentModel.Win32Exception)
        {
            text = clear ? "Не удалось удалить копию звука фолловера." : "Не удалось прочитать или сохранить звук фолловера.";
        }
        if (!exit) Post(main, new { op = "followFile", available = followSound.Available, imported, cleared, text });
    }

    async Task PlayAlertAudio(string id, JsonElement msg, string op)
    {
        alertDownload?.Cancel();
        using var request = new CancellationTokenSource();
        alertDownload = request;
        alertLevels = msg;
        playing = id;
        try
        {
            var wav = op switch
            {
                "daAudio" => await daSession.LoadAsync(msg.Str("clipRef"), request.Token),
                "dxVoice" => await links.LoadDonateXVoice(msg.Str("voiceRef"), request.Token),
                "followSound" when msg.Str("source") == "file" => await followSound.LoadAsync(request.Token),
                "followSound" when msg.Str("source") == "chime" => FollowSound.Chime(),
                _ => throw new InvalidDataException()
            };
            if (request.IsCancellationRequested || playing != id || exit) return;
            alertDownload = null;
            Play(id, wav, "wav", alertLevels);
        }
        catch (Exception ex)
        {
            if (request.IsCancellationRequested || playing != id || exit) return;
            var provider = op == "daAudio" ? "DonationAlerts" : "DonateX";
            var text = ex switch
            {
                _ when op == "followSound" => "Не удалось воспроизвести звук фолловера. Проверьте выбранный звук.",
                KeyNotFoundException => $"Запись {provider} недоступна в этом сеансе. Повторите оповещение из кабинета.",
                HttpRequestException { StatusCode: { } status } => $"Не удалось получить запись {provider} (HTTP {(int)status}).",
                HttpRequestException or OperationCanceledException => $"Не удалось загрузить запись {provider}.",
                _ => $"Не удалось воспроизвести запись {provider}."
            };
            Post(main, new { op = "blocked", id, text });
        }
        finally { if (alertDownload == request) alertDownload = null; }
    }
    void StopAudio()
    {
        readingVoice?.Cancel();
        alertDownload?.Cancel();
        var old = output; output = null;
        old?.Stop(); old?.Dispose();
        stream?.Dispose(); stream = null; volume = null;
    }
    async Task ReadVoice(string id, string text, string voice, string name, string pool, JsonElement msg)
    {
        StopAudio();
        using var cancel = new CancellationTokenSource();
        readingVoice = cancel;
        var local = Math.Clamp(msg.Num("local"), 0, 100);
        var obs = Math.Clamp(msg.Num("obs"), 0, 100);
        SpeechBuffer? buffer = null;
        var started = false;
        var toObs = false;
        void TakeFrame(byte[] frame)
        {
            if (exit || playing != id || cancel.IsCancellationRequested) return;
            buffer ??= new SpeechBuffer();
            buffer.Add(frame);
            if (!started)
            {
                started = true;
                if (obs > 0)
                {
                    toObs = server.Output(JsonSerializer.Serialize(new { op = "pcmStart", id, volume = obs }));
                    if (!toObs) Post(main, new { op = "notice", text = "Звуковой источник OBS не подключён" });
                }
                if (local > 0 || msg.Yes("live")) StartOutput(id, buffer.ToSampleProvider(), local, 80);
            }
            if (toObs) server.Output(JsonSerializer.Serialize(new { op = "pcm", id, pcm = Convert.ToBase64String(frame) }));
        }
        using var first = new MemoryStream();
        void Accept(byte[] frame)
        {
            if (!started)
            {
                first.Write(frame);
                if (first.Length < SpeechBuffer.PreRollBytes) return;
                var start = SpeechBuffer.TrimStart(first.ToArray());
                if (start == null) return;
                frame = start;
                first.SetLength(0);
            }
            TakeFrame(frame);
        }
        JsonElement result;
        try
        {
            result = await speech.StreamAsync(text, voice, name, frame =>
            {
                cancel.Token.ThrowIfCancellationRequested();
                if (InvokeRequired) Invoke(() => Accept(frame));
                else Accept(frame);
            }, cancel.Token, pool);
        }
        finally
        {
            if (readingVoice == cancel) readingVoice = null;
        }
        if (playing != id || exit || cancel.IsCancellationRequested) return;
        if (result.TryGetProperty("wav", out var wav))
        {
            Play(id, wav.GetBytesFromBase64(), "wav", msg);
            return;
        }
        if (!result.Yes("done")) throw new InvalidDataException();
        if (first.Length > 0) TakeFrame(first.ToArray());
        buffer?.Complete();
        if (toObs) server.Output(JsonSerializer.Serialize(new { op = "pcmEnd", id }));
        if (local == 0 && !msg.Yes("live")) Post(main, new { op = "sent", id });
    }

    void Play(string id, byte[] data, string mime, JsonElement msg, string? path = null)
    {
        StopAudio();
        var local = smoke ? 0 : Math.Clamp(msg.GetProperty("local").GetInt32(), 0, 100);
        var obs = smoke ? 0 : Math.Clamp(msg.GetProperty("obs").GetInt32(), 0, 100);
        if (obs > 0)
        {
            var url = "data:audio/" + mime + ";base64," + Convert.ToBase64String(data);
            if (!server.Output(JsonSerializer.Serialize(new { op = "play", id, url, volume = obs })))
                Post(main, new { op = "notice", text = "Звуковой источник OBS не подключён" });
        }
        if (local == 0 && !smoke && !msg.Yes("live")) { Post(main, new { op = "sent", id }); return; }
        stream = path == null ? new WaveFileReader(new MemoryStream(data)) : new AudioFileReader(path);
        StartOutput(id, stream.ToSampleProvider(), local, 120);
    }
    void StartOutput(string id, ISampleProvider samples, int local, int latency)
    {
        volume = new VolumeSampleProvider(samples) { Volume = local / 100f };
        var instance = output = new WaveOutEvent { DesiredLatency = latency };
        instance.Init(volume);
        instance.PlaybackStopped += (_, e) => Ui(() =>
        {
            if (output != instance) return;
            StopAudio();
            Post(main, new { op = e.Exception == null ? "ended" : "blocked", id });
            if (smoke)
            {
                if (e.Exception != null) { Fail(e.Exception.GetType().Name); return; }
                focusWatch?.Dispose();
                var unchanged = !changedFocus && focus == GetForegroundWindow();
                traces.Enqueue("audio.ended");
                var ids = environment!.GetProcessInfos().Select(p => p.ProcessId).Distinct();
                long webPrivate = 0;
                foreach (var pid in ids)
                {
                    try { using var child = Process.GetProcessById(pid); webPrivate += child.PrivateMemorySize64; }
                    catch (ArgumentException) { }
                }
                using var process = Process.GetCurrentProcess();
                closeToTray = true;
                Close();
                if (exit || Visible) { Failed = true; if (!exit) Fail("close to tray"); return; }
                traces.Enqueue("close.hidden");
                closeToTray = false;
                Close();
                if (!exit) { Fail("close did not exit"); return; }
                traces.Enqueue("close.exited");
                File.WriteAllText(profile.FilePath("result"), JsonSerializer.Serialize(new { success = true, focusUnchanged = unchanged, ms = lifetime.ElapsedMilliseconds, workingSet = Environment.WorkingSet, appPrivate = process.PrivateMemorySize64, webPrivate, traces }));
            }
        });
        instance.Play();
        if (smoke) traces.Enqueue("audio.started");
        Post(main, new { op = "playing", id });
    }
    JsonElement ChatSettings()
    {
        try { return profile.Read("chat-window"); }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException) { return default; }
    }
    public static bool RestoreChat(JsonElement saved, bool enabled) =>
        enabled && (saved.Part("open").ValueKind == JsonValueKind.Undefined ? saved.Yes("pin") : saved.Yes("open"));
    async Task OpenChat(bool restoring = false)
    {
        if (chat != null) { if (!chat.Visible || chat.ContainsFocus) return; if (chat.WindowState == FormWindowState.Minimized) chat.WindowState = FormWindowState.Normal; chat.Activate(); return; }
        if (smoke) traces.Enqueue(restoring ? "chat.restore" : "chat.open");
        var form = new ChatForm(smoke || restoring) { Text = "Чат · Аметист", Size = new Size(450, 780), MinimumSize = new Size(295, 380), BackColor = BackColor, Icon = Icon };
        if (smoke) { form.Opacity = 0; form.ShowInTaskbar = false; }
        var b = ChatSettings();
        if (b.Num("w") > 0 && b.Num("h") > 0)
        {
            var rect = new Rectangle(b.Num("x"), b.Num("y"), b.Num("w"), b.Num("h"));
            var area = Screen.FromRectangle(rect).WorkingArea;
            rect.Width = Math.Clamp(rect.Width, 295, area.Width); rect.Height = Math.Clamp(rect.Height, 380, area.Height);
            rect.X = Math.Clamp(rect.X, area.Left, area.Right - rect.Width); rect.Y = Math.Clamp(rect.Y, area.Top, area.Bottom - rect.Height);
            form.StartPosition = FormStartPosition.Manual; form.Bounds = rect;
            if (b.Yes("max")) form.WindowState = FormWindowState.Maximized;
            form.TopMost = b.Yes("pin");
        }
        chat = form; chatView = new WebView2 { Dock = DockStyle.Fill }; form.Controls.Add(chatView);
        form.FormClosing += (_, e) =>
        {
            var r = form.WindowState == FormWindowState.Normal ? form.Bounds : form.RestoreBounds;
            bool open = exit || e.CloseReason == CloseReason.WindowsShutDown;
            try { profile.Save("chat-window", JsonSerializer.Serialize(new { open, x = r.X, y = r.Y, w = r.Width, h = r.Height, max = form.WindowState == FormWindowState.Maximized, pin = form.TopMost })); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        };
        form.FormClosed += (_, _) =>
        {
            chat = null; chatView = null; chatReady = false;
        };
        _ = form.Handle;
        _ = chatView.Handle;
        try { await Prepare(chatView, "chat.html", "chat"); }
        catch
        {
            form.Dispose(); chat = null; chatView = null; chatReady = false; throw;
        }
    }
}

static class Browser
{
    public static void Open(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != "https" ||
            uri.Host is not ("kopch02.ru" or "dev.twitch.tv" or "pets.kopch02.ru" or "www.twitch.tv" or "id.twitch.tv" or "accounts.spotify.com" or "www.donationalerts.com" or "donatex.gg" or "www.youtube.com")) throw new InvalidDataException();
        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true })?.Dispose();
    }
}
