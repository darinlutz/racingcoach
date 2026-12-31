using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// The Relative and Standings overlays' driver details beside each name: the country flag of their flair, their car
/// maker's logo, their license class and safety rating in the license's color (e.g. "B 2.31") and their iRating.
/// Pictures are the exe's resources (Assets/Flags, Assets/Makers, from scripts/exportCollectorBadges.mjs), loaded
/// once each. Each row makes one <see cref="DriverBadgeCells"/> and updates it in place.
/// </summary>
internal static class DriverBadgeViews
{
    private static readonly Dictionary<string, ImageSource?> Images = [];
    private static readonly Dictionary<string, SolidColorBrush> Brushes = new(StringComparer.OrdinalIgnoreCase);

    public static ImageSource? Flag(string? flair) => DriverBadges.FlagCode(flair) is { } code ? Image($"Flags/{code}.png") : null;

    public static ImageSource? Maker(string? car) => DriverBadges.Maker(car) is { } maker ? Image($"Makers/{maker.Logo}.png") : null;

    /// <summary>A flag by its code, on any thread.</summary>
    public static ImageSource? LoadFlag(string code) => Load($"Flags/{code}.png");

    private static ImageSource? Image(string path)
    {
        if (!Images.TryGetValue(path, out var image))
            Images[path] = image = Load(path);
        return image;
    }

    private static BitmapImage? Load(string path)
    {
        try
        {
            _ = Application.Current; // what makes pack:// known
            var bitmap = new BitmapImage();
            bitmap.BeginInit();
            bitmap.UriSource = new Uri($"pack://application:,,,/RacingCoach.Collector;component/Assets/{path}");
            bitmap.CacheOption = BitmapCacheOption.OnLoad;
            bitmap.EndInit();
            bitmap.Freeze();
            return bitmap;
        }
        catch (Exception e) when (e is IOException or UriFormatException or NotSupportedException)
        {
            return null;
        }
    }

    public static SolidColorBrush Hex(string hex)
    {
        if (Brushes.TryGetValue(hex, out var cached))
            return cached;
        SolidColorBrush brush;
        try
        {
            brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        }
        catch (FormatException)
        {
            brush = new SolidColorBrush(Colors.Gray);
        }
        brush.Freeze();
        Brushes[hex] = brush;
        return brush;
    }

    // Dark text on a light badge, white on a dark one
    public static Brush TextOn(Brush background) =>
        background is SolidColorBrush { Color: var c } && (0.299 * c.R + 0.587 * c.G + 0.114 * c.B) > 150 ? Hex("#0B1220") : System.Windows.Media.Brushes.White;

    // A license's color by its class letter: R red, D orange, C yellow, B green, A blue, P (Pro) black
    public static Brush LicenseBrush(char? license) => license switch
    {
        'R' => Hex("#E0464B"),
        'D' => Hex("#F28C28"),
        'C' => Hex("#F5C518"),
        'B' => Hex("#2EB872"),
        'A' => Hex("#3B8BFF"),
        'P' => Hex("#1F2230"),
        _ => Hex("#3A3F52"),
    };
}

/// <summary>One row's flag, maker logo, safety rating chip and iRating, made once and updated in place.</summary>
internal sealed class DriverBadgeCells
{
    // In the Overlay Color Scheme's colors (OverlayTheme), taken when the row is made
    private static Brush RatingBrush => OverlayTheme.P.Rating;

    private readonly Image _flag = new() { Width = 20, Height = 15, Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center, Stretch = Stretch.Fill };
    private readonly Image _maker = new() { Width = 17, Height = 17, Margin = new Thickness(0, 0, 7, 0), VerticalAlignment = VerticalAlignment.Center };
    private readonly Border _license = new()
    {
        CornerRadius = new CornerRadius(5), Padding = new Thickness(5, 0, 5, 0), Margin = new Thickness(6, 0, 0, 0), MinWidth = 46,
        VerticalAlignment = VerticalAlignment.Center,
    };
    private readonly TextBlock _licenseText = new() { FontSize = 11, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center };
    private readonly TextBlock _rating = new()
    {
        Width = 40, FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = RatingBrush, TextAlignment = TextAlignment.Right,
        Margin = new Thickness(6, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center,
    };

    public DriverBadgeCells()
    {
        RenderOptions.SetBitmapScalingMode(_flag, BitmapScalingMode.HighQuality);
        RenderOptions.SetBitmapScalingMode(_maker, BitmapScalingMode.HighQuality);
        _license.Child = _licenseText;
    }

    /// <summary>Before the name: the flag and the maker's logo.</summary>
    public UIElement Leading
    {
        get
        {
            var panel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            panel.Children.Add(_flag);
            panel.Children.Add(_maker);
            return panel;
        }
    }

    /// <summary>After the name: the safety rating chip and the iRating.</summary>
    public UIElement Trailing
    {
        get
        {
            var panel = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            panel.Children.Add(_license);
            panel.Children.Add(_rating);
            return panel;
        }
    }

    public void Show(FieldDriver? driver, CultureInfo culture)
    {
        _flag.Source = DriverBadgeViews.Flag(driver?.Flair);
        _flag.Visibility = _flag.Source is null ? Visibility.Collapsed : Visibility.Visible;
        _maker.Source = DriverBadgeViews.Maker(driver?.Car);
        _maker.Visibility = _maker.Source is null ? Visibility.Collapsed : Visibility.Visible;
        _maker.ToolTip = DriverBadges.Maker(driver?.Car)?.Name;

        var license = DriverBadges.License(driver?.License);
        _license.Visibility = license is null ? Visibility.Hidden : Visibility.Visible;
        _license.Background = DriverBadgeViews.LicenseBrush(license?.Class);
        _licenseText.Foreground = DriverBadgeViews.TextOn(_license.Background);
        _licenseText.Text = license is { } l ? (l.SafetyRating is { } sr ? $"{l.Class} {sr.ToString("0.00", culture)}" : l.Class.ToString()) : "";
        _rating.Text = driver?.IRating is { } ir ? DriverBadges.IRatingText(ir, culture) : "";
    }
}
