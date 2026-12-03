namespace RacingCoach.Collector.Simulators;

/// <summary>
/// The car's damage as the simulator reports it, for the damage diagrams on the Live Racing pages (the website's, the
/// TV's and the collector's Live Racing tab). Never worked out from incidents, contact or the car's handling.
///
/// iRacing doesn't say where a car is damaged, only how long the repairs it needs would take in the pits:
/// PitRepairLeft (mandatory) and PitOptRepairLeft (optional), in seconds, so its readings have no areas.
/// ACC's physics page has carDamage[5] (front, rear, left, right, centre), whose scale isn't documented, so an area
/// counts as damaged when its value is above 0, never how badly. AC's live features aren't supported yet.
/// </summary>
public sealed record CarDamageReading(double? RepairSeconds, double? OptionalRepairSeconds, CarDamageAreas? Areas)
{
    /// <summary>Anything to repair, or any area damaged; null when the simulator said nothing.</summary>
    public bool? Damaged =>
        Areas is { } areas ? areas.Any : RepairSeconds is null && OptionalRepairSeconds is null ? null : (RepairSeconds ?? 0) > 0 || (OptionalRepairSeconds ?? 0) > 0;
}

/// <summary>Which areas of the car are damaged.</summary>
public sealed record CarDamageAreas(bool Front, bool Rear, bool Left, bool Right, bool Centre)
{
    public bool Any => Front || Rear || Left || Right || Centre;
}

public static class CarDamage
{
    // A repair under a tenth of a second is nothing to show
    private const double MinRepairSeconds = 0.05;

    /// <summary>iRacing's repair times, or null when neither variable came (a replay, or not live).</summary>
    public static CarDamageReading? FromIRacing(float? repairLeft, float? optionalRepairLeft, bool? replayPlaying)
    {
        if (replayPlaying == true || (repairLeft is null && optionalRepairLeft is null))
            return null;
        return new CarDamageReading(Seconds(repairLeft), Seconds(optionalRepairLeft), null);
    }

    /// <summary>ACC's carDamage areas.</summary>
    public static CarDamageReading FromAcc(AccCarDamage damage) =>
        new(null, null, new CarDamageAreas(Hit(damage.Front), Hit(damage.Rear), Hit(damage.Left), Hit(damage.Right), Hit(damage.Centre)));

    private static double? Seconds(float? value) =>
        value is { } v && float.IsFinite(v) ? (v >= MinRepairSeconds ? Math.Round(Math.Min(v, 36_000), 1) : 0) : null;

    private static bool Hit(float value) => float.IsFinite(value) && value > 0;
}
