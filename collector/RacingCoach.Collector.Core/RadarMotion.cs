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
/// </summary>
public sealed class RadarMotion
{
    private readonly Dictionary<int, double> _offsets = [];
    private double? _lastTime;

    public void Reset()
    {
        _offsets.Clear();
        _lastTime = null;
    }

    public double Offset(int carIdx) => _offsets.GetValueOrDefault(carIdx);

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
            _offsets.Remove(id);
        foreach (var car in view.Cars)
        {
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
