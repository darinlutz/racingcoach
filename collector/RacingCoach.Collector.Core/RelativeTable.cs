namespace RacingCoach.Collector.Simulators;

/// <summary>One row of the Relative overlay: a car, how far ahead (+) or behind (−) it is on the road in seconds,
/// whether it's laps up (+) or down (−) on the driver, and whether it's on pit road.</summary>
public sealed record RelativeRow(int CarIdx, double GapSeconds, int LapDelta, bool OnPitRoad, bool IsPlayer);

/// <summary>
/// The Relative overlay's table (RelativeWindow in the collector): the cars nearest the driver on the road, the ones
/// ahead above and the ones behind below, with the time between them. Pure, so it's tested without a simulator.
///
/// The gap is iRacing's CarIdxEstTime (each car's estimated time from the start/finish line to where it is, at its
/// class's pace) of the car less the driver's, taken round the lap the short way, or, without it, the gap in lap
/// position times the reference lap. A car more than half a lap away on the road counts the other way round, so a car
/// just behind the line is behind, not a lap ahead. Laps up or down: the cars' laps and positions compared, less the
/// part of a lap they are apart on the road. Cars not on track (position below 0) are left out. Nothing is invented:
/// no time is given without a lap time to scale by.
/// </summary>
public static class RelativeTable
{
    public static IReadOnlyList<RelativeRow> Build(
        int playerIdx,
        IEnumerable<int> carIdxs,
        IReadOnlyList<float>? pcts,
        IReadOnlyList<float>? estTimes,
        IReadOnlyList<int>? laps,
        IReadOnlyList<bool>? onPitRoad,
        double lapSeconds,
        int ahead,
        int behind)
    {
        if (pcts is null || At(pcts, playerIdx) is not (>= 0 and <= 1 and var mine) || !(lapSeconds > 0))
            return [];
        var myEst = At(estTimes, playerIdx);
        var myLap = At(laps, playerIdx);
        var aheadRows = new List<RelativeRow>();
        var behindRows = new List<RelativeRow>();
        foreach (var i in carIdxs.Distinct())
        {
            if (i == playerIdx || At(pcts, i) is not (>= 0 and <= 1 and var pct))
                continue;
            var roadPct = Wrap(pct - mine);
            var est = At(estTimes, i);
            var gap = est is > 0 && myEst is > 0 ? WrapSeconds(est.Value - myEst.Value, lapSeconds) : roadPct * lapSeconds;
            var lapDelta = At(laps, i) is >= 0 and var lap && myLap is >= 0
                ? (int)Math.Round(lap + pct - (myLap.Value + mine) - roadPct)
                : 0;
            var row = new RelativeRow(i, gap, lapDelta, At(onPitRoad, i) == true, false);
            (gap > 0 ? aheadRows : behindRows).Add(row);
        }
        var player = new RelativeRow(playerIdx, 0, 0, At(onPitRoad, playerIdx) == true, true);
        return
        [
            .. aheadRows.OrderBy(r => r.GapSeconds).Take(Math.Max(0, ahead)).OrderByDescending(r => r.GapSeconds),
            player,
            .. behindRows.OrderByDescending(r => r.GapSeconds).Take(Math.Max(0, behind)),
        ];
    }

    /// <summary>The lap the gaps are scaled by: the driver's best lap, else their last, else the session's estimate
    /// for their car; null when none is known.</summary>
    public static double? ReferenceLap(double? best, double? last, double? estimated)
    {
        foreach (var lap in new[] { best, last, estimated })
            if (lap is > 10 and < 3600)
                return lap;
        return null;
    }

    // A share of a lap taken the short way round: in (-0.5, 0.5]
    private static double Wrap(double pct)
    {
        pct %= 1;
        if (pct > 0.5)
            pct -= 1;
        else if (pct <= -0.5)
            pct += 1;
        return pct;
    }

    private static double WrapSeconds(double seconds, double lap) => Wrap(seconds / lap) * lap;

    private static float? At(IReadOnlyList<float>? values, int i) => values is not null && i >= 0 && i < values.Count ? values[i] : null;
    private static int? At(IReadOnlyList<int>? values, int i) => values is not null && i >= 0 && i < values.Count ? values[i] : null;
    private static bool? At(IReadOnlyList<bool>? values, int i) => values is not null && i >= 0 && i < values.Count ? values[i] : null;
}
