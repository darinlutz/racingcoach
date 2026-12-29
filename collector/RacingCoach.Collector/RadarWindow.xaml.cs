using System.Globalization;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// The Radar overlay (Manage Overlays): every car within range of the driver along the road, seen from above with the
/// driver's car one third down the road view pointing up (RadarPicture in collector Core). Cars are placed ahead or behind by their lap
/// position; iRacing gives no car's place across the track, so the ones the spotter says are alongside (CarLeftRight)
/// are drawn in distinct side lanes, retained briefly as they pass. Forward-moving cars wander up to a car width either way
/// (RadarMotion.Drift), each on its own, so they don't sit in a straight line. The side lights up amber (red when two cars are there). Each car is drawn in the
/// color the Live Racing map gives it, with its number. The driver's car turns from red to
/// bright yellow while a car is 0.3 s or less behind or 0.2 s or less ahead (RadarPicture.AnyClose). The view spans 60 feet ahead and 120 feet behind. Twenty times a
/// second. iRacing only.
/// </summary>
public partial class RadarWindow : Window
{
    private readonly CollectorEngine _engine;
    private readonly DispatcherTimer _timer = new() { Interval = TimeSpan.FromMilliseconds(50) };
    private RadarView? _previous;
    private (int Player, int? Session, double Track)? _context;
    private double _lastTime;
    private string _language = "";

    internal RadarWindow(CollectorEngine engine)
    {
        InitializeComponent();
        _engine = engine;
        _timer.Tick += (_, _) => Refresh();
        _timer.Start();
        Closed += (_, _) => _timer.Stop();
        OverlayTheme.Follow(this, Radar.InvalidateVisual);
        Refresh();
    }

    private void Refresh()
    {
        if (_engine.Language != _language)
        {
            _language = _engine.Language;
            Loc.Apply(this, _language);
        }
        var metric = _engine.Metric;
        RangeText.Text = metric ? "↑18.3 / ↓36.6 m" : "↑60 / ↓120 ft";
        if (!_engine.TryGetLatest(out var d) || d.PlayerCarIdx is not { } me || d.CarIdxLapDistPct is null)
        {
            Show(null, "relative.waiting");
            return;
        }
        var field = _engine.Live.RelativeField();
        var trackMeters = _engine.Live.OverlaySession().TrackMeters;
        if (field.Drivers.Count == 0 || trackMeters is null)
        {
            Show(null, "relative.waiting");
            return;
        }
        var context = (me, d.SessionNum, trackMeters.Value);
        var now = d.SessionTime ?? 0;
        if (d.SessionTime is null || _context != context || now < _lastTime || now - _lastTime > 2)
        {
            _previous = null;
            Radar.ResetMotion();
        }
        _context = context;
        _lastTime = now;
        var view = RadarPicture.Build(me, field.Drivers.Select(f => f.CarIdx), d.CarIdxLapDistPct, d.CarIdxOnPitRoad, trackMeters.Value,
            d.CarLeftRight is { } leftRight ? (int)leftRight : null, RadarViewport.BehindMeters, _previous, now);
        // Before the view is cut to what's drawn: at top speed 0.2 s ahead is beyond its 60 feet
        var close = RelativeTable.ReferenceLap(d.LapBestLapTime, d.LapLastLapTime, field.EstimatedLap) is { } lap
            && RadarPicture.AnyClose(view, RelativeTable.Build(me, view.Cars.Select(c => c.CarIdx), d.CarIdxLapDistPct, d.CarIdxEstTime,
                d.CarIdxLap, d.CarIdxOnPitRoad, lap, int.MaxValue, int.MaxValue));
        view = view with { Cars = view.Cars.Where(c => RadarViewport.Contains(c.MetersAhead)).ToList() };
        _previous = view;
        var numbers = field.Drivers.ToDictionary(f => f.CarIdx, f => f.Number);
        Radar.Update(view, now, metric, c => field.Colors.GetValueOrDefault(c, DriverColors.Palette[0]), c => numbers.GetValueOrDefault(c),
            d.CarLeftRight is { } state ? (int)state : 0, close);
        Show(view, null);
    }

    private void Show(RadarView? view, string? messageKey)
    {
        MessageText.Visibility = messageKey is null ? Visibility.Collapsed : Visibility.Visible;
        MessageText.Text = messageKey is null ? "" : Loc.T(_language, messageKey);
        if (view is null)
        {
            _previous = null;
            Radar.Update(null, 0, _engine.Metric, _ => "#888888", _ => null, 0, false);
        }
    }

    private void Window_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState == MouseButtonState.Pressed)
            DragMove();
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();
}

/// <summary>The Radar overlay's drawing: longitudinal distance guides, inferred lanes, side warnings and larger cars.</summary>
internal sealed class RadarCanvas : FrameworkElement
{
    private const double CarLength = 4.6;
    private const double CarWidth = 1.9;
    private static readonly Typeface Label = new(new FontFamily("Segoe UI"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    // In the Overlay Color Scheme's colors (OverlayTheme)
    private static Pen RingPen => OverlayTheme.P.RadarRing;
    private static Pen AxisPen => OverlayTheme.P.RadarAxis;
    private static Brush RingText => OverlayTheme.P.RadarText;
    private static Pen CarOutline => OverlayTheme.P.RadarCarOutline;
    private static Brush Me => OverlayTheme.P.RadarMe;

    private RadarView? _view;
    private readonly RadarMotion _motion = new();

    public void ResetMotion() => _motion.Reset();
    private bool _metric;
    private Func<int, string> _color = _ => "#888888";
    private Func<int, string?> _number = _ => null;
    private int _spotter;
    private bool _close;

    public void Update(RadarView? view, double now, bool metric, Func<int, string> color, Func<int, string?> number, int spotter, bool close)
    {
        (_view, _metric, _color, _number, _spotter, _close) = (view, metric, color, number, spotter, close);
        if (view is null)
            _motion.Reset();
        else
            _motion.Update(view, now);
        InvalidateVisual();
    }

    protected override void OnRender(DrawingContext dc)
    {
        var w = ActualWidth;
        var h = ActualHeight;
        if (w <= 0 || h <= 0)
            return;
        var cx = w / 2;
        var scale = (h - 56) / RadarViewport.SpanMeters; // pixels per meter
        var cy = 28 + RadarViewport.VerticalFraction(0) * (h - 56);
        var dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;

        // Side warnings: a glow down the side a car is on, red with two there
        var left = _view?.CarLeft == true;
        var right = _view?.CarRight == true;
        if (left)
            Glow(dc, new Rect(0, 8, w * 0.32, h - 16), _spotter == 5, toRight: false);
        if (right)
            Glow(dc, new Rect(w * 0.68, 8, w * 0.32, h - 16), _spotter == 6, toRight: true);

        // Longitudinal distance guides: lateral lanes are schematic, not a measured distance.
        dc.DrawLine(AxisPen, new Point(cx, 10), new Point(cx, h - 10));
        for (var feet = -120; feet <= 60; feet += 30)
        {
            if (feet == 0)
                continue;
            var meters = feet * 0.3048;
            var y = cy - meters * scale;
            dc.DrawLine(RingPen, new Point(12, y), new Point(w - 12, y));
            var text = _metric ? $"{Math.Abs(meters):0.#} m" : $"{Math.Abs(feet)} ft";
            var formatted = new FormattedText(text, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, Label, 9, RingText, dpi);
            dc.DrawText(formatted, new Point(16, y - 12));
        }

        var carLength = Math.Max(CarLength * scale, 40);
        var carWidth = Math.Max(CarWidth * scale, 20);
        // Lateral spacing is schematic: keep even three-wide traffic readable at every range.
        var laneWidth = Math.Max(carWidth + 14, w * 0.18);
        for (var lane = -2; lane <= 2; lane++)
            dc.DrawLine(AxisPen, new Point(cx + lane * laneWidth, 12), new Point(cx + lane * laneWidth, h - 12));
        if (_view is not null)
        {
            // Furthest first, so the nearest are drawn on top
            foreach (var car in _view.Cars.OrderByDescending(c => Math.Abs(c.MetersAhead)))
            {
                var x = cx + _motion.Offset(car.CarIdx) * laneWidth + _motion.Drift(car.CarIdx) * carWidth;
                var y = cy - car.MetersAhead * scale;
                var fade = Math.Clamp(1.15 - Math.Abs(car.MetersAhead) / (car.MetersAhead >= 0 ? RadarViewport.AheadMeters : RadarViewport.BehindMeters), 0.35, 1);
                var close = Math.Abs(car.MetersAhead) < 8 || car.Side != RadarSide.InLine;
                DrawCar(dc, new Point(x, y), carWidth, carLength, DriverBadgeViews.Hex(_color(car.CarIdx)), fade, close, _number(car.CarIdx), dpi);
            }
        }
        DrawCar(dc, new Point(cx, cy), carWidth, carLength, _close ? OverlayTheme.P.RadarMeClose : Me, 1, false, null, dpi,
            _close ? OverlayTheme.P.RadarMeCloseHalo : OverlayTheme.P.RadarMeHalo);
    }

    private static void Glow(DrawingContext dc, Rect area, bool danger, bool toRight)
    {
        var color = danger ? OverlayTheme.P.RadarDanger : OverlayTheme.P.RadarWarn;
        var brush = new LinearGradientBrush(
            [new GradientStop(Color.FromArgb(0xB0, color.R, color.G, color.B), toRight ? 1 : 0), new GradientStop(Color.FromArgb(0, color.R, color.G, color.B), toRight ? 0 : 1)],
            new Point(0, 0.5), new Point(1, 0.5));
        brush.Freeze();
        dc.DrawRoundedRectangle(brush, null, area, 12, 12);
    }

    private static void DrawCar(DrawingContext dc, Point center, double width, double length, Brush fill, double opacity, bool close, string? number,
        double dpi, Brush? glow = null)
    {
        var rect = new Rect(center.X - width / 2, center.Y - length / 2, width, length);
        dc.PushOpacity(opacity);
        if (glow is not null || close)
        {
            var halo = glow ?? DriverBadgeViews.Hex("#44FFFFFF");
            dc.DrawRoundedRectangle(halo, null, Rect.Inflate(rect, 4, 4), width / 2 + 3, width / 2 + 3);
        }
        dc.DrawRoundedRectangle(fill, CarOutline, rect, width / 2.4, width / 2.4);
        // A windscreen, so it reads as a car pointing up
        var glass = OverlayTheme.P.RadarGlass;
        dc.DrawRoundedRectangle(glass, null, new Rect(rect.X + width * 0.18, rect.Y + length * 0.24, width * 0.64, length * 0.2), 2, 2);
        if (number is not null && length >= 20)
        {
            var text = new FormattedText(number, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, Label, Math.Min(13, width * 0.65),
                DriverBadgeViews.TextOn(fill), dpi);
            dc.DrawText(text, new Point(center.X - text.Width / 2, rect.Y + length * 0.5));
        }
        dc.Pop();
    }
}
