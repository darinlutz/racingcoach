using System.Globalization;
using System.Text;

namespace RacingCoach.Collector.RaceDirector.Replay;

public enum ReplayVerdict { Works, NoResponse, WrongResult, NotReported, Skipped }

/// <summary>One thing tried or read, with what was measured, in English like the activity log it's copied with.</summary>
public sealed record ReplayCheck(string Name, ReplayVerdict Verdict, string Detail);

public sealed record CameraGroup(int Number, string Name);

/// <summary>A car of the replay's session info that the camera can follow.</summary>
public sealed record ReplayCar(int CarIdx, string CarNumber, string Name, int? CustomerId, string? Flag = null);

/// <summary>What the telemetry gives while a replay plays, beside the replay's own state.</summary>
public sealed record ReplayTelemetry(int CarsPlaced, int CarsWithPosition, bool Surfaces, bool GapsToLeader, bool OwnSpeed, int? OwnIncidents, uint? Flags, int? SessionState);

public sealed record ReplayDiagnosis(IReadOnlyList<ReplayCheck> Checks, int? SlowMotionOffset, double? FramesPerSecond)
{
    public bool CanSeek => Works("Seek to a session time");
    public bool CanPlay => Works("Pause") && Works("Play at 1x");
    public bool CanSwitch => Checks.Any(c => c.Name.StartsWith("Camera ", StringComparison.Ordinal) && c.Verdict == ReplayVerdict.Works);
    private bool Works(string name) => Checks.Any(c => c.Name == name && c.Verdict == ReplayVerdict.Works);

    public string Report()
    {
        var text = new StringBuilder("RacingCoach AI Race Director: replay diagnostics\n");
        foreach (var check in Checks)
            text.Append(CultureInfo.InvariantCulture, $"{check.Verdict,-12} {check.Name}: {check.Detail}\n");
        return text.ToString();
    }
}

/// <summary>
/// Tries each documented replay command on the replay that's open and measures what the telemetry does after it, as the
/// SDK's documentation doesn't say what a given iRacing build, track or replay really allows. Letting go of the hold puts
/// the replay back.
/// </summary>
public sealed class ReplayDiagnostics(ReplayHold hold, Func<ReplayTelemetry?> telemetry)
{
    public async Task<ReplayDiagnosis> RunAsync(IReadOnlyList<CameraGroup> groups, IReadOnlyList<ReplayCar> cars, IReadOnlyList<int> raceSessions, Action<ReplayCheck>? progress, CancellationToken ct)
    {
        var checks = new List<ReplayCheck>();
        int? slowOffset = null;
        double? fps = null;
        void Add(string name, ReplayVerdict verdict, string detail)
        {
            var check = new ReplayCheck(name, verdict, detail);
            checks.Add(check);
            progress?.Invoke(check);
        }
        static string N(double? v, string format = "0.##") => v?.ToString(format, CultureInfo.InvariantCulture) ?? "not reported";
        void Reported(string name, object? value) =>
            Add(name, value is null ? ReplayVerdict.NotReported : ReplayVerdict.Works, value is null ? "not reported" : Convert.ToString(value, CultureInfo.InvariantCulture)!);

        var s = hold.State;
        Reported("Replay detected", s.FromFile ? "a replay file" : "the session's own replay");
        Reported("IsReplayPlaying", s.Playing);
        Reported("Frame number", s.Frame);
        Reported("Frames to the end", s.FramesLeft);
        Reported("Session number", s.SessionNum);
        Reported("Session time", s.SessionTime);
        Reported("Playback speed", s.Speed);
        Add("Race sessions in session info", raceSessions.Count > 0 ? ReplayVerdict.Works : ReplayVerdict.NotReported, raceSessions.Count > 0 ? $"number {string.Join(", ", raceSessions)}" : "none");
        Add("Drivers in session info", cars.Count > 0 ? ReplayVerdict.Works : ReplayVerdict.NotReported, $"{cars.Count}");
        Add("Camera groups in session info", groups.Count > 0 ? ReplayVerdict.Works : ReplayVerdict.NotReported,
            groups.Count > 0 ? string.Join(", ", groups.Select(g => $"{g.Number} {g.Name}")) : "none");

        // Rates are measured over real time: the session clock's own seconds a second
        async Task<(double? Rate, double? Frames)> Rate(double seconds)
        {
            var (a, at) = (hold.State, hold.Clock.Seconds);
            await hold.DelayAsync(seconds, ct);
            var (b, passed) = (hold.State, hold.Clock.Seconds - at);
            return a.SessionNum == b.SessionNum ? ((b.SessionTime - a.SessionTime) / passed, (b.Frame - a.Frame) / passed) : (null, null);
        }

        async Task Speed(string name, int speed, bool slow, double seconds, Func<double, bool> right, Action<double, double?>? measured = null)
        {
            if (!await hold.SpeedAsync(speed, slow, ct))
            {
                Add(name, ReplayVerdict.NoResponse, $"iRacing reports speed {N(hold.State.Speed)}{(hold.State.SlowMotion ? " in slow motion" : "")}");
                return;
            }
            await hold.DelayAsync(0.5, ct);
            var (rate, frames) = await Rate(seconds);
            Add(name, rate is null ? ReplayVerdict.NotReported : right(rate.Value) ? ReplayVerdict.Works : ReplayVerdict.WrongResult, $"measured {N(rate, "0.###")}x, {N(frames, "0.#")} frames a second");
            if (rate is { } r)
                measured?.Invoke(r, frames);
        }

        var home = hold.State;
        ReplayTelemetry? racing = null;
        await Speed("Pause", 0, false, 1, r => Math.Abs(r) < 0.02);
        await Speed("Play at 1x", 1, false, 3, r => r is > 0.85 and < 1.15, (r, f) => fps = f / r);
        await Speed("Play at 4x", 4, false, 2, r => r is > 3 and < 5);
        await Speed("Play at 16x", 16, false, 2, r => r is > 11 and < 21);
        await Speed("Slow motion 1", 1, true, 3, r => r is > 0.05 and < 0.95);
        await Speed("Slow motion 3", 3, true, 4, r => r is > 0.05 and < 0.6, (r, _) => slowOffset = Math.Clamp((int)Math.Round(1 / r) - 3, 0, 1));

        await hold.PauseAsync(ct);
        if (home is { SessionNum: { } num, SessionTime: { } time })
        {
            var near = await hold.SeekAsync(num, time, ct);
            Add("Seek to a session time", near.Ok ? ReplayVerdict.Works : near.ErrorSeconds is null ? ReplayVerdict.NoResponse : ReplayVerdict.WrongResult,
                $"settled in {N(near.Seconds)} s, {N(near.ErrorSeconds, "0.###")} s from the time asked for");
            string At() => $"at session {N(hold.State.SessionNum)}, {N(hold.State.SessionTime)} s, frame {N(hold.State.Frame)}";

            // Which sessions the tape has, found by frame, so a jump is only asked to go where there's something
            var starts = new List<(int Num, double Time, int Frame)>();
            if (await hold.SeekFrameAsync(0, ct) is { SessionNum: { } first, SessionTime: { } firstTime })
            {
                starts.Add((first, firstTime, 0));
                for (var n = first + 1; n <= 9 && await hold.FindAsync(n, 0, ct) is { SessionNum: { } got, SessionTime: { } gotTime, Frame: { } gotFrame } && got >= n; n = got + 1)
                    starts.Add((got, gotTime, gotFrame));
            }
            Add("Sessions on the tape", starts.Count > 0 ? ReplayVerdict.Works : ReplayVerdict.NoResponse,
                starts.Count > 0 ? string.Join("; ", starts.Select(x => $"session {x.Num} from {N(x.Time)} s at frame {x.Frame}")) : "no frame could be reached");
            var end = (hold.State.Frame ?? 0) + (hold.State.FramesLeft ?? 0);
            var races = starts.Where(x => raceSessions.Contains(x.Num)).ToList();
            var (aim, from, frameOf) = races.Count > 0 ? races[^1] : starts.Count > 0 ? starts[^1] : (num, time, 0);
            var length = (starts.Where(x => x.Frame > frameOf).Select(x => x.Frame).DefaultIfEmpty(end).Min() - frameOf) / 60.0;
            var away = from + Math.Min(300, length / 2);
            await hold.SeekFrameAsync(0, ct);
            var far = await hold.SeekTimeAsync(aim, away, ct, timeout: 15);
            Add("Seek far by session time", far.Ok ? ReplayVerdict.Works : ReplayVerdict.WrongResult, $"asked for session {aim}, {N(away)} s; {At()} after {N(far.Seconds)} s");
            await hold.SeekFrameAsync(0, ct);
            var asked = hold.Clock.Seconds;
            var by = await hold.FindAsync(aim, away, ct);
            Add("Seek far by frame", by?.SessionNum == aim && by.SessionTime is { } t0 && Math.Abs(t0 - away) <= 1 ? ReplayVerdict.Works : ReplayVerdict.WrongResult, $"asked for session {aim}, {N(away)} s; {At()} after {N(hold.Clock.Seconds - asked)} s");
            // What the telemetry gives is read here, playing, as a practice session or a standstill has less of it
            await hold.SpeedAsync(1, false, ct);
            await hold.DelayAsync(2, ct);
            racing = telemetry();
            await hold.PauseAsync(ct);
            await hold.SeekAsync(num, time, ct);
        }
        else
        {
            Add("Seek to a session time", ReplayVerdict.Skipped, "no session time to go by");
        }

        if (hold.State.Frame is { } frame && frame > 700)
        {
            var target = frame - 600;
            hold.Send(c => c.SeekFrame(target));
            var ok = await hold.UntilAsync(x => x.Frame is { } f && Math.Abs(f - target) <= 2, 8, ct);
            Add("Seek to a frame", ok ? ReplayVerdict.Works : ReplayVerdict.NoResponse, $"asked for {target}, at {N(hold.State.Frame)}, session time {N(hold.State.SessionTime)}");
        }
        else
        {
            Add("Seek to a frame", ReplayVerdict.Skipped, "too near the start of the replay");
        }

        foreach (var (name, search) in new[] { ("Next lap", ReplaySearch.NextLap), ("Previous lap", ReplaySearch.PreviousLap), ("Next incident", ReplaySearch.NextIncident), ("Previous incident", ReplaySearch.PreviousIncident) })
        {
            var from = hold.State.Frame;
            var forward = search is ReplaySearch.NextLap or ReplaySearch.NextIncident;
            hold.Send(c => c.Search(search));
            var moved = await hold.UntilAsync(x => x.Frame is { } f && from is { } was && Math.Abs(f - was) > 5, 5, ct);
            await hold.DelayAsync(0.5, ct);
            var by = hold.State.Frame - from;
            Add(name, !moved ? ReplayVerdict.NoResponse : by > 0 == forward ? ReplayVerdict.Works : ReplayVerdict.WrongResult,
                moved ? $"moved {by} frames" : "didn't move; there may be none that way");
        }

        // Cameras on a car that's in the world, each group in turn
        if (groups.Count > 0 && cars.Count > 0)
        {
            var on = cars.FirstOrDefault(c => c.CarIdx == hold.State.CameraCar) ?? cars[0];
            var other = cars.FirstOrDefault(c => c.CarIdx != on.CarIdx);
            foreach (var group in groups)
            {
                var ok = await hold.CameraAsync(on.CarIdx, on.CarNumber, group.Number, ct);
                Add($"Camera {group.Name}", ok ? ReplayVerdict.Works : ReplayVerdict.NoResponse, $"asked for group {group.Number} on car #{on.CarNumber}, got group {N(hold.State.CameraGroup)}");
            }
            if (other is not null)
            {
                var ok = await hold.CameraAsync(other.CarIdx, other.CarNumber, hold.State.CameraGroup ?? groups[0].Number, ct);
                Add("Switch driver", ok ? ReplayVerdict.Works : ReplayVerdict.NoResponse, $"asked for car #{other.CarNumber}, following car index {N(hold.State.CameraCar)}");
            }
        }
        else
        {
            Add("Switch driver", ReplayVerdict.Skipped, "no cameras or drivers in session info");
        }

        if ((racing ?? telemetry()) is { } t)
        {
            Add("Cars' positions on the lap", t.CarsPlaced > 0 ? ReplayVerdict.Works : ReplayVerdict.NotReported, $"{t.CarsPlaced} cars");
            Add("Cars' race positions", t.CarsWithPosition > 0 ? ReplayVerdict.Works : ReplayVerdict.NotReported, $"{t.CarsWithPosition} cars");
            Add("Cars' track surfaces", t.Surfaces ? ReplayVerdict.Works : ReplayVerdict.NotReported, t.Surfaces ? "reported" : "not reported");
            Add("Gaps to the leader", t.GapsToLeader ? ReplayVerdict.Works : ReplayVerdict.NotReported, t.GapsToLeader ? "reported" : "not reported");
            Add("Own car's telemetry", t.OwnSpeed ? ReplayVerdict.Works : ReplayVerdict.NotReported, t.OwnSpeed ? "speed changes" : "no speed");
            Add("Own incident count", t.OwnIncidents is null ? ReplayVerdict.NotReported : ReplayVerdict.Works, N(t.OwnIncidents));
            Add("Flags and session state", t.Flags is null || t.SessionState is null ? ReplayVerdict.NotReported : ReplayVerdict.Works, $"flags 0x{t.Flags ?? 0:x}, state {N(t.SessionState)}");
        }
        Add("Open a replay file", ReplayVerdict.Skipped, "iRacing's SDK has no command for it: open the replay in iRacing first");
        return new ReplayDiagnosis(checks, slowOffset, fps);
    }
}
