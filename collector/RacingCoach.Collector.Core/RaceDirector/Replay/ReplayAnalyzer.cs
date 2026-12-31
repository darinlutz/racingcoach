namespace RacingCoach.Collector.RaceDirector.Replay;

public sealed record AnalysisProgress(double SessionTime, double Share, int Speed, double SecondsLeft);
/// <summary>MaxGapMs: the longest step between two samples of race time while it played.</summary>
public sealed record AnalysisResult(bool Ok, string? Problem, double FromTime, double ToTime, double Seconds, int Speed, double MaxGapMs);

/// <summary>
/// Mode B: a race the collector didn't record, played through once so its timeline can be recorded from the replay's own
/// telemetry (the frames are taken by whoever reads the telemetry, RaceDirectorReplay). iRacing sends 60 samples a real
/// second whatever the speed, so faster playback means fewer samples of the race: the speed is lowered until the steps
/// between them are at most MaxStep.
/// </summary>
public sealed class ReplayAnalyzer(ReplayHold hold)
{
    public const double MaxStep = 0.3;
    private static readonly int[] Speeds = [16, 12, 8, 4, 2, 1];

    public async Task<AnalysisResult> RunAsync(int sessionNum, int topSpeed, Action<bool> recording, Func<bool> raceOver, Action<AnalysisProgress>? progress, CancellationToken ct)
    {
        var clock = hold.Clock;
        // From the start of the race session, or as early as the replay goes
        await hold.FindAsync(sessionNum, 0, ct);
        if (hold.State.SessionNum != sessionNum)
            await hold.SeekTimeAsync(sessionNum, 0, ct, tolerance: 5);
        if (hold.State.SessionNum != sessionNum)
            return new AnalysisResult(false, "session", 0, 0, 0, 0, 0);
        var speeds = Speeds.Where(s => s <= topSpeed).DefaultIfEmpty(1).ToList();
        var level = 0;
        if (!await hold.SpeedAsync(speeds[level], false, ct))
            return new AnalysisResult(false, "speed", 0, 0, 0, 0, 0);
        var started = clock.Seconds;
        var from = hold.State.SessionTime ?? 0;
        var (last, moved, gap, wide, checkedAt) = (from, clock.Seconds, 0.0, 0, clock.Seconds);
        recording(true);
        try
        {
            while (true)
            {
                var state = hold.State;
                if (state.SessionNum != sessionNum || raceOver())
                    break;
                var time = state.SessionTime ?? last;
                if (time > last)
                {
                    var step = time - last;
                    (last, moved) = (time, clock.Seconds);
                    gap = Math.Max(gap, step);
                    // Now and then a sample is late; a run of them means it's too fast for this PC
                    wide = step > MaxStep ? wide + 1 : Math.Max(0, wide - 1);
                    if (wide >= 10 && level + 1 < speeds.Count)
                    {
                        wide = 0;
                        await hold.SpeedAsync(speeds[++level], false, ct);
                    }
                }
                // The end of the tape stops it. It may load for a while before it first moves
                if (clock.Seconds - moved > (last > from ? 3 : 15) || state.FramesLeft is <= 1)
                {
                    break;
                }
                if (clock.Seconds - checkedAt > 0.5)
                {
                    checkedAt = clock.Seconds;
                    var left = Math.Max(0, state.FramesLeft ?? 0) / 60.0;
                    progress?.Invoke(new AnalysisProgress(time, (time - from) / Math.Max(1, time - from + left), speeds[level], left / speeds[level]));
                }
                await clock.Delay(1 / 60.0, ct);
            }
        }
        finally
        {
            recording(false);
        }
        await hold.PauseAsync(ct);
        return new AnalysisResult(last > from, last > from ? null : "stopped", from, last, clock.Seconds - started, speeds[level], Math.Round(gap * 1000));
    }
}
