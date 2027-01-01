using System.Net;
using System.Text.Json;
using Amethyst;

// Each scenario owns an isolated session. No real Spotify requests or user profile.
static class SpotifyResumeTests
{
    enum Ack { Empty, Text, Unreadable, Lost, Denied, Delayed }

    sealed class UnreadableBody : HttpContent
    {
        public bool Read;
        protected override bool TryComputeLength(out long length) { length = 0; return false; }
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context)
        {
            Read = true;
            throw new IOException("Command body must never be read");
        }
    }

    sealed class Player : HttpMessageHandler
    {
        public const string Id = "my/device+1";
        public string Track = "first", Device = Id;
        public bool Playing = true, OtherActive, Restricted;
        public int Stale, Position = 32000;
        public Ack Acknowledgement;
        public readonly TaskCompletionSource<HttpResponseMessage> PendingPause = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool RejectPlay;
        public readonly List<UnreadableBody> Bodies = [];
        public readonly List<string> Notices = [];
        public int Empty, Partial, Reads, Dropped, Plays, Pauses, FailReads, FailPlay, DeviceReads;
        public Action? OnPlay;

        static HttpResponseMessage Reply(object data) =>
            new(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(data)) };
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            var uri = req.RequestUri!;
            if (uri.Host != "api.spotify.com") throw new Exception("Unexpected host");
            if (uri.AbsolutePath == "/v1/me/player/devices")
            {
                DeviceReads++;
                return Task.FromResult(Reply(new { devices = new[] {
                    new { id = Id, is_active = false, is_restricted = Restricted },
                    new { id = "other", is_active = OtherActive, is_restricted = false }
                }}));
            }
            if (uri.AbsolutePath == "/v1/me/player")
            {
                Reads++;
                if (FailReads > 0) { FailReads--; return Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)); }
                if (Empty > 0) { Empty--; return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NoContent)); }
                if (Partial > 0)
                {
                    Partial--;
                    return Task.FromResult(Reply(new { is_playing = false, device = new { id = Device }, item = (object?)null }));
                }
                var now = Playing || Stale > 0;
                if (Stale > 0) Stale--;
                return Task.FromResult(Reply(new { is_playing = now, progress_ms = Position,
                    device = new { id = Device, is_active = true, is_restricted = Restricted },
                    item = new { name = Track, uri = "spotify:track:" + Track } }));
            }
            if (req.Method != HttpMethod.Put || uri.Query != "?device_id=my%2Fdevice%2B1" || req.Content != null)
                throw new Exception("A resume must target only the original player and preserve its playlist");
            if (uri.AbsolutePath == "/v1/me/player/pause")
            {
                Pauses++;
                if (Acknowledgement == Ack.Denied)
                    return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden) { Content = new StringContent("private-error") });
                Playing = false;
                if (Acknowledgement == Ack.Lost) throw new HttpRequestException("Missing response");
                if (Acknowledgement == Ack.Delayed) return PendingPause.Task.WaitAsync(ct);
            }
            else if (uri.AbsolutePath == "/v1/me/player/play")
            {
                Plays++;
                OnPlay?.Invoke();
                if (RejectPlay) return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden));
                if (FailPlay > 0) { FailPlay--; return Task.FromResult(new HttpResponseMessage(HttpStatusCode.BadGateway)); }
                if (Dropped > 0) Dropped--;
                else Playing = true;
            }
            else throw new Exception("Unexpected Spotify command");
            if (Acknowledgement == Ack.Unreadable)
            {
                Bodies.Add(new UnreadableBody());
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = Bodies.Last() });
            }
            if (Acknowledgement == Ack.Text)
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("opaque-acknowledgement") });
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NoContent));
        }
    }

    static void Check(bool ok, string description)
    {
        if (!ok) throw new Exception(description);
        Console.WriteLine("OK " + description);
    }

    public static async Task Run(Profile root)
    {
        async Task Scenario(Func<Connections, Player, Task> test, Ack ack = Ack.Empty)
        {
            var profile = new Profile(Path.Combine(root.Root, Guid.NewGuid().ToString("N")));
            new Vault(profile).Save("spotify", new Grant(Access: "dummy"));
            using var player = new Player { Acknowledgement = ack };
            using var links = new Connections(profile, new Library(profile.Root), message => {
                var e = JsonSerializer.SerializeToElement(message);
                if (e.GetProperty("op").GetString() == "notice") player.Notices.Add(e.GetProperty("text").GetString()!);
            }, player);
            links.Configure(JsonSerializer.SerializeToElement(new { live = true, enabled = new { spotify = true } }));
            var pausing = links.SpotifyPlayer("duck");
            if (ack == Ack.Delayed)
            {
                var skipping = links.SpotifyPlayer("restore");
                if (skipping.IsCompleted || player.Plays != 0) throw new Exception("Skipped before pause acknowledgement");
                player.PendingPause.SetResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("OK") });
                await skipping.WaitAsync(TimeSpan.FromSeconds(4));
            }
            await pausing;
            if (player.Pauses != 1) throw new Exception("Missing initial pause");
            await test(links, player);
        }
        await Task.WhenAll(
            Scenario((links, p) => {
                Check(p.Playing && p.Plays == 1, "skip during a pending pause waits for its acknowledgement and resumes once");
                return Task.CompletedTask;
            }, Ack.Delayed),
            Scenario(async (links, p) => {
                p.RejectPlay = true;
                await links.SpotifyPlayer("restore");
                Check(!p.Playing && p.Plays == 1 && p.Notices.Single().Contains("403"),
                    "a rejected resume reports HTTP status without repeated commands");
            }),
            Scenario(async (links, p) => {
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1 && p.Notices.Count == 0,
                    "an opaque 200 acknowledgement preserves pause and resume as in music-requests");
            }, Ack.Text),
            Scenario(async (links, p) => {
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1 && p.Bodies.Count == 2 && p.Bodies.All(b => !b.Read),
                    "pause and play finish on headers even if the body stream is broken");
            }, Ack.Unreadable),
            Scenario(async (links, p) => {
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1 && p.Notices.Count == 0, "a lost pause response is confirmed on the same paused track");
            }, Ack.Lost),
            Scenario(async (links, p) => {
                p.Playing = false;
                await links.SpotifyPlayer("restore");
                Check(p.Plays == 0 && p.Notices.Single().Contains("403") && !p.Notices.Single().Contains("private-error"),
                    "rejected pause reports HTTP code without response content and never triggers play");
            }, Ack.Denied),
            Scenario(async (links, p) => {
                p.Stale = 2;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1, "two stale playing reports at the same position do not swallow a skip");
            }),
            Scenario(async (links, p) => {
                p.Playing = true;
                var restoring = links.SpotifyPlayer("restore");
                p.Position += 400;
                await restoring;
                Check(p.Plays == 0 && p.Notices.Count == 0, "already advancing playback needs no resume");
            }),
            Scenario(async (links, p) => {
                p.Device = "other";
                await links.SpotifyPlayer("restore");
                Check(!p.Playing && p.Plays == 0, "changed device cancels automatic resume");
            }),
            Scenario(async (links, p) => {
                await Task.Delay(2600);
                p.Stale = 1;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1, "late stale playing after a skip does not lose ownership");
            }),
            Scenario(async (links, p) => {
                p.Partial = 3;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1 && p.DeviceReads == 1, "missing item in a 200 response uses original device");
            }),
            Scenario(async (links, p) => {
                p.Empty = 1;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1, "empty Spotify state recovered without losing the paused track");
            }),
            Scenario(async (links, p) => {
                p.Empty = 3;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1 && p.DeviceReads == 1, "sleeping player resumes on the original listed device");
            }),
            Scenario(async (links, p) => {
                p.Empty = 3;
                p.OtherActive = true;
                await links.SpotifyPlayer("restore");
                Check(!p.Playing && p.Plays == 0 && p.DeviceReads == 1, "never resume on a different active player after an empty response");
            }),
            Scenario(async (links, p) => {
                await links.SpotifyPlayer("duck");
                p.Stale = 1;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1 && p.Pauses == 1, "duplicate duck and stale playing after a quick skip");
            }),
            Scenario(async (links, p) => {
                p.FailReads = 1;
                p.FailPlay = 1;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 2, "temporary status and resume failures recover");
            }),
            Scenario(async (links, p) => {
                p.Dropped = 1;
                await links.SpotifyPlayer("restore");
                int reads = p.Reads;
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 2 && p.Reads == reads, "verify acknowledged resume and never consume it twice");
            }),
            Scenario(async (links, p) => {
                p.Track = "replacement";
                await links.SpotifyPlayer("restore");
                Check(!p.Playing && p.Plays == 0, "a different song stays paused on the same device");
            }),
            Scenario(async (links, p) => {
                p.Restricted = true;
                await links.SpotifyPlayer("restore");
                Check(!p.Playing && p.Plays == 0, "do not resume a restricted player");
            }),
            Scenario(async (links, p) => {
                p.Empty = 1;
                var retry = links.SpotifyPlayer("restore");
                await links.SpotifyPlayer("pause");
                await retry;
                Check(!p.Playing && p.Plays == 0, "delayed restore respects a manual pause");
            }),
            Scenario(async (links, p) => {
                p.Empty = 1;
                var retry = links.SpotifyPlayer("restore");
                await links.SpotifyPlayer("duck");
                await retry;
                Check(!p.Playing && p.Plays == 0, "new order suppresses pending restore");
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 1, "new queue preserves original pause ownership");
            }),
            Scenario(async (links, p) => {
                p.Dropped = 1;
                p.OnPlay = () => { p.Empty = 30; p.OtherActive = true; };
                await links.SpotifyPlayer("restore");
                Check(p.Plays == 1 && !p.Playing && p.DeviceReads > 0, "another active device prevents a second resume");
            }),
            Scenario(async (links, p) => {
                p.Dropped = 1;
                p.OnPlay = () => { if (p.Plays == 1) p.Empty = 3; };
                await links.SpotifyPlayer("restore");
                Check(p.Playing && p.Plays == 2 && p.DeviceReads > 0, "retry targets the confirmed device when playback state disappears");
            })
        );
    }
}
