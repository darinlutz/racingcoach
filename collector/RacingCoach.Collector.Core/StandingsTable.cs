namespace RacingCoach.Collector.Simulators;

/// <summary>A car in the Standings overlay's field: its index, class, and class color (session info's).</summary>
public sealed record StandingsCar(int CarIdx, string? CarClass, string? ClassColor, int? IRating);

/// <summary>One row: the car, its place in class (null before it has one), its gap to the class leader in seconds
/// (races: on the road, from CarIdxF2Time; other sessions: best laps), or laps behind, its best and last laps,
/// whether it's on pit road, and whether it's the driver's.</summary>
public sealed record StandingsRow(int CarIdx, int? ClassPosition, double? GapSeconds, int LapsBehind, double? BestLap, double? LastLap,
    int? LapsCompleted, bool OnPitRoad, bool IsPlayer);

/// <summary>One class: its name and color, strength of field, how many cars it has, and the rows shown, with the place
/// of a gap (the rows after HiddenBefore follow a gap in the order) or -1.</summary>
public sealed record StandingsClass(string? Name, string? Color, int? StrengthOfField, int Cars, IReadOnlyList<StandingsRow> Rows,
    int GapBefore, bool IsPlayersClass);

/// <summary>
/// The Standings overlay's class leaderboard (StandingsWindow): every class, the driver's first, each in class order
/// (CarIdxClassPosition; cars without a place yet last, by overall position), with the gap to the class leader. The
/// driver's class shows up to myClassRows cars: the top ones, or, when the driver is further down, the top three and
/// the cars around the driver; every other class its first otherClassRows (none at 0). No I/O.
/// </summary>
public static class StandingsTable
{
    private const int TopRows = 3;

    public static IReadOnlyList<StandingsClass> Build(int me, IReadOnlyList<StandingsCar> cars, IReadOnlyList<int>? classPositions, IReadOnlyList<int>? positions,
        IReadOnlyList<float>? f2Times, IReadOnlyList<int>? lapsCompleted, IReadOnlyList<float>? bestLaps, IReadOnlyList<float>? lastLaps, IReadOnlyList<bool>? onPitRoad, bool race, int myClassRows,
        int otherClassRows)
    {
        var myClass = cars.FirstOrDefault(c => c.CarIdx == me)?.CarClass;
        var classes = new List<StandingsClass>();
        foreach (var group in cars.GroupBy(c => c.CarClass ?? ""))
        {
            var ordered = group
                .OrderBy(c => Place(classPositions, c.CarIdx) is { } p ? 0 : 1)
                .ThenBy(c => Place(classPositions, c.CarIdx) ?? Place(positions, c.CarIdx) ?? int.MaxValue)
                .ThenBy(c => c.CarIdx)
                .ToList();
            var leader = ordered[0].CarIdx;
            var rows = ordered.Select(c => Row(c.CarIdx, leader, me, classPositions, f2Times, lapsCompleted, bestLaps, lastLaps, onPitRoad, race))
                .ToList();
            var mine = (group.Key.Length == 0 ? null : group.Key) == myClass && group.Any(c => c.CarIdx == me);
            var (shown, gapBefore) = Pick(rows, mine ? myClassRows : otherClassRows);
            if (shown.Count == 0)
                continue;
            var first = group.First();
            classes.Add(new StandingsClass(first.CarClass, first.ClassColor, DriverBadges.StrengthOfField(group.Select(c => c.IRating)),
                rows.Count, shown, gapBefore, mine));
        }
        return classes
            .OrderBy(c => c.IsPlayersClass ? 0 : 1)
            .ThenBy(c => c.Rows.Select(r => Place(positions, r.CarIdx) ?? int.MaxValue).DefaultIfEmpty(int.MaxValue).Min())
            .ToList();
    }

    // The top rows, or the top three and the rows around the driver when the driver is further down
    private static (List<StandingsRow> Rows, int GapBefore) Pick(List<StandingsRow> rows, int limit)
    {
        if (limit <= 0)
            return ([], -1);
        var player = rows.FindIndex(r => r.IsPlayer);
        if (rows.Count <= limit || player < limit)
            return (rows.Take(limit).ToList(), -1);
        var top = Math.Min(TopRows, limit - 1);
        var around = limit - top;
        var start = Math.Clamp(player - around / 2, top, rows.Count - around);
        var picked = rows.Take(top).Concat(rows.Skip(start).Take(around)).ToList();
        return (picked, start > top ? top : -1);
    }

    private static StandingsRow Row(int idx, int leader, int me, IReadOnlyList<int>? classPositions, IReadOnlyList<float>? f2Times, IReadOnlyList<int>? lapsCompleted,
        IReadOnlyList<float>? bestLaps, IReadOnlyList<float>? lastLaps, IReadOnlyList<bool>? onPitRoad, bool race)
    {
        var best = Lap(bestLaps, idx);
        int? laps = At(lapsCompleted, idx) is >= 0 and var l ? l : null;
        double? gap = null;
        var lapsBehind = 0;
        if (idx != leader)
        {
            if (race)
            {
                if (laps is { } mine && At(lapsCompleted, leader) is { } theirs && theirs - mine >= 1)
                    lapsBehind = theirs - mine;
                else if (Time(f2Times, idx) is { } f2)
                    gap = f2 - (Time(f2Times, leader) ?? 0);
            }
            else if (best is { } b && Lap(bestLaps, leader) is { } leaderBest)
            {
                gap = b - leaderBest;
            }
        }
        return new StandingsRow(idx, Place(classPositions, idx), gap is { } g && g >= 0 ? g : gap is null ? null : 0, lapsBehind, best,
            Lap(lastLaps, idx), laps, At(onPitRoad, idx) == true, idx == me);
    }

    private static int? Place(IReadOnlyList<int>? values, int i) => At(values, i) is > 0 and < 1000 and var p ? p : null;

    private static double? Lap(IReadOnlyList<float>? values, int i) => At(values, i) is > 0 and < 36000 and var v && float.IsFinite(v) ? v : null;

    private static double? Time(IReadOnlyList<float>? values, int i) => At(values, i) is >= 0 and var v && float.IsFinite(v) ? v : null;

    private static T? At<T>(IReadOnlyList<T>? values, int i) where T : struct => values is not null && i >= 0 && i < values.Count ? values[i] : null;

    /// <summary>The laps a timed race will last for the driver: the laps done plus the time left at the reference lap,
    /// e.g. 25.2; null when the race is by laps or there's no lap time.</summary>
    public static double? EstimatedLaps(int? lapsCompleted, double? lapPct, double? timeLeft, double? referenceLap) =>
        lapsCompleted is >= 0 && timeLeft is >= 0 and < 604_800 && referenceLap is > 0
            ? Math.Round(lapsCompleted.Value + (lapPct ?? 0) + timeLeft.Value / referenceLap.Value, 1)
            : null;
}
