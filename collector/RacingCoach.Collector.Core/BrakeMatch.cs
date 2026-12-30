namespace RacingCoach.Collector.Simulators;

/// <summary>
/// The color Target Telemetry's overlay is shaded while braking, from the driver's brake against the Target Lap's at the
/// car: light blue from 15 points of brake pressure under it, darker as the gap closes, light green within 5 points either
/// way, and orange above that, darker the further over. Pressures are 0-100%, and differences are points of them, as the
/// overlay shows them.
/// </summary>
public static class BrakeMatch
{
    /// <summary>Brake pressure at or under this counts as off the brake (the pedals' noise).</summary>
    public const double PedalOff = 2;
    /// <summary>How far under the target the blue starts.</summary>
    public const double NearUnder = 15;
    /// <summary>Within this of the target, either way, is green.</summary>
    public const double Matched = 5;
    /// <summary>How far over the target the orange is at its darkest.</summary>
    public const double DarkestOver = 30;

    private static readonly (byte R, byte G, byte B) LightBlue = (0xB0, 0xE0, 0xFF), DarkBlue = (0x3A, 0x9B, 0xF0),
        Green = (0x90, 0xEE, 0x90), Orange = (0xFF, 0xB3, 0x47), DarkOrange = (0xC4, 0x55, 0x00);

    /// <summary>The shade now, or null for none: outside the Target Lap's braking zones, off the brake, or more than
    /// 15 points under the target.</summary>
    public static (byte R, byte G, byte B)? Shade(double? driver, double? target)
    {
        if (driver is not > PedalOff || target is not > PedalOff)
            return null;
        var over = driver.Value - target.Value;
        if (over < -NearUnder)
            return null;
        if (over < -Matched)
            return Mix(LightBlue, DarkBlue, (over + NearUnder) / (NearUnder - Matched));
        if (over <= Matched)
            return Green;
        return Mix(Orange, DarkOrange, (over - Matched) / (DarkestOver - Matched));
    }

    private static (byte R, byte G, byte B) Mix((byte R, byte G, byte B) from, (byte R, byte G, byte B) to, double share)
    {
        share = Math.Clamp(share, 0, 1);
        byte Channel(byte a, byte b) => (byte)Math.Round(a + (b - a) * share);
        return (Channel(from.R, to.R), Channel(from.G, to.G), Channel(from.B, to.B));
    }
}
