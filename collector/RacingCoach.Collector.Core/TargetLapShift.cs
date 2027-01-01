namespace RacingCoach.Collector.Simulators;

/// <summary>The telemetry adjustment's five profiles: the Target Lap as it was driven (Target), or its braking and
/// throttle moved sooner (Cold, Warm) or later (Push, Push+). In the order a rotary encoder steps through them, each with
/// its index (0-4); <see cref="TelemetryAdjuster"/> has the one that's on.</summary>
public enum TargetLapAdjustment
{
    Cold = 0,
    Warm = 1,
    Target = 2,
    Push = 3,
    PushPlus = 4,
}

/// <summary>
/// The driver's Target Lap with its braking and throttle moved along the track, for how the car is now: Cold 20 ft
/// sooner, Warm 10 ft sooner, Push 10 ft later, Push+ 15 ft later. Only the collector's copy moves; the saved Target Lap stays as it was
/// driven, and Target puts it back.
/// </summary>
public static class TargetLapShift
{
    /// <summary>How much sooner (negative is later) an adjustment brakes and picks up the throttle, in feet.</summary>
    public static int SoonerFeet(TargetLapAdjustment adjustment) => adjustment switch
    {
        TargetLapAdjustment.Cold => 20,
        TargetLapAdjustment.Warm => 10,
        TargetLapAdjustment.Push => -10,
        TargetLapAdjustment.PushPlus => -15,
        _ => 0,
    };

    /// <summary>A place on the lap (a fraction of it, 0-1) moved sooner, or later when negative, across the
    /// start/finish line; unchanged without the track's length.</summary>
    public static double MovePct(double pct, double soonerFeet, double lengthFeet)
    {
        if (soonerFeet == 0 || lengthFeet <= Math.Abs(soonerFeet))
            return pct;
        var moved = pct - soonerFeet / lengthFeet;
        return moved < 0 ? moved + 1 : moved >= 1 ? moved - 1 : moved;
    }

    /// <summary>A target in feet from the start/finish line moved sooner, or later when negative, across the line.
    /// 0 (no target) stays 0, and without the track's length a target just after the line stays just after it.</summary>
    public static double MoveFeet(double feet, double soonerFeet, double lengthFeet)
    {
        if (feet <= 0 || soonerFeet == 0)
            return feet;
        var moved = feet - soonerFeet;
        if (lengthFeet <= Math.Abs(soonerFeet))
            return Math.Max(moved, 1);
        return moved <= 0 ? moved + lengthFeet : moved > lengthFeet ? moved - lengthFeet : moved;
    }
}
