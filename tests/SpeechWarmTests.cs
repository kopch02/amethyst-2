using System.Diagnostics;
using System.Text.Json;
using Amethyst;

static class SpeechWarmTests
{
    static void Check(bool ok, string description)
    {
        if (!ok) throw new Exception(description);
        Console.WriteLine("OK " + description);
    }

    // Deliberately model a pipe whose outstanding read may ignore cancellation.
    sealed class Worker(bool hold = false) : Speech.IWorker
    {
        public readonly TaskCompletionSource Started = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool Running { get; private set; } = true;
        public int Warms, Phrases;
        public bool Reject;
        public readonly List<JsonElement> Requests = [];
        public readonly Queue<string> Replies = new();
        public TaskCompletionSource<string>? PendingRead;

        public async Task<string> Request(string line, CancellationToken ct)
        {
            var input = JsonSerializer.Deserialize<JsonElement>(line);
            Requests.Add(input);
            var warm = input.GetProperty("warm").GetBoolean();
            if (warm)
            {
                if (input.GetProperty("text").GetString() != "" || input.GetProperty("name").GetString() != "")
                    throw new Exception("Warm-up must never receive user text");
                Warms++;
            }
            else Phrases++;
            Started.TrySetResult();
            if (hold) await Release.Task;
            if (Reject) return """{"error":true}""";
            if (input.GetProperty("stream").GetBoolean() && Replies.Count > 0) return Replies.Dequeue();
            return warm ? """{"warmed":true}""" : """{"wav":"fake"}""";
        }

        public Task<string> ReadNext(CancellationToken ct) =>
            Replies.TryDequeue(out var line) ? Task.FromResult(line) : PendingRead?.Task ?? throw new EndOfStreamException();

        public void Dispose()
        {
            Running = false;
            Release.TrySetCanceled();
        }
    }

    static async Task Cancelled(Task task)
    {
        try { await task.WaitAsync(TimeSpan.FromSeconds(4)); }
        catch (OperationCanceledException) { return; }
        throw new Exception("Expected speech request cancellation");
    }

    public static async Task Run()
    {
        var lead = new byte[SpeechBuffer.PreRollBytes];
        Check(SpeechBuffer.TrimStart(lead) == null, "wait for speech instead of starting with silence");
        Check(SpeechBuffer.TrimStart(new byte[lead.Length * 2])?.Length == lead.Length / 2, "trim bounded by output safety buffer");
        Array.Fill(lead, (byte)31, 48 * 90, 48 * 10);
        Check(SpeechBuffer.TrimStart(lead)?.Length == lead.Length - 48 * 60, "preserve quiet consonants before onset");
        Array.Fill(lead, (byte)31);
        Check(SpeechBuffer.TrimStart(lead) == lead, "preserve immediate speech");
        var buffer = new SpeechBuffer();
        var part = new byte[8];
        buffer.Add([7, 0, 9, 0]);
        Check(buffer.Read(part, 0, part.Length) == 8 && part.SequenceEqual(new byte[] { 7, 0, 9, 0, 0, 0, 0, 0 }),
            "PCM output survives temporary starvation");
        buffer.Add([11, 0, 13, 0]);
        buffer.Complete();
        Check(buffer.Read(part, 0, part.Length) == 4 && part[0] == 11 && part[2] == 13 &&
              buffer.Read(part, 0, part.Length) == 0, "PCM output drains and ends on the last sample");
        var first = new Worker(hold: true);
        var starts = 0;
        using (var speech = new Speech(() => { starts++; return first; }))
        {
            var warm = speech.WarmAsync("A", default);
            await first.Started.Task.WaitAsync(TimeSpan.FromSeconds(4));
            var again = speech.WarmAsync("A", default);
            var phrase = speech.Run("test", "A");
            Check(!phrase.IsCompleted && first.Phrases == 0, "speech waits for the warm-up response");
            first.Release.SetResult();
            await Task.WhenAll(warm, again, phrase);
            Check(starts == 1 && first.Warms == 1 && first.Phrases == 1 &&
                (await phrase).GetProperty("wav").GetString() == "fake", "one warm-up and the first phrase share one process");
            await speech.WarmAsync("B", default);
            await speech.WarmAsync("A", default);
            Check(first.Warms == 2, "only new voices are warmed");
        }

        var busy = new Worker(hold: true);
        using (var speech = new Speech(() => busy))
        using (var cancel = new CancellationTokenSource())
        {
            var phrase = speech.Run("first", "A");
            await busy.Started.Task.WaitAsync(TimeSpan.FromSeconds(4));
            var waiting = speech.WarmAsync("B", cancel.Token);
            cancel.Cancel();
            await Cancelled(waiting);
            busy.Release.SetResult();
            await phrase;
            await speech.WarmAsync("A", default);
            Check(busy.Running && busy.Warms == 0, "a queued cancellation leaves synthesis intact and synthesis warms its voice");
        }

        foreach (bool stop in new[] { false, true })
        {
            var old = new Worker(hold: true);
            var next = new Worker();
            starts = 0;
            using var speech = new Speech(() => ++starts == 1 ? old : next);
            using var cancel = new CancellationTokenSource();
            var warm = speech.WarmAsync("", cancel.Token);
            await old.Started.Task.WaitAsync(TimeSpan.FromSeconds(4));
            var queued = speech.Run("next", "");
            if (stop) speech.Dispose(); else cancel.Cancel();
            await Cancelled(warm);
            if (stop)
            {
                await Cancelled(queued);
                Check(starts == 1, "stopping speech does not restart queued work");
                await speech.WarmAsync("", default);
            }
            else await queued.WaitAsync(TimeSpan.FromSeconds(4));
            Check(!old.Running && starts == 2 && (stop ? next.Warms : next.Phrases) == 1,
                "interrupted speech pipe is never reused");
        }

        var missing = new Worker { Reject = true };
        using var retry = new Speech(() => missing);
        try { await retry.WarmAsync("A", default); throw new Exception("Expected missing voice"); }
        catch (InvalidDataException) { }
        missing.Reject = false;
        await retry.WarmAsync("A", default);
        Check(missing.Warms == 2, "failed warm-up can be retried");

        await RandomPools();
        await Streams();
    }

    const string Frame = """{"pcm":"AQI="}""";
    const string Done = """{"done":true}""";

    static async Task RandomPools()
    {
        var worker = new Worker();
        using var speech = new Speech(() => worker);
        await speech.WarmAsync("", default);
        await speech.WarmAsync("", default, "bad");
        speech.SetDevice("cpu_fast");
        await speech.WarmAsync("", default, "new");
        await speech.WarmAsync("", default, "all");
        await speech.WarmAsync("", default, "new");
        Check(worker.Warms == 3 && worker.Requests.Select(x => x.Str("pool")).SequenceEqual(["old", "new", "all"]) &&
            worker.Requests.All(x => x.Str("voice") == "") && worker.Requests.Last().Str("device") == "cpu_fast",
            "random pools warm independently, unknown pools default to old, and CPU modes share the worker");

        await speech.WarmAsync("A", default, "new");
        await speech.WarmAsync("A", default, "all");
        Check(worker.Warms == 4 && worker.Requests.Last().Str("voice") == "A" && worker.Requests.Last().Str("pool") == "old",
            "a fixed voice ignores the saved random pool");

        int frames = 0;
        foreach (var (pool, pcm) in new[] { ("old", false), ("all", true), ("new", true), ("all", false) })
        {
            if (pcm)
            {
                worker.Replies.Enqueue(Frame);
                worker.Replies.Enqueue(Done);
            }
            int before = frames;
            var result = await speech.StreamAsync("sample", "", "user", _ => frames++, default, pool);
            var request = worker.Requests.Last();
            Check(request.Str("pool") == pool && request.Str("voice") == "" && request.Str("name") == "user" &&
                request.Str("device") == "cpu_fast" && frames == before + (pcm ? 1 : 0) &&
                (pcm ? result.Yes("done") : result.Str("wav") == "fake"),
                $"random {pool} forwards its pool and accepts {(pcm ? "PCM" : "WAV")}");
        }

        var cold = new Worker();
        using var mixed = new Speech(() => cold);
        await mixed.Run("first", pool: "all");
        await mixed.WarmAsync("", default, "all");
        Check(cold.Warms == 1 && cold.Requests.All(x => x.Str("pool") == "all"),
            "a single mixed-pool WAV does not skip preparation of the other engine");
    }

    static async Task Streams()
    {
        var old = new Worker();
        var next = new Worker();
        int starts = 0;
        using (var speech = new Speech(() => ++starts == 1 ? old : next))
        {
            old.Replies.Enqueue(Frame);
            old.Replies.Enqueue("""{"pcm":"AwQFBg=="}""");
            old.PendingRead = new(TaskCreationOptions.RunContinuationsAsynchronously);
            var packets = new List<byte[]>();
            var stream = speech.StreamAsync("test", "A", "name", packets.Add, default);
            var input = old.Requests.Single();
            Check(input.GetProperty("stream").GetBoolean() && !input.GetProperty("warm").GetBoolean() &&
                input.GetProperty("text").GetString() == "test" && input.GetProperty("voice").GetString() == "A" &&
                input.GetProperty("name").GetString() == "name" && input.GetProperty("device").GetString() == "cpu" &&
                packets.Count == 2 && packets[0].SequenceEqual(new byte[] { 1, 2 }) &&
                packets[1].SequenceEqual(new byte[] { 3, 4, 5, 6 }) && !stream.IsCompleted,
                "PCM arrives in order before the stream is complete, with CPU as default");
            var warm = speech.WarmAsync("A", default);
            var queued = speech.Run("later", "B");
            Check(!warm.IsCompleted && !queued.IsCompleted && old.Requests.Count == 1,
                "a stream reserves the pipe until its terminal line");
            old.PendingRead.SetResult(Done);
            Check((await stream).GetProperty("done").GetBoolean(), "stream returns its terminal reply");
            await Task.WhenAll(warm, queued);
            speech.SetDevice("cpu");
            await speech.WarmAsync("A", default);
            Check(starts == 1 && old.Warms == 0 && !old.Requests.Last().GetProperty("stream").GetBoolean(),
                "successful streams warm the voice and selecting the current device preserves it");

            speech.SetDevice("cpu_fast");
            await speech.WarmAsync("A", default);
            await speech.Run("fast", "A");
            Check(starts == 1 && old.Warms == 0 && old.Requests.Last().GetProperty("device").GetString() == "cpu_fast",
                "changing CPU speed preserves the warm worker");
            speech.SetDevice("cpu");
            await speech.Run("regular", "A");
            Check(starts == 1 && old.Requests.Last().GetProperty("device").GetString() == "cpu",
                "returning to one CPU thread also preserves the warm worker");
            speech.SetDevice("cpu_fast");
            speech.SetDevice("cuda");
            await speech.WarmAsync("A", default);
            speech.SetDevice("cuda");
            await speech.WarmAsync("A", default);
            var wav = await speech.StreamAsync("legacy", "A", "", packets.Add, default);
            Check(!old.Running && starts == 2 && next.Warms == 1 &&
                next.Requests.All(x => x.GetProperty("device").GetString() == "cuda") &&
                wav.GetProperty("wav").GetString() == "fake" && packets.Count == 2,
                "changing device replaces warmed worker and legacy WAV passes through unchanged");
            next.Replies.Enqueue("""{"blocked":true}""");
            var blocked = await speech.StreamAsync("blocked", "A", "", packets.Add, default);
            Check(blocked.GetProperty("blocked").GetBoolean() && next.Running && packets.Count == 2,
                "blocked text outputs no PCM");
            next.Replies.Enqueue(Frame);
            next.Replies.Enqueue("""{"error":true}""");
            var error = await speech.StreamAsync("failed", "A", "", packets.Add, default);
            Check(error.GetProperty("error").GetBoolean() && !next.Running && packets.Count == 3,
                "a terminal stream error is returned and discards the pipe");
        }

        foreach (bool changeDevice in new[] { false, true })
        {
            var held = new Worker { PendingRead = new(TaskCreationOptions.RunContinuationsAsynchronously) };
            held.Replies.Enqueue(Frame);
            var fresh = new Worker();
            int launches = 0, count = 0;
            using var speech = new Speech(() => ++launches == 1 ? held : fresh);
            using var cancel = new CancellationTokenSource();
            await speech.WarmAsync("A", default);
            var stream = speech.StreamAsync("first", "A", "", _ => count++, cancel.Token);
            var queued = speech.Run("queued", "B");
            if (changeDevice) speech.SetDevice("cuda"); else cancel.Cancel();
            await Cancelled(stream);
            if (changeDevice) await Cancelled(queued); else await queued.WaitAsync(TimeSpan.FromSeconds(4));
            held.PendingRead.SetResult(Frame);
            await speech.WarmAsync("A", default);
            Check(count == 1 && !held.Running && launches == 2 && fresh.Warms == 1 &&
                fresh.Requests.Last().GetProperty("device").GetString() == (changeDevice ? "cuda" : "cpu"),
                "late PCM cannot reach a new request after " + (changeDevice ? "device change" : "cancellation"));
        }

        foreach (var invalid in new[] { """{"pcm":""}""", """{"pcm":"AQ=="}""", """{"pcm":"!"}""",
                                        """{"pcm":1}""", """{"done":false}""", """{"wav":"late"}""",
                                        """{"done":true,"pcm":"AQI="}""", null })
        {
            var worker = new Worker();
            worker.Replies.Enqueue(Frame);
            if (invalid is not null) worker.Replies.Enqueue(invalid);
            using var speech = new Speech(() => worker);
            var count = 0;
            try { await speech.StreamAsync("bad", "A", "", _ => count++, default); throw new Exception("Expected stream rejection"); }
            catch (InvalidDataException) { }
            catch (EndOfStreamException) when (invalid is null) { }
            Check(count == 1 && !worker.Running, "invalid or truncated stream discarded: " + (invalid ?? "EOF"));
        }

        var second = JsonSerializer.Serialize(new { pcm = new byte[24000 * 2] });
        foreach (bool overflow in new[] { false, true })
        {
            var worker = new Worker();
            for (int i = 0; i < 60; i++) worker.Replies.Enqueue(second);
            if (overflow) worker.Replies.Enqueue(Frame);
            worker.Replies.Enqueue(Done);
            using var speech = new Speech(() => worker);
            int total = 0;
            try { await speech.StreamAsync("limit", "A", "", data => total += data.Length, default); }
            catch (InvalidDataException) when (overflow) { }
            Check(total == 24000 * 2 * 60 && worker.Running != overflow,
                "60 seconds of PCM " + (overflow ? "rejects one additional sample" : "is accepted"));
        }

        var failed = new Worker();
        failed.Replies.Enqueue(Frame);
        failed.Replies.Enqueue(Done);
        using var callback = new Speech(() => failed);
        try { await callback.StreamAsync("stop", "A", "", _ => throw new FormatException(), default); }
        catch (FormatException) { }
        Check(!failed.Running, "consumer exception discards unread stream data");
    }

    static async Task<(double Start, double Gap, double Elapsed, byte[] Audio)> StreamProbe(
        Speech speech, string voice, string text)
    {
        using var audio = new MemoryStream();
        var timer = Stopwatch.StartNew();
        double? start = null;
        double maxGap = 0;
        var result = await speech.StreamAsync(text, voice, "", bytes =>
        {
            if (start != null) maxGap = Math.Max(maxGap, timer.Elapsed.TotalMilliseconds - start.Value - audio.Length / 48d);
            audio.Write(bytes);
            if (start != null || audio.Length < SpeechBuffer.PreRollBytes) return;
            var first = SpeechBuffer.TrimStart(audio.ToArray());
            if (first == null) return;
            start = timer.Elapsed.TotalMilliseconds;
            audio.SetLength(0);
            audio.Write(first);
        }, default);
        if (!result.Yes("done") || !start.HasValue) throw new InvalidDataException("Stream did not start");
        return (start.Value, maxGap, timer.Elapsed.TotalMilliseconds, audio.ToArray());
    }

    public static async Task MeasureLongCpu(Speech speech)
    {
        const string text = "Чат, вы сами видели, как мы только что победили дракона, а теперь не можем найти выход из этой пещеры. Подскажите, за каким поворотом мы оставили лошадь? Кажется, я уже три раза проходил мимо этой двери. Ладно, давайте вернёмся к мосту и ещё раз посмотрим на карту. Ну что, пойдём дальше? Все готовы?";
        foreach (var voice in new[] { "Осёл (локально)", "Геральт (локально)" })
        {
            byte[]? reference = null;
            foreach (var device in new[] { "cpu", "cpu_fast" })
            {
                speech.SetDevice(device);
                var timer = Stopwatch.StartNew();
                await speech.WarmAsync(voice, default);
                var warm = timer.ElapsedMilliseconds;
                var trial = await StreamProbe(speech, voice, text);
                Console.WriteLine($"{voice} {device}, warm {warm} ms, start {trial.Start:F0} ms, " +
                    $"onset {trial.Start + Onset(trial.Audio):F0} ms, complete {trial.Elapsed:F0} ms, " +
                    $"audio {trial.Audio.Length / 48d:F0} ms, gap {trial.Gap:F0} ms");
                if (reference == null) reference = trial.Audio;
                else Check(reference.SequenceEqual(trial.Audio), "same speech samples in both CPU modes");
            }
        }
    }

    // Same fixtures as local-tts/bench.py. No audio device or live services.
    public static async Task MeasureStart(Speech speech, string device)
    {
        string[] texts = [
            "Чат, вы тоже это видели? Он сам спрыгнул с моста.",
            "Погоди, а вот эту кнопку точно можно нажимать?",
            "Ведьмак за работу берёт монетой. Но сегодня сойдёт и подписка.",
            "Я не ору! Я очень спокойно объясняю, что мы сейчас упадём!",
            "Проверка голоса. Раз, два, три.",
            "На этот раз я точно знаю, куда мы идём!"
        ];
        var delays = new List<double>();
        var starts = new List<double>();
        foreach (var text in texts)
        foreach (var voice in new[] { "Осёл (локально)", "Геральт (локально)" })
        {
            var trial = await StreamProbe(speech, voice, text);
            starts.Add(trial.Start);
            delays.Add(trial.Start + Onset(trial.Audio));
            Console.WriteLine($"{device} {voice} start {trial.Start:F0} ms, onset {delays.Last():F0} ms, gap {trial.Gap:F0} ms");
        }
        starts.Sort();
        delays.Sort();
        Console.WriteLine($"{device} median pre-roll {(starts[5]+starts[6])/2:F0} ms, onset {(delays[5]+delays[6])/2:F0} ms (range {delays.First():F0}–{delays.Last():F0})");
    }

    // First 10 ms window above -46 dBFS.
    static int Onset(byte[] bytes)
    {
        var samples = System.Runtime.InteropServices.MemoryMarshal.Cast<byte, short>(bytes);
        for (int i = 0; i + 240 <= samples.Length; i += 240)
        {
            long energy = 0;
            foreach (int sample in samples.Slice(i, 240)) energy += sample * sample;
            if (energy > 240 * 164 * 164) return i / 24;
        }
        throw new InvalidDataException("Silence");
    }

    // Opt-in --warm-speech. Neither WAV nor PCM is sent to an audio device.
    public static async Task Measure(Speech speech, string voice, string? selected = null)
    {
        var device = selected ?? (Environment.GetEnvironmentVariable("AMETHYST_BENCH_DEVICE") == "cuda" ? "cuda" : "cpu");
        speech.SetDevice(device);
        var timer = Stopwatch.StartNew();
        await speech.WarmAsync(voice, default);
        var warm = timer.ElapsedMilliseconds;
        timer.Restart();
        if (voice is "Осёл (локально)" or "Геральт (локально)" or "Ведьма (локально)" or "Ли (локально)"
            or "Дядя Валера (локально)" or "Баба Зина (локально)" or "Задрот (локально)"
            or "Суккуб (локально)" or "Демон (локально)" or "Футбольный комментатор (локально)"
            or "Оператор техподдержки (локально)")
        {
            long first = -1, buffered = -1;
            int total = 0, frames = 0;
            var done = await speech.StreamAsync("Проверка голоса. Раз, два, три.", voice, "", bytes =>
            {
                var elapsed = timer.ElapsedMilliseconds;
                if (frames++ == 0) first = elapsed;
                total += bytes.Length;
                if (buffered < 0 && total >= SpeechBuffer.PreRollBytes) buffered = elapsed;
            }, default);
            Check(done.Yes("done") && first >= 0 && buffered >= first,
                $"{voice} {device}, warm-up {warm} ms, first PCM {first} ms, 240 ms buffered {buffered} ms, " +
                $"complete {timer.ElapsedMilliseconds} ms, {frames} frames, {total / 48} ms audio");
            return;
        }
        var result = await speech.Run("Проверка голоса. Раз, два, три.", voice);
        var phrase = timer.ElapsedMilliseconds;
        Check(result.TryGetProperty("wav", out _), $"speech {voice} warm-up {warm} ms, first phrase {phrase} ms");
    }
}
