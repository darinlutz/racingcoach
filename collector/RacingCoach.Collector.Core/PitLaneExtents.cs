namespace RacingCoach.Collector.Simulators;

/// <summary>
/// Lap percentages where the car entered and left the pit lane, from the simulator's pit-lane flag: iRacing's
/// OnPitRoad, ACC/AC's isInPitLane (mapped onto OnPitRoad). These are the yellow-cone to green-cone ends, not
/// where the car left the racing surface (the website measures that from the car's position against the outline).
/// isInPit / PlayerCarInPitStall is the box, inside the lane, and is not used here.
/// </summary>
public static class PitLaneExtents
{
    /// <summary>The first rising edge (entry) and last falling edge (exit) of OnPitRoad. Null when that edge is
    /// not in these samples (an out lap has no entry; an in lap has no exit).</summary>
    public static (double? Entry, double? Exit) Of(IEnumerable<(double? Pct, bool? OnPitRoad)> samples)
    {
        double? entry = null;
        double? exit = null;
        bool? previous = null;
        foreach (var (pct, on) in samples)
        {
            if (pct is null || !double.IsFinite(pct.Value) || on is null) continue;
            var wrapped = ((pct.Value % 1d) + 1d) % 1d;
            if (previous == false && on == true)
                entry ??= wrapped;
            if (previous == true && on == false)
                exit = wrapped;
            previous = on;
        }
        return (Round(entry), Round(exit));
    }

    static double? Round(double? value) => value is null ? null : Math.Round(value.Value, 6);
}
