using Amethyst;
using System.Text.Json;
using System.Windows.Forms;

static class ChatWindow
{
    public static void Check()
    {
        Exception? error = null;
        var thread = new Thread(() =>
        {
            try
            {
                Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var p = new Profile(Path.Combine(Environment.CurrentDirectory, "artifacts", "native-test", Guid.NewGuid().ToString("N")));
                void Launch(bool restore, bool closeChat)
                {
                    var server = new LocalServer(0);
                    server.Start().GetAwaiter().GetResult();
                    try
                    {
                        using var desktop = new Desktop(server, p, smoke: true);
                        using var timer = new System.Windows.Forms.Timer { Interval = 40 };
                        bool seen = false, pinned = false;
                        timer.Tick += (_, _) =>
                        {
                            var chat = Application.OpenForms.Cast<Form>().SingleOrDefault(f => f.Text == "Чат · Аметист");
                            if (chat == null || !chat.Visible || seen) return;
                            seen = true;
                            pinned = chat.TopMost;
                            if (!restore) chat.TopMost = true;
                            if (closeChat) chat.Close();
                        };
                        timer.Start();
                        Application.Run(desktop);
                        var saved = p.Read("chat-window");
                        var result = p.Read("result");
                        var traces = result.GetProperty("traces").EnumerateArray().Select(e => e.GetString()).ToArray();
                        if (!seen || desktop.Failed || !saved.GetProperty("pin").GetBoolean() ||
                            saved.GetProperty("open").GetBoolean() == closeChat || restore && !pinned ||
                            traces.Count(x => x is "chat.open" or "chat.restore") != 1 ||
                            !traces.Contains(restore ? "chat.restore" : "chat.open"))
                            throw new Exception("Unexpected chat window state");
                    }
                    finally { server.DisposeAsync().AsTask().GetAwaiter().GetResult(); }
                }
                Launch(false, false);
                Launch(true, true);
                Launch(false, false);
            }
            catch (Exception ex) { error = ex; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (error != null) throw error;
        Console.WriteLine("OK 3 desktop launches: restore one pinned window, explicit close suppresses restoration");
    }
}
