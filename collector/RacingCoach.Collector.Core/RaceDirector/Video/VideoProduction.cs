using RacingCoach.Collector.RaceDirector.Replay;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>Reading and making video files: Windows' own editing in the collector, a stand-in in the tests.</summary>
public interface IVideoTools
{
    /// <summary>Null when it isn't a video that can be used.</summary>
    Task<ClipInfo?> InspectAsync(string file, CancellationToken ct);
    /// <summary>Makes the video. Throws VideoException when it can't.</summary>
    Task RenderAsync(EditPlan plan, string output, Action<double> progress, CancellationToken ct);
}

public sealed class VideoException(string message, Exception? inner = null) : Exception(message, inner);

public sealed record FilmProgress(int Scene, int Of, double Share, string? Label, string? Camera);

/// <summary>Films a job's scenes that have no film yet, one at a time, each checked and saved before the next, so one that
/// fails is filmed again without the rest.</summary>
public sealed class VideoFilming(VideoStore store, IVideoTools tools, ReplayHold hold, string filmFolder, Func<string, long?> freeBytes, Action<string, bool> log)
{
    /// <summary>Bytes a second of film may take: iRacing's 1080p at 60 with room to spare. Its own rate isn't documented.</summary>
    public const long FilmBytesPerSecond = 6_000_000, SpareBytes = 2_000_000_000;
    private const int Attempts = 2;
    // Nothing would be different the second time, or for the next scene
    private static readonly string[] Hopeless = ["captureOff", "captureBusy", "captureStart"];

    public static double SecondsLeft(VideoJob job) => job.Scenes.Where(s => s.File is null).Sum(s => (s.Scene.End - s.Scene.Start) / s.Scene.Speed + 8);

    public bool HasSpace(VideoJob job) => new[] { filmFolder, store.Folder, job.OutputFolder }
        .All(f => freeBytes(f) is not { } free || free > SpareBytes + (long)(SecondsLeft(job) * FilmBytesPerSecond));

    public async Task<VideoJob> RunAsync(VideoJob job, ShotPlayer player, int sessionNum, double offset, Action<FilmProgress>? progress, CancellationToken ct)
    {
        string? stopped = null;
        for (var i = 0; i < job.Scenes.Count && stopped is null; i++)
        {
            if (job.Scenes[i].File is not null)
                continue;
            var scene = job.Scenes[i].Scene;
            for (var attempt = 1; attempt <= Attempts; attempt++)
            {
                if (!HasSpace(job))
                {
                    stopped = "space";
                    break;
                }
                await hold.HideUiAsync(ct);
                var at = i;
                var camera = new ClipCamera(hold, filmFolder);
                PreviewResult result;
                VideoScene taken;
                try
                {
                    result = await player.PlayAsync(scene, sessionNum, offset, p => progress?.Invoke(new FilmProgress(at + 1, job.Scenes.Count, p.Share, scene.Label, p.Group)), ct, camera);
                    taken = result is { Ok: true, Clip: { } clip } ? await TakeAsync(job.Id, i, clip, ct) : new VideoScene(scene, Problem: result.Problem);
                }
                finally
                {
                    camera.Discard(); // moved already when it was good
                }
                job = store.Save(job with { Scenes = [.. job.Scenes.Select((s, k) => k == at ? taken with { Scene = scene, Cameras = result.Cameras } : s)] });
                log(FormattableString.Invariant($"AI Race Director: scene {i + 1} of {job.Scenes.Count} ({scene.Type} at {scene.Start:0.0} s): {(taken.File is null ? $"not filmed ({taken.Problem}), attempt {attempt}" : $"filmed, {taken.In:0.00}-{taken.Out:0.00} s of {result.Clip!.Active:0.00} s, {string.Join(", ", result.Cameras)}, started after {result.Clip.StartDelay:0.00} s")}."), taken.File is null);
                if (taken.File is not null || taken.Problem == "car")
                    break;
                if (Hopeless.Contains(taken.Problem))
                {
                    stopped = taken.Problem;
                    break;
                }
            }
        }
        var missing = job.Scenes.Count(s => s.File is null);
        return store.Save(job with { State = missing == 0 ? VideoState.Waiting : VideoState.Unfilmed, Problem = missing == 0 ? null : stopped ?? job.Scenes.First(s => s.File is null).Problem });
    }

    /// <summary>Films a few seconds from wherever the replay is, which tries the whole way from iRacing's capture to a
    /// finished video, and says what was measured. The job is ready to edit when it worked.</summary>
    public async Task<(VideoJob Job, IReadOnlyList<ReplayCheck> Checks)> TestAsync(VideoJob job, CancellationToken ct)
    {
        const double Length = 6;
        var checks = new List<ReplayCheck>();
        void Add(string name, bool ok, FormattableString detail) => checks.Add(new ReplayCheck(name, ok ? ReplayVerdict.Works : ReplayVerdict.NoResponse, FormattableString.Invariant(detail)));
        var state = hold.State;
        Add("Video capture turned on in iRacing", state.CaptureEnabled == true, $"{state.CaptureEnabled?.ToString() ?? "not reported"}");
        Add("Hide the replay controls", await hold.HideUiAsync(ct), $"camera state 0x{hold.State.CameraState ?? 0:x}");
        var scene = new StoryScene("test", "custom", 0, Length - 1, null, "", 1, false);
        var taken = new VideoScene(scene);
        var camera = new ClipCamera(hold, filmFolder);
        try
        {
            if (await camera.StartAsync(ct))
            {
                await hold.SpeedAsync(1, false, ct);
                await hold.DelayAsync(Length, ct);
            }
            var clip = await camera.StopAsync();
            await hold.PauseAsync(ct);
            Add("Start and stop filming", clip is not null, $"{(clip is null ? camera.Problem ?? "" : "")}{(clip is null ? "" : FormattableString.Invariant($"started after {clip.StartDelay:0.00} s, filmed {clip.Active:0.00} s"))}");
            if (clip is not null)
            {
                var info = await tools.InspectAsync(clip.File, ct);
                Add("Read the film", info is not null, $"{Path.GetExtension(clip.File)}, {new FileInfo(clip.File).Length / 1e6:0.0} MB, {info?.Seconds ?? 0:0.00} s, {info?.Width ?? 0}x{info?.Height ?? 0} at {info?.Fps ?? 0:0.##}");
                taken = await TakeAsync(job.Id, 0, clip with { In = 0.5, Out = Length - 0.5 }, ct);
            }
            else
            {
                taken = taken with { Problem = camera.Problem };
            }
        }
        finally
        {
            await camera.StopAsync();
            camera.Discard();
        }
        job = store.Save(job with { Scenes = [taken with { Scene = scene }], State = taken.File is null ? VideoState.Unfilmed : VideoState.Waiting, Problem = taken.Problem });
        return (job, checks);
    }

    /// <summary>Checks a film and moves it, as RacingCoach had it made, out of iRacing's folder into the job's.</summary>
    public async Task<VideoScene> TakeAsync(string jobId, int index, FilmedClip clip, CancellationToken ct)
    {
        var scene = new VideoScene(new StoryScene("", "", 0, 0, null, "", 1, false));
        var info = await tools.InspectAsync(clip.File, ct);
        if (info is null || info.Width < 2)
            return scene with { Problem = "captureFile" };
        // The film can be a little shorter than iRacing said it filmed; much shorter and the scene's end is missing
        if (info.Seconds < clip.Out - 0.35)
            return scene with { Problem = "captureShort" };
        var name = $"{index + 1:000}{Path.GetExtension(clip.File).ToLowerInvariant()}";
        var file = store.FilmOf(jobId, name);
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.Move(clip.File, file, overwrite: true);
        return scene with { File = name, In = clip.In, Out = Math.Min(clip.Out, info.Seconds) };
    }
}

/// <summary>Edits filmed jobs into videos, one at a time in the background. Never while the driver is in the car, as it
/// works the same graphics card: one that's under way is dropped and started again afterwards.</summary>
public sealed class VideoEditing : IAsyncDisposable
{
    private readonly VideoStore _store;
    private readonly IVideoTools _tools;
    private readonly Func<bool> _driving;
    private readonly Action<string, bool> _log;
    private readonly TimeSpan _poll;
    private readonly CancellationTokenSource _stop = new();
    private readonly SemaphoreSlim _wake = new(0);
    private readonly Task _task;
    private CancellationTokenSource? _current;

    public VideoEditing(VideoStore store, IVideoTools tools, Func<bool> driving, Action<string, bool> log, TimeSpan? poll = null)
    {
        (_store, _tools, _driving, _log, _poll) = (store, tools, driving, log, poll ?? TimeSpan.FromSeconds(1));
        _task = Task.Run(LoopAsync);
    }

    /// <summary>The job being edited and how far it is, or null.</summary>
    public (string Id, double Share)? Now { get; private set; }
    public void Wake() => _wake.Release();
    /// <summary>Stops an edit and marks it failed as cancelled; Retry edits it again from its films.</summary>
    public void Cancel(string id)
    {
        if (_store.Get(id) is { State: VideoState.Waiting or VideoState.Editing } job)
            _store.Save(job with { State = VideoState.Failed, Problem = "cancelled" });
        if (Now?.Id == id)
            _current?.Cancel();
    }
    public void Retry(string id)
    {
        if (_store.Get(id) is { State: VideoState.Failed } job && job.Filmed == job.Scenes.Count)
            _store.Save(job with { State = VideoState.Waiting, Problem = null });
        Wake();
    }

    private async Task LoopAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                var next = _driving() ? null : _store.Jobs.LastOrDefault(j => j.State == VideoState.Waiting);
                if (next is null)
                    await _wake.WaitAsync(_poll, _stop.Token);
                else
                    await EditAsync(next);
            }
            catch (OperationCanceledException)
            {
                // closing
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                _log($"AI Race Director: video queue: {e.Message}", true);
                await Task.Delay(TimeSpan.FromSeconds(5));
            }
        }
    }

    private async Task EditAsync(VideoJob job)
    {
        using var current = _current = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
        job = _store.Save(job with { State = VideoState.Editing, Problem = null });
        Now = (job.Id, 0);
        var part = Path.Combine(_store.FolderOf(job.Id), "video.part.mp4");
        var watch = WatchAsync(current);
        try
        {
            var first = await _tools.InspectAsync(_store.FilmOf(job.Id, job.Scenes.First(s => s.File is not null).File!), current.Token) ?? throw new VideoException("the first film can't be read");
            var plan = EditPlan.Build(job, file => _store.FilmOf(job.Id, file), first);
            var started = DateTime.UtcNow;
            try
            {
                await _tools.RenderAsync(plan, part, share => Now = (job.Id, share), current.Token);
            }
            catch (VideoException e) when (plan.Black.Count > 0)
            {
                _log($"AI Race Director: the fades couldn't be made ({e.Message}), so the video is made without them.", true);
                await _tools.RenderAsync(plan with { Black = [] }, part, share => Now = (job.Id, share), current.Token);
            }
            var made = await _tools.InspectAsync(part, current.Token);
            if (made is null || Math.Abs(made.Seconds - plan.Seconds) > 1 + plan.Seconds * 0.02)
                throw new VideoException(FormattableString.Invariant($"it came out {made?.Seconds ?? 0:0.0} s long instead of {plan.Seconds:0.0}"));
            var output = Place(part, job.OutputFolder, job.Name);
            _store.Save(job with { State = VideoState.Done, Output = output, FinishedAt = DateTimeOffset.UtcNow });
            _log(FormattableString.Invariant($"AI Race Director: video made in {(DateTime.UtcNow - started).TotalSeconds:0} s: {made.Seconds:0.0} s, {made.Width}x{made.Height} at {made.Fps:0.##}, {plan.Clips.Count} clips, {new FileInfo(output).Length / 1e6:0} MB."), false);
        }
        catch (OperationCanceledException) when (!_stop.IsCancellationRequested)
        {
            // The driver got in the car: again later. Cancelled by the driver: Cancel has said so already
            if (_store.Get(job.Id) is { State: VideoState.Editing } still)
                _store.Save(still with { State = VideoState.Waiting });
        }
        catch (Exception e) when (e is VideoException or IOException or UnauthorizedAccessException)
        {
            _log($"AI Race Director: the video couldn't be made: {e.Message}", true);
            if (_store.Get(job.Id) is not null)
                _store.Save(job with { State = VideoState.Failed, Problem = "edit" });
        }
        finally
        {
            current.Cancel();
            await watch;
            Now = null;
            _current = null;
            try
            {
                File.Delete(part);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // goes with the job's folder
            }
        }
    }

    private async Task WatchAsync(CancellationTokenSource current)
    {
        try
        {
            while (!_driving())
                await Task.Delay(_poll, current.Token);
            current.Cancel();
        }
        catch (OperationCanceledException)
        {
            // the edit is over
        }
    }

    /// <summary>Into the driver's folder under a name of its own: nothing there is ever replaced.</summary>
    public static string Place(string made, string folder, string name)
    {
        Directory.CreateDirectory(folder);
        var bad = Path.GetInvalidFileNameChars().Concat("<>:\"/\\|?*").ToHashSet();
        var safe = new string([.. name.Select(c => bad.Contains(c) || char.IsControl(c) ? ' ' : c)]).Trim(' ', '.');
        safe = safe.Length == 0 ? "RacingCoach" : safe[..Math.Min(100, safe.Length)].Trim();
        for (var n = 1; ; n++)
        {
            var target = Path.Combine(folder, n == 1 ? $"{safe}.mp4" : $"{safe} ({n}).mp4");
            if (File.Exists(target))
                continue;
            File.Move(made, target);
            return target;
        }
    }

    public async ValueTask DisposeAsync()
    {
        _stop.Cancel();
        await Task.WhenAny(_task, Task.Delay(TimeSpan.FromSeconds(5)));
    }
}
