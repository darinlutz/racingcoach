using System.Buffers.Binary;
using RacingCoach.Collector.RaceDirector.Replay;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>A line of commentary on the finished video's clock.</summary>
public sealed record SoundLine(string File, double At);
/// <summary>A film's own sound: the stretch of it that's in the video, and where.</summary>
public sealed record SoundFilm(string File, double In, double Out, double At);

/// <summary>The video's whole sound as one WAV, when it has commentary: the engines, turned down smoothly while somebody
/// speaks, and the voices brought to one loudness over them. 48 kHz 16-bit stereo, which is what the tools decode to. Pure
/// but for the files, and never more than a moment of the films in memory.</summary>
public static class SoundMix
{
    public const int Rate = 48000;
    /// <summary>The engines under a voice (about -13 dB), and how long they take to go down and come back.</summary>
    public const double Under = 0.22, Down = 0.25, Up = 0.6;
    /// <summary>Between two lines, however long the films came out.</summary>
    public const double Gap = 0.2;
    private const double VoiceLoudness = 0.14, VoicePeak = 0.89, SeamSeconds = 0.005;
    private const int Block = 4800;

    /// <summary>Where each line goes, from the films as they came out rather than as they were planned: a line stays with
    /// its scene, never over the one before it, and one that wouldn't end before the video does is left out.</summary>
    public static IReadOnlyList<(VideoSpeech Line, double At)> Place(VideoJob job, Func<VideoSpeech, double> seconds)
    {
        var starts = new Dictionary<string, double>();
        var total = 0.0;
        foreach (var scene in job.Scenes.Where(s => s.File is not null && s.Out > s.In))
        {
            starts.TryAdd(scene.Scene.Id, total);
            total += scene.Out - scene.In;
        }
        var placed = new List<(VideoSpeech, double)>();
        var free = 0.0;
        foreach (var (line, wanted) in job.Speech.Where(l => l.File is not null && starts.ContainsKey(l.Scene)).Select(l => (l, starts[l.Scene] + l.At)).OrderBy(l => l.Item2))
        {
            var length = seconds(line);
            var at = Math.Max(free, Math.Min(wanted, total - length));
            if (length <= 0 || at < 0 || at + length > total + 0.01)
                continue;
            placed.Add((line, at));
            free = at + length + Gap;
        }
        return placed;
    }

    public static void Write(string output, double seconds, IReadOnlyList<SoundFilm> films, IReadOnlyList<SoundLine> lines, CancellationToken ct = default)
    {
        var frames = (long)(seconds * Rate);
        var voices = lines.Select(l => (Start: (long)(l.At * Rate), Samples: Voice(l.File))).ToList();
        var spoken = voices.Select(v => (From: v.Start / (double)Rate, To: (v.Start + v.Samples.Length / 2) / (double)Rate)).ToList();
        var opened = films.Select(f => (Film: f, Wav: WavFile.Open(f.File), From: (long)(f.At * Rate), Frames: (long)((f.Out - f.In) * Rate))).ToList();
        try
        {
            using var file = new BufferedStream(File.Create(output), 1 << 16);
            file.Write(Header(frames));
            var (mix, read, bytes) = (new double[Block * 2], new short[Block * 2], new byte[Block * 4]);
            for (long at = 0; at < frames; at += Block)
            {
                ct.ThrowIfCancellationRequested();
                var count = (int)Math.Min(Block, frames - at);
                Array.Clear(mix);
                foreach (var (film, wav, from, length) in opened)
                {
                    var (first, last) = (Math.Max(at, from), Math.Min(at + count, from + length));
                    if (wav is null || first >= last)
                        continue;
                    var got = wav.Read((long)(film.In * Rate) + first - from, read, (int)(last - first));
                    for (var i = 0; i < got; i++)
                    {
                        // A cut in the middle of a wave clicks, so each film's sound opens and closes over a few milliseconds
                        var edge = Math.Min(1, Math.Min(first + i - from, from + length - 1 - first - i) / (SeamSeconds * Rate));
                        var gain = edge * Engines((first + i) / (double)Rate, spoken) / 32768;
                        var to = (int)(first - at + i) * 2;
                        mix[to] += read[i * 2] * gain;
                        mix[to + 1] += read[i * 2 + 1] * gain;
                    }
                }
                foreach (var (start, samples) in voices)
                    for (var i = Math.Max(at, start); i < Math.Min(at + count, start + samples.Length / 2); i++)
                    {
                        mix[(i - at) * 2] += samples[(i - start) * 2];
                        mix[(i - at) * 2 + 1] += samples[(i - start) * 2 + 1];
                    }
                for (var i = 0; i < count * 2; i++)
                    BinaryPrimitives.WriteInt16LittleEndian(bytes.AsSpan(i * 2), (short)Math.Round(Limit(mix[i]) * 32767));
                file.Write(bytes, 0, count * 4);
            }
        }
        finally
        {
            foreach (var (_, wav, _, _) in opened)
                wav?.Dispose();
        }
    }

    /// <summary>How loud the engines are at a moment, 1 being as filmed.</summary>
    public static double Engines(double t, IReadOnlyList<(double From, double To)> spoken)
    {
        var level = 1.0;
        foreach (var (from, to) in spoken)
        {
            var share = t < from ? (from - t) / Down : t > to ? (t - to) / Up : 0;
            level = Math.Min(level, Under + (1 - Under) * Math.Min(1, share));
        }
        return level;
    }

    private static double Limit(double x) => Math.Abs(x) <= 0.9 ? x : Math.Sign(x) * (0.9 + 0.1 * Math.Tanh((Math.Abs(x) - 0.9) / 0.1));

    /// <summary>A voice at the loudness all of them get, measured where it's speaking and not over its pauses.</summary>
    private static float[] Voice(string path)
    {
        using var wav = WavFile.Open(path);
        if (wav is null)
            return [];
        var raw = new short[wav.Frames * 2];
        var samples = new float[wav.Read(0, raw, (int)wav.Frames) * 2];
        for (var i = 0; i < samples.Length; i++)
            samples[i] = raw[i] / 32768f;
        var windows = samples.Chunk(Rate / 10).Select(w => w.Average(s => (double)s * s)).ToList();
        if (windows.Count == 0 || windows.Max() is not (> 0 and var loudest))
            return samples;
        var loudness = Math.Sqrt(windows.Where(w => w > loudest / 100).Average());
        var gain = (float)Math.Min(Math.Clamp(VoiceLoudness / loudness, 0.25, 6), VoicePeak / samples.Max(Math.Abs));
        for (var i = 0; i < samples.Length; i++)
            samples[i] *= gain;
        return samples;
    }

    public static byte[] Header(long frames)
    {
        var header = new byte[44];
        "RIFF"u8.CopyTo(header);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(4), (uint)(36 + frames * 4));
        "WAVEfmt "u8.CopyTo(header.AsSpan(8));
        BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(16), 16);
        BinaryPrimitives.WriteInt16LittleEndian(header.AsSpan(20), 1);
        BinaryPrimitives.WriteInt16LittleEndian(header.AsSpan(22), 2);
        BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(24), Rate);
        BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(28), Rate * 4);
        BinaryPrimitives.WriteInt16LittleEndian(header.AsSpan(32), 4);
        BinaryPrimitives.WriteInt16LittleEndian(header.AsSpan(34), 16);
        "data"u8.CopyTo(header.AsSpan(36));
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(40), (uint)(frames * 4));
        return header;
    }
}

/// <summary>A 48 kHz 16-bit stereo WAV, read by position.</summary>
public sealed class WavFile : IDisposable
{
    private readonly FileStream _file;
    private readonly long _data;
    public long Frames { get; }
    public double Seconds => Frames / (double)SoundMix.Rate;

    private WavFile(FileStream file, long data, long bytes) => (_file, _data, Frames) = (file, data, bytes / 4);

    /// <summary>Null when it isn't there, or isn't one.</summary>
    public static WavFile? Open(string path)
    {
        if (!File.Exists(path))
            return null;
        var file = File.OpenRead(path);
        var head = new byte[24];
        if (file.ReadAtLeast(head.AsSpan(0, 12), 12, false) == 12 && head.AsSpan(0, 4).SequenceEqual("RIFF"u8) && head.AsSpan(8, 4).SequenceEqual("WAVE"u8))
        {
            var format = false;
            while (file.ReadAtLeast(head.AsSpan(0, 8), 8, false) == 8)
            {
                var size = BinaryPrimitives.ReadUInt32LittleEndian(head.AsSpan(4));
                var next = file.Position + size + (size & 1);
                if (head.AsSpan(0, 4).SequenceEqual("fmt "u8) && size >= 16 && file.ReadAtLeast(head.AsSpan(0, 16), 16, false) == 16)
                    // 0xFFFE is PCM with its details further on
                    format = BinaryPrimitives.ReadUInt16LittleEndian(head) is 1 or 0xFFFE && BinaryPrimitives.ReadInt16LittleEndian(head.AsSpan(2)) == 2
                        && BinaryPrimitives.ReadInt32LittleEndian(head.AsSpan(4)) == SoundMix.Rate && BinaryPrimitives.ReadInt16LittleEndian(head.AsSpan(14)) == 16;
                else if (head.AsSpan(0, 4).SequenceEqual("data"u8) && format)
                    return new WavFile(file, file.Position, Math.Min(size, file.Length - file.Position));
                file.Position = next;
            }
        }
        file.Dispose();
        return null;
    }

    /// <summary>Frames read from a position; fewer at the end.</summary>
    public int Read(long frame, short[] into, int count)
    {
        count = (int)Math.Clamp(Frames - frame, 0, count);
        if (count == 0 || frame < 0)
            return 0;
        _file.Position = _data + frame * 4;
        var bytes = new byte[count * 4];
        count = _file.ReadAtLeast(bytes, bytes.Length, false) / 4;
        for (var i = 0; i < count * 2; i++)
            into[i] = BinaryPrimitives.ReadInt16LittleEndian(bytes.AsSpan(i * 2));
        return count;
    }

    public void Dispose() => _file.Dispose();
}

/// <summary>Brings a storyboard's commentary from the site into a job's folder.</summary>
public static class SpeechLines
{
    private const int MaxBytes = 2 * 1024 * 1024, MaxLines = 400;

    /// <summary>The job with its storyboard's lines as they are now. Lines of a scene the job filmed differently are
    /// counted as missing, like those without a voice and those that couldn't be fetched: none is ever put over footage it
    /// wasn't written for.</summary>
    public static async Task<VideoJob> FetchAsync(VideoStore store, VideoJob job, IReadOnlyList<Storyboard> boards, Func<string, CancellationToken, Task<byte[]?>> download, CancellationToken ct)
    {
        var board = boards.FirstOrDefault(b => b.Id == job.StoryboardId);
        var lines = new List<VideoSpeech>();
        var missing = board?.Commentary?.Missing ?? 0;
        foreach (var clip in (board?.Commentary?.Clips ?? []).Take(MaxLines))
        {
            var (filmed, planned) = (job.Scenes.FirstOrDefault(s => s.Scene.Id == clip.Scene)?.Scene, board!.Scenes.FirstOrDefault(s => s.Id == clip.Scene));
            if (!Guid.TryParse(clip.Id, out var id) || clip.At is not (>= 0 and < 3600) || filmed is null || planned is null || (filmed.Start, filmed.End, filmed.Speed, filmed.Car) != (planned.Start, planned.End, planned.Speed, planned.Car))
            {
                missing++;
                continue;
            }
            var name = $"{id}.mp3";
            var path = store.FilmOf(job.Id, name);
            if (!File.Exists(path))
            {
                if (await download(clip.Id, ct) is not { Length: > 0 and <= MaxBytes } bytes)
                {
                    missing++;
                    continue;
                }
                Directory.CreateDirectory(store.FolderOf(job.Id));
                await File.WriteAllBytesAsync(path + ".new", bytes, ct);
                File.Move(path + ".new", path, overwrite: true);
            }
            lines.Add(clip with { Id = id.ToString(), File = name });
        }
        return store.Save(job with { Speech = lines, SpeechMissing = missing });
    }
}
