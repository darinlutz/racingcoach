namespace RacingCoach.Collector.Simulators;

/// <summary>
/// The Cold Target Lap (Target Telemetry's Cold button, or Ctrl+Alt+Shift+C): the driver's Target Lap with its braking
/// and throttle moved 20 ft sooner, for cold tires and brakes. Only the collector's copy moves; the saved Target Lap
/// stays as it was driven, and Warm puts it back.
/// </summary>
public static class ColdTargetLap
{
    /// <summary>How much sooner the Cold Target Lap brakes and picks up the throttle.</summary>
    public const double SoonerFeet = 20;

    /// <summary>A place on the lap (a fraction of it, 0-1) moved sooner, across the start/finish line; unchanged
    /// without the track's length.</summary>
    public static double MovePct(double pct, double lengthFeet)
    {
        if (lengthFeet <= SoonerFeet)
            return pct;
        var moved = pct - SoonerFeet / lengthFeet;
        return moved < 0 ? moved + 1 : moved;
    }

    /// <summary>A target in feet from the start/finish line moved sooner, across the line. 0 (no target) stays 0, and
    /// without the track's length a target just after the line stays just after it.</summary>
    public static double MoveFeet(double feet, double lengthFeet)
    {
        if (feet <= 0)
            return feet;
        var moved = feet - SoonerFeet;
        return moved > 0 ? moved : lengthFeet > SoonerFeet ? moved + lengthFeet : 1;
    }
}
