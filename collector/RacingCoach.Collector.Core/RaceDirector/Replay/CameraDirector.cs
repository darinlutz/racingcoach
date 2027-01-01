using RacingCoach.Collector.RaceDirector.Video;

namespace RacingCoach.Collector.RaceDirector.Replay;

/// <summary>A storyboard's scene, from the site. Times are the timeline's; the camera is one of CAMERA_KINDS in
/// src/lib/raceDirector/types.ts.</summary>
public sealed record StoryScene(string Id, string Type, double Start, double End, int? Car, string Camera, double Speed, bool Replay, string? Label = null);
/// <summary>Commentary is null when it has none, or it's turned off.</summary>
public sealed record Storyboard(string Id, string Name, IReadOnlyList<StoryScene> Scenes, VideoCommentary? Commentary = null);
/// <summary>What can be previewed: the race's biggest moments and its saved storyboards.</summary>
public sealed record PreviewScenes(IReadOnlyList<StoryScene> Moments, IReadOnlyList<Storyboard> Storyboards);

/// <summary>One uninterrupted stretch from one camera.</summary>
public sealed record Shot(double Start, double End, string Camera);

public sealed record CameraRules
{
    /// <summary>No camera is held for less than this many seconds of video.</summary>
    public double MinShot { get; init; } = 3.5;
    /// <summary>How long a battle stays on the television camera before a look from the car.</summary>
    public double BattleWide { get; init; } = 9;
    public double BattleOnboard { get; init; } = 4.5;
    /// <summary>How long a start stays wide before the camera follows the driver.</summary>
    public double StartWide { get; init; } = 10;
    /// <summary>Paused on the new car and camera, for the scene round it to load.</summary>
    public double SettleSeconds { get; init; } = 1.2;
    /// <summary>Played before the shot begins, so the camera has caught up with the car.</summary>
    public double LeadInSeconds { get; init; } = 1.0;
}

/// <summary>
/// Which camera shows what (docs/ai-race-director.md, Phase 4). Camera groups differ by track and their numbers mean
/// nothing, so a kind of camera is found by the group names session info lists, with others to fall back on.
/// </summary>
public static class CameraDirector
{
    private static readonly Dictionary<string, string[]> Names = new()
    {
        ["tv"] = ["tv1", "tv2", "tvmixed", "tv3", "tvstatic"],
        ["tvWide"] = ["tv3", "tvstatic", "tv2", "blimp", "chopper", "tv1", "tvmixed"],
        ["overhead"] = ["blimp", "chopper", "tv3", "tv2", "tv1"],
        ["chase"] = ["chase", "farchase", "tv1", "tv2"],
        ["rearChase"] = ["rearchase", "gearbox", "farchase", "chase", "tv1"],
        ["onboard"] = ["cockpit", "rollbar", "nose", "gyro", "chase", "tv1"],
        ["pit"] = ["pitlane", "pitlane2", "tv1", "tv2", "chase"],
    };
    public static IReadOnlyCollection<string> Kinds => Names.Keys;

    private static string Plain(string name) => new([.. name.Where(char.IsLetterOrDigit).Select(char.ToLowerInvariant)]);

    /// <summary>The groups to try for a kind of camera, best first; then every other group but the scenic one, which
    /// doesn't follow a car, so there's always something to show.</summary>
    public static IReadOnlyList<CameraGroup> Choices(string kind, IReadOnlyList<CameraGroup> groups)
    {
        var wanted = Names.GetValueOrDefault(kind) ?? Names["tv"];
        var found = wanted.Select(name => groups.FirstOrDefault(g => Plain(g.Name) == name)).OfType<CameraGroup>().ToList();
        return [.. found, .. groups.Where(g => !found.Contains(g) && Plain(g.Name) != "scenic")];
    }

    /// <summary>A scene as shots. Only long starts and battles change camera partway, and never for a moment; seconds of
    /// video, so slow motion counts longer.</summary>
    public static IReadOnlyList<Shot> Shots(StoryScene scene, CameraRules rules)
    {
        var speed = scene.Speed > 0 ? scene.Speed : 1;
        var length = (scene.End - scene.Start) / speed;
        var shots = new List<Shot>();
        void Add(double from, double to, string camera) => shots.Add(new Shot(scene.Start + from * speed, scene.Start + to * speed, camera));
        if (scene is { Type: "raceStart", Replay: false } && length >= rules.StartWide + rules.MinShot && scene.Camera is "tvWide" or "overhead")
        {
            Add(0, rules.StartWide, scene.Camera);
            Add(rules.StartWide, length, "tv");
            return shots;
        }
        if (scene is { Type: "battle", Replay: false, Camera: "tv" or "tvWide" })
        {
            var at = 0.0;
            while (length - at >= rules.BattleWide + rules.BattleOnboard + rules.MinShot)
            {
                Add(at, at + rules.BattleWide, scene.Camera);
                Add(at + rules.BattleWide, at + rules.BattleWide + rules.BattleOnboard, "onboard");
                at += rules.BattleWide + rules.BattleOnboard;
            }
            Add(at, length, scene.Camera);
            return shots;
        }
        return [new Shot(scene.Start, scene.End, scene.Camera)];
    }
}

public enum PreviewStep { Seeking, Camera, Playing, Done }
public sealed record PreviewProgress(PreviewStep Step, string? Group, double Share);
public sealed record PreviewResult(bool Ok, string? Problem, IReadOnlyList<string> Cameras, bool Fallback, double SettleSeconds, double PlayedSeconds, FilmedClip? Clip = null);

/// <summary>Plays one scene in iRacing: there, settled, on its camera, at its speed, to its end. With a
/// <see cref="ClipCamera"/> it's filmed too, from just before it to just after; without one, nothing is captured.</summary>
public sealed class ShotPlayer(ReplayHold hold, IReadOnlyList<CameraGroup> groups, Func<int, ReplayCar?> car, CameraRules rules)
{
    // Groups that didn't answer, so a fallback isn't waited for each time
    private readonly HashSet<int> _dead = [];
    /// <summary>Filmed on after a scene's end, so the cut never runs out of picture: on a real PC iRacing's films were whole
    /// seconds long, up to 1.13 s less than it filmed for (54.13 s gave 53.00, 23.48 gave 23.00, 6.32 gave 6.00).</summary>
    private const double FilmTail = 1.8;

    public async Task<PreviewResult> PlayAsync(StoryScene scene, int sessionNum, double offset, Action<PreviewProgress>? progress, CancellationToken ct, ClipCamera? film = null)
    {
        var started = hold.Clock.Seconds;
        var cameras = new List<string>();
        var fallback = false;
        PreviewResult Failed(string problem) => new(false, problem, cameras, fallback, hold.Clock.Seconds - started, 0);

        if (scene.Car is not { } index || car(index) is not { } target)
            return Failed("car");
        var shots = CameraDirector.Shots(scene, rules);
        progress?.Invoke(new PreviewProgress(PreviewStep.Seeking, null, 0));
        var lead = Math.Max(0, scene.Start + offset - rules.LeadInSeconds);
        if (!(await hold.SeekAsync(sessionNum, lead, ct)).Ok)
            return Failed("seek");

        async Task<bool> Aim(string kind)
        {
            var first = true;
            foreach (var group in CameraDirector.Choices(kind, groups))
            {
                if (_dead.Contains(group.Number))
                {
                    first = false;
                    continue;
                }
                if (hold.State is { } now && now.CameraCar == target.CarIdx && now.CameraGroup == group.Number || await hold.CameraAsync(target.CarIdx, target.CarNumber, group.Number, ct))
                {
                    fallback |= !first;
                    if (cameras.LastOrDefault() != group.Name)
                        cameras.Add(group.Name);
                    progress?.Invoke(new PreviewProgress(PreviewStep.Camera, group.Name, 0));
                    return true;
                }
                _dead.Add(group.Number);
                first = false;
            }
            return false;
        }

        if (!await Aim(shots[0].Camera))
            return Failed("camera");
        await hold.DelayAsync(rules.SettleSeconds, ct);
        if (film is not null)
        {
            try
            {
                return await film.StartAsync(ct) ? await Play() : Failed(film.Problem ?? "captureStart");
            }
            finally
            {
                await film.StopAsync(); // whatever happened, iRacing isn't left filming
            }
        }
        return await Play();

        async Task<PreviewResult> Play()
        {
            if (!await hold.PlayAsync(scene.Speed, ct))
                return Failed("speed");
            var settled = hold.Clock.Seconds - started;

            var playing = hold.Clock.Seconds;
            var next = 1;
            var (from, to) = (scene.Start + offset, scene.End + offset);
            // Real time it should take, and then some: a replay that ends early or stops must not hang this
            var limit = playing + (to - lead) / scene.Speed * 1.5 + 5;
            // When the scene began and ended, by the clock the film runs on
            double? began = null, ended = null;
            while (true)
            {
                var state = hold.State;
                var now = hold.Clock.Seconds;
                if (ended is { } over)
                {
                    if (now >= over + FilmTail)
                        break;
                    await hold.Clock.Delay(ReplayController.PollSeconds, ct);
                    continue;
                }
                if (state.SessionNum != sessionNum || state.SessionTime is not { } t || hold.Clock.Seconds > limit)
                {
                    await hold.PauseAsync(ct);
                    return Failed("ended");
                }
                if (t >= from)
                    began ??= now - (t - from) / scene.Speed;
                if (t >= to)
                {
                    ended = now - (t - to) / scene.Speed;
                    if (film is null)
                        break;
                    continue;
                }
                if (next < shots.Count && t >= shots[next].Start + offset)
                    await Aim(shots[next++].Camera); // one that can't be had leaves the shot as it is
                progress?.Invoke(new PreviewProgress(PreviewStep.Playing, cameras[^1], Math.Clamp((t - from) / (to - from), 0, 1)));
                await hold.Clock.Delay(ReplayController.PollSeconds, ct);
            }
            var played = hold.Clock.Seconds - playing;
            FilmedClip? clip = null;
            if (film is not null)
            {
                clip = await film.StopAsync();
                if (clip is null)
                    return Failed(film.Problem ?? "captureFile");
                clip = clip with { In = Math.Max(0, began!.Value - film.ActiveAt), Out = ended!.Value - film.ActiveAt };
            }
            await hold.PauseAsync(ct);
            progress?.Invoke(new PreviewProgress(PreviewStep.Done, cameras[^1], 1));
            return new PreviewResult(true, null, cameras, fallback, settled, played, clip);
        }
    }
}
