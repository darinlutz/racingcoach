using System.Globalization;
using System.IO;
using RacingCoach.Collector.RaceDirector;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Replay;
using RacingCoach.Collector.RaceDirector.Video;
using RacingCoach.Collector.Simulators;
using SVappsLAB.iRacingTelemetrySDK;
using SVappsLAB.iRacingTelemetrySDK.SimControl;

namespace RacingCoach.Collector;

/// <summary>iRacing's documented replay and camera messages, over the SDK. Only ReplayController calls it.</summary>
internal sealed class IRacingReplayControl(Func<ISimController?> sim) : IReplayControl
{
    public void SetSpeed(int speed, bool slowMotion) => sim()?.Replay.SetPlaySpeed(speed, slowMotion);
    public void SeekFrame(int frame) => sim()?.Replay.SetPlayPosition(ReplayPositionMode.Begin, Math.Max(0, frame));
    public void SeekSessionTime(int sessionNum, int ms) => sim()?.Replay.SearchSessionTime(sessionNum, Math.Max(0, ms));
    public void Search(ReplaySearch search) => sim()?.Replay.Search(search switch
    {
        ReplaySearch.PreviousLap => ReplaySearchMode.PreviousLap,
        ReplaySearch.NextLap => ReplaySearchMode.NextLap,
        ReplaySearch.PreviousIncident => ReplaySearchMode.PreviousIncident,
        _ => ReplaySearchMode.NextIncident,
    });
    public void SwitchCamera(string carNumber, int group, int camera) => sim()?.Camera.SwitchToCar(carNumber, group, camera);
    public void SetCameraState(int state) => sim()?.Camera.SetState((CameraState)state);
    public void StartCapture() => sim()?.VideoCapture.Start();
    public void StopCapture() => sim()?.VideoCapture.Stop();
}

internal enum ReplayJob { None, Matching, Analyzing, Previewing, Diagnosing, Filming }

/// <summary>What the AI Race Director tab shows, made anew at each change. Notice is a Loc key with its values.</summary>
internal sealed record ReplayView
{
    public string? Track { get; init; }
    public bool FromFile { get; init; }
    /// <summary>The race sessions in the replay's session info.</summary>
    public IReadOnlyList<RaceMeta> Races { get; init; } = [];
    public IReadOnlyList<ReplayCandidate> Candidates { get; init; } = [];
    public bool Loaded { get; init; }
    public ReplayCandidate? Matched { get; init; }
    public ReplaySync? Sync { get; init; }
    public PreviewScenes? Scenes { get; init; }
    public ReplayDiagnosis? Diagnosis { get; init; }
    public IReadOnlyList<ReplayCheck> Checks { get; init; } = [];
    public ReplayJob Job { get; init; }
    public double Share { get; init; }
    public double? SecondsLeft { get; init; }
    public string? Now { get; init; }
    public (string Key, object?[] Args)? Notice { get; init; }
}

/// <summary>
/// AI Race Director's side of a replay open in iRacing (docs/ai-race-director.md, Phases 2 and 4): which of the driver's
/// races it is, lining its clock up with the race's timeline, making a timeline from a replay that has none, previewing
/// scenes and the diagnostics. Everything that moves the replay starts with a button press; the logic is in Core.
/// </summary>
internal sealed class RaceDirectorReplay : IAsyncDisposable
{
    private readonly RaceDirectorTimelines _timelines;
    private readonly Func<RacingCoachApi?> _api;
    private readonly Func<DirectorLimits> _limits;
    private readonly Action<string, bool> _log;
    private readonly ReplayController _controller;
    private readonly RaceTimelineRecorder _recorder;
    private readonly object _gate = new();
    private volatile ReplayState? _state;
    private volatile ReplayTelemetry? _telemetry;
    private volatile IReadOnlyList<double> _pcts = [];
    private volatile IReadOnlyList<CameraGroup> _groups = [];
    private volatile IReadOnlyList<ReplayCar> _cars = [];
    private volatile ReplayView _view = new();
    private volatile bool _fromFile, _recording;
    private string? _identity;
    private CancellationTokenSource? _cancel;
    private Task _job = Task.CompletedTask;
    private readonly LoggedVideoTools _tools;
    private readonly ProductionReporter _reporter;
    private static readonly string IRacingFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "iRacing");

    public RaceDirectorReplay(RaceDirectorTimelines timelines, IReplayControl control, Func<RacingCoachApi?> api, Func<DirectorLimits> limits, Action<string, bool> log)
    {
        (_timelines, _api, _limits, _log) = (timelines, api, limits, log);
        bool Diagnostics() => limits().Diagnostics;
        _tools = new LoggedVideoTools(new WindowsVideoTools(), Diagnostics, log);
        _controller = new ReplayController(new LoggedReplayControl(control, Diagnostics, log), () => _state, new RealReplayClock());
        _recorder = new RaceTimelineRecorder(timelines.Store, log, _ => timelines.Uploader.Wake());
        // Temporary, and apart from anything of the driver's: the films until the video is made, and a few days after
        Videos = new VideoStore(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RacingCoach", "RaceDirectorVideo"));
        try
        {
            if (Videos.Sweep(DateTimeOffset.UtcNow) is > 0 and var swept)
                log($"AI Race Director: deleted the temporary films of {swept} old video{(swept == 1 ? "" : "s")}.", false);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            log($"AI Race Director: couldn't delete old temporary films: {e.Message}", true);
        }
        Editing = new VideoEditing(Videos, _tools, () => _state?.Driving == true, log) { Culture = () => Language() is { } language ? Loc.Culture(language) : CultureInfo.CurrentCulture, Limits = limits };
        Uploads = new VideoUploader(Videos, _tools, () => _api(), () => _state?.Driving == true, log);
        _reporter = new ProductionReporter(Videos, () => _api(), () => FilmingId, typeof(RaceDirectorReplay).Assembly.GetName().Version?.ToString(3));
    }

    /// <summary>The driver's Preferred Language, once the site has said it.</summary>
    public Func<string?> Language { get; set; } = () => null;
    public VideoStore Videos { get; }
    public VideoEditing Editing { get; }
    public VideoUploader Uploads { get; }
    /// <summary>The job being filmed now.</summary>
    public string? FilmingId { get; private set; }
    public DirectorLimits Limits => _limits();
    /// <summary>iRacing's own capture settings, read from its app.ini.</summary>
    public static CaptureSettings Capture => CaptureSettings.Read(Path.Combine(IRacingFolder, "app.ini"));
    public static string DefaultVideoFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyVideos), "RacingCoach");

    public ReplayView View => _view;
    public ReplayState? State => _state;
    public IReadOnlyList<CameraGroup> Cameras => _groups;
    /// <summary>Why the replay can't be controlled now, or null.</summary>
    public ReplayStop? Refusal => _controller.Refusal;

    private void Show(Func<ReplayView, ReplayView> change)
    {
        lock (_gate)
            _view = change(_view);
    }
    private void Notice(string key, params object?[] args) => Show(v => v with { Notice = (key, args) });

    public void OnSessionInfo(TelemetrySessionInfo session, bool fromFile)
    {
        _fromFile = fromFile;
        var weekend = session.WeekendInfo;
        _groups = [.. (session.CameraInfo?.Groups ?? []).Where(g => !string.IsNullOrWhiteSpace(g.GroupName)).Select(g => new CameraGroup(g.GroupNum, g.GroupName!.Trim()))];
        _cars = [.. (session.DriverInfo?.Drivers ?? []).Where(d => d.CarIsPaceCar != 1 && d.IsSpectator != 1 && !string.IsNullOrWhiteSpace(d.CarNumber))
            .Select(d => new ReplayCar(d.CarIdx, d.CarNumber!.Trim(), d.UserName?.Trim() ?? "", d.UserID > 0 ? d.UserID : null, DriverBadges.FlagCode(d.FlairName)))];
        var races = RaceDirectorTimelines.Races(session);
        // Another replay, or another session: what was matched no longer holds
        var identity = $"{fromFile}|{weekend?.SubSessionID}|{weekend?.TrackName}|{string.Join(',', races.Select(r => r.SessionNum))}|{(weekend?.SubSessionID > 0 ? "" : string.Join(',', _cars.Select(c => c.Name)))}";
        var changed = identity != _identity;
        _identity = identity;
        var config = string.IsNullOrWhiteSpace(weekend?.TrackConfigName) ? "" : $" ({weekend.TrackConfigName.Trim()})";
        if (changed)
        {
            _cancel?.Cancel();
            Show(_ => new ReplayView { Track = $"{weekend?.TrackDisplayName}{config}", FromFile = fromFile, Races = races });
            _ = Task.Run(LoadRacesAsync);
        }
        else
        {
            Show(v => v with { Races = races });
        }
    }

    public void OnDisconnected()
    {
        _state = null;
        _identity = null;
        _cancel?.Cancel();
        Show(_ => new ReplayView());
    }

    /// <summary>Called with every telemetry sample. While driving it only notes that.</summary>
    public void OnSample(in TelemetryData d)
    {
        var state = new ReplayState
        {
            FromFile = _fromFile, Playing = d.IsReplayPlaying, Driving = d.IsOnTrack == true, Frame = d.ReplayFrameNum, FramesLeft = d.ReplayFrameNumEnd,
            Speed = d.ReplayPlaySpeed, SlowMotion = d.ReplayPlaySlowMotion == true, SessionNum = d.ReplaySessionNum, SessionTime = d.ReplaySessionTime,
            CameraCar = d.CamCarIdx, CameraGroup = d.CamGroupNumber, Camera = d.CamCameraNumber,
            CameraState = d.CamCameraState is { } camera ? (int)camera : null, CaptureEnabled = d.VidCapEnabled, Capturing = d.VidCapActive,
        };
        _state = state;
        if (state.Driving || !_controller.Busy)
            return;
        var pcts = d.CarIdxLapDistPct ?? [];
        var there = new double[pcts.Length];
        for (var i = 0; i < pcts.Length; i++)
            there[i] = pcts[i] is >= 0 and <= 1.0001f && d.CarIdxTrackSurface is var surfaces && (surfaces is null || i < surfaces.Length && (int)surfaces[i] >= 0) ? pcts[i] : -1;
        _pcts = there;
        _telemetry = new ReplayTelemetry(there.Count(p => p >= 0), d.CarIdxPosition?.Count(p => p > 0) ?? 0, d.CarIdxTrackSurface?.Any(s => (int)s >= 0) == true,
            d.CarIdxF2Time?.Any(t => t > 0) == true, d.Speed is > 0, d.PlayerCarMyIncidentCount, d.SessionFlags is { } flags ? (uint)flags : null, d.SessionState is { } s ? (int)s : null);
        if (_recording && state is { SessionNum: { } num, SessionTime: { } time } && _recorder.Wants(num, time))
            _recorder.Offer(RaceDirectorTimelines.Frame(d, num, time));
    }

    /// <summary>Asks the site which of the driver's races this may be. Sends iRacing nothing.</summary>
    public async Task LoadRacesAsync()
    {
        var view = _view;
        if (view.Races.Count == 0 || _api() is not { } api)
        {
            Show(v => v with { Loaded = view.Races.Count == 0 });
            return;
        }
        var (outcome, races, message) = await api.GetReplayRacesAsync(view.Races[0].SubSessionId, CancellationToken.None);
        if (outcome != RaceApiOutcome.Ok || races is null)
        {
            Notice("director.siteFailed", message);
            return;
        }
        var found = ReplayMatcher.Match(view.Races, races.Races);
        Show(v => v.Track == view.Track ? v with { Candidates = found, Loaded = true, Matched = v.Matched is { } m ? found.FirstOrDefault(c => c.Race.Id == m.Race.Id && c.SessionNum == m.SessionNum) : null } : v);
    }

    public void Cancel() => _cancel?.Cancel();

    // One thing at a time, each from a button. Whatever stops it is said in the tab, and iRacing is left as it was found
    private void Start(ReplayJob job, Func<ReplayHold, CancellationToken, Task> work)
    {
        lock (_gate)
        {
            if (_view.Job != ReplayJob.None)
                return;
            _view = _view with { Job = job, Share = 0, SecondsLeft = null, Now = null, Notice = null };
            _cancel = new CancellationTokenSource();
        }
        var ct = _cancel.Token;
        _job = Task.Run(async () =>
        {
            try
            {
                await using var hold = _controller.Take();
                hold.CarNumber = car => _cars.FirstOrDefault(c => c.CarIdx == car)?.CarNumber;
                hold.SlowMotionOffset = CollectorSettings.Load().ReplaySlowMotionOffset;
                await work(hold, ct);
            }
            catch (OperationCanceledException)
            {
                Notice("director.cancelled");
            }
            catch (ReplayStoppedException e)
            {
                Notice($"director.stop{e.Reason}");
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException or ArgumentException)
            {
                _log($"AI Race Director: {e.GetType().Name}: {e.Message}", true);
                Notice("director.failed", e.Message);
            }
            finally
            {
                Show(v => v with { Job = ReplayJob.None, Share = 0, SecondsLeft = null, Now = null });
            }
        });
    }

    public void Match(ReplayCandidate candidate) => Start(ReplayJob.Matching, async (hold, ct) =>
    {
        var api = _api() ?? throw new InvalidOperationException("no upload key");
        var (outcome, calibration, message) = await api.GetRaceCalibrationAsync(candidate.Race.Id, ct);
        if (outcome != RaceApiOutcome.Ok || calibration is null)
        {
            Notice("director.siteFailed", message);
            return;
        }
        var replay = _view.Races.First(r => r.SessionNum == candidate.SessionNum);
        var sync = await ReplayCalibration.RunAsync(hold, candidate.SessionNum, calibration.Windows, ReplayCalibration.CarMap(replay.Drivers, candidate.Race.Drivers),
            candidate.Race.TrackLengthM ?? replay.TrackLengthM ?? 4000, () => _pcts, ct);
        _log(string.Create(CultureInfo.InvariantCulture, $"AI Race Director: replay match {sync.Status}, offset {sync.OffsetSeconds:0.000} s, spread {sync.ErrorSeconds:0.000} s, cars within {sync.ErrorMeters:0.0} m, {sync.Reached} of {sync.Tried} moments in the replay."), false);
        if (sync.Status != SyncStatus.Matched)
        {
            Show(v => v with { Sync = sync, Matched = null, Scenes = null });
            Notice($"director.sync{sync.Status}");
            await api.ReportReplayUnmatchedAsync(candidate.Race.Id, ct);
            return;
        }
        Show(v => v with { Sync = sync, Matched = candidate });
        Notice("director.syncMatched", Math.Round(sync.ErrorMeters), sync.Reached, sync.Tried);
        await api.SaveReplayMatchAsync(candidate.Race.Id, new SavedReplayMatch(candidate.Certain ? "matched" : "manual", sync.OffsetSeconds, sync.ErrorSeconds), ct);
        await LoadScenesAsync(api, candidate, ct);
    });

    private async Task LoadScenesAsync(RacingCoachApi api, ReplayCandidate candidate, CancellationToken ct)
    {
        var (outcome, scenes, message) = await api.GetPreviewScenesAsync(candidate.Race.Id, ct);
        if (outcome == RaceApiOutcome.Ok)
            Show(v => v.Matched == candidate ? v with { Scenes = scenes } : v);
        else
            Notice("director.siteFailed", message);
    }

    /// <summary>The storyboards again, after a change on the site.</summary>
    public void ReloadScenes()
    {
        if (_view.Matched is { } matched && _api() is { } api)
            _ = Task.Run(() => LoadScenesAsync(api, matched, CancellationToken.None));
    }

    /// <summary>A replay file of a race with no timeline here or on the site, as far as is known.</summary>
    public RaceMeta? Analyzable
    {
        get
        {
            var view = _view;
            if (!view.FromFile || !view.Loaded || view.Races.Count == 0 || view.Candidates.Any(c => c.Certain))
                return null;
            return view.Races.FirstOrDefault(r => r.SubSessionId == 0 || !_timelines.Store.HasLive(r.RaceKey));
        }
    }

    public void Analyze(RaceMeta race, int topSpeed) => Start(ReplayJob.Analyzing, async (hold, ct) =>
    {
        // Offline there's no ID: the one it's given stays with it, so analyzing it again makes another
        var key = race.SubSessionId > 0 ? race.RaceKey : $"local-{Guid.NewGuid():n}";
        _timelines.Store.ForgetReplay(key);
        _recorder.Enabled = true;
        _recorder.SetRaces([race with { RaceKey = key, Source = "replay" }]);
        var started = false;
        AnalysisResult result;
        try
        {
            result = await new ReplayAnalyzer(hold).RunAsync(race.SessionNum, topSpeed, on => _recording = on, () =>
            {
                var recording = _recorder.Status.State == RaceRecorderState.Recording;
                started |= recording;
                return started && !recording; // the recorder closes a while into the cool-down
            }, p => Show(v => v with { Share = p.Share, SecondsLeft = p.SecondsLeft, Now = $"{p.Speed}x" }), ct);
        }
        finally
        {
            _recording = false;
            await _recorder.StopAsync();
            _recorder.Enabled = false;
        }
        _log(string.Create(CultureInfo.InvariantCulture, $"AI Race Director: replay analyzed: {result.FromTime:0}-{result.ToTime:0} s of the race in {result.Seconds:0} s at {result.Speed}x, samples at most {result.MaxGapMs:0} ms apart{(result.Problem is { } p ? $" (failed: {p}; asked for session {race.SessionNum}, the replay is at session {_state?.SessionNum}, {_state?.SessionTime:0.0} s, frame {_state?.Frame}, {_state?.FramesLeft} left, speed {_state?.Speed})" : "")}."), !result.Ok);
        if (!result.Ok)
        {
            Notice("director.analyzeFailed");
            return;
        }
        Notice("director.analyzed", TimeSpan.FromSeconds(result.ToTime - result.FromTime).ToString(@"h\:mm\:ss", CultureInfo.InvariantCulture));
        _timelines.Uploader.Retry(key);
        await _timelines.Uploader.SendAllAsync(ct);
        await LoadRacesAsync();
    });

    public void Preview(IReadOnlyList<StoryScene> scenes) => Start(ReplayJob.Previewing, async (hold, ct) =>
    {
        if (_view is not { Matched: { } matched, Sync: { Status: SyncStatus.Matched } sync })
            return;
        var map = ReplayCalibration.CarMap(_view.Races.First(r => r.SessionNum == matched.SessionNum).Drivers, matched.Race.Drivers);
        var player = new ShotPlayer(hold, _groups, car => map(car) is { } index ? _cars.FirstOrDefault(c => c.CarIdx == index) : null, new CameraRules());
        var (shown, settle) = (0, 0.0);
        string? problem = null;
        foreach (var scene in scenes)
        {
            var result = await player.PlayAsync(scene, matched.SessionNum, sync.OffsetSeconds,
                p => Show(v => v with { Share = (scenes.TakeWhile(s => s != scene).Count() + p.Share) / scenes.Count, Now = $"{scene.Label}{(p.Group is null ? "" : $" · {p.Group}")}" }), ct);
            _log(string.Create(CultureInfo.InvariantCulture, $"AI Race Director: previewed {scene.Type} at {scene.Start:0.0} s: {(result.Ok ? $"{string.Join(", ", result.Cameras)}{(result.Fallback ? " (fallback)" : "")}, ready in {result.SettleSeconds:0.0} s" : $"failed ({result.Problem})")}."), !result.Ok);
            if (result.Ok)
                (shown, settle) = (shown + 1, Math.Max(settle, result.SettleSeconds));
            else
                problem ??= result.Problem;
        }
        if (problem is null)
            Notice("director.previewed", shown);
        else
            Notice($"director.preview.{problem}", shown, scenes.Count);
    });

    public void Diagnose() => Start(ReplayJob.Diagnosing, async (hold, ct) =>
    {
        Show(v => v with { Checks = [], Diagnosis = null });
        var result = await new ReplayDiagnostics(hold, () => _telemetry).RunAsync(_groups, _cars, [.. _view.Races.Select(r => r.SessionNum)],
            check => Show(v => v with { Checks = [.. v.Checks, check], Now = check.Name }), ct);
        Show(v => v with { Diagnosis = result });
        if (result.SlowMotionOffset is { } offset)
        {
            var settings = CollectorSettings.Load();
            settings.ReplaySlowMotionOffset = offset;
            settings.Save();
        }
        _log("AI Race Director: replay diagnostics finished: " + string.Join("; ", result.Checks.GroupBy(c => c.Verdict).Select(g => $"{g.Count()} {g.Key}")), false);
        foreach (var check in result.Checks.Where(c => c.Verdict != ReplayVerdict.Works || c.Name.StartsWith("Session", StringComparison.Ordinal) || c.Name.StartsWith("Seek", StringComparison.Ordinal)))
            _log($"AI Race Director: {check.Verdict} {check.Name}: {check.Detail}", false);
        Notice("director.diagnosed", result.Checks.Count(c => c.Verdict == ReplayVerdict.Works), result.Checks.Count(c => c.Verdict is not ReplayVerdict.Skipped));
    });

    /// <summary>Films a list of scenes and puts them in line to be edited into a video. Only from the driver's button.</summary>
    public void MakeVideo(string name, IReadOnlyList<StoryScene> scenes, Storyboard? board)
    {
        if (_limits() is var limits && limits.TooLong(scenes.Sum(s => (s.End - s.Start) / s.Speed)))
            Notice("director.tooLong", limits.MaxSeconds / 60);
        else if (_view.Matched is { } matched)
            Film(NewJob(name) with { RaceId = matched.Race.Id, StoryboardId = board?.Id, Scenes = [.. scenes.Select(s => new VideoScene(s))] });
    }

    /// <summary>A job's commentary as it is on the site now. It's never what stops a video: without it, the job says how
    /// many lines it went without.</summary>
    private async Task<VideoJob> WithCommentaryAsync(VideoJob job, CancellationToken ct)
    {
        if (job.StoryboardId is null || !job.Options.Commentary || _api() is not { } api)
            return job;
        var (outcome, scenes, message) = await api.GetPreviewScenesAsync(job.RaceId, ct);
        if (outcome != RaceApiOutcome.Ok || scenes is null)
        {
            _log($"AI Race Director: the video's commentary couldn't be loaded: {message}", true);
            return job;
        }
        job = await SpeechLines.FetchAsync(Videos, job, scenes.Storyboards, api.GetRaceSpeechAsync, ct);
        if (job.Lines > 0)
            _log($"AI Race Director: commentary: {job.Speech.Count} of {job.Lines} lines ready.", job.SpeechMissing > 0);
        return job;
    }

    /// <summary>What a job's graphics show, as the site has it now, kept in the job's folder. Without it the video is made
    /// without them, and says so.</summary>
    private async Task WithGraphicsAsync(VideoJob job, CancellationToken ct)
    {
        if (job.Options.Graphics == GraphicsStyle.None || job.RaceId.Length == 0 || _api() is not { } api)
            return;
        var (outcome, json, message) = await api.GetRaceGraphicsAsync(job.RaceId, job.StoryboardId, job.Scenes.Select(s => s.Scene), ct);
        if (outcome != RaceApiOutcome.Ok || json is null || RaceGraphics.Read(json) is null)
        {
            _log($"AI Race Director: the video's graphics couldn't be loaded: {message}", true);
            return;
        }
        Directory.CreateDirectory(Videos.FolderOf(job.Id));
        await File.WriteAllTextAsync(Videos.GraphicsOf(job.Id), json, ct);
    }

    /// <summary>Makes a video again from its films, with the choices in the tab and the commentary as they are now.</summary>
    public void Redo(string id) => _ = Task.Run(async () =>
    {
        if (Videos.Get(id) is not { CanRedo: true } job)
            return;
        try
        {
            job = await WithCommentaryAsync(Videos.Save(job with { Options = OptionsNow() }), CancellationToken.None);
            await WithGraphicsAsync(job, CancellationToken.None);
            Editing.Redo(id);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            _log($"AI Race Director: the video's commentary couldn't be saved: {e.Message}", true);
        }
    });

    /// <summary>The scenes of a job that have no film yet, once its race's replay is open and matched again.</summary>
    public void FilmMissing(string id)
    {
        if (Videos.Get(id) is not { State: VideoState.Unfilmed, RaceId.Length: > 0 } job)
            return;
        if (_view.Matched?.Race.Id != job.RaceId)
            Notice("director.film.otherRace");
        else
            Film(job);
    }

    private static VideoJob NewJob(string name)
    {
        return new VideoJob { Id = Guid.NewGuid().ToString(), Name = name, CreatedAt = DateTimeOffset.UtcNow, OutputFolder = CollectorSettings.Load().VideoFolder ?? DefaultVideoFolder, Options = OptionsNow() };
    }

    private static VideoOptions OptionsNow()
    {
        var settings = CollectorSettings.Load();
        return new VideoOptions(settings.VideoSound, settings.VideoFades, Named(settings.VideoQuality, VideoQuality.High), settings.VideoCommentary,
            Named(settings.VideoGraphics, GraphicsStyle.Professional), Named(settings.VideoShape, VideoShape.Film)).For(Named(settings.VideoTarget, VideoTarget.None));

        static T Named<T>(string? name, T fallback) where T : struct, Enum => Enum.TryParse<T>(name, ignoreCase: true, out var value) && Enum.IsDefined(value) ? value : fallback;
    }

    // iRacing can mix the driver's microphone into its films, which nobody asked for here
    private bool MicrophoneOn()
    {
        if (Capture.Microphone != true)
            return false;
        Notice("director.film.mic");
        return true;
    }

    private static long? FreeBytes(string folder)
    {
        try
        {
            return Path.GetPathRoot(Path.GetFullPath(folder)) is { Length: > 0 } root ? new DriveInfo(root).AvailableFreeSpace : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return null; // a network folder
        }
    }

    private VideoFilming Filming(ReplayHold hold) => new(Videos, _tools, hold, Path.Combine(IRacingFolder, "videos"), FreeBytes, _log);

    private void Film(VideoJob job)
    {
        if (_view.Job != ReplayJob.None || MicrophoneOn())
            return;
        Start(ReplayJob.Filming, async (hold, ct) =>
        {
            if (_view is not { Matched: { } matched, Sync: { Status: SyncStatus.Matched } sync } || matched.Race.Id != job.RaceId)
                return;
            if (!await _reporter.MayFilmAsync(job, ct))
            {
                Notice("director.productionLimit");
                return;
            }
            var map = ReplayCalibration.CarMap(_view.Races.First(r => r.SessionNum == matched.SessionNum).Drivers, matched.Race.Drivers);
            var player = new ShotPlayer(hold, _groups, car => map(car) is { } index ? _cars.FirstOrDefault(c => c.CarIdx == index) : null, new CameraRules());
            var flags = matched.Race.Drivers.Select(d => (d.CarIdx, Flag: map(d.CarIdx) is { } index ? _cars.FirstOrDefault(c => c.CarIdx == index)?.Flag : null)).Where(d => d.Flag is not null).ToDictionary(d => d.CarIdx, d => d.Flag!);
            FilmingId = job.Id;
            try
            {
                job = Videos.Save(flags.Count > 0 ? job with { Flags = flags } : job);
                job = await WithCommentaryAsync(job, ct);
                await WithGraphicsAsync(job, ct);
                var left = job.Scenes.Count(s => s.File is null);
                var done = await Filming(hold).RunAsync(job, player, matched.SessionNum, sync.OffsetSeconds,
                    p => Show(v => v with { Share = (p.Scene - 1 + p.Share) / p.Of, Now = $"{p.Scene}/{p.Of} {p.Label}{(p.Camera is null ? "" : $" · {p.Camera}")}" }), ct);
                _log($"AI Race Director: filming finished: {done.Filmed} of {done.Scenes.Count} scenes ({left} were to film).", false);
                if (done.State == VideoState.Waiting)
                    Notice("director.filmed");
                else
                    Notice("director.filmedPart", done.Filmed, done.Scenes.Count);
            }
            finally
            {
                FilmingId = null;
                Editing.Wake();
            }
        });
    }

    /// <summary>A few seconds from where the replay is, made into a video: tries the capture and the editing.</summary>
    public void TestVideo(string name)
    {
        if (_view.Job != ReplayJob.None || MicrophoneOn())
            return;
        Start(ReplayJob.Filming, async (hold, ct) =>
        {
            Show(v => v with { Checks = [], Now = name });
            var job = Videos.Save(NewJob(name)); // no race, so the site isn't told of it
            FilmingId = job.Id;
            try
            {
                var (made, checks) = await Filming(hold).TestAsync(job, ct);
                var settings = Capture;
                Show(v => v with { Checks = [.. checks, new ReplayCheck("iRacing's capture settings", ReplayVerdict.Works,
                    $"on {settings.Enabled?.ToString() ?? "?"}, microphone {settings.Microphone?.ToString() ?? "?"}, {settings.Fps?.ToString(CultureInfo.InvariantCulture) ?? "?"} fps, size {settings.Size ?? "?"}")] });
                foreach (var check in _view.Checks)
                    _log($"AI Race Director: video test: {check.Verdict} {check.Name}: {check.Detail}", check.Verdict != ReplayVerdict.Works);
                if (made.State == VideoState.Waiting)
                {
                    Notice("director.filmed");
                }
                else
                {
                    Notice($"director.film.{made.Problem ?? "captureFile"}");
                    Videos.Remove(made.Id);
                }
            }
            finally
            {
                FilmingId = null;
                Editing.Wake();
            }
        });
    }

    public async ValueTask DisposeAsync()
    {
        _cancel?.Cancel();
        await Task.WhenAny(_job, Task.Delay(TimeSpan.FromSeconds(8)));
        await _recorder.DisposeAsync();
        await _reporter.DisposeAsync();
        await Uploads.DisposeAsync(); // goes on next time
        await Editing.DisposeAsync(); // one under way starts again next time
    }
}
