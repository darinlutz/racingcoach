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
public sealed record RadarCar(int CarIdx, double MetersAhead, RadarSide Side);

/// <summary>The radar: the cars near the driver, and whether the spotter has a car to the left or right.</summary>
public sealed record RadarView(IReadOnlyList<RadarCar> Cars, bool CarLeft, bool CarRight);

/// <summary>
/// The Radar overlay's picture (RadarWindow): every car within range of the driver along the road, from each car's
/// lap position (CarIdxLapDistPct) and the track's length, the short way round the lap. iRacing gives no car's place
/// across the track, only its spotter's CarLeftRight (clear, a car left, right, both, two left, two right), so the cars
/// overlapping the driver's are put beside it on the side the spotter says, nearest first, and every other car is
/// drawn in line. Cars on pit road are left out unless the driver is on it too. No I/O.
/// </summary>
public static class RadarPicture
{
    /// <summary>A car this close along the road overlaps the driver's (about a car's length).</summary>
    public const double OverlapMeters = 5.5;

    // iRacing's irsdk_CarLeftRight
    private const int CarLeftState = 2, CarRightState = 3, CarLeftRightState = 4, TwoLeftState = 5, TwoRightState = 6;

    public static RadarView Build(int me, IEnumerable<int> cars, IReadOnlyList<float>? lapPcts, IReadOnlyList<bool>? onPitRoad, double trackMeters, int? carLeftRight,
        double rangeMeters)
    {
        if (lapPcts is null || trackMeters <= 0 || me < 0 || me >= lapPcts.Count || lapPcts[me] < 0)
            return new RadarView([], false, false);
        var myPct = lapPcts[me];
        var myPit = At(onPitRoad, me) == true;
        var near = new List<(int Idx, double Ahead)>();
        foreach (var idx in cars.Distinct())
        {
            if (idx == me || idx < 0 || idx >= lapPcts.Count || lapPcts[idx] < 0 || !float.IsFinite(lapPcts[idx]))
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
        var alongside = near.Where(c => Math.Abs(c.Ahead) <= OverlapMeters * 1.6).OrderBy(c => Math.Abs(c.Ahead)).Take(sides.Length).ToList();
        var placed = new List<RadarCar>();
        for (var i = 0; i < alongside.Count; i++)
            placed.Add(new RadarCar(alongside[i].Idx, alongside[i].Ahead, sides[i]));
        foreach (var car in near.Where(c => alongside.All(a => a.Idx != c.Idx)))
            placed.Add(new RadarCar(car.Idx, car.Ahead, RadarSide.InLine));
        return new RadarView(placed.OrderByDescending(c => c.MetersAhead).ToList(), left, right);
    }

    private static T? At<T>(IReadOnlyList<T>? values, int i) where T : struct => values is not null && i >= 0 && i < values.Count ? values[i] : null;
}
