namespace RacingCoach.Collector.Simulators;

/// <summary>Where a car is beside the driver on the Radar overlay: in line (ahead or behind), or alongside on the left
/// or right (iRacing's spotter, CarLeftRight).</summary>
public enum RadarSide
{
    InLine,
    Left,
    Right,
}

/// <summary>A car on the radar: its index, meters ahead (behind when negative) on the road, and its side.</summary>
public sealed record RadarCar(int CarIdx, double MetersAhead, RadarSide Side)
{
    // Separate slots for two cars on the same side. Lateral placement is inferred, not measured.
    public int Lane { get; init; } = 1;
    public double LapFraction { get; init; }
    public double LastSpotterSeconds { get; init; }
}

/// <summary>The radar: the cars near the driver, and whether the spotter has a car to the left or right.</summary>
public sealed record RadarView(IReadOnlyList<RadarCar> Cars, bool CarLeft, bool CarRight);

/// <summary>
/// The Radar overlay's picture (RadarWindow): every car within range of the driver along the road, from each car's
/// lap position (CarIdxLapDistPct) and the track's length, the short way round the lap. iRacing gives no car's place
/// across the track, only its spotter's CarLeftRight (clear, a car left, right, both, two left, two right), so the cars
/// overlapping the driver's are put beside it on the side the spotter says, nearest first, and every other car is
/// drawn in line unless a recent spotter observation places them on a side. Cars on pit road are left out unless the driver is on it too. No I/O.
/// </summary>
public static class RadarPicture
{
    /// <summary>A car this close along the road overlaps the driver's (about a car's length).</summary>
    public const double OverlapMeters = 5.5;

    /// <summary>A car this many seconds or less behind the driver, or ahead, turns the driver's car yellow.</summary>
    public const double CloseBehindSeconds = 0.3, CloseAheadSeconds = 0.2;

    /// <summary>Whether any of the radar's cars is that close on the road, by the Relative overlay's gaps
    /// (RelativeTable: ahead is positive).</summary>
    public static bool AnyClose(RadarView view, IEnumerable<RelativeRow> gaps)
    {
        // iRacing's times are floats: a gap of exactly the limit counts
        const double rounding = 0.0005;
        var shown = view.Cars.Select(c => c.CarIdx).ToHashSet();
        return gaps.Any(g => !g.IsPlayer && shown.Contains(g.CarIdx)
            && g.GapSeconds >= -CloseBehindSeconds - rounding && g.GapSeconds <= CloseAheadSeconds + rounding);
    }

    // iRacing's irsdk_CarLeftRight
    private const int CarLeftState = 2, CarRightState = 3, CarLeftRightState = 4, TwoLeftState = 5, TwoRightState = 6;

    public static RadarView Build(int me, IEnumerable<int> cars, IReadOnlyList<float>? lapPcts, IReadOnlyList<bool>? onPitRoad, double trackMeters, int? carLeftRight,
        double rangeMeters, RadarView? previous = null, double nowSeconds = 0)
    {
        if (lapPcts is null || !double.IsFinite(trackMeters) || trackMeters <= 0 || !double.IsFinite(rangeMeters) || rangeMeters <= 0 || me < 0 || me >= lapPcts.Count || !float.IsFinite(lapPcts[me]) || lapPcts[me] < 0 || lapPcts[me] > 1)
            return new RadarView([], false, false);
        var myPct = lapPcts[me];
        var myPit = At(onPitRoad, me) == true;
        var near = new List<(int Idx, double Ahead)>();
        foreach (var idx in cars.Distinct())
        {
            if (idx == me || idx < 0 || idx >= lapPcts.Count || lapPcts[idx] < 0 || lapPcts[idx] > 1 || !float.IsFinite(lapPcts[idx]))
                continue;
            if ((At(onPitRoad, idx) == true) != myPit)
                continue;
            double delta = lapPcts[idx] - myPct;
            delta -= Math.Round(delta); // the short way round, -0.5 to 0.5
            var ahead = delta * trackMeters;
            if (Math.Abs(ahead) <= rangeMeters)
                near.Add((idx, ahead));
        }

        var state = carLeftRight ?? 0;
        var left = state is CarLeftState or CarLeftRightState or TwoLeftState;
        var right = state is CarRightState or CarLeftRightState or TwoRightState;
        var sides = state switch
        {
            CarLeftState => new[] { RadarSide.Left },
            CarRightState => [RadarSide.Right],
            CarLeftRightState => [RadarSide.Left, RadarSide.Right],
            TwoLeftState => [RadarSide.Left, RadarSide.Left],
            TwoRightState => [RadarSide.Right, RadarSide.Right],
            _ => [],
        };
        var remembered = (previous?.Cars ?? []).Where(c => c.Side != RadarSide.InLine
            && nowSeconds >= c.LastSpotterSeconds && nowSeconds - c.LastSpotterSeconds <= 2)
            .ToDictionary(c => c.CarIdx);
        var candidates = near.Where(c => Math.Abs(c.Ahead) <= OverlapMeters * 1.6)
            .OrderBy(c => Math.Abs(c.Ahead)).ThenBy(c => c.Idx).ToList();
        var placed = new List<RadarCar>();
        var slots = sides.Select((side, i) => (Side: side, Lane: sides.Take(i + 1).Count(s => s == side))).ToList();

        // Keep identified opponents on their side even when their gap ordering changes.
        // Spotter reports a side/count, not an opponent ID: new matches use the nearest road gaps.
        foreach (var slot in slots)
        {
            var known = candidates.Where(c => remembered.TryGetValue(c.Idx, out var old)
                && old.Side == slot.Side && old.Lane == slot.Lane).ToList();
            if (known.Count == 0)
                continue;
            var car = known[0];
            placed.Add(new RadarCar(car.Idx, car.Ahead, slot.Side) { Lane = slot.Lane, LastSpotterSeconds = nowSeconds });
            candidates.Remove(car);
        }
        foreach (var slot in slots.Where(s => !placed.Any(c => c.Side == s.Side && c.Lane == s.Lane)))
        {
            if (candidates.Count == 0)
                break;
            var car = candidates[0];
            placed.Add(new RadarCar(car.Idx, car.Ahead, slot.Side) { Lane = slot.Lane, LastSpotterSeconds = nowSeconds });
            candidates.RemoveAt(0);
        }
        foreach (var car in near.Where(c => placed.All(p => p.CarIdx != c.Idx)))
        {
            // A just-cleared car remains ahead-left/right briefly. Clear spotter information
            // overrides history beside us, and distant/expired cars return to unknown (in line).
            if (remembered.TryGetValue(car.Idx, out var old)
                && Math.Abs(car.Ahead) > OverlapMeters && Math.Abs(car.Ahead) <= 18
                && !placed.Any(p => p.Side == old.Side && p.Lane == old.Lane && Math.Abs(p.MetersAhead - car.Ahead) < OverlapMeters))
                placed.Add(old with { MetersAhead = car.Ahead });
            else
                placed.Add(new RadarCar(car.Idx, car.Ahead, RadarSide.InLine));
        }
        return new RadarView(placed.OrderByDescending(c => c.MetersAhead)
            .Select(car => car with { LapFraction = lapPcts[car.CarIdx] }).ToList(), left, right);
    }

    private static T? At<T>(IReadOnlyList<T>? values, int i) where T : struct => values is not null && i >= 0 && i < values.Count ? values[i] : null;
}
