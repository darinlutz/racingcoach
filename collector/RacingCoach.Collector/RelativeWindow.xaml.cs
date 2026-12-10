using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// The Relative overlay (Manage Overlays): the drivers just ahead of the driver on the road, above them, and just
/// behind, below, each with their place in class, car number (in the color the Live Racing map gives the car), country
/// flag, car maker's logo, name, license class and safety rating, and iRating (DriverBadgeCells), and how many seconds ahead or behind on the road they are (RelativeTable in collector Core,
/// from iRacing's CarIdxEstTime). A car a lap or more up on the driver is named in orange, one a lap or more down in
/// blue, as in iRacing's own relative; a car on pit road is faded with a PIT tag; the gap turns pink under half a
/// second and amber under a second and a half. Updated ten times a second from live telemetry and session info's
/// drivers (LiveRacing.RelativeField). How many cars each side is set in Manage Overlays.
/// </summary>
public partial class RelativeWindow : Window
{
    private const double RowHeight = 30;
    private const double CloseGap = 0.5;
    private const double NearGap = 1.5;

    // In the Overlay Color Scheme's colors (OverlayTheme); the rows are made again when it changes
    private static Brush PlainName => OverlayTheme.P.Name;
    private static Brush LapsUpName => OverlayTheme.P.LapsUpName;
    private static Brush LapsDownName => OverlayTheme.P.LapsDownName;
    private static Brush CloseGapBrush => OverlayTheme.P.CloseGap;
    private static Brush NearGapBrush => OverlayTheme.P.NearGap;
    private static Brush FarGapBrush => OverlayTheme.P.FarGap;
    private static Brush PlaceBrush => OverlayTheme.P.Place;
    private static readonly Brush PitBrush = Hex("#F5A524");
    private static readonly Brush StripeBrush = Hex("#33FFFFFF");
    private static Brush ZebraBrush => OverlayTheme.P.Zebra;
    private static Brush PlayerRowBrush => OverlayTheme.P.PlayerRow;

    private readonly CollectorEngine _engine;
    private readonly DispatcherTimer _timer = new() { Interval = TimeSpan.FromMilliseconds(100) };
    private readonly List<RowView> _rows = [];
    private int _ahead;
    private int _behind;
    private string _language = "";

    internal RelativeWindow(CollectorEngine engine, int ahead, int behind)
    {
        InitializeComponent();
        _engine = engine;
        SetRows(ahead, behind);
        OverlayTheme.Follow(this, () =>
        {
            SetRows(_ahead, _behind);
            Refresh();
        });
        _timer.Tick += (_, _) => Refresh();
        _timer.Start();
        Closed += (_, _) => _timer.Stop();
        Refresh();
    }

    /// <summary>How many cars ahead and behind (1-6 each), from Manage Overlays.</summary>
    internal void SetRows(int ahead, int behind)
    {
        _ahead = Math.Clamp(ahead, 1, 6);
        _behind = Math.Clamp(behind, 1, 6);
        Rows.Children.Clear();
        _rows.Clear();
        for (var i = 0; i < _ahead + 1 + _behind; i++)
        {
            var row = new RowView(i % 2 == 1 ? ZebraBrush : Brushes.Transparent);
            _rows.Add(row);
            Rows.Children.Add(row.Root);
        }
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
        if (field.Drivers.Count == 0 || d.CarIdxLapDistPct is null)
        {
            ShowMessage("relative.waiting");
            return;
        }
        var lap = RelativeTable.ReferenceLap(d.LapBestLapTime, d.LapLastLapTime, field.EstimatedLap);
        if (lap is null)
        {
            ShowMessage("relative.noLap");
            return;
        }
        var table = RelativeTable.Build(me, field.Drivers.Select(f => f.CarIdx), d.CarIdxLapDistPct, d.CarIdxEstTime, d.CarIdxLap,
            d.CarIdxOnPitRoad, lap.Value, _ahead, _behind);
        if (table.Count == 0)
        {
            ShowMessage("relative.waiting");
            return;
        }
        MessageText.Visibility = Visibility.Collapsed;
        Rows.Visibility = Visibility.Visible;

        var place = At(d.CarIdxClassPosition, me) is > 0 and < 1000 and var p ? p : (int?)null;
        PlaceChip.Visibility = place is null ? Visibility.Collapsed : Visibility.Visible;
        PlaceText.Text = place is null ? "" : $"P{place}";
        LapChip.Visibility = d.Lap is > 0 ? Visibility.Visible : Visibility.Collapsed;
        LapText.Text = d.Lap is > 0 and var lapNumber ? Loc.T(_language, "relative.lap", lapNumber) : "";

        var drivers = field.Drivers.ToDictionary(f => f.CarIdx);
        // The player's row always sits in the same slot, the cars ahead just above it and the cars behind just below,
        // with empty slots at the top and bottom when there are fewer cars than rows
        var playerAt = table.ToList().FindIndex(r => r.IsPlayer);
        for (var i = 0; i < _rows.Count; i++)
        {
            var tableIndex = playerAt + (i - _ahead);
            var row = tableIndex >= 0 && tableIndex < table.Count ? table[tableIndex] : null;
            if (row is null)
            {
                _rows[i].Hide();
                continue;
            }
            var driver = drivers.GetValueOrDefault(row.CarIdx);
            var color = row.IsPlayer ? DriverColors.MeColor : field.Colors.GetValueOrDefault(row.CarIdx, DriverColors.Palette[0]);
            var position = At(d.CarIdxClassPosition, row.CarIdx) is > 0 and < 1000 and var cp ? cp : (int?)null;
            _rows[i].Show(row, driver, color, position, culture);
        }
    }

    private void ShowMessage(string key)
    {
        Rows.Visibility = Visibility.Collapsed;
        PlaceChip.Visibility = Visibility.Collapsed;
        LapChip.Visibility = Visibility.Collapsed;
        MessageText.Visibility = Visibility.Visible;
        MessageText.Text = Loc.T(_language, key);
    }

    private static int? At(int[]? values, int i) => values is not null && i >= 0 && i < values.Length ? values[i] : null;

    private void Window_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState == MouseButtonState.Pressed)
            DragMove();
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    private static SolidColorBrush Hex(string hex) => DriverBadgeViews.Hex(hex);

    private static Brush TextOn(Brush background) => DriverBadgeViews.TextOn(background);

    /// <summary>One row's elements, made once and updated in place.</summary>
    private sealed class RowView
    {
        public readonly Border Root;
        private readonly Brush _background;
        private readonly Border _stripe = new() { Width = 4, CornerRadius = new CornerRadius(2), Margin = new Thickness(0, 4, 6, 4) };
        private readonly TextBlock _place = new()
        {
            Width = 34, FontSize = 12, FontWeight = FontWeights.SemiBold, Foreground = PlaceBrush, VerticalAlignment = VerticalAlignment.Center,
        };
        private readonly Border _badge = new()
        {
            CornerRadius = new CornerRadius(5), Width = 42, Height = 20, Margin = new Thickness(0, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center,
        };
        private readonly TextBlock _number = new()
        {
            FontSize = 12, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
        };
        private readonly TextBlock _name = new() { FontSize = 13.5, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };
        private readonly Border _pit = new()
        {
            CornerRadius = new CornerRadius(4), Padding = new Thickness(5, 0, 5, 0), Margin = new Thickness(6, 0, 0, 0), Background = PitBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock { Text = "PIT", FontSize = 10, FontWeight = FontWeights.Black, Foreground = Hex("#1A1200") },
        };
        private readonly DriverBadgeCells _badges = new();
        private readonly TextBlock _gap = new()
        {
            Width = 64, FontSize = 15, FontWeight = FontWeights.Bold, FontFamily = new FontFamily("Consolas"), TextAlignment = TextAlignment.Right,
            VerticalAlignment = VerticalAlignment.Center,
        };

        public RowView(Brush background)
        {
            _background = background;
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
                Height = RowHeight, CornerRadius = new CornerRadius(7), Padding = new Thickness(4, 0, 8, 0), Margin = new Thickness(0, 1, 0, 1),
                Background = background, Child = grid,
            };
        }

        public void Hide()
        {
            Root.Visibility = Visibility.Hidden;
        }

        public void Show(RelativeRow row, FieldDriver? driver, string color, int? position, CultureInfo culture)
        {
            Root.Visibility = Visibility.Visible;
            Root.Opacity = row.OnPitRoad && !row.IsPlayer ? 0.55 : 1;
            Root.Background = row.IsPlayer ? PlayerRowBrush : _background;
            _stripe.Background = driver?.ClassColor is { } classColor ? Hex(classColor) : StripeBrush;
            _place.Text = position is { } p ? $"P{p}" : "–";

            var badge = Hex(color);
            _badge.Background = badge;
            _number.Foreground = TextOn(badge);
            _number.Text = driver?.Number is { } number ? $"#{number}" : "";
            _badge.Visibility = driver?.Number is null ? Visibility.Hidden : Visibility.Visible;

            _name.Text = driver?.Name ?? "—";
            _name.FontWeight = row.IsPlayer ? FontWeights.Bold : FontWeights.Normal;
            _name.Foreground = row.IsPlayer ? Brushes.White : row.LapDelta > 0 ? LapsUpName : row.LapDelta < 0 ? LapsDownName : PlainName;
            _pit.Visibility = row.OnPitRoad ? Visibility.Visible : Visibility.Collapsed;

            _badges.Show(driver, culture);

            if (row.IsPlayer)
            {
                _gap.Text = "";
                return;
            }
            var seconds = Math.Abs(row.GapSeconds);
            _gap.Text = (row.GapSeconds > 0 ? "−" : "+") + seconds.ToString("0.0", culture);
            _gap.Foreground = seconds < CloseGap ? CloseGapBrush : seconds < NearGap ? NearGapBrush : FarGapBrush;
        }
    }
}
