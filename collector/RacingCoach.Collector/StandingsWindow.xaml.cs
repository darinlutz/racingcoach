using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// The Standings overlay (Manage Overlays): the class leaderboard (StandingsTable in collector Core), the driver's class
/// first, then the others, each class's rows tinted in its color with its color stripe. Each row has the place in
/// class, car number (in the color the Live Racing map gives the car), country flag, car maker's logo, name (with a
/// PIT tag on pit road), license class and safety rating, iRating (DriverBadgeCells) and the gap to the class leader
/// (laps down as +1L; outside races, the best lap's gap). The header has the driver's class's strength of field and
/// the driver's incidents against the limit; the footer the session, its time left and the lap (a timed race's
/// estimated laps with ~). Updated five times a second; how many cars per class is set in Manage Overlays.
/// </summary>
public partial class StandingsWindow : Window
{
    private const double RowHeight = 28;

    // In the Overlay Color Scheme's colors (OverlayTheme); the rows are made again when it changes
    private static Brush PlainName => OverlayTheme.P.Name;
    private static Brush PlaceBrush => OverlayTheme.P.StandingsPlace;
    private static Brush GapBrush => OverlayTheme.P.FarGap;
    private static readonly Brush PitBrush = DriverBadgeViews.Hex("#F5A524");
    private static Brush MutedBrush => OverlayTheme.P.Muted;

    private readonly CollectorEngine _engine;
    private readonly DispatcherTimer _timer = new() { Interval = TimeSpan.FromMilliseconds(200) };
    private readonly List<RowView> _rows = [];
    private readonly List<ClassHeader> _headers = [];
    private readonly List<TextBlock> _gaps = [];
    private int _myClassRows;
    private int _otherClassRows;
    private string _language = "";

    internal StandingsWindow(CollectorEngine engine, int myClassRows, int otherClassRows)
    {
        InitializeComponent();
        _engine = engine;
        SetRows(myClassRows, otherClassRows);
        OverlayTheme.Follow(this, () =>
        {
            Rows.Children.Clear();
            _rows.Clear();
            _headers.Clear();
            _gaps.Clear();
            Refresh();
        });
        _timer.Tick += (_, _) => Refresh();
        _timer.Start();
        Closed += (_, _) => _timer.Stop();
        Refresh();
    }

    /// <summary>How many cars of the driver's class (3-20) and of each other class (0-6), from Manage Overlays.</summary>
    internal void SetRows(int myClassRows, int otherClassRows)
    {
        _myClassRows = Math.Clamp(myClassRows, 3, 20);
        _otherClassRows = Math.Clamp(otherClassRows, 0, 6);
    }

    private void Refresh()
    {
        if (_engine.Language != _language)
        {
            _language = _engine.Language;
            Loc.Apply(this, _language);
        }
        var culture = Loc.Culture(_language);
        if (!_engine.TryGetLatest(out var d) || d.PlayerCarIdx is not { } me)
        {
            ShowMessage("relative.waiting");
            return;
        }
        var field = _engine.Live.RelativeField();
        if (field.Drivers.Count == 0)
        {
            ShowMessage("relative.waiting");
            return;
        }
        var session = _engine.Live.OverlaySession();
        var type = d.SessionNum is { } num ? session.Types.GetValueOrDefault(num) : null;
        var race = string.Equals(type, "Race", StringComparison.OrdinalIgnoreCase);
        var cars = field.Drivers.Select(f => new StandingsCar(f.CarIdx, f.CarClass, f.ClassColor, f.IRating)).ToList();
        var classes = StandingsTable.Build(me, cars, d.CarIdxClassPosition, d.CarIdxPosition, d.CarIdxF2Time, d.CarIdxLapCompleted,
            d.CarIdxBestLapTime, d.CarIdxLastLapTime, d.CarIdxOnPitRoad, race, _myClassRows, _otherClassRows);
        if (classes.Count == 0)
        {
            ShowMessage("relative.waiting");
            return;
        }
        MessageText.Visibility = Visibility.Collapsed;
        Rows.Visibility = Visibility.Visible;

        var mine = classes.FirstOrDefault(c => c.IsPlayersClass);
        SofChip.Visibility = mine?.StrengthOfField is null ? Visibility.Collapsed : Visibility.Visible;
        SofText.Text = mine?.StrengthOfField is { } sof ? Loc.T(_language, "standings.sof", DriverBadges.IRatingText(sof, culture)) : "";
        var incidents = d.PlayerCarMyIncidentCount is >= 0 and var inc ? inc : (int?)null;
        IncidentChip.Visibility = incidents is null ? Visibility.Collapsed : Visibility.Visible;
        IncidentText.Text = incidents is null ? "" : session.IncidentLimit is { } limit ? $"✕ {incidents}/{limit}" : $"✕ {incidents}";

        // The rows: a header per class when there's more than one, a ⋯ where the order skips
        Rows.Children.Clear();
        var drivers = field.Drivers.ToDictionary(f => f.CarIdx);
        int rowIndex = 0, headerIndex = 0, gapIndex = 0;
        foreach (var group in classes)
        {
            if (classes.Count > 1)
            {
                var header = Pooled(_headers, headerIndex++, () => new ClassHeader());
                header.Show(group, _language, culture);
                Rows.Children.Add(header.Root);
            }
            for (var i = 0; i < group.Rows.Count; i++)
            {
                if (i == group.GapBefore)
                    Rows.Children.Add(Pooled(_gaps, gapIndex++, () => new TextBlock
                    {
                        Text = "⋯", FontSize = 12, Foreground = MutedBrush, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, -3, 0, -3),
                    }));
                var row = group.Rows[i];
                var view = Pooled(_rows, rowIndex++, () => new RowView());
                var color = row.IsPlayer ? DriverColors.MeColor : field.Colors.GetValueOrDefault(row.CarIdx, DriverColors.Palette[0]);
                view.Show(row, drivers.GetValueOrDefault(row.CarIdx), group.Color, color, race, _language, culture);
                Rows.Children.Add(view.Root);
            }
        }

        // Footer: the session and its time left; the lap of the total, or a timed race's estimate
        var name = d.SessionNum is { } n ? session.Names.GetValueOrDefault(n) ?? type : type;
        var timeLeft = d.SessionTimeRemain is >= 0 and < 604_000 and var t ? t : (double?)null;
        SessionText.Text = string.Join("  ·  ", new[] { name?.ToUpperInvariant(), timeLeft is { } left ? Clock(left) : null }.Where(s => !string.IsNullOrEmpty(s)));
        var lap = d.Lap is > 0 and var lapNumber ? lapNumber : (int?)null;
        var total = d.SessionLapsTotal is > 0 and < 32767 and var laps ? laps : (int?)null;
        var reference = RelativeTable.ReferenceLap(d.LapBestLapTime, d.LapLastLapTime, field.EstimatedLap);
        var estimate = total is null && race
            ? StandingsTable.EstimatedLaps(At(d.CarIdxLapCompleted, me), d.LapDistPct, timeLeft, reference)
            : null;
        LapsText.Text = lap is null ? ""
            : total is { } tl ? Loc.T(_language, "standings.lapOf", lap, tl)
            : estimate is { } e ? Loc.T(_language, "standings.lapOf", lap, "~" + e.ToString("0.0", culture))
            : Loc.T(_language, "relative.lap", lap);
        Footer.Visibility = SessionText.Text.Length > 0 || LapsText.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    private static T Pooled<T>(List<T> pool, int index, Func<T> make)
    {
        if (index == pool.Count)
            pool.Add(make());
        return pool[index];
    }

    private static string Clock(double seconds)
    {
        var s = (int)Math.Round(seconds);
        return s >= 3600 ? $"{s / 3600}:{s / 60 % 60:00}:{s % 60:00}" : $"{s / 60}:{s % 60:00}";
    }

    private void ShowMessage(string key)
    {
        Rows.Visibility = Visibility.Collapsed;
        SofChip.Visibility = Visibility.Collapsed;
        IncidentChip.Visibility = Visibility.Collapsed;
        Footer.Visibility = Visibility.Collapsed;
        MessageText.Visibility = Visibility.Visible;
        MessageText.Text = Loc.T(_language, key);
    }

    private static int? At(IReadOnlyList<int>? values, int i) => values is not null && i >= 0 && i < values.Count ? values[i] : null;

    private void Window_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState == MouseButtonState.Pressed)
            DragMove();
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    // The class's color with this alpha (0-255), or a plain grey without one
    private static SolidColorBrush Tint(string? color, byte alpha)
    {
        var baseColor = color is null ? Color.FromRgb(0x8B, 0x93, 0xA7) : DriverBadgeViews.Hex(color).Color;
        var brush = new SolidColorBrush(Color.FromArgb(alpha, baseColor.R, baseColor.G, baseColor.B));
        brush.Freeze();
        return brush;
    }

    /// <summary>A class's heading: its name on its color, how many cars, its strength of field.</summary>
    private sealed class ClassHeader
    {
        public readonly Border Root;
        private readonly Border _pill = new() { CornerRadius = new CornerRadius(5), Padding = new Thickness(8, 1, 8, 1), VerticalAlignment = VerticalAlignment.Center };
        private readonly TextBlock _name = new() { FontSize = 11.5, FontWeight = FontWeights.Black };
        private readonly TextBlock _detail = new() { FontSize = 11.5, Foreground = MutedBrush, Margin = new Thickness(8, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };

        public ClassHeader()
        {
            _pill.Child = _name;
            var panel = new StackPanel { Orientation = Orientation.Horizontal };
            panel.Children.Add(_pill);
            panel.Children.Add(_detail);
            Root = new Border { Margin = new Thickness(2, 6, 0, 3), Child = panel };
        }

        public void Show(StandingsClass group, string language, CultureInfo culture)
        {
            var color = group.Color is null ? DriverBadgeViews.Hex("#8B93A7") : DriverBadgeViews.Hex(group.Color);
            _pill.Background = color;
            _name.Foreground = DriverBadgeViews.TextOn(color);
            _name.Text = (group.Name ?? "—").ToUpperInvariant();
            _detail.Text = string.Join("  ·  ", new[]
            {
                Loc.T(language, "standings.cars", group.Cars),
                group.StrengthOfField is { } sof ? Loc.T(language, "standings.sof", DriverBadges.IRatingText(sof, culture)) : null,
            }.Where(s => s is not null));
        }
    }

    /// <summary>One row's elements, made once and updated in place.</summary>
    private sealed class RowView
    {
        public readonly Border Root;
        private readonly Border _stripe = new() { Width = 4, CornerRadius = new CornerRadius(2), Margin = new Thickness(0, 4, 6, 4) };
        private readonly TextBlock _place = new()
        {
            Width = 26, FontSize = 13, FontWeight = FontWeights.Bold, Foreground = PlaceBrush, TextAlignment = TextAlignment.Right,
            Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center,
        };
        private readonly Border _badge = new()
        {
            CornerRadius = new CornerRadius(5), Width = 38, Height = 19, Margin = new Thickness(0, 0, 7, 0), VerticalAlignment = VerticalAlignment.Center,
        };
        private readonly TextBlock _number = new()
        {
            FontSize = 11.5, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
        };
        private readonly DriverBadgeCells _badges = new();
        private readonly TextBlock _name = new() { FontSize = 13, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };
        private readonly Border _pit = new()
        {
            CornerRadius = new CornerRadius(4), Padding = new Thickness(5, 0, 5, 0), Margin = new Thickness(6, 0, 0, 0), Background = PitBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock { Text = "PIT", FontSize = 10, FontWeight = FontWeights.Black, Foreground = DriverBadgeViews.Hex("#1A1200") },
        };
        private readonly TextBlock _gap = new()
        {
            Width = 70, FontSize = 13.5, FontWeight = FontWeights.Bold, FontFamily = new FontFamily("Consolas"), TextAlignment = TextAlignment.Right,
            Foreground = GapBrush, VerticalAlignment = VerticalAlignment.Center,
        };

        public RowView()
        {
            _badge.Child = _number;
            var grid = new Grid();
            foreach (var width in new[] { GridLength.Auto, GridLength.Auto, GridLength.Auto, GridLength.Auto, new GridLength(1, GridUnitType.Star), GridLength.Auto, GridLength.Auto })
                grid.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
            var name = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            name.Children.Add(_name);
            name.Children.Add(_pit);
            var cells = new UIElement[] { _stripe, _place, _badge, _badges.Leading, name, _badges.Trailing, _gap };
            for (var i = 0; i < cells.Length; i++)
            {
                Grid.SetColumn(cells[i], i);
                grid.Children.Add(cells[i]);
            }
            Root = new Border
            {
                Height = RowHeight, CornerRadius = new CornerRadius(6), Padding = new Thickness(4, 0, 8, 0), Margin = new Thickness(0, 1, 0, 1),
                BorderThickness = new Thickness(1), Child = grid,
            };
        }

        public void Show(StandingsRow row, FieldDriver? driver, string? classColor, string mapColor, bool race, string language, CultureInfo culture)
        {
            // Each class's rows tinted in its color; the driver's more strongly, outlined
            Root.Background = Tint(classColor, row.IsPlayer ? (byte)0x70 : (byte)0x26);
            Root.BorderBrush = row.IsPlayer ? Tint(classColor, 0xE0) : Brushes.Transparent;
            Root.Opacity = row.OnPitRoad && !row.IsPlayer ? 0.6 : 1;
            _stripe.Background = classColor is null ? Brushes.Transparent : DriverBadgeViews.Hex(classColor);
            _place.Text = row.ClassPosition?.ToString(culture) ?? "–";

            var badge = DriverBadgeViews.Hex(mapColor);
            _badge.Background = badge;
            _number.Foreground = DriverBadgeViews.TextOn(badge);
            _number.Text = driver?.Number is { } number ? $"#{number}" : "";
            _badge.Visibility = driver?.Number is null ? Visibility.Hidden : Visibility.Visible;

            _badges.Show(driver, culture);
            _name.Text = driver?.Name ?? "—";
            _name.FontWeight = row.IsPlayer ? FontWeights.Bold : FontWeights.Normal;
            _name.Foreground = row.IsPlayer ? Brushes.White : PlainName;
            _pit.Visibility = row.OnPitRoad ? Visibility.Visible : Visibility.Collapsed;

            _gap.Text = row.LapsBehind > 0 ? Loc.T(language, "standings.lapsDown", row.LapsBehind)
                : row.GapSeconds is { } gap ? "+" + gap.ToString(gap >= 100 ? "0" : "0.0", culture)
                : row.ClassPosition == 1 || (row.ClassPosition is null && row.BestLap is not null)
                    ? race ? Loc.T(language, "standings.leader") : LapTime(row.BestLap, culture)
                    : "";
        }

        private static string LapTime(double? seconds, CultureInfo culture) => seconds is { } s
            ? $"{(int)(s / 60)}:{(s % 60).ToString("00.000", culture)}"
            : "";
    }
}
