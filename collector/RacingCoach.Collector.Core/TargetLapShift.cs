namespace RacingCoach.Collector.Simulators;

/// <summary>The telemetry adjustment's ten profiles: the Target Lap as it was driven (Target), or its braking and throttle
/// moved sooner (Wet, Cold, Warm) or later (Push, Push +), 5 ft a step. In the order a rotary encoder steps through them,
/// each with its index (0-9); <see cref="TelemetryAdjuster"/> has the one that's on.</summary>
public enum TargetLapAdjustment
{
    Wet = 0,
    Cold1 = 1,
    Cold2 = 2,
    Warm1 = 3,
    Warm2 = 4,
    Target = 5,
    Push1 = 6,
    Push2 = 7,
    PushPlus = 8,
    PushPlus2 = 9,
}

/// <summary>
/// The driver's Target Lap with its braking and throttle moved along the track, for how the car is now: from Wet, 25 ft
/// sooner, to Push + 2, 20 ft later. Only the collector's copy moves; the saved Target Lap stays as it was driven, and
/// Target puts it back.
/// </summary>
public static class TargetLapShift
{
    /// <summary>How much sooner (negative is later) an adjustment brakes and picks up the throttle, in feet.</summary>
    public static int SoonerFeet(TargetLapAdjustment adjustment) => adjustment switch
    {
        TargetLapAdjustment.Wet => 25,
        TargetLapAdjustment.Cold1 => 20,
        TargetLapAdjustment.Cold2 => 15,
        TargetLapAdjustment.Warm1 => 10,
        TargetLapAdjustment.Warm2 => 5,
        TargetLapAdjustment.Push1 => -5,
        TargetLapAdjustment.Push2 => -10,
        TargetLapAdjustment.PushPlus => -15,
        TargetLapAdjustment.PushPlus2 => -20,
        _ => 0,
    };

    /// <summary>The distance from Target as it's shown: "-25" is 25 ft sooner, "+5" 5 ft later; null for Target.</summary>
    public static string? DistanceText(TargetLapAdjustment adjustment) => SoonerFeet(adjustment) switch
    {
        0 => null,
        var sooner => (-sooner).ToString("+0;-0", System.Globalization.CultureInfo.InvariantCulture),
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
