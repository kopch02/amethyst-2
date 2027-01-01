using Amethyst;
using System.Text.Json.Nodes;

static class LegacyChatTests
{
    static void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("OK " + name);
    }

    internal static void Run()
    {
        var temp = Directory.CreateTempSubdirectory("Amethyst-LegacyChat-");
        var folder = Directory.CreateDirectory(Path.Combine(temp.FullName, "twitch-chat"));
        var path = Path.Combine(folder.FullName, "twitch-chat-overlay.html");
        try
        {
            var data = new JsonObject();
            Check(LegacyChat.Import(temp.FullName, data) == "" && data.Count == 0, "Skip an absent legacy chat");
            File.WriteAllText(path, """
                <script>
                const CONFIG = {
                    // This is a sample, not the user's saved file.
                    channel: '#My_Channel', helixToken: 'ignore_me', botLogins: 'A_bot; @B_bot a_Bot, bad@name',
                    hideCommands: false, hideBots: true, hidePetCabinet: false, /* } */
                    bg: 'dark', bgColor: 'rgba(23, 22, 25, .68)', align: 'right', layout: 'journal',
                    font: 'Segoe UI', fontSize: 26, maxMsgs: 500, lifetime: 0,
                    badges: true, animation: false, outline: true, fadeTop: false,
                    other: {channel: 'ignore_me', text: '}; // example',},
                };
                throw new Error();
                </script>
                """);
            var report = LegacyChat.Import(temp.FullName, data);
            var look = data["looks"]!["overlay"]!;
            var filters = data["filters"]!;
            Check(data["login"]!.GetValue<string>() == "my_channel" && report.Length > 0 &&
                !report.Contains("my_channel") && !report.Contains("ignore_me") && !data.ToJsonString().Contains("ignore_me"),
                "Only approved chat fields survive and no settings values enter the report");
            Check(look["family"]!.ToString() == "Segoe UI" && look["font"]!.GetValue<int>() == 26 &&
                look["panel"]!.ToString() == "messages" && look["bg"]!.ToString() == "#171619" &&
                look["opacity"]!.GetValue<int>() == 68 && look["layout"]!.ToString() == "journal" &&
                look["align"]!.ToString() == "right" && look["limit"]!.GetValue<int>() == 150 &&
                look["lifetime"]!.GetValue<int>() == 0 && look["badges"]!.GetValue<bool>() &&
                look["outline"]!.GetValue<bool>() && !look["animate"]!.GetValue<bool>() && !look["fade"]!.GetValue<bool>(),
                "Legacy chat layout, limits, colour and animation");
            Check(data["bots"]!.ToJsonString() == """["a_bot","b_bot"]""" && filters["bots"]!.GetValue<bool>() &&
                !filters["bang"]!.GetValue<bool>() && !filters["commands"]!.GetValue<bool>() && !filters["replies"]!.GetValue<bool>(),
                "Bot list and explicit filters are normalized");
            var saved = data.ToJsonString();
            Check(LegacyChat.Import(temp.FullName, data) == "" && data.ToJsonString() == saved,
                "A second chat import leaves the new settings untouched");
            File.WriteAllText(path, """
                <script>const CONFIG= {"channel":"bad user", "font":"url(no)", "bgColor":"#F368",
                  "layout":"other", "maxMsgs":0, "lifetime":-1, "badges":"yes", "helixToken":"ignore",};</script>
                """);
            data = new JsonObject();
            LegacyChat.Import(temp.FullName, data);
            look = data["looks"]!["overlay"]!;
            Check(data.Count == 1 && look.AsObject().Count == 2 && look["bg"]!.ToString() == "#ff3366" &&
                look["opacity"]!.GetValue<int>() == 53, "Read quoted JSON and short hex alpha, skip invalid fields");
            foreach (var literal in new[] {
                "{channel: getLogin()}", "{channel:'sample'} || {channel:'other'}",
                "{channel: 'sample', invalid: ", "{helixToken:'token', bgColor:'rgba(1,2,3,200%)'}"
            })
            {
                File.WriteAllText(path, "const CONFIG = " + literal + ";");
                data = new JsonObject();
                Check(LegacyChat.Import(temp.FullName, data) == "" && data.Count == 0,
                    "Ignore expressions, malformed input or unrelated settings");
            }
        }
        finally
        {
            File.Delete(path);
            folder.Delete();
            temp.Delete();
        }
    }
}
