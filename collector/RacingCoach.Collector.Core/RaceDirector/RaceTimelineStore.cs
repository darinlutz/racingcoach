using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RacingCoach.Collector.RaceDirector;

/// <summary>
/// The race timelines on this PC, a folder per race: race.json, finished chunks (chunk-0001.rdt.gz) and the one being
/// written (current-0002.rdt), appended to every few seconds so a crash loses no more than that. Thread safe.
/// </summary>
public sealed partial class RaceTimelineStore(string folder)
{
    /// <summary>A finished race's race.json is kept this long, so rejoining it (or its official result) finds it.</summary>
    public static readonly TimeSpan KeepRecord = TimeSpan.FromDays(30);
    private readonly Lock _lock = new();

    public string Folder { get; } = folder;

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{2,79}$")]
    private static partial Regex KeyPattern();
    public static bool ValidKey(string key) => KeyPattern().IsMatch(key);

    private string FolderOf(string key) => ValidKey(key) ? Path.Combine(Folder, key) : throw new ArgumentException("Not a race key", nameof(key));
    private string RecordPath(string key) => Path.Combine(FolderOf(key), "race.json");
    private string CurrentPath(string key, int seq) => Path.Combine(FolderOf(key), $"current-{seq:0000}.rdt");
    public string ChunkPath(string key, int seq) => Path.Combine(FolderOf(key), $"chunk-{seq:0000}.rdt.gz");

    public IReadOnlyList<string> Keys()
    {
        if (!Directory.Exists(Folder))
            return [];
        return [.. Directory.GetDirectories(Folder).Select(d => Path.GetFileName(d)!).Where(k => ValidKey(k) && File.Exists(RecordPath(k))).Order()];
    }

    public RaceRecord? Load(string key)
    {
        lock (_lock)
            return Read(key);
    }

    /// <summary>Changes race.json (made if it's new) in one step.</summary>
    public RaceRecord Update(string key, Action<RaceRecord> change)
    {
        lock (_lock)
        {
            var record = Read(key) ?? new RaceRecord();
            change(record);
            record.UpdatedAt = DateTimeOffset.UtcNow;
            Directory.CreateDirectory(FolderOf(key));
            var path = RecordPath(key);
            // A temp file first, so a crash never leaves half of it
            File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(record, RaceMeta.Json));
            File.Move(path + ".tmp", path, overwrite: true);
            return record;
        }
    }

    private RaceRecord? Read(string key)
    {
        try
        {
            var path = RecordPath(key);
            return File.Exists(path) ? JsonSerializer.Deserialize<RaceRecord>(File.ReadAllText(path), RaceMeta.Json) : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public int NextSeq(string key) => (Load(key)?.Chunks.Select(c => c.Seq).DefaultIfEmpty(0).Max() ?? 0) + 1;

    /// <summary>Adds to the chunk being written.</summary>
    public void Append(string key, int seq, byte[] bytes)
    {
        if (bytes.Length == 0)
            return;
        Directory.CreateDirectory(FolderOf(key));
        using var file = new FileStream(CurrentPath(key, seq), FileMode.Append, FileAccess.Write, FileShare.Read);
        file.Write(bytes);
    }

    /// <summary>Turns the chunk being written into a finished one; null when there was nothing in it.</summary>
    public RaceChunk? Finish(string key, int seq)
    {
        var current = CurrentPath(key, seq);
        if (!File.Exists(current))
            return null;
        var bytes = File.ReadAllBytes(current);
        var (length, first, last, records) = RaceTimelineScan.Whole(bytes);
        if (records == 0)
        {
            File.Delete(current);
            return null;
        }
        using var packed = new MemoryStream();
        using (var gzip = new GZipStream(packed, CompressionLevel.Optimal, leaveOpen: true))
            gzip.Write(bytes, 0, length);
        var body = packed.ToArray();
        var path = ChunkPath(key, seq);
        File.WriteAllBytes(path + ".tmp", body);
        File.Move(path + ".tmp", path, overwrite: true);
        var chunk = new RaceChunk { Seq = seq, Sha256 = Convert.ToHexStringLower(SHA256.HashData(body)), Bytes = body.Length, FromMs = first, ToMs = last };
        Update(key, r =>
        {
            r.Chunks.RemoveAll(c => c.Seq == seq);
            r.Chunks.Add(chunk);
        });
        File.Delete(current); // last: a crash before this finishes the same chunk again, with the same bytes
        return chunk;
    }

    /// <summary>At startup: finishes what a crash or a forced shutdown left half written, and marks those races ended.
    /// Answers how many chunks were recovered.</summary>
    public int Recover()
    {
        var recovered = 0;
        foreach (var key in Keys())
        {
            foreach (var path in Directory.GetFiles(FolderOf(key), "current-*.rdt"))
                if (int.TryParse(Path.GetFileNameWithoutExtension(path).AsSpan("current-".Length), out var seq) && Finish(key, seq) is not null)
                    recovered++;
            if (Load(key) is { Ended: false })
                Update(key, r => r.Ended = true);
        }
        return recovered;
    }

    /// <summary>An offline race to carry on with: same track, session and car, whose clock is no further on than ours.</summary>
    public string? FindOffline(RaceMeta meta, long timeMs)
    {
        foreach (var key in Keys().Where(k => k.StartsWith("local-", StringComparison.Ordinal)))
        {
            if (Load(key) is { Meta: { } was } record && was.TrackKey == meta.TrackKey && was.CarPath == meta.CarPath &&
                was.SessionNum == meta.SessionNum && was.SessionUniqueId == meta.SessionUniqueId &&
                DateTimeOffset.UtcNow - record.UpdatedAt < TimeSpan.FromHours(12) &&
                // The session's clock has run on by about as long as the real one has since
                record.Chunks.Select(c => c.ToMs).DefaultIfEmpty(0).Max() is var reached && timeMs >= reached &&
                Math.Abs((DateTimeOffset.UtcNow - record.UpdatedAt).TotalMilliseconds - (timeMs - reached)) < 120_000)
                return key;
        }
        return null;
    }

    /// <summary>Whether this PC has a race's own timeline, as it was driven.</summary>
    public bool HasLive(string key) => Load(key) is { Meta.Source: not "replay", Chunks.Count: > 0 };

    /// <summary>Clears what an earlier analysis of a race's replay left here, before another. Never a race recorded live.</summary>
    public void ForgetReplay(string key)
    {
        if (ValidKey(key) && Load(key) is { Meta.Source: "replay" } && Directory.Exists(FolderOf(key)))
            Directory.Delete(FolderOf(key), true);
    }

    /// <summary>Deletes chunks the site has checked and finalized, and the records of races long finished. Nothing the
    /// site doesn't have is ever deleted.</summary>
    public void Tidy(DateTimeOffset now)
    {
        foreach (var key in Keys())
        {
            if (Load(key) is not { Ended: true } record || record.FinalizedChunks != record.Chunks.Count || record.Chunks.Any(c => !c.Uploaded))
                continue;
            foreach (var chunk in record.Chunks)
                if (File.Exists(ChunkPath(key, chunk.Seq)))
                    File.Delete(ChunkPath(key, chunk.Seq));
            if (now - record.UpdatedAt > KeepRecord)
            {
                File.Delete(RecordPath(key));
                if (!Directory.EnumerateFileSystemEntries(FolderOf(key)).Any())
                    Directory.Delete(FolderOf(key));
            }
        }
    }
}
