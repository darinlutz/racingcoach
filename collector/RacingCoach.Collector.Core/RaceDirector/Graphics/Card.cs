using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace RacingCoach.Collector.RaceDirector.Graphics;

/// <summary>Something drawn on a card, in the card's own units from its top left. Colors are #rrggbb or #aarrggbb.</summary>
public abstract record Mark;
public sealed record Box(double X, double Y, double W, double H, string Fill, double Radius = 0) : Mark;
/// <summary>Text on one line, its middle at Y. Smaller, then cut short, when it's wider than Max.</summary>
public sealed record Label(double X, double Y, double Size, string Text, string Color, double Max, Side Side = Side.Left, bool Bold = false) : Mark;
public sealed record Line(IReadOnlyList<(double X, double Y)> Points, double Width, string Color, bool Closed = false) : Mark
{
    public override string ToString() => string.Create(CultureInfo.InvariantCulture, $"Line {Width} {Color} {Closed} ") + string.Join(' ', Points.Select(p => string.Create(CultureInfo.InvariantCulture, $"{p.X:0.#},{p.Y:0.#}")));
}
public sealed record Dot(double X, double Y, double R, string Fill, string? Ring = null) : Mark;
/// <summary>A country's flag, by its code.</summary>
public sealed record Flag(double X, double Y, double W, double H, string Code) : Mark;
public enum Side { Left, Middle, Right }

/// <summary>A picture to lay over the video, or a whole one.</summary>
public sealed record Card(double W, double H, IReadOnlyList<Mark> Marks)
{
    private string? _key;
    /// <summary>The same for two cards that look the same.</summary>
    public string Key
    {
        get
        {
            if (_key is not null)
                return _key;
            var culture = CultureInfo.CurrentCulture;
            try
            {
                CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
                return _key = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{W}x{H}|{string.Join('|', Marks)}")))[..24];
            }
            finally
            {
                CultureInfo.CurrentCulture = culture;
            }
        }
    }
    public bool Equals(Card? other) => other?.Key == Key;
    public override int GetHashCode() => Key.GetHashCode(StringComparison.Ordinal);
}

/// <summary>A card on the video for a while: its place in the video's own pixels. One layer never overlaps itself.</summary>
public sealed record Shown(string Layer, double At, double Seconds, double X, double Y, double W, double H, Card Card, double Opacity = 1)
{
    public double End => At + Seconds;
}
public sealed record Still(Card Card, double Seconds);
/// <summary>Scale: the video's pixels to one of the cards' units.</summary>
public sealed record GraphicsPlan(IReadOnlyList<Shown> Over, IReadOnlyList<Still> Closing, Card Back, double Scale);
