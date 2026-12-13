namespace RacingCoach.Collector.Simulators;

/// <summary>Fixed road-distance view: 60 feet ahead and 120 behind, independent of display units.</summary>
public static class RadarViewport
{
    public const double AheadMeters = 60 * 0.3048;
    public const double BehindMeters = 120 * 0.3048;
    public const double SpanMeters = AheadMeters + BehindMeters;

    public static bool Contains(double metersAhead) =>
        double.IsFinite(metersAhead) && metersAhead >= -BehindMeters && metersAhead <= AheadMeters;

    public static double VerticalFraction(double metersAhead) => (AheadMeters - metersAhead) / SpanMeters;
}

/// <summary>
/// Animates inferred lateral lanes without delaying measured road gaps or spotter warnings.
/// A side change eases out in about half a second; returning to center is gentler.
/// State belongs to one radar window and is discarded on telemetry/session discontinuities.
/// Forward-moving opponents wander independently. The wander is decoration, never a measured position.
/// </summary>
public sealed class RadarMotion
{
    public const double MaxDriftCarWidths = 1;

    private readonly Dictionary<int, double> _offsets = [];
    private readonly Dictionary<int, (double LapFraction, double Widths)> _drifts = [];
    private double? _lastTime;

    public void Reset()
    {
        _offsets.Clear();
        _drifts.Clear();
        _lastTime = null;
    }

    public double Offset(int carIdx) => _offsets.GetValueOrDefault(carIdx);

    public double Drift(int carIdx) => _drifts.GetValueOrDefault(carIdx).Widths;

    /// <summary>
    /// A car's wander at a time: two slow sine waves of its own (frequencies and phases from its car index), so each car
    /// moves smoothly and independently, fading to zero alongside the driver.
    /// </summary>
    public static double DriftAt(int carIdx, double metersAhead, double seconds)
    {
        if (!double.IsFinite(metersAhead) || !double.IsFinite(seconds))
            return 0;
        var weight = Math.Clamp(Math.Abs(metersAhead) / RadarPicture.OverlapMeters, 0, 1);
        var random = new Random(unchecked(carIdx * 7919 + 104729));
        var f1 = 0.05 + random.NextDouble() * 0.07; // Hz: a slow sway, 8 to 20 s
        var f2 = 0.12 + random.NextDouble() * 0.10; // and a quicker ripple, 4.5 to 8 s
        var p1 = random.NextDouble() * 2 * Math.PI;
        var p2 = random.NextDouble() * 2 * Math.PI;
        var wave = 0.65 * Math.Sin(2 * Math.PI * f1 * seconds + p1) + 0.35 * Math.Sin(2 * Math.PI * f2 * seconds + p2);
        return MaxDriftCarWidths * weight * wave;
    }

    public void Update(RadarView view, double now)
    {
        if (!double.IsFinite(now))
        {
            Reset();
            return;
        }
        if (_lastTime is { } last && (now < last || now - last > 2))
            Reset();
        var dt = _lastTime is { } previous ? now - previous : 0;
        _lastTime = now;
        var present = view.Cars.Select(c => c.CarIdx).ToHashSet();
        foreach (var id in _offsets.Keys.Where(id => !present.Contains(id)).ToList())
        {
            _offsets.Remove(id);
            _drifts.Remove(id);
        }
        foreach (var car in view.Cars)
        {
            var drift = 0.0;
            if (_drifts.TryGetValue(car.CarIdx, out var prior))
            {
                var progress = car.LapFraction - prior.LapFraction;
                if (dt == 0)
                    drift = prior.Widths;
                else if (progress - Math.Round(progress) > 0)
                {
                    var desired = DriftAt(car.CarIdx, car.MetersAhead, now);
                    drift = prior.Widths + (desired - prior.Widths) * (1 - Math.Exp(-dt / 0.18));
                }
            }
            _drifts[car.CarIdx] = (car.LapFraction, drift);
            double target = (car.Side switch { RadarSide.Left => -1, RadarSide.Right => 1, _ => 0 }) * car.Lane;
            // Once clear, gradually merge toward the center as separation grows, ahead OR behind.
            // Recent side memory expires in RadarPicture; the final return still passes through this filter.
            if (car.LastSpotterSeconds < now && Math.Abs(car.MetersAhead) > RadarPicture.OverlapMeters)
                target *= Math.Clamp((18 - Math.Abs(car.MetersAhead)) / (18 - RadarPicture.OverlapMeters), 0, 1);
            if (!_offsets.TryGetValue(car.CarIdx, out var offset))
                offset = target; // a newly visible car has no previous screen position
            var timeConstant = target == 0 ? 0.45 : 0.18;
            _offsets[car.CarIdx] = offset + (target - offset) * (1 - Math.Exp(-dt / timeConstant));
        }
    }
}
