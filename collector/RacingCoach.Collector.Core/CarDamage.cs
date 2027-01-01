namespace RacingCoach.Collector.Simulators;

/// <summary>
/// The car's damage as the simulator reports it, for the damage diagrams on the Live Racing pages (the website's, the
/// TV's and the collector's Live Racing tab). Never worked out from incidents, contact or the car's handling.
///
/// iRacing says how long the repairs it needs would take in the pits: PitRepairLeft (mandatory) and PitOptRepairLeft
/// (optional), in seconds. Since its Car Damage widget (2026 Season 4) it also reports damage itself in telemetry
/// variables it doesn't document (e.g. the front's and the rear's): the collector finds any variable whose name says
/// damage at run time (<see cref="IsDamageVariable"/>) and reads where from its name (<see cref="AreasFromIRacing"/>);
/// without them a reading has no areas.
/// ACC's physics page has carDamage[5] (front, rear, left, right, centre), whose scale isn't documented, so an area
/// counts as damaged when its value is above 0, never how badly. AC's live features aren't supported yet.
/// </summary>
/// Impacts is the collector's own estimate from the accelerations (ImpactDamageEstimator): the zones hit and how
/// badly, 1-10, kept until the car is reset to the pits; null when it wasn't worked out. Reported is whether iRacing
/// says the car is damaged (DamageCheck, which leaves only the impacts it agrees with); null when it can't be asked.
public sealed record CarDamageReading(double? RepairSeconds, double? OptionalRepairSeconds, CarDamageAreas? Areas, ImpactDamageState? Impacts = null, bool? Reported = null)
{
    /// <summary>Anything to repair, any area damaged or any impact; null when nothing was said or measured.</summary>
    public bool? Damaged =>
        Areas is null && RepairSeconds is null && OptionalRepairSeconds is null && Impacts is null && Reported is null
            ? null
            : (Areas?.Any ?? false) || (RepairSeconds ?? 0) > 0 || (OptionalRepairSeconds ?? 0) > 0 || (Impacts?.Any ?? false) || Reported == true;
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

    /// <summary>iRacing's repair times, with the areas its damage variables name (null without any), or null when
    /// nothing came (a replay, or not live).</summary>
    public static CarDamageReading? FromIRacing(float? repairLeft, float? optionalRepairLeft, bool? replayPlaying, CarDamageAreas? areas = null)
    {
        if (replayPlaying == true || (repairLeft is null && optionalRepairLeft is null && areas is null))
            return null;
        return new CarDamageReading(Seconds(repairLeft), Seconds(optionalRepairLeft), areas);
    }

    /// <summary>Whether an iRacing telemetry variable is about the driver's car's damage: its name says Damage (any
    /// case), and it isn't a CarIdx array (every car's) or a setting (dc, dp).</summary>
    public static bool IsDamageVariable(string name) =>
        name.Contains("damage", StringComparison.OrdinalIgnoreCase)
        && !name.StartsWith("CarIdx", StringComparison.OrdinalIgnoreCase)
        && !name.StartsWith("dc", StringComparison.Ordinal)
        && !name.StartsWith("dp", StringComparison.Ordinal);

    /// <summary>The areas of the car iRacing's damage variables (name, then its value: a number, a bool or an array
    /// of them) say are damaged, each placed by its name: Front or Nose, Rear or Tail, Left, Right, a corner (LF, RF,
    /// LR, RR) both of its sides, and anything else (engine, chassis, plain "Damage") the centre. A value above 0 is
    /// damage, as the scale isn't documented. Null when none of them has a value.</summary>
    public static CarDamageAreas? AreasFromIRacing(IEnumerable<KeyValuePair<string, object?>> variables)
    {
        bool front = false, rear = false, left = false, right = false, centre = false, any = false;
        foreach (var (name, value) in variables)
        {
            if (Amount(value) is not { } hit)
                continue;
            any = true;
            if (!hit)
                continue;
            var (f, r, l, rt) = Placed(name);
            front |= f;
            rear |= r;
            left |= l;
            right |= rt;
            centre |= !(f || r || l || rt);
        }
        return any ? new CarDamageAreas(front, rear, left, right, centre) : null;
    }

    // Where a variable's name puts its damage
    private static (bool Front, bool Rear, bool Left, bool Right) Placed(string name)
    {
        bool Has(string word) => name.Contains(word, StringComparison.OrdinalIgnoreCase);
        bool Corner(string code) => name.Contains(code, StringComparison.Ordinal);
        var front = Has("front") || Has("nose") || Corner("LF") || Corner("RF");
        var rear = Has("rear") || Has("tail") || Corner("LR") || Corner("RR");
        var left = Has("left") || Corner("LF") || Corner("LR");
        var right = Has("right") || Corner("RF") || Corner("RR");
        return (front, rear, left, right);
    }

    // Whether a value says damaged (above 0, or true; any element of an array), or null for no value
    private static bool? Amount(object? value) => value switch
    {
        null => null,
        bool b => b,
        float f => float.IsFinite(f) ? f > 0 : null,
        double d => double.IsFinite(d) ? d > 0 : null,
        int i => i > 0,
        uint u => u > 0,
        long l => l > 0,
        byte b => b > 0,
        Array array => array.Length == 0 ? null : array.Cast<object?>().Select(Amount).Any(x => x == true),
        IConvertible c => Convert.ToDouble(c) > 0,
        _ => null,
    };

    /// <summary>ACC's carDamage areas.</summary>
    public static CarDamageReading FromAcc(AccCarDamage damage) =>
        new(null, null, new CarDamageAreas(Hit(damage.Front), Hit(damage.Rear), Hit(damage.Left), Hit(damage.Right), Hit(damage.Centre)));

    private static double? Seconds(float? value) =>
        value is { } v && float.IsFinite(v) ? (v >= MinRepairSeconds ? Math.Round(Math.Min(v, 36_000), 1) : 0) : null;

    private static bool Hit(float value) => float.IsFinite(value) && value > 0;
}
