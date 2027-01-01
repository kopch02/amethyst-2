using Amethyst;
using NAudio.Wave;

static class FollowSoundTests
{
    static void Check(bool success, string name)
    {
        if (!success) throw new Exception(name);
        Console.WriteLine("OK " + name);
    }

    static async Task Reject<T>(Task task, string name) where T : Exception
    {
        try { await task; }
        catch (T) { Check(true, name); return; }
        throw new Exception(name);
    }

    internal static async Task Run()
    {
        var tap = FollowSound.Chime();
        using (var reader = new WaveFileReader(new MemoryStream(tap)))
        {
            var samples = new float[reader.SampleCount];
            var count = reader.ToSampleProvider().Read(samples, 0, samples.Length);
            Check(reader.WaveFormat is { Channels: 1, BitsPerSample: 16 } &&
                reader.TotalTime.TotalSeconds is > .1 and < 1 &&
                count == samples.Length && samples[0] == 0 && samples[^1] == 0 &&
                samples.Any(v => Math.Abs(v) > .1f) && samples.All(v => Math.Abs(v) < .8f),
                "Follow notification is a short non-clipping PCM tap");
        }

        var folder = Directory.CreateTempSubdirectory("Amethyst-FollowSound-");
        string root = Path.Combine(folder.FullName, "profile");
        string source = Path.Combine(folder.FullName, "sample.WAV");
        string other = Path.Combine(folder.FullName, "unrelated.dat");
        string invalid = Path.Combine(folder.FullName, "bad.wav");
        var sound = new FollowSound(root);
        try
        {
            var silence = DonateXVoiceTests.Silence();
            await File.WriteAllBytesAsync(source, silence);
            await File.WriteAllBytesAsync(other, tap);
            sound.Clear();
            Check(!sound.Available, "No custom follow audio in a fresh profile");
            await sound.ImportAsync(source);
            var copy = await new FollowSound(root).LoadAsync(default);
            Check(sound.Available && copy.SequenceEqual(AudioDecoder.ToWav(silence, default)),
                "Imported follow audio survives reopening the profile");
            await File.WriteAllBytesAsync(source, tap);
            Check((await sound.LoadAsync(default)).SequenceEqual(copy),
                "Follow audio is independent of edits to the source file");
            await Reject<InvalidDataException>(sound.ImportAsync(other), "Follow import rejects non-audio extensions");
            await File.WriteAllTextAsync(invalid, "this is not a wave");
            await Reject<InvalidDataException>(sound.ImportAsync(invalid), "Follow import rejects a false WAV header");
            using (var large = File.OpenWrite(invalid)) large.SetLength(8 * 1024 * 1024 + 1);
            await Reject<InvalidDataException>(sound.ImportAsync(invalid), "Follow import caps input at 8 MiB");
            Check((await sound.LoadAsync(default)).SequenceEqual(copy), "Failed imports keep the previous follow audio");
            await sound.ImportAsync(source);
            Check((await sound.LoadAsync(default)).SequenceEqual(AudioDecoder.ToWav(tap, default)) &&
                Directory.GetFiles(root).Length == 1, "Follow audio replacement leaves a single WAV");
            await Reject<OperationCanceledException>(sound.LoadAsync(new CancellationToken(true)),
                "Follow audio loading supports cancellation");
            sound.Clear();
            sound.Clear();
            Check(!sound.Available && Directory.GetFiles(root).Length == 0 &&
                File.ReadAllBytes(source).SequenceEqual(tap) && File.ReadAllBytes(other).SequenceEqual(tap),
                "Clearing follow audio removes only the profile copy");
        }
        finally
        {
            sound.Clear();
            File.Delete(source);
            File.Delete(other);
            File.Delete(invalid);
            if (Directory.Exists(root)) Directory.Delete(root);
            folder.Delete();
        }
    }
}
