using System.Globalization;

namespace RacingCoach.Collector;

/// <summary>
/// Each car's color on the Live Racing tab's map, the same as the website's Live Racing page and TV Broadcast Mode
/// give it (src/lib/driverColors.ts, which this must match): the driver's own car red (MeColor), and every other car
/// the palette's color at its place among the session's cars by car index, then colors made by the golden angle round
/// the hue wheel past the palette.
/// </summary>
internal static class DriverColors
{
    public const string MeColor = "#DE3341";

    public static readonly string[] Palette =
    [
        "#00C2FF", "#FFD400", "#7CFF4F", "#FF6FD8", "#9B8CFF", "#FF8A5B", "#2DE2C4", "#C6A15B",
        "#5B7CFF", "#E0E0E0", "#FF4F7B", "#B8F15A", "#38BDF8", "#FDBA74", "#C084FC", "#4ADE80",
        "#F472B6", "#FACC15", "#22D3EE", "#A3E635", "#FB7185", "#818CF8", "#FCA5A5", "#5EEAD4",
        "#D8B4FE", "#FDE68A", "#93C5FD", "#86EFAC", "#F9A8D4", "#FFB020", "#6EE7B7", "#A5B4FC",
    ];

    private const double GoldenAngle = 137.508;

    /// <summary>The n-th color of the palette, then made ones.</summary>
    public static string PaletteColor(int n)
    {
        if (n < Palette.Length)
            return Palette[n];
        var i = n - Palette.Length;
        return HslHex((i * GoldenAngle + 20) % 360, 0.75, i % 2 == 0 ? 0.62 : 0.5);
    }

    /// <summary>Every car's color: the driver's own car red, the others by their place among the cars by car index.
    /// A color already taken (never, with today's palette) gives way to one past the field's.</summary>
    public static Dictionary<int, string> SessionCarColors(IEnumerable<int> carIdxs, int? myCarIdx)
    {
        var colors = new Dictionary<int, string>();
        var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (myCarIdx is { } me)
        {
            colors[me] = MeColor;
            taken.Add(MeColor);
        }
        var sorted = carIdxs.Distinct().Order().ToArray();
        var extra = sorted.Length;
        for (var rank = 0; rank < sorted.Length; rank++)
        {
            if (colors.ContainsKey(sorted[rank]))
                continue;
            var color = PaletteColor(rank);
            while (taken.Contains(color))
                color = PaletteColor(extra++);
            taken.Add(color);
            colors[sorted[rank]] = color;
        }
        return colors;
    }

    /// <summary>Black or white, whichever reads better on the color (a car number on its dot).</summary>
    public static bool DarkTextOn(string color)
    {
        var hex = color.TrimStart('#');
        if (hex.Length != 6 || !int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var rgb))
            return true;
        static double Lin(double c) => c <= 0.03928 ? c / 12.92 : Math.Pow((c + 0.055) / 1.055, 2.4);
        var (r, g, b) = (((rgb >> 16) & 255) / 255.0, ((rgb >> 8) & 255) / 255.0, (rgb & 255) / 255.0);
        return 0.2126 * Lin(r) + 0.7152 * Lin(g) + 0.0722 * Lin(b) > 0.18;
    }

    // As the website's hslHex, rounding halves up like JavaScript's Math.round
    private static string HslHex(double h, double s, double l)
    {
        var a = s * Math.Min(l, 1 - l);
        string F(int n)
        {
            var k = (n + h / 30) % 12;
            var c = l - a * Math.Max(-1, Math.Min(Math.Min(k - 3, 9 - k), 1));
            return ((int)Math.Floor(c * 255 + 0.5)).ToString("X2", CultureInfo.InvariantCulture);
        }
        return $"#{F(0)}{F(8)}{F(4)}";
    }
}
