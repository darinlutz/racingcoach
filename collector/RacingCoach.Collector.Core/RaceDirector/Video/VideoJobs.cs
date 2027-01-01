using System.Text.Json;
using System.Text.Json.Serialization;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Replay;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>Unfilmed: scenes are missing, and only the driver's button films them. Waiting: filmed, in line to be
/// edited.</summary>
public enum VideoState { Unfilmed, Waiting, Editing, Done, Failed }
public enum VideoQuality { High, Standard, Small }

public sealed record VideoOptions(bool Sound = true, bool Fades = true, VideoQuality Quality = VideoQuality.High, bool Commentary = true,
    GraphicsStyle Graphics = GraphicsStyle.None, VideoShape Shape = VideoShape.Film, VideoTarget Target = VideoTarget.None);

/// <summary>A spoken line, from the site: the scene it's in, how far into it and how long it is. File is its MP3 in the job's
/// folder, once fetched.</summary>
public sealed record VideoSpeech(string Id, string Scene, double At, double Seconds, string? File = null);
/// <summary>What a storyboard has to say. Missing: its lines without a voice, or that don't fit.</summary>
public sealed record VideoCommentary(IReadOnlyList<VideoSpeech> Clips, int Missing);

/// <summary>A scene and its film: the file's name in the job's own folder, and where in it the scene is.
/// Silent: it was slowed down after filming, which leaves no sound.</summary>
public sealed record VideoScene(StoryScene Scene, string? File = null, double In = 0, double Out = 0, string? Problem = null, IReadOnlyList<string>? Cameras = null, bool Silent = false);

public sealed record VideoJob
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    /// <summary>The race on the site it's of; empty for a test clip.</summary>
    public string RaceId { get; init; } = "";
    public DateTimeOffset CreatedAt { get; init; }
    public DateTimeOffset? FinishedAt { get; init; }
    public VideoState State { get; init; }
    public string? Problem { get; init; }
    public VideoOptions Options { get; init; } = new();
    public IReadOnlyList<VideoScene> Scenes { get; init; } = [];
    /// <summary>The storyboard it's of, whose commentary it can have; null for the race's moments and a test clip.</summary>
    public string? StoryboardId { get; init; }
    public IReadOnlyList<VideoSpeech> Speech { get; init; } = [];
    public int SpeechMissing { get; init; }
    /// <summary>The lines that made it into the finished video.</summary>
    public int Spoken { get; init; }
    /// <summary>The cars' countries by the race's car index, from the replay it was filmed from.</summary>
    public IReadOnlyDictionary<int, string> Flags { get; init; } = new Dictionary<int, string>();
    /// <summary>The finished video has the race's graphics.</summary>
    public bool Drawn { get; init; }
    public string OutputFolder { get; init; } = "";
    /// <summary>The finished video, the driver's own from then on: never touched again.</summary>
    public string? Output { get; init; }
    /// <summary>The finished video's size.</summary>
    public long Bytes { get; init; }
    public double Seconds { get; init; }
    public int Width { get; init; }
    public int Height { get; init; }
    /// <summary>How long filming it and making the finished video took.</summary>
    public long FilmMs { get; init; }
    public long EditMs { get; init; }
    /// <summary>The finished video has RacingCoach.app's mark; null when it wasn't asked for.</summary>
    public bool? Branded { get; init; }
    /// <summary>What the site has last been told of it (ProductionReporter).</summary>
    public string? Reported { get; init; }
    /// <summary>The finished video's way to the driver's library; null until they press its button.</summary>
    public VideoUpload? Upload { get; init; }

    [JsonIgnore] public int Filmed => Scenes.Count(s => s.File is not null);
    /// <summary>The lines it should have had.</summary>
    [JsonIgnore] public int Lines => Options.Commentary ? Speech.Count + SpeechMissing : 0;
    /// <summary>It should have the race's graphics and doesn't.</summary>
    [JsonIgnore] public bool Undrawn => Options.Graphics != GraphicsStyle.None && RaceId.Length > 0 && !Drawn;
    [JsonIgnore] public bool Uploading => Upload is { State: UploadState.Waiting or UploadState.Sending };
    /// <summary>Bigger than what it was made for takes.</summary>
    [JsonIgnore] public bool TooBig => State == VideoState.Done && Options.Target.Rules()?.Bytes is { } most && Bytes > most;
    /// <summary>It can be edited again from its films, with other choices and the commentary as it is now.</summary>
    [JsonIgnore] public bool CanRedo => State is VideoState.Done or VideoState.Failed && !Uploading && RaceId.Length > 0 && Scenes.Count > 0 && Filmed == Scenes.Count;
}

/// <summary>The videos being made, a folder each with its films and production.json, so one survives the collector closing.
/// Everything in here is RacingCoach's own and temporary; iRacing's replays and the finished videos are elsewhere, and this
/// deletes nothing outside its folder.</summary>
public sealed class VideoStore
{
    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase, Converters = { new JsonStringEnumConverter() } };
    /// <summary>Days the films of a finished video, and of one that never was, are kept.</summary>
    public const int DoneDays = 3, UnfinishedDays = 14;
    private readonly object _gate = new();
    private readonly string _folder;
    private readonly Dictionary<string, VideoJob> _jobs = [];

    public VideoStore(string folder)
    {
        _folder = folder;
        if (!Directory.Exists(folder))
            return;
        foreach (var file in Directory.EnumerateDirectories(folder).Select(d => Path.Combine(d, "production.json")).Where(File.Exists))
        {
            try
            {
                if (JsonSerializer.Deserialize<VideoJob>(File.ReadAllText(file), Json) is { } job && job.Id == Path.GetFileName(Path.GetDirectoryName(file)) && Guid.TryParse(job.Id, out _))
                    // One cut off while editing starts its edit again
                    _jobs[job.Id] = job.State == VideoState.Editing ? job with { State = VideoState.Waiting } : job;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
            {
                // left as it is: not known to be ours to delete
            }
        }
    }

    public string Folder => _folder;
    public IReadOnlyList<VideoJob> Jobs { get { lock (_gate) return [.. _jobs.Values.OrderByDescending(j => j.CreatedAt)]; } }
    public VideoJob? Get(string id) { lock (_gate) return _jobs.GetValueOrDefault(id); }
    public string FolderOf(string id) => Path.Combine(_folder, Guid.Parse(id).ToString());
    /// <summary>What the race's graphics show, as the site answered it.</summary>
    public string GraphicsOf(string id) => Path.Combine(FolderOf(id), "graphics.json");
    public string FilmOf(string id, string file) => Path.Combine(FolderOf(id), Path.GetFileName(file));

    public VideoJob Save(VideoJob job)
    {
        var folder = FolderOf(job.Id);
        lock (_gate)
        {
            Directory.CreateDirectory(folder);
            var file = Path.Combine(folder, "production.json");
            File.WriteAllText(file + ".new", JsonSerializer.Serialize(job, Json));
            File.Move(file + ".new", file, overwrite: true);
            _jobs[job.Id] = job;
        }
        return job;
    }

    /// <summary>Changes a job as it is at this moment; nothing for one that's gone.</summary>
    public void Update(string id, Func<VideoJob, VideoJob> change)
    {
        lock (_gate)
            if (_jobs.GetValueOrDefault(id) is { } job && change(job) is var changed && changed != job)
                Save(changed);
    }

    /// <summary>Forgets a job and deletes its films. The finished video stays.</summary>
    public void Remove(string id)
    {
        lock (_gate)
        {
            if (!_jobs.ContainsKey(id))
                return;
            if (Directory.Exists(FolderOf(id)))
                Directory.Delete(FolderOf(id), recursive: true);
            _jobs.Remove(id);
        }
    }

    public int Sweep(DateTimeOffset now)
    {
        var old = Jobs.Where(j => !j.Uploading && (j.State == VideoState.Done ? now - (j.FinishedAt ?? j.CreatedAt) > TimeSpan.FromDays(DoneDays) : j.State != VideoState.Editing && now - j.CreatedAt > TimeSpan.FromDays(UnfinishedDays))).ToList();
        foreach (var job in old)
            Remove(job.Id);
        return old.Count;
    }
}
