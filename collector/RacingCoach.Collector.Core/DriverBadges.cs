using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace RacingCoach.Collector.Simulators;

/// <summary>
/// What the Relative and Standings overlays show beside each driver's name, from session info: the car's maker (its
/// logo, as the website's Live Racing leaderboard finds it, src/lib/carBrands.ts), the country flag of the driver's
/// flair (src/lib/countryFlags.ts), the license class and safety rating (iRacing's LicString, e.g. "B 2.31"), and the
/// field's strength (SOF). The makers and flair names are copied from the website by scripts/exportCollectorBadges.mjs
/// (DriverBadgesData.g.cs), so both match.
/// </summary>
public static partial class DriverBadges
{
    private sealed record MakerRule(string Pattern, string Name, int Logo)
    {
        public readonly Regex Regex = new(Pattern, RegexOptions.CultureInvariant);
    }

    /// <summary>The car's maker (its name, and its logo's number, Assets/Makers/&lt;n&gt;.png), or null.</summary>
    public static (string Name, int Logo)? Maker(string? car)
    {
        if (string.IsNullOrWhiteSpace(car))
            return null;
        var name = WithoutAccents(car).ToLowerInvariant();
        foreach (var rule in MakerRules)
            if (rule.Regex.IsMatch(name))
                return (rule.Name, rule.Logo);
        return null;
    }

    /// <summary>The flag code (e.g. "us", Assets/Flags/&lt;code&gt;.png) of an iRacing flair, or null.</summary>
    public static string? FlagCode(string? flair)
    {
        if (string.IsNullOrWhiteSpace(flair))
            return null;
        var key = NormalizeName(flair);
        return key is "" or "no flair" or "none" ? null : FlagCodes.GetValueOrDefault(key);
    }

    /// <summary>The license class letter and safety rating of iRacing's LicString ("B 2.31", "A 4.99", "P 1.00").</summary>
    public static (char Class, double? SafetyRating)? License(string? licString)
    {
        var parts = licString?.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts is not { Length: > 0 } || !char.IsLetter(parts[0][0]))
            return null;
        double? sr = parts.Length > 1 && double.TryParse(parts[1], NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : null;
        return (char.ToUpperInvariant(parts[0][0]), sr);
    }

    /// <summary>The strength of field of these iRatings, as iRacing works it out: 1600/ln 2 × ln(n / Σ e^(−iR·ln 2/1600)).
    /// Null without any.</summary>
    public static int? StrengthOfField(IEnumerable<int?> iRatings)
    {
        var ratings = iRatings.Where(r => r is > 0).Select(r => r!.Value).ToList();
        if (ratings.Count == 0)
            return null;
        var k = 1600 / Math.Log(2);
        var sum = ratings.Sum(r => Math.Exp(-r / k));
        return (int)Math.Round(k * Math.Log(ratings.Count / sum));
    }

    /// <summary>"2.5k" for 2,512, "850" under a thousand.</summary>
    public static string IRatingText(int iRating, CultureInfo culture) =>
        iRating >= 1000 ? (iRating / 1000.0).ToString("0.0", culture) + "k" : iRating.ToString(culture);

    // As src/lib/countryFlags.ts's normalize: lowercase, without accents, apostrophes or other punctuation
    internal static string NormalizeName(string name)
    {
        var plain = WithoutAccents(name).ToLowerInvariant().Replace("'", "").Replace("’", "").Replace("`", "");
        return Regex.Replace(plain, "[^a-z0-9]+", " ").Trim();
    }

    private static string WithoutAccents(string text)
    {
        var decomposed = text.Normalize(NormalizationForm.FormD);
        var builder = new StringBuilder(decomposed.Length);
        foreach (var c in decomposed)
            if (c is < '̀' or > 'ͯ')
                builder.Append(c);
        return builder.ToString();
    }
}
