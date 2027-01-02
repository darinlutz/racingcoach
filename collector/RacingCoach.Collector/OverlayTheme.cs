using System.Windows;
using System.Windows.Media;

namespace RacingCoach.Collector;

/// <summary>The overlays' look, picked with Manage Overlays' Overlay Color Scheme radio buttons.</summary>
public enum OverlayColorScheme
{
    /// <summary>RacingCoach's own: flat charcoal, a thin grey border, RACINGCOACH and the overlay's name in red.</summary>
    RacingCoach,
    /// <summary>Deep navy gradients with a cyan, violet and pink border, a colored header band and an accent bar.</summary>
    MultiColor,
}

/// <summary>
/// The colors every overlay (Target Telemetry, Rotation, Steering, Relative, Standings and Radar) is drawn in, for the
/// Overlay Color Scheme picked in Manage Overlays (saved as overlayColorScheme in collector.json). The overlays' XAML
/// and code take them as dynamic resources (keys starting "Ov."), kept in the application's resources, so changing the
/// scheme recolors every open overlay at once; what's drawn by hand (the Radar, the charts' lines) reads
/// <see cref="P"/> and is redrawn on <see cref="Changed"/>.
/// </summary>
internal static class OverlayTheme
{
    public const string RacingCoachId = "racingCoach";
    public const string MultiColorId = "multiColor";

    private static bool _installed;

    public static OverlayColorScheme Current { get; private set; } = OverlayColorScheme.RacingCoach;

    /// <summary>The current scheme's colors, for drawing in code.</summary>
    public static OverlayPalette P { get; private set; } = OverlayPalette.RacingCoach;

    /// <summary>The scheme changed (after the resources are updated).</summary>
    public static event Action? Changed;

    public static OverlayColorScheme Parse(string? id) =>
        string.Equals(id, MultiColorId, StringComparison.OrdinalIgnoreCase) ? OverlayColorScheme.MultiColor : OverlayColorScheme.RacingCoach;

    public static string IdOf(OverlayColorScheme scheme) => scheme == OverlayColorScheme.MultiColor ? MultiColorId : RacingCoachId;

    /// <summary>Puts the saved scheme's resources in the application's, once, before the first overlay opens.</summary>
    public static void Install()
    {
        if (_installed)
            return;
        _installed = true;
        Apply(Parse(CollectorSettings.Load().OverlayColorScheme));
    }

    /// <summary>Changes the scheme, remembers it and recolors every open overlay.</summary>
    public static void Set(OverlayColorScheme scheme)
    {
        var settings = CollectorSettings.Load();
        settings.OverlayColorScheme = IdOf(scheme);
        settings.Save();
        _installed = true;
        if (scheme == Current && Application.Current?.Resources.Contains("Ov.Frame") == true)
            return;
        Apply(scheme);
        Changed?.Invoke();
    }

    private static void Apply(OverlayColorScheme scheme)
    {
        Current = scheme;
        P = scheme == OverlayColorScheme.MultiColor ? OverlayPalette.MultiColor : OverlayPalette.RacingCoach;
        if (Application.Current?.Resources is not { } resources)
            return;
        foreach (var (key, value) in P.Resources())
            resources[key] = value;
    }

    /// <summary>Calls <paramref name="onChanged"/> whenever the scheme changes while the overlay is open, for what it
    /// draws in code (its XAML follows the resources by itself).</summary>
    public static void Follow(Window window, Action onChanged)
    {
        Install();
        void Handler() => window.Dispatcher.Invoke(onChanged);
        Changed += Handler;
        window.Closed += (_, _) => Changed -= Handler;
    }

    internal static SolidColorBrush Solid(string hex)
    {
        var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        brush.Freeze();
        return brush;
    }

    internal static LinearGradientBrush Gradient(Point start, Point end, params (string Hex, double Offset)[] stops)
    {
        var brush = new LinearGradientBrush(
            new GradientStopCollection(stops.Select(s => new GradientStop((Color)ColorConverter.ConvertFromString(s.Hex), s.Offset))),
            start, end);
        brush.Freeze();
        return brush;
    }

    internal static Pen Pen(Brush brush, double thickness, double[]? dashes = null)
    {
        var pen = new Pen(brush, thickness);
        if (dashes is not null)
            pen.DashStyle = new DashStyle(dashes, 0);
        pen.Freeze();
        return pen;
    }
}

/// <summary>One Overlay Color Scheme's colors.</summary>
internal sealed class OverlayPalette
{
    // The window: its background, border, the header band's color (none in RacingCoach's), the bar beside the title
    public required Brush Frame { get; init; }
    public required Brush FrameBorder { get; init; }
    public required Thickness FrameBorderThickness { get; init; }
    public required CornerRadius FrameCorner { get; init; }
    public required Brush HeaderBand { get; init; }
    public required Visibility AccentVisibility { get; init; }
    public required Brush Accent { get; init; }
    // The title: RACINGCOACH (empty in Multi-color), then the overlay's name in its color and weight
    public required string Brand { get; init; }
    public required Brush TitleName { get; init; }
    public required FontWeight TitleWeight { get; init; }
    public required FontWeight TitleNameWeight { get; init; }
    // Header buttons (close, Reload) and chips
    public required Brush ButtonBackground { get; init; }
    public required Brush ButtonBorder { get; init; }
    public required Brush ButtonText { get; init; }
    public required Brush Chip { get; init; }
    public required Brush ChipText { get; init; }
    public required Brush HotChip { get; init; }
    public required Brush InfoChip { get; init; }
    public required Brush Footer { get; init; }

    // Text, boxes and charts
    public required Brush Text { get; init; }
    public required Brush Muted { get; init; }
    public required Brush Message { get; init; }
    public required Brush Panel { get; init; }
    public required Brush PanelBorder { get; init; }
    public required Brush Guide { get; init; }
    public required Brush CenterLine { get; init; }
    public required Brush Car { get; init; }
    public required Brush Warning { get; init; }
    public required Brush Good { get; init; }
    public required Brush Bad { get; init; }
    public required Brush Upcoming { get; init; }

    // Target Telemetry
    public required Brush Brake { get; init; }
    public required Brush BrakeFill { get; init; }
    public required Brush DriverBrake { get; init; }
    public required Brush Throttle { get; init; }
    public required Brush DriverThrottle { get; init; }
    public required Brush Upshift { get; init; }
    public required Brush Downshift { get; init; }
    public required Brush PedalBar { get; init; }
    public required Brush Speed { get; init; }
    public required Brush SteeringValue { get; init; }

    // Steering
    public required Brush SteerTarget { get; init; }
    public required Brush SteerDriver { get; init; }
    public required Brush SteerGap { get; init; }

    // Rotation
    public required Brush Understeer { get; init; }
    public required Brush Oversteer { get; init; }

    // Relative and Standings
    public required Brush Name { get; init; }
    public required Brush LapsUpName { get; init; }
    public required Brush LapsDownName { get; init; }
    public required Brush CloseGap { get; init; }
    public required Brush NearGap { get; init; }
    public required Brush FarGap { get; init; }
    public required Brush Place { get; init; }
    public required Brush StandingsPlace { get; init; }
    public required Brush Rating { get; init; }
    public required Brush PlayerRow { get; init; }
    public required Brush Zebra { get; init; }

    // Radar
    public required Pen RadarRing { get; init; }
    public required Pen RadarAxis { get; init; }
    public required Brush RadarText { get; init; }
    public required Pen RadarCarOutline { get; init; }
    public required Brush RadarMe { get; init; }
    public required Brush RadarMeHalo { get; init; }
    // The driver's car while another is close behind or ahead
    public required Brush RadarMeClose { get; init; }
    public required Brush RadarMeCloseHalo { get; init; }
    public required Brush RadarGlass { get; init; }
    public required Color RadarWarn { get; init; }
    public required Color RadarDanger { get; init; }
    public required Brush RadarBackground { get; init; }

    /// <summary>The resources the overlays' XAML takes with DynamicResource.</summary>
    public IEnumerable<(string Key, object Value)> Resources()
    {
        yield return ("Ov.Frame", Frame);
        yield return ("Ov.FrameBorder", FrameBorder);
        yield return ("Ov.FrameBorderThickness", FrameBorderThickness);
        yield return ("Ov.FrameCorner", FrameCorner);
        yield return ("Ov.RadarFrame", RadarBackground);
        yield return ("Ov.HeaderBand", HeaderBand);
        yield return ("Ov.AccentVisibility", AccentVisibility);
        yield return ("Ov.Accent", Accent);
        yield return ("Ov.Brand", Brand);
        yield return ("Ov.BrandGap", Brand.Length > 0 ? " " : "");
        yield return ("Ov.TitleName", TitleName);
        yield return ("Ov.TitleWeight", TitleWeight);
        yield return ("Ov.TitleNameWeight", TitleNameWeight);
        yield return ("Ov.ButtonBackground", ButtonBackground);
        yield return ("Ov.ButtonBorder", ButtonBorder);
        yield return ("Ov.ButtonText", ButtonText);
        yield return ("Ov.Chip", Chip);
        yield return ("Ov.ChipText", ChipText);
        yield return ("Ov.HotChip", HotChip);
        yield return ("Ov.InfoChip", InfoChip);
        yield return ("Ov.Footer", Footer);
        yield return ("Ov.Text", Text);
        yield return ("Ov.Muted", Muted);
        yield return ("Ov.Message", Message);
        yield return ("Ov.Panel", Panel);
        yield return ("Ov.PanelBorder", PanelBorder);
        yield return ("Ov.Upcoming", Upcoming);
        yield return ("Ov.Warning", Warning);
        yield return ("Ov.Brake", Brake);
        yield return ("Ov.Throttle", Good);
        yield return ("Ov.Speed", Speed);
        // Target Telemetry's note of the profile that's on, in both schemes the colors the main window shows it in
        yield return ("Ov.NoteCold", S(AdjustmentColors.Cold));
        yield return ("Ov.NoteWarm", S(AdjustmentColors.Warm));
        yield return ("Ov.NoteTarget", S(AdjustmentColors.Target));
        yield return ("Ov.NotePush", S(AdjustmentColors.Push));
        yield return ("Ov.NotePushPlus", S(AdjustmentColors.PushPlus));
        yield return ("Ov.SteeringValue", SteeringValue);
        yield return ("Ov.SteerTarget", SteerTarget);
        yield return ("Ov.SteerDriver", SteerDriver);
        yield return ("Ov.Understeer", Understeer);
        yield return ("Ov.Oversteer", Oversteer);
    }

    private static Brush S(string hex) => OverlayTheme.Solid(hex);

    /// <summary>The look Target Telemetry, Steering and Rotation were made in.</summary>
    public static readonly OverlayPalette RacingCoach = new()
    {
        Frame = S("#121315"),
        FrameBorder = S("#303136"),
        FrameBorderThickness = new Thickness(1),
        FrameCorner = new CornerRadius(10),
        HeaderBand = Brushes.Transparent,
        AccentVisibility = Visibility.Collapsed,
        Accent = Brushes.Transparent,
        Brand = "RACINGCOACH",
        TitleName = S("#DE3341"),
        TitleWeight = FontWeights.Bold,
        TitleNameWeight = FontWeights.Normal,
        ButtonBackground = S("#232428"),
        ButtonBorder = S("#303136"),
        ButtonText = S("#F3F4F6"),
        Chip = S("#232428"),
        ChipText = S("#F3F4F6"),
        HotChip = S("#DE3341"),
        InfoChip = S("#303136"),
        Footer = S("#1A1B1E"),
        Text = S("#F3F4F6"),
        Muted = S("#9A9CA3"),
        Message = S("#9A9CA3"),
        Panel = S("#1A1B1E"),
        PanelBorder = S("#303136"),
        Guide = S("#484A52"),
        CenterLine = S("#6B6E78"),
        Car = S("#F3F4F6"),
        Warning = S("#F59E0B"),
        Good = S("#4ADE80"),
        Bad = S("#EF4444"),
        Upcoming = S("#8AB4F8"),
        Brake = S("#EF4444"),
        BrakeFill = S("#40EF4444"),
        DriverBrake = S("#FF2D2D"),
        Throttle = S("#22C55E"),
        DriverThrottle = S("#6BFF8E"),
        Upshift = S("#3B8BFF"),
        Downshift = S("#F59E0B"),
        PedalBar = S("#FACC15"),
        Speed = S("#8AB4F8"),
        SteeringValue = S("#F98F3A"),
        SteerTarget = S("#3B8BFF"),
        SteerDriver = S("#F98F3A"),
        SteerGap = S("#48F98F3A"),
        Understeer = S("#3B8BFF"),
        Oversteer = S("#EF4444"),
        Name = S("#F3F4F6"),
        LapsUpName = S("#F98F3A"),
        LapsDownName = S("#8AB4F8"),
        CloseGap = S("#EF4444"),
        NearGap = S("#F59E0B"),
        FarGap = S("#C9CBD1"),
        Place = S("#9A9CA3"),
        StandingsPlace = S("#F3F4F6"),
        Rating = S("#D1D3D8"),
        PlayerRow = S("#66DE3341"),
        Zebra = S("#0DFFFFFF"),
        RadarRing = OverlayTheme.Pen(S("#3A3C43"), 1, [3, 4]),
        RadarAxis = OverlayTheme.Pen(S("#26272B"), 1),
        RadarText = S("#6B6E78"),
        RadarCarOutline = OverlayTheme.Pen(S("#CC121315"), 1.2),
        RadarMe = S("#DE3341"),
        RadarMeHalo = S("#55DE3341"),
        RadarMeClose = S("#FFEB00"),
        RadarMeCloseHalo = S("#66FFEB00"),
        RadarGlass = S("#99121315"),
        RadarWarn = Color.FromRgb(0xF5, 0x9E, 0x0B),
        RadarDanger = Color.FromRgb(0xEF, 0x44, 0x44),
        RadarBackground = S("#121315"),
    };

    /// <summary>The look Relative, Standings and Radar were made in.</summary>
    public static readonly OverlayPalette MultiColor = new()
    {
        Frame = OverlayTheme.Gradient(new Point(0, 0), new Point(1, 1), ("#F00B1220", 0), ("#F0131A33", 0.55), ("#F0221233", 1)),
        FrameBorder = OverlayTheme.Gradient(new Point(0, 0), new Point(1, 0), ("#00C2FF", 0), ("#9B8CFF", 0.5), ("#FF4F7B", 1)),
        FrameBorderThickness = new Thickness(1.5),
        FrameCorner = new CornerRadius(14),
        HeaderBand = OverlayTheme.Gradient(new Point(0, 0), new Point(1, 0), ("#5500C2FF", 0), ("#339B8CFF", 0.5), ("#22FF4F7B", 1)),
        AccentVisibility = Visibility.Visible,
        Accent = OverlayTheme.Gradient(new Point(0, 0), new Point(0, 1), ("#00C2FF", 0), ("#FF4F7B", 1)),
        Brand = "",
        TitleName = Brushes.White,
        TitleWeight = FontWeights.Black,
        TitleNameWeight = FontWeights.Black,
        ButtonBackground = S("#33000000"),
        ButtonBorder = S("#33FFFFFF"),
        ButtonText = S("#C9CDD6"),
        Chip = S("#33FFFFFF"),
        ChipText = S("#E8ECF4"),
        HotChip = OverlayTheme.Gradient(new Point(0, 0), new Point(1, 0), ("#DE3341", 0), ("#FF7A45", 1)),
        InfoChip = OverlayTheme.Gradient(new Point(0, 0), new Point(1, 0), ("#3B5BDB", 0), ("#7B5CFF", 1)),
        Footer = S("#33000000"),
        Text = S("#F3F4F6"),
        Muted = S("#8B93A7"),
        Message = S("#A9B0C2"),
        Panel = S("#A60B1220"),
        PanelBorder = S("#2A3557"),
        Guide = S("#2A3557"),
        CenterLine = S("#4A5A86"),
        Car = S("#F3F4F6"),
        Warning = S("#FFC145"),
        Good = S("#2EE59D"),
        Bad = S("#FF4F7B"),
        Upcoming = S("#00C2FF"),
        Brake = S("#FF4F7B"),
        BrakeFill = S("#40FF4F7B"),
        DriverBrake = S("#FF1F5A"),
        Throttle = S("#2EE59D"),
        DriverThrottle = S("#8CFFD0"),
        Upshift = S("#00C2FF"),
        Downshift = S("#FFC145"),
        PedalBar = S("#FFE14D"),
        Speed = S("#00C2FF"),
        SteeringValue = S("#FF8A65"),
        SteerTarget = S("#00C2FF"),
        SteerDriver = S("#FF8A65"),
        SteerGap = S("#48FF8A65"),
        Understeer = S("#00C2FF"),
        Oversteer = S("#FF4F7B"),
        Name = S("#F3F4F6"),
        LapsUpName = S("#FF8A65"),
        LapsDownName = S("#6CB8FF"),
        CloseGap = S("#FF5C8A"),
        NearGap = S("#FFC145"),
        FarGap = S("#B8C2D9"),
        Place = S("#C9CDD6"),
        StandingsPlace = S("#E8ECF4"),
        Rating = S("#DCE3F2"),
        PlayerRow = OverlayTheme.Gradient(new Point(0, 0), new Point(1, 0), ("#88DE3341", 0), ("#22FF7A45", 1)),
        Zebra = S("#0DFFFFFF"),
        RadarRing = OverlayTheme.Pen(S("#2A3557"), 1, [3, 4]),
        RadarAxis = OverlayTheme.Pen(S("#1F2946"), 1),
        RadarText = S("#56607C"),
        RadarCarOutline = OverlayTheme.Pen(S("#CC0B1220"), 1.2),
        RadarMe = S("#FF4F7B"),
        RadarMeHalo = S("#55FF4F7B"),
        RadarMeClose = S("#FFEB00"),
        RadarMeCloseHalo = S("#66FFEB00"),
        RadarGlass = S("#99101828"),
        RadarWarn = Color.FromRgb(0xFF, 0xB0, 0x20),
        RadarDanger = Color.FromRgb(0xFF, 0x3B, 0x5C),
        RadarBackground = new RadialGradientBrush(
            [new GradientStop((Color)ColorConverter.ConvertFromString("#F0141C36"), 0), new GradientStop((Color)ColorConverter.ConvertFromString("#F00B1220"), 1)])
        { Center = new Point(0.5, 0.55), RadiusX = 0.75, RadiusY = 0.7 }.AsFrozen(),
    };
}

internal static class FreezableExtensions
{
    public static Brush AsFrozen(this Brush brush)
    {
        brush.Freeze();
        return brush;
    }
}

/// <summary>The telemetry adjustment profiles' colors, in the overlay and in the main window (and the website's
/// src/lib/telemetryAdjustment.ts).</summary>
internal static class AdjustmentColors
{
    public const string Cold = "#3B8BFF", Warm = "#22D3EE", Target = "#2EB872", Push = "#FF8A1F", PushPlus = "#EF4444";

    public static string Of(Simulators.TargetLapAdjustment profile) => profile switch
    {
        Simulators.TargetLapAdjustment.Wet or Simulators.TargetLapAdjustment.Cold1 or Simulators.TargetLapAdjustment.Cold2 => Cold,
        Simulators.TargetLapAdjustment.Warm1 or Simulators.TargetLapAdjustment.Warm2 => Warm,
        Simulators.TargetLapAdjustment.Push1 or Simulators.TargetLapAdjustment.Push2 => Push,
        Simulators.TargetLapAdjustment.PushPlus or Simulators.TargetLapAdjustment.PushPlus2 => PushPlus,
        _ => Target,
    };
}

/// <summary>The telemetry adjustment profiles' words, the same in the overlay and the main window.</summary>
internal static class AdjustmentText
{
    /// <summary>"Cold 1", "Push + 2".</summary>
    public static string Name(string language, Simulators.TargetLapAdjustment profile)
    {
        var (word, number) = Simulators.TelemetryAdjuster.NameParts(profile);
        var translated = Loc.T(language, word switch
        {
            "Wet" => "target.wet",
            "Cold" => "target.cold",
            "Warm" => "target.warm",
            "Push" => "target.push",
            "Push +" => "target.pushPlus",
            _ => "target.target",
        });
        return number is null ? translated : $"{translated} {number}";
    }

    /// <summary>The name with how many feet from Target it is: "Cold 1 (-20)", "Push + (+15)", "Target".</summary>
    public static string Note(string language, Simulators.TargetLapAdjustment profile) =>
        Simulators.TargetLapShift.DistanceText(profile) is { } distance ? $"{Name(language, profile)} ({distance})" : Name(language, profile);
}
