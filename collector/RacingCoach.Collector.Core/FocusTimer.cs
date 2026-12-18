namespace RacingCoach.Collector.Simulators;

// Interpolate both crossings on the sim clock, including areas spanning start/finish.
public sealed class FocusTimer
{
    private (double Position, double Time)? previous;
    private double? entered;
    private double best = double.PositiveInfinity;
    public string Display { get; private set; } = "";

    public void Observe(double? position, double? time, double start, double end)
    {
        var last = previous;
        previous = position is double p && time is double t ? (p, t) : null;
        if (last is not { } from || previous is not { } to || to.Time < from.Time || to.Time - from.Time > 1)
        {
            entered = null;
            Display = "";
            return;
        }
        var distance = to.Position - from.Position;
        if (distance < -0.5) distance++;
        if (distance == 0) return;
        if (distance < 0 || distance > 0.1)
        {
            entered = null;
            Display = "";
            return;
        }
        double? Crossing(double boundary)
        {
            var offset = boundary - from.Position;
            if (offset < 0) offset++;
            if (offset == 1) offset = 0;
            return offset >= 0 && offset < distance ? from.Time + offset / distance * (to.Time - from.Time) : null;
        }
        if (Crossing(start) is double entry)
        {
            entered = entry;
            Display = "";
        }
        if (Crossing(end) is double exit && entered is double begin && exit > begin)
        {
            entered = null;
            var elapsed = exit - begin;
            best = Math.Min(best, elapsed);
            Display = elapsed - best < 1e-9 ? "BEST" : FormattableString.Invariant($"+{elapsed - best:F2} s");
        }
    }
}
