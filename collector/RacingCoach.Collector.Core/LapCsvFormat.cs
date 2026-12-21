using System.Globalization;

namespace RacingCoach.Collector.Simulators;

/// <summary>
/// The lap CSV the website reads (src/lib/lapData.ts), from canonical frames: the same columns, order and number format
/// as iRacing's. What a simulator doesn't give stays an empty cell, never 0. A test checks this writes iRacing's lap
/// CSVs byte for byte.
/// </summary>
public static class LapCsvFormat
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    private static readonly (string Name, Func<TelemetryFrame, string> Value)[] Columns =
    [
        ("Speed", f => F(f.SpeedMps)),
        ("LapDistPct", f => F(f.LapDistancePct)),
        ("Brake", f => F(f.Brake)),
        ("Throttle", f => F(f.Throttle)),
        ("RPM", f => F(f.Rpm)),
        ("SteeringWheelAngle", f => F(f.SteeringWheelAngleRadians)),
        ("Gear", f => I(f.Gear)),
        ("Clutch", f => F(f.ClutchEngagement)),
        ("ABSActive", f => B(f.AbsActive)),
        ("LatAccel", f => F(f.LatAccelMps2)),
        ("LongAccel", f => F(f.LongAccelMps2)),
        ("VertAccel", f => F(f.VertAccelMps2)),
        ("Yaw", f => F(f.YawRadians)),
        ("YawRate", f => F(f.YawRateRadiansPerSecond)),
        ("VelocityX", f => F(f.VelocityForwardMps)),
        ("VelocityY", f => F(f.VelocityLeftMps)),
        ("LFtempCL", f => F(f.FrontLeft.CarcassTempLeftC)),
        ("LFtempCM", f => F(f.FrontLeft.CarcassTempMiddleC)),
        ("LFtempCR", f => F(f.FrontLeft.CarcassTempRightC)),
        ("RFtempCL", f => F(f.FrontRight.CarcassTempLeftC)),
        ("RFtempCM", f => F(f.FrontRight.CarcassTempMiddleC)),
        ("RFtempCR", f => F(f.FrontRight.CarcassTempRightC)),
        ("LRtempCL", f => F(f.RearLeft.CarcassTempLeftC)),
        ("LRtempCM", f => F(f.RearLeft.CarcassTempMiddleC)),
        ("LRtempCR", f => F(f.RearLeft.CarcassTempRightC)),
        ("RRtempCL", f => F(f.RearRight.CarcassTempLeftC)),
        ("RRtempCM", f => F(f.RearRight.CarcassTempMiddleC)),
        ("RRtempCR", f => F(f.RearRight.CarcassTempRightC)),
        ("FuelLevel", f => F(f.FuelLiters)),
        ("FuelUsePerHour", f => F(f.FuelUseKgPerHour)),
        ("WaterTemp", f => F(f.WaterTempC)),
        ("OilTemp", f => F(f.OilTempC)),
        ("LFrideHeight", f => F(f.FrontLeft.RideHeightMeters)),
        ("RFrideHeight", f => F(f.FrontRight.RideHeightMeters)),
        ("LRrideHeight", f => F(f.RearLeft.RideHeightMeters)),
        ("RRrideHeight", f => F(f.RearRight.RideHeightMeters)),
        ("LFpressure", f => F(f.FrontLeft.PressureKpa)),
        ("RFpressure", f => F(f.FrontRight.PressureKpa)),
        ("LRpressure", f => F(f.RearLeft.PressureKpa)),
        ("RRpressure", f => F(f.RearRight.PressureKpa)),
        ("Lap", f => I(f.LapNumber)),
        ("LapDist", f => F(f.LapDistanceMeters)),
        ("SessionTime", f => f.SessionTimeSeconds?.ToString(Inv) ?? ""),
        ("SessionTick", f => I(f.Tick)),
        ("Lat", f => D(f.Latitude)),
        ("Lon", f => D(f.Longitude)),
        ("Alt", f => D(f.AltitudeMeters)),
    ];

    // The simulator's own world coordinates (TelemetryFrame.WorldX), after FuelKgPerLtr, only in the lap files of a
    // simulator that gives them, so iRacing's files stay exactly as they've always been. The website reads columns by
    // name, and turns these into Lat/Lon/Alt (src/lib/worldPositions.ts).
    private static readonly (string Name, Func<TelemetryFrame, string> Value)[] WorldColumns =
    [
        ("WorldX", f => F(f.WorldX)),
        ("WorldY", f => F(f.WorldY)),
        ("WorldZ", f => F(f.WorldZ)),
    ];

    /// <summary>The header row, ending with the car's fuel density.</summary>
    public static string Header { get; } = string.Join(',', Columns.Select(c => c.Name)) + ",FuelKgPerLtr";

    /// <summary>The header row of a lap with world coordinates: Header, then WorldX, WorldY, WorldZ.</summary>
    public static string HeaderWithWorld { get; } = Header + "," + string.Join(',', WorldColumns.Select(c => c.Name));

    /// <summary>The damage columns, last of all, only in the files of laps driven with damage (DamageColumnsWanted),
    /// so an undamaged lap's file stays exactly as it's always been. DamageLocation is the damaged zones, worst first,
    /// separated by semicolons (e.g. "frontRight;left", or "none"); DamageSeverity the worst one's severity, 1-10
    /// (0 for none). Both empty on a sample the accelerations weren't read on. See ImpactDamageEstimator.</summary>
    public const string DamageHeader = "DamageLocation,DamageSeverity";

    /// <summary>BrakeBias, last of all, only when a lap has a finite value. Laps without it keep the previous header
    /// so iRacing golden files stay byte-identical.</summary>
    public const string BrakeBiasHeader = "BrakeBias";

    /// <summary>The header row for a lap file with or without the world, damage and brake-bias columns.</summary>
    public static string HeaderFor(bool withWorld, bool withDamage, bool withBrakeBias = false) =>
        (withWorld ? HeaderWithWorld : Header)
        + (withDamage ? "," + DamageHeader : "")
        + (withBrakeBias ? "," + BrakeBiasHeader : "");

    /// <summary>Whether a lap's file has the world columns: any of its frames has a world position.</summary>
    public static bool HasWorld(IEnumerable<TelemetryFrame> frames) => frames.Any(f => f.WorldX is not null && f.WorldZ is not null);

    /// <summary>Whether a lap's file has the damage columns: the car had damage on any of its frames.</summary>
    public static bool HasDamage(IEnumerable<TelemetryFrame> frames) => frames.Any(f => f.Damage is { Any: true });

    /// <summary>Whether a lap's file has BrakeBias: any frame has a finite value (null and NaN stay an empty cell).</summary>
    public static bool HasBrakeBias(IEnumerable<TelemetryFrame> frames) =>
        frames.Any(f => f.BrakeBias is { } b && float.IsFinite(b));

    /// <summary>One sample's damage cells (no leading comma), from the damage then, or empty cells for none.</summary>
    public static string DamageCells(ImpactDamageState? damage) =>
        damage is null ? "," : damage.Location + "," + damage.Severity.ToString(Inv);

    /// <summary>One row; fuelKgPerLiter is the same on every row, or null. withWorld adds the world columns
    /// (HeaderWithWorld), withDamage the damage columns after them, withBrakeBias BrakeBias last.</summary>
    public static string Row(TelemetryFrame frame, double? fuelKgPerLiter, bool withWorld = false, bool withDamage = false, bool withBrakeBias = false)
    {
        var row = string.Join(',', Columns.Select(c => c.Value(frame))) + "," + (fuelKgPerLiter is { } density ? density.ToString(Inv) : "");
        if (withWorld)
            row += "," + string.Join(',', WorldColumns.Select(c => c.Value(frame)));
        if (withDamage)
            row += "," + DamageCells(frame.Damage);
        if (withBrakeBias)
            row += "," + F(frame.BrakeBias is { } b && float.IsFinite(b) ? b : null);
        return row;
    }

    private static string F(float? v) => v?.ToString(Inv) ?? "";
    private static string D(double? v) => v?.ToString(Inv) ?? "";
    private static string I(int? v) => v?.ToString(Inv) ?? "";
    private static string B(bool? v) => v is { } b ? (b ? "true" : "false") : "";
}
