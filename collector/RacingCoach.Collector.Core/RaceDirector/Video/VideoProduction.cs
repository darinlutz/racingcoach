using System.Globalization;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Replay;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>Reading and making video files: Windows' own editing in the collector, a stand-in in the tests.</summary>
public interface IVideoTools
{
    /// <summary>Null when it isn't a video that can be used.</summary>
    Task<ClipInfo?> InspectAsync(string file, CancellationToken ct);
    /// <summary>A film's or an MP3's sound as the WAV SoundMix reads. False when it has none, or it can't be read.</summary>
    Task<bool> DecodeAsync(string file, string wav, CancellationToken ct);
    /// <summary>A silent copy of a film that plays at a share of its speed. False when it can't be made.</summary>
    Task<bool> SlowAsync(string file, string slowed, double speed, CancellationToken ct);
    /// <summary>Draws cards as PNGs of a size in pixels. Throws VideoException when it can't.</summary>
    Task PaintAsync(IReadOnlyList<CardPicture> cards, CancellationToken ct);
    /// <summary>Makes the video. Throws VideoException when it can't.</summary>
    Task RenderAsync(EditPlan plan, string output, Action<double> progress, CancellationToken ct);
}

public sealed record CardPicture(Card Card, int Width, int Height, string File);

public sealed class VideoException(string message, Exception? inner = null) : Exception(message, inner);

public sealed record FilmProgress(int Scene, int Of, double Share, string? Label, string? Camera);

/// <summary>Films a job's scenes that have no film yet, one at a time, each checked and saved before the next, so one that
/// fails is filmed again without the rest.</summary>
public sealed class VideoFilming(VideoStore store, IVideoTools tools, ReplayHold hold, string filmFolder, Func<string, long?> freeBytes, Action<string, bool> log)
{
    /// <summary>Bytes a second of film may take: iRacing's 1080p at 60 with room to spare. Its own rate isn't documented.</summary>
    public const long FilmBytesPerSecond = 6_000_000, SpareBytes = 2_000_000_000;
    private const int Attempts = 3;
    /// <summary>iRacing's first film after it starts came out short on a real PC, twice out of twice, so the first one is
    /// this long and thrown away.</summary>
    private const double WarmUpSeconds = 2;
    // Nothing would be different the second time, or for the next scene
    private static readonly string[] Hopeless = ["captureOff", "captureBusy", "captureStart"];

    public static double SecondsLeft(VideoJob job) => job.Scenes.Where(s => s.File is null).Sum(s => s.Scene.End - s.Scene.Start + 8);

    public bool HasSpace(VideoJob job) => new[] { filmFolder, store.Folder, job.OutputFolder }
        .All(f => freeBytes(f) is not { } free || free > SpareBytes + (long)(SecondsLeft(job) * FilmBytesPerSecond));

    public async Task<VideoJob> RunAsync(VideoJob job, ShotPlayer player, int sessionNum, double offset, Action<FilmProgress>? progress, CancellationToken ct)
    {
        var (began, before) = (hold.Clock.Seconds, job.FilmMs);
        long Spent() => before + (long)((hold.Clock.Seconds - began) * 1000);
        string? stopped = job.Filmed == job.Scenes.Count ? null : HasSpace(job) ? await WarmUpAsync(ct) : "space";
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
                double? length = null;
                try
                {
                    result = await player.PlayAsync(scene with { Speed = 1 }, sessionNum, offset, p => progress?.Invoke(new FilmProgress(at + 1, job.Scenes.Count, p.Share, scene.Label, p.Group)), ct, camera);
                    (taken, length) = result is { Ok: true, Clip: { } clip } ? await TakeAsync(job.Id, i, clip, scene.Speed, ct) : (new VideoScene(scene, Problem: result.Problem), null);
                }
                finally
                {
                    camera.Discard(); // moved already when it was good
                }
                job = store.Save(job with { FilmMs = Spent(), Scenes = [.. job.Scenes.Select((s, k) => k == at ? taken with { Scene = scene, Cameras = result.Cameras } : s)] });
                var last = attempt == Attempts || taken.Problem == "car" || Hopeless.Contains(taken.Problem);
                var measured = result.Clip is { } c ? FormattableString.Invariant($", scene {c.In:0.00}-{c.Out:0.00} s of a {length ?? 0:0.00} s film that took {c.Active:0.00} s, started after {c.StartDelay:0.00} s") : "";
                var slow = scene.Speed >= 1 ? "" : taken.File is null ? "" : taken.Silent ? FormattableString.Invariant($", slowed to {scene.Speed:0.##}x") : ", couldn't be slowed down so it's at normal speed";
                log(FormattableString.Invariant($"AI Race Director: scene {i + 1} of {job.Scenes.Count} ({scene.Type} at {scene.Start:0.0} s): {(taken.File is null ? $"{(last ? "not filmed" : "filming it again")} ({taken.Problem}), attempt {attempt}" : $"filmed, {string.Join(", ", result.Cameras)}")}{slow}{measured}."), taken.File is null && last);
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
        return store.Save(job with { FilmMs = Spent(), State = missing == 0 ? VideoState.Waiting : VideoState.Unfilmed, Problem = missing == 0 ? null : stopped ?? job.Scenes.First(s => s.File is null).Problem });
    }

    /// <summary>Films a moment of wherever the replay is and throws it away. Why nothing can be filmed, or null.</summary>
    private async Task<string?> WarmUpAsync(CancellationToken ct)
    {
        await hold.HideUiAsync(ct);
        var camera = new ClipCamera(hold, filmFolder);
        try
        {
            if (!await camera.StartAsync(ct))
                return camera.Problem;
            await hold.SpeedAsync(1, false, ct);
            await hold.DelayAsync(WarmUpSeconds, ct);
            if (await camera.StopAsync() is { } clip)
                log(FormattableString.Invariant($"AI Race Director: ready to film (a {(await tools.InspectAsync(clip.File, ct))?.Seconds ?? 0:0.00} s film took {clip.Active:0.00} s)."), false);
            return null;
        }
        finally
        {
            await camera.StopAsync();
            camera.Discard();
        }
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
        if (await WarmUpAsync(ct) is null)
            await hold.PauseAsync(ct);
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
                // Only commentary needs it, but this is where to find out
                var wav = Path.Combine(store.FolderOf(job.Id), "test.wav");
                var decoded = await tools.DecodeAsync(clip.File, wav, ct);
                using (var sound = decoded ? WavFile.Open(wav) : null)
                    Add("Read the film's sound", sound is not null && info is not null && Math.Abs(sound.Seconds - info.Seconds) < 0.5, $"{(sound is null ? "none" : FormattableString.Invariant($"{sound.Seconds:0.00} s"))}");
                File.Delete(wav);
                var half = Path.Combine(store.FolderOf(job.Id), "test-slow" + Path.GetExtension(clip.File));
                var slowed = await tools.SlowAsync(clip.File, half, 0.5, ct) ? await tools.InspectAsync(half, ct) : null;
                Add("Slow the film down", slowed is not null && info is not null && Slowed(slowed, info, 0.5), $"{slowed?.Seconds ?? 0:0.00} s at half speed");
                File.Delete(half);
                (taken, _) = await TakeAsync(job.Id, 0, clip with { In = 0.5, Out = Length - 0.5 }, 1, ct);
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

    private static bool Slowed(ClipInfo slowed, ClipInfo film, double speed) => Math.Abs(slowed.Seconds * speed - film.Seconds) < 0.1 + film.Seconds * 0.02;

    /// <summary>Checks a film and moves it, as RacingCoach had it made, out of iRacing's folder into the job's, slowed down
    /// for slow motion: iRacing's own films of its slow motion came out too short to use. One that can't be slowed down stays
    /// at normal speed. And how long the film was.</summary>
    public async Task<(VideoScene Scene, double? Seconds)> TakeAsync(string jobId, int index, FilmedClip clip, double speed, CancellationToken ct)
    {
        var scene = new VideoScene(new StoryScene("", "", 0, 0, null, "", 1, false));
        var info = await tools.InspectAsync(clip.File, ct);
        if (info is null || info.Width < 2)
            return (scene with { Problem = "captureFile" }, info?.Seconds);
        // The film can be a little shorter than iRacing said it filmed; much shorter and the scene's end is missing
        if (info.Seconds < clip.Out - 0.35)
            return (scene with { Problem = "captureShort" }, info.Seconds);
        var name = $"{index + 1:000}{Path.GetExtension(clip.File).ToLowerInvariant()}";
        var file = store.FilmOf(jobId, name);
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        var taken = scene with { File = name, In = clip.In, Out = Math.Min(clip.Out, info.Seconds) };
        if (speed < 1)
        {
            var slow = store.FilmOf(jobId, "slow-" + name);
            var made = await tools.SlowAsync(clip.File, slow, speed, ct);
            var slowed = made ? await tools.InspectAsync(slow, ct) : null;
            if (slowed is not null && Slowed(slowed, info, speed))
            {
                File.Move(slow, file, overwrite: true); // the film itself is discarded with the camera
                return (taken with { In = taken.In / speed, Out = Math.Min(taken.Out / speed, slowed.Seconds), Silent = true }, info.Seconds);
            }
            if (made)
                log(FormattableString.Invariant($"AI Race Director: a {info.Seconds:0.00} s film slowed to {speed:0.##}x came out {slowed?.Seconds ?? 0:0.00} s long, so it isn't used."), true);
            File.Delete(slow);
        }
        File.Move(clip.File, file, overwrite: true);
        return (taken, info.Seconds);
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

    /// <summary>A finished or failed video, made again from its films with the choices and commentary the job has now. The one there
    /// already stays.</summary>
    public void Redo(string id)
    {
        if (_store.Get(id) is { CanRedo: true } job)
            _store.Save(job with { State = VideoState.Waiting, Problem = null });
        Wake();
    }

    /// <summary>The language the graphics' dates and capitals are in.</summary>
    public Func<CultureInfo> Culture { get; init; } = () => CultureInfo.InvariantCulture;

    /// <summary>What an Admin allows now: how big a video is, its mark.</summary>
    public Func<DirectorLimits> Limits { get; init; } = () => new DirectorLimits();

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
            var opening = job.Scenes.First(s => s.File is not null);
            var first = await _tools.InspectAsync(_store.FilmOf(job.Id, opening.File!), current.Token) ?? throw new VideoException("the first film can't be read");
            if (opening.Silent)
                first = first with { Fps = first.Fps / opening.Scene.Speed }; // the others' rate, not a slowed one's
            var started = DateTime.UtcNow;
            var branding = Limits().Mark;
            var (plan, drawn) = await DrawAsync(job, first, branding, current.Token);
            var (mix, spoken) = await MixAsync(job, plan, current.Token);
            plan = plan with { Mix = mix };
            var (most, smaller) = (job.Options.Target.Rules()?.Bytes, 0);
            while (true)
            {
                try
                {
                    await _tools.RenderAsync(plan, part, share => Now = (job.Id, share), current.Token);
                    if (most is not { } limit || new FileInfo(part).Length is var bytes && bytes <= limit || smaller == 2)
                        break;
                    smaller++;
                    _log(FormattableString.Invariant($"AI Race Director: the video came out at {bytes / 1e6:0.0} MB, over {job.Options.Target.Rules()!.Label}'s {limit / 1e6:0} MB, so it's made again smaller."), false);
                    plan = plan with { Encoding = plan.Encoding.Smaller(bytes, limit) };
                }
                catch (VideoException e) when (plan.Over.Count > 0 || plan.Closing.Count > 0 || plan.Frame is not null)
                {
                    _log($"AI Race Director: the video couldn't be made with graphics ({e.Message}), so it's made without them, as filmed.", true);
                    (plan, drawn) = (Plain(job, first), false);
                    (mix, spoken) = await MixAsync(job, plan, current.Token);
                    plan = plan with { Mix = mix };
                }
                catch (VideoException e) when (plan.Black.Count > 0)
                {
                    _log($"AI Race Director: the video couldn't be made with fades ({e.Message}), so it's made without them.", true);
                    plan = plan with { Black = [] };
                }
                catch (VideoException e) when (plan.Mix is not null)
                {
                    _log($"AI Race Director: the video couldn't be made with commentary ({e.Message}), so it's made without it.", true);
                    (plan, spoken) = (plan with { Mix = null }, 0);
                }
            }
            var made = await _tools.InspectAsync(part, current.Token);
            if (made is null || Math.Abs(made.Seconds - plan.Seconds) > 1 + plan.Seconds * 0.02)
                throw new VideoException(FormattableString.Invariant($"it came out {made?.Seconds ?? 0:0.0} s long instead of {plan.Seconds:0.0}"));
            var output = Place(part, job.OutputFolder, job.Options.Target.Rules() is { } rules ? $"{job.Name[..Math.Min(80, job.Name.Length)]} - {rules.Label}" : job.Name);
            job = _store.Save(job with { State = VideoState.Done, Output = output, Bytes = new FileInfo(output).Length, Upload = null, FinishedAt = DateTimeOffset.UtcNow, Spoken = spoken, Drawn = drawn,
                Seconds = made.Seconds, Width = made.Width, Height = made.Height, EditMs = (long)(DateTime.UtcNow - started).TotalMilliseconds, Branded = branding == Branding.None ? null : plan.Closing.Count > 0 });
            if (job.Branded == false)
                _log("AI Race Director: the video has no RacingCoach.app mark, as its pictures couldn't be made.", true);
            _log(FormattableString.Invariant($"AI Race Director: video made in {(DateTime.UtcNow - started).TotalSeconds:0} s: {made.Seconds:0.0} s, {made.Width}x{made.Height} at {made.Fps:0.##}, {plan.Clips.Count} clips, {(plan.Over.Count == 0 ? "no graphics" : $"{job.Options.Graphics} graphics ({plan.Over.Count} pictures)")}, {spoken} of {job.Lines} lines of commentary, {job.Bytes / 1e6:0} MB."), false);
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
                DeleteWavs(job.Id);
                if (Directory.Exists(PicturesOf(job.Id)))
                    Directory.Delete(PicturesOf(job.Id), recursive: true);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // goes with the job's folder
            }
        }
    }

    private string PicturesOf(string id) => Path.Combine(_store.FolderOf(id), "pictures");

    /// <summary>The cut with its graphics and its shape. Whatever can't be drawn is left out, never what stops a video.</summary>
    private async Task<(EditPlan Plan, bool Drawn)> DrawAsync(VideoJob job, ClipInfo first, Branding branding, CancellationToken ct)
    {
        string Film(string file) => _store.FilmOf(job.Id, file);
        var plain = Plain(job, first);
        if (branding == Branding.None && job.Options is { Graphics: GraphicsStyle.None, Shape: VideoShape.Film })
            return (plain, false);
        try
        {
            var frame = VideoFrame.For(first, job.Options.Shape, Lines(job));
            var size = first with { Width = frame.Width, Height = frame.Height };
            var fps = VideoTargets.Encode(size, job.Options, plain.Seconds).Fps;
            var clips = new List<GraphicsClip>();
            foreach (var (scene, clip) in EditPlan.Filmed(job).Zip(plain.Clips))
                clips.Add(new GraphicsClip(scene, clips.Count == 0 ? 0 : clips[^1].End, clip.Out - clip.In));
            var file = _store.GraphicsOf(job.Id);
            var data = job.Options.Graphics != GraphicsStyle.None && File.Exists(file) ? RaceGraphics.Read(await File.ReadAllTextAsync(file, ct)) : null;
            var graphics = await Task.Run(() => GraphicsDirector.Plan(data, clips, frame, fps, job.Options.Graphics, Culture(), job.Flags, branding), ct);
            Directory.CreateDirectory(PicturesOf(job.Id));
            var pictures = new Dictionary<string, CardPicture>();
            string Picture(Card card, double width, double height)
            {
                var (w, h) = (Math.Max(1, (int)width), Math.Max(1, (int)height));
                var key = $"{card.Key}-{w}x{h}";
                if (!pictures.TryGetValue(key, out var picture))
                    pictures[key] = picture = new CardPicture(card, w, h, Path.Combine(PicturesOf(job.Id), key + ".png"));
                return picture.File;
            }
            var over = (graphics?.Over ?? []).Select(s => new EditPicture(Picture(s.Card, s.W, s.H), s.Layer, s.At, s.Seconds, s.X, s.Y, s.W, s.H, s.Opacity)).ToList();
            var closing = (graphics?.Closing ?? []).Select(s => new EditStill(Picture(s.Card, frame.Width, frame.Height), s.Seconds)).ToList();
            var back = frame.Whole ? null : Picture(graphics?.Back ?? GraphicsDirector.Behind(frame.Width, frame.Height), frame.Width, frame.Height);
            await _tools.PaintAsync([.. pictures.Values], ct);
            var plan = EditPlan.Build(job, Film, size, closing);
            return (plan with { Encoding = plan.Encoding with { Fps = fps }, Over = over, Back = back, Frame = frame.Whole ? null : frame }, data is not null);
        }
        catch (Exception e) when (e is VideoException or IOException or UnauthorizedAccessException)
        {
            _log($"AI Race Director: the video's graphics couldn't be drawn ({e.Message}), so it's made without them, as filmed.", true);
            return (plain, false);
        }
    }

    private int Lines(VideoJob job) => Math.Min(job.Options.Target.Rules()?.Lines ?? int.MaxValue, Limits().MaxLines);

    /// <summary>The cut as it was filmed, no bigger than what it's for takes or an Admin allows.</summary>
    private EditPlan Plain(VideoJob job, ClipInfo first)
    {
        var frame = VideoFrame.For(first, VideoShape.Film, Lines(job));
        return EditPlan.Build(job, file => _store.FilmOf(job.Id, file), first with { Width = frame.Width, Height = frame.Height });
    }

    private void DeleteWavs(string id)
    {
        if (Directory.Exists(_store.FolderOf(id)))
            foreach (var wav in Directory.GetFiles(_store.FolderOf(id), "*.wav"))
                File.Delete(wav);
    }

    /// <summary>The sound of a video with commentary, and how many lines are in it. No commentary, or none of it usable, and
    /// the films keep their own sound.</summary>
    private async Task<(string? File, int Lines)> MixAsync(VideoJob job, EditPlan plan, CancellationToken ct)
    {
        if (!job.Options.Commentary || job.Speech.Count == 0)
            return (null, 0);
        try
        {
            string Wav(string file) => _store.FilmOf(job.Id, Path.GetFileNameWithoutExtension(file) + ".wav");
            var lengths = new Dictionary<string, double>();
            foreach (var name in job.Speech.Select(l => l.File).OfType<string>().Distinct())
            {
                using var voice = await _tools.DecodeAsync(_store.FilmOf(job.Id, name), Wav(name), ct) ? WavFile.Open(Wav(name)) : null;
                if (voice is not null)
                    lengths[name] = voice.Seconds;
                else
                    _log($"AI Race Director: Windows couldn't read the voice {name}, so it's left out.", true);
            }
            var placed = SoundMix.Place(job, l => lengths.GetValueOrDefault(l.File!));
            if (placed.Count == 0)
                return (null, 0);
            var films = new List<SoundFilm>();
            var (at, silent) = (0.0, 0);
            foreach (var clip in plan.Clips)
            {
                if (plan.Sound && !clip.Silent && await _tools.DecodeAsync(clip.File, Wav(clip.File), ct))
                    films.Add(new SoundFilm(Wav(clip.File), clip.In, clip.Out, at));
                else if (plan.Sound && !clip.Silent)
                    silent++;
                at += clip.Out - clip.In;
            }
            // The engines are the point of the film: never swapped for silence with voices over it
            if (silent > 0)
                throw new VideoException($"the sound of {silent} of {plan.Clips.Count} films can't be read");
            var mix = Path.Combine(_store.FolderOf(job.Id), "mix.wav");
            await Task.Run(() => SoundMix.Write(mix, plan.Seconds, films, [.. placed.Select(p => new SoundLine(Wav(p.Line.File!), p.At))], ct), ct);
            return (mix, placed.Count);
        }
        catch (Exception e) when (e is VideoException or IOException or UnauthorizedAccessException)
        {
            _log($"AI Race Director: the commentary couldn't be mixed in ({e.Message}), so the video is made without it.", true);
            return (null, 0);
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
