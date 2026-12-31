namespace RacingCoach.Collector.RaceDirector.Replay;

/// <summary>A race on the site a replay may be of, from GET /api/collector/race-director/races.</summary>
public sealed record SiteRace
{
    public string Id { get; init; } = "";
    public DateTimeOffset StartedAt { get; init; }
    public string Track { get; init; } = "";
    public string? TrackConfig { get; init; }
    public string? TrackKey { get; init; }
    public string? Car { get; init; }
    public int SubSessionId { get; init; }
    public int SessionNum { get; init; }
    public double? TrackLengthM { get; init; }
    /// <summary>From iRacing's session times: when the timeline starts and ends.</summary>
    public double? From { get; init; }
    public double? To { get; init; }
    public IReadOnlyList<SiteRaceDriver> Drivers { get; init; } = [];
    public int? Events { get; init; }
    public int? Overtakes { get; init; }
    public int? Incidents { get; init; }
    public bool Ready { get; init; }
    /// <summary>Made from a replay rather than recorded live.</summary>
    public bool FromReplay { get; init; }
    public SavedReplayMatch? Replay { get; init; }
}

public sealed record SiteRaceDriver(int CarIdx, string Name, string? CarNumber, int? CustomerId);
public sealed record SavedReplayMatch(string Status, double OffsetSeconds, double? ErrorSeconds);

/// <summary>Score 0-100. Certain only for iRacing's own IDs with nothing against them; anything else the driver picks.</summary>
public sealed record ReplayCandidate(SiteRace Race, int SessionNum, int Score, bool Certain);

public static class ReplayMatcher
{
    /// <summary>The races the open replay could be of, best first. A race on another track, or of another online session,
    /// is never one.</summary>
    public static IReadOnlyList<ReplayCandidate> Match(IReadOnlyList<RaceMeta> replay, IReadOnlyList<SiteRace> races) =>
        [.. from session in replay
            from race in races
            let candidate = Score(session, race)
            where candidate is not null
            orderby candidate.Certain descending, candidate.Score descending, race.StartedAt descending
            select candidate];

    private static ReplayCandidate? Score(RaceMeta replay, SiteRace race)
    {
        var sameTrack = Same(replay.TrackKey, race.TrackKey) ?? string.Equals(replay.Track, race.Track, StringComparison.OrdinalIgnoreCase) && (replay.TrackConfig ?? "") == (race.TrackConfig ?? "");
        if (!sameTrack)
            return null;
        var shared = SharedDrivers(replay.Drivers, race.Drivers);
        if (replay.SubSessionId > 0 || race.SubSessionId > 0)
        {
            if (replay.SubSessionId != race.SubSessionId || replay.SessionNum != race.SessionNum)
                return null;
            // Hardly any driver in common would mean the IDs aren't what they seem
            return new ReplayCandidate(race, replay.SessionNum, 80 + (int)(20 * shared), shared >= 0.5 || race.Drivers.Count == 0);
        }
        // Offline there are no IDs: the track, the field and the session only make it possible
        var score = 20 + (int)(50 * shared) + (replay.SessionNum == race.SessionNum ? 10 : 0) + (Same(replay.Car, race.Car) == true ? 10 : 0);
        return shared < 0.3 && race.Drivers.Count > 0 ? null : new ReplayCandidate(race, replay.SessionNum, score, false);
    }

    private static double SharedDrivers(IReadOnlyList<RaceDriver> replay, IReadOnlyList<SiteRaceDriver> race)
    {
        if (replay.Count == 0 || race.Count == 0)
            return 0;
        var both = race.Count(d => replay.Any(r => IsSame(r, d)));
        return both / (double)Math.Min(replay.Count, race.Count);
    }

    internal static bool IsSame(RaceDriver a, SiteRaceDriver b) =>
        a.CustomerId is { } id && b.CustomerId is { } other ? id == other : string.Equals(a.Name, b.Name, StringComparison.OrdinalIgnoreCase) && a.CarNumber == b.CarNumber;

    private static bool? Same(string? a, string? b) => a is null || b is null ? null : string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
}

/// <summary>The recorded cars round one moment, from GET .../races/[id]/calibration: each car's lap position (0-1, -1 for
/// none) at From, From + Step, ...</summary>
public sealed record CalibrationWindow(double At, double From, double Step, IReadOnlyList<CalibrationCar> Cars);
public sealed record CalibrationCar(int Car, IReadOnlyList<double> Pcts);

public enum SyncStatus { Matched, NotReached, NoMatch, Inconsistent }

/// <summary>Offset: what to add to a time in the timeline to get the replay's session time. Reached: how many of the
/// moments tried the replay had.</summary>
public sealed record ReplaySync(SyncStatus Status, double OffsetSeconds, double ErrorSeconds, double ErrorMeters, int Reached, int Tried);

/// <summary>
/// Whether the replay's clock is the timeline's: goes to a few moments of the race and compares where the cars are with
/// where they were recorded, so nothing is taken on trust from frame numbers or session times. An edited replay gives
/// different offsets at different moments, and is refused.
/// </summary>
public static class ReplayCalibration
{
    public const double MaxErrorMeters = 25, MaxSpreadSeconds = 0.4;

    public static async Task<ReplaySync> RunAsync(ReplayHold hold, int sessionNum, IReadOnlyList<CalibrationWindow> windows, Func<int, int?> replayCar, double trackLengthM, Func<IReadOnlyList<double>> replayPcts, CancellationToken ct)
    {
        var fits = new List<(double Offset, double Meters)>();
        var reached = 0;
        foreach (var window in windows)
        {
            var seek = await hold.SeekAsync(sessionNum, window.At, ct, tolerance: 2);
            if (!seek.Ok)
                continue; // a replay without this part of the race
            await hold.DelayAsync(0.3, ct);
            reached++;
            if (hold.State.SessionTime is { } time && Fit(window, time, replayCar, replayPcts(), trackLengthM) is { } fit)
                fits.Add(fit);
        }
        if (reached == 0)
            return new ReplaySync(SyncStatus.NotReached, 0, 0, 0, 0, windows.Count);
        if (fits.Count == 0 || fits.Count < (reached + 1) / 2)
            return new ReplaySync(SyncStatus.NoMatch, 0, 0, 0, reached, windows.Count);
        var offsets = fits.Select(f => f.Offset).Order().ToList();
        var offset = offsets[offsets.Count / 2];
        var spread = offsets.Max(o => Math.Abs(o - offset));
        return new ReplaySync(spread <= MaxSpreadSeconds ? SyncStatus.Matched : SyncStatus.Inconsistent, Math.Round(offset, 3), Math.Round(spread, 3), Math.Round(fits.Max(f => f.Meters), 1), reached, windows.Count);
    }

    /// <summary>The offset at which the replay's cars are where the timeline has them, and how far off they then are
    /// (the median car). Null when they never are, or when it could be anywhere (nobody moving).</summary>
    public static (double Offset, double Meters)? Fit(CalibrationWindow window, double replayTime, Func<int, int?> replayCar, IReadOnlyList<double> replayPcts, double trackLengthM)
    {
        var cars = window.Cars.Select(c => (c.Pcts, Now: replayCar(c.Car) is { } i && i >= 0 && i < replayPcts.Count ? replayPcts[i] : -1)).Where(c => c.Now >= 0).ToList();
        if (cars.Count == 0)
            return null;
        var steps = window.Cars.Max(c => c.Pcts.Count);
        double? Off(double at)
        {
            var (i, f) = ((int)Math.Floor(at), at - Math.Floor(at));
            var off = new List<double>();
            foreach (var (pcts, now) in cars)
            {
                if (i < 0 || i + 1 >= pcts.Count || pcts[i] < 0 || pcts[i + 1] < 0)
                    continue;
                off.Add(Math.Abs(Wrapped(pcts[i] + Wrapped(pcts[i + 1] - pcts[i]) * f - now)) * trackLengthM);
            }
            if (off.Count < Math.Max(1, cars.Count / 2))
                return null;
            off.Sort();
            return off[off.Count / 2];
        }
        var best = (At: -1.0, Meters: double.MaxValue);
        var worst = 0.0;
        for (var at = 0.0; at < steps - 1; at += 0.1)
            if (Off(at) is { } meters)
            {
                worst = Math.Max(worst, meters);
                if (meters < best.Meters)
                    best = (at, meters);
            }
        for (var at = best.At - 0.1; best.At >= 0 && at <= best.At + 0.1; at += 0.01)
            if (Off(at) is { } meters && meters < best.Meters)
                best = (at, meters);
        if (best.At < 0 || best.Meters > MaxErrorMeters || worst < best.Meters + 100)
            return null;
        return (replayTime - (window.From + best.At * window.Step), best.Meters);
    }

    private static double Wrapped(double d) => d - Math.Round(d);

    /// <summary>Which of the replay's cars a recorded car is: the same driver, else the same index.</summary>
    public static Func<int, int?> CarMap(IReadOnlyList<RaceDriver> replay, IReadOnlyList<SiteRaceDriver> race)
    {
        var map = race.ToDictionary(d => d.CarIdx, d => replay.FirstOrDefault(r => ReplayMatcher.IsSame(r, d))?.CarIdx);
        return car => map.GetValueOrDefault(car);
    }
}
