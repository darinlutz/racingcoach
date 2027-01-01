using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;
using System.Windows.Threading;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// The window the Target Telemetry button opens: a see-through, always-on-top window, like the overlay, with the
/// brake trace (red) and throttle trace (green) of the user's Target Lap (Debrief Coach, from
/// /api/collector/target-lap) over the 250 ft of track around the car (short enough that pressing the brake shows
/// as a slope, not a vertical line), its downshift throttle blips taken out, and across the top the gear it shifted into at each gear change. The car is the vertical
/// line, 100 ft from the left, so the trace and gear changes scroll left as the car drives: a gear reaches the car's
/// line where the Target Lap shifted into it. A short bar on the car's line is the
/// driver's own brake, live (hidden off the brake), and a brighter, thicker red line over the Target Lap's trace is
/// the driver's brake over the track behind the car, so the two can be compared. With Show Throttle checked (saved
/// as showThrottle in collector.json), the driver's throttle behind the car is drawn too, brighter and thicker than
/// the Target Lap's, which is always shown. Positions come from live LapDistPct and the track's length (Track
/// Data's, or iRacing's when Track Data has none). The Target Lap loads when the window opens, when the track or
/// the upload key changes, and with Target. Cold, Warm, Target, Push and Push+ (or their hotkeys, or a rotary encoder: TelemetryAdjuster)
/// move the Target Lap's brake, throttle and gear changes 20 ft sooner, 10 ft sooner, not at all, 10 ft and 15 ft later
/// (TargetLapShift), and the one that's on shows in its color where the In-Car Coach's words go while it says nothing.
/// Above the chart are copies of the overlay's Max Brake, Min Speed and
/// handling boxes (OverlayStats), and under it its Upcoming Focus Area row (OverlayAreaRow), from the same
/// TelemetryEngine.js as the overlay (OverlayFeed); without them if the script didn't load. With Incident Flash
/// checked (under Show Throttle, saved as incidentFlash in collector.json, off by default) the whole window turns
/// light red and flashes twice, quickly, each time the driver's incident count goes up.
/// While the driver brakes in one of the Target Lap's braking zones, the whole window is shaded by how their brake
/// compares with the Target Lap's at the car, every frame (BrakeMatch: blue just under, green on it, orange over); an
/// incident's flash takes its place while it lasts.
/// </summary>
public partial class TargetTelemetryWindow : Window
{
    private const double SpanFeet = 250;   // track shown, left to right
    private const double BehindFeet = 100; // of it behind the car, so the recent past stays in view
    private const double MarginFeet = 30;  // samples just off each edge, so the trace runs to the edge
    private const double GearBand = 22;    // the gear changes across the top
    private const double TopPad = GearBand + 8; // so the 100% line is under them
    private const double FeetPerMeter = 3.280839895;
    private static readonly double[] GuideLines = [20, 40, 60, 80, 100];
    private static readonly CultureInfo Culture = CultureInfo.InvariantCulture;
    // In the Overlay Color Scheme's colors (OverlayTheme), redrawn when it changes
    private static Brush TraceBrush => OverlayTheme.P.Brake;
    private static Brush DriverTraceBrush => OverlayTheme.P.DriverBrake;
    private static Brush FillBrush => OverlayTheme.P.BrakeFill;
    private static Brush ThrottleBrush => OverlayTheme.P.Throttle;
    private static Brush DriverThrottleBrush => OverlayTheme.P.DriverThrottle;
    private static Brush UpshiftBrush => OverlayTheme.P.Upshift;
    private static Brush DownshiftBrush => OverlayTheme.P.Downshift;
    private static Brush BrakeBarBrush => OverlayTheme.P.PedalBar;
    private static Brush GuideBrush => OverlayTheme.P.Guide;
    private static Brush LabelBrush => OverlayTheme.P.Muted;
    private static Brush CarBrush => OverlayTheme.P.Car;
    private static Brush PlotBackground => OverlayTheme.P.Panel;
    private static Brush WarningBrush => OverlayTheme.P.Warning;

    private readonly CollectorEngine _engine;
    // The overlay boxes and the In-Car Coach's message, 10 times a second
    private readonly DispatcherTimer _overlayTimer = new() { Interval = TimeSpan.FromMilliseconds(100) };
    private readonly Polyline _trace = new() { Stroke = TraceBrush, StrokeThickness = 2, StrokeLineJoin = PenLineJoin.Round };
    private readonly Polygon _fill = new() { Fill = FillBrush };
    // The Target Lap's throttle, under its brake trace
    private readonly Polyline _throttleTrace = new() { Stroke = ThrottleBrush, StrokeThickness = 2, StrokeLineJoin = PenLineJoin.Round };
    // The driver's throttle behind the car, over the Target Lap's, only with Show Throttle
    private readonly Polyline _driverThrottleTrace = new() { Stroke = DriverThrottleBrush, StrokeThickness = 3, StrokeLineJoin = PenLineJoin.Round };
    private bool _showThrottle;
    // Incident Flash, and the incident count last seen (null until one is, and after the count went down: a new session)
    private bool _incidentFlash;
    private int? _lastIncidents;
    // Both cover the window this much, and the flash comes first: no brake shade until it's over (TickCount64)
    private const double ShadeOpacity = 0.55;
    private long _flashUntil;
    // The Target Lap's brake at the car (0-100) as last drawn, and the brake shade
    private double? _targetBrakeAtCar;
    private readonly SolidColorBrush _brakeMatchBrush = new();
    // The driver's brake behind the car, over the Target Lap's trace
    private readonly Polyline _driverTrace = new() { Stroke = DriverTraceBrush, StrokeThickness = 3, StrokeLineJoin = PenLineJoin.Round };
    private readonly Canvas _gears = new();
    private readonly Line _car = new() { Stroke = CarBrush, StrokeThickness = 2 };
    // The driver's brake: a short bar across the car's line, at the brake's height
    private readonly Line _brakeBar = new() { Stroke = BrakeBarBrush, StrokeThickness = 4, StrokeStartLineCap = PenLineCap.Round,
        StrokeEndLineCap = PenLineCap.Round, Visibility = Visibility.Collapsed };
    private const double BrakeBarHalfWidth = 14;

    // The Target Lap as fractions of a lap (0-1, around the start/finish line), sorted, with Brake and Throttle
    // 0-100 for each (Throttle NaN from sites before it was sent)
    private double[] _pcts = [];
    private double[] _brakes = [];
    private double[] _throttles = [];
    // Its gear changes: where (0-1), the new gear, and whether that was an upshift
    private (double Pct, int Gear, bool Up)[] _gearChanges = [];
    // The driver's brake and throttle (0-100) at each new position (0-1) the car reached, oldest first, back to just
    // beyond the left edge; started over when the car goes backwards or jumps (a reset, a tow, another session)
    private readonly List<(float Pct, double Brake, double Throttle)> _driverBrakes = [];
    // A step further than this (a share of the lap) between frames is a jump, not driving
    private const double JumpPct = 0.05;
    private TargetLapTrace? _lap;
    private readonly TargetLapSource _target;
    private readonly OverlayFeed? _feed;
    private static readonly SolidColorBrush EngineerConnectedBrush = Frozen(0x2E, 0xB8, 0x72);
    private static readonly SolidColorBrush EngineerDisconnectedBrush = Frozen(0xE3, 0xA8, 0x2B);

    private static SolidColorBrush Frozen(byte r, byte g, byte b)
    {
        var brush = new SolidColorBrush(Color.FromRgb(r, g, b));
        brush.Freeze();
        return brush;
    }

    // The user's Preferred Language the window is in
    private string _language = "";

    // What's drawn, so a frame without a new position or anything else new draws nothing
    private float? _position;
    private (float Position, double LengthFeet, double Width, double Height, TargetLapAdjustment Adjustment)? _drawn;

    internal TargetTelemetryWindow(CollectorEngine engine, OverlayFeed? feed)
    {
        InitializeComponent();
        _engine = engine;
        BrakeMatchLayer.Background = _brakeMatchBrush;
        _showThrottle = CollectorSettings.Load().ShowThrottle;
        ShowThrottleCheck.IsChecked = _showThrottle;
        _incidentFlash = CollectorSettings.Load().IncidentFlash;
        IncidentFlashCheck.IsChecked = _incidentFlash;
        _feed = feed;
        if (feed is null)
        {
            Stats.Visibility = Visibility.Collapsed;
            AreaRow.Visibility = Visibility.Collapsed;
        }
        _overlayTimer.Tick += (_, _) => RefreshOverlay(feed);
        _overlayTimer.Start();
        RefreshOverlay(feed);
        _target = new TargetLapSource(engine);
        _target.Loaded += () =>
        {
            SetLap(_target.Lap);
            DrawAxes(); // the units may have changed
        };
        _engine.TargetReloadRequested += OnTargetReload;
        _engine.Adjuster.Changed += OnAdjusted;
        OverlayTheme.Follow(this, ApplyTheme);
        // Every frame (about 60 times a second, as fast as telemetry), so the trace scrolls smoothly
        CompositionTarget.Rendering += OnRendering;
    }

    // The Overlay Color Scheme changed: the traces and the chart in its colors
    private void ApplyTheme()
    {
        _trace.Stroke = TraceBrush;
        _fill.Fill = FillBrush;
        _throttleTrace.Stroke = ThrottleBrush;
        _driverThrottleTrace.Stroke = DriverThrottleBrush;
        _driverTrace.Stroke = DriverTraceBrush;
        _car.Stroke = CarBrush;
        _brakeBar.Stroke = BrakeBarBrush;
        DrawAxes();
    }

    private void OnRendering(object? sender, EventArgs e)
    {
        _target.Update();
        if (_target.Language != _language)
        {
            _language = _target.Language;
            Loc.Apply(this, _language);
            DrawAxes(); // "car" on the distance axis
        }
        var live = _engine.TryGetLatest(out var data) && data.LapDistPct is { } pct && pct >= 0;
        WatchIncidents(live ? data.PlayerCarMyIncidentCount : null);
        var lengthFeet = _target.LengthFeet;
        if (live)
        {
            _position = data.LapDistPct;
            RecordDriverBrake(data.LapDistPct!.Value, data.Brake, data.Throttle, lengthFeet);
        }
        DrawBrakeBar(live ? data.Brake : null);

        ShowStatus(live);
        if (_lap is null || lengthFeet <= 0 || _position is not { } position)
        {
            _trace.Points = [];
            _fill.Points = [];
            _throttleTrace.Points = [];
            _driverTrace.Points = [];
            _driverThrottleTrace.Points = [];
            _gears.Children.Clear();
            BrakeReadout.Text = "—";
            _drawn = null;
            _targetBrakeAtCar = null;
            ShadeBrakeMatch(null);
            return;
        }
        if (_drawn != (position, lengthFeet, Plot.ActualWidth, Plot.ActualHeight, _engine.TargetAdjustment))
            Draw(position, lengthFeet);
        ShadeBrakeMatch(live && _lap.SameTrack != false ? data.Brake : null);
    }

    // Shades the window by the driver's brake (0-1) against the Target Lap's at the car, at once; clear off the brake
    private void ShadeBrakeMatch(float? brake)
    {
        var shade = Environment.TickCount64 < _flashUntil
            ? null
            : BrakeMatch.Shade(brake is { } value ? Math.Clamp(value, 0, 1) * 100.0 : null, _targetBrakeAtCar);
        if (shade is { } color)
            _brakeMatchBrush.Color = Color.FromRgb(color.R, color.G, color.B);
        BrakeMatchLayer.Opacity = shade is null ? 0 : ShadeOpacity;
    }

    private void RefreshOverlay(OverlayFeed? feed)
    {
        var connected = _engine.Radio.Connected;
        var statusLanguage = Loc.Normalize(_language);
        EngineerStatusText.Text = Loc.T(statusLanguage, "target.engineerStatus",
            Loc.T(statusLanguage, connected ? "target.engineerConnected" : "target.engineerDisconnected"));
        EngineerStatusText.Foreground = connected ? EngineerConnectedBrush : EngineerDisconnectedBrush;
        ShowNote();

        if (feed is null)
            return;
        var snapshot = feed.Refresh();
        var language = _engine.Language;
        Stats.Show(snapshot, language, _engine.Rotation);
        AreaRow.Show(snapshot, language);
        var status = feed.Status(language, snapshot);
        OverlayStatusText.Text = status ?? "";
        OverlayStatusText.Visibility = status is null ? Visibility.Collapsed : Visibility.Visible;
    }

    // Another profile is on: its note at once, not at the timer's next tick (the trace follows with the next frame)
    private void OnAdjusted(AdjustmentChange change) => Dispatcher.BeginInvoke(ShowNote);

    // The coach's words, or which adjustment is on
    private void ShowNote()
    {
        var statusLanguage = Loc.Normalize(_language);
        var coach = _engine.Coach.LatestMessage;
        var showCoach = coach is not null && DateTime.UtcNow - coach.At < InCarCoach.MessageShownFor;
        // The coach's words come first; the note of which adjustment is on is back once they're gone
        var (note, color) = _engine.TargetAdjustment switch
        {
            TargetLapAdjustment.Cold => ("target.cold", "Ov.NoteCold"),
            TargetLapAdjustment.Warm => ("target.warm", "Ov.NoteWarm"),
            TargetLapAdjustment.Push => ("target.push", "Ov.NotePush"),
            TargetLapAdjustment.PushPlus => ("target.pushPlusNote", "Ov.NotePushPlus"),
            _ => ("target.target", "Ov.NoteTarget"),
        };
        CoachText.Text = showCoach ? coach!.Text : Loc.T(statusLanguage, note);
        CoachText.SetResourceReference(TextBlock.ForegroundProperty, showCoach ? "Ov.Throttle" : color);
        CoachText.FontWeight = !showCoach && _engine.TargetAdjustment == TargetLapAdjustment.PushPlus ? FontWeights.Bold : FontWeights.SemiBold;
        CoachText.Visibility = Visibility.Visible;
    }

    // Wraps the unwrapped LapDistPct back into 0-1 and sorts the samples by it, so a stretch of track is one run
    private void SetLap(TargetLapTrace? lap)
    {
        _lap = lap;
        _drawn = null;
        // In lap order (before sorting), as a blip is judged by the samples around it
        var throttles = lap?.Throttles is { } raw && raw.Length == lap.Brakes.Length
            ? WithoutThrottleBlips(lap.Brakes, raw)
            : null;
        var samples = lap is null
            ? []
            : lap.Pcts.Select((pct, i) => (
                    Pct: (pct % 1 + 1) % 1,
                    Brake: Math.Clamp(lap.Brakes[i], 0, 1) * 100,
                    Throttle: throttles is not null && i < throttles.Length
                        ? Math.Clamp(throttles[i], 0, 1) * 100
                        : double.NaN))
                .OrderBy(s => s.Pct)
                .ToArray();
        _pcts = samples.Select(s => s.Pct).ToArray();
        _brakes = samples.Select(s => s.Brake).ToArray();
        _throttles = samples.Select(s => s.Throttle).ToArray();
        _gearChanges = (lap?.GearChanges ?? [])
            .Select(change => ((change.Pct % 1 + 1) % 1, change.Gear, change.Gear > change.From))
            .ToArray();
    }

    // Downshift throttle blips (the engine revved to match a lower gear) read as spikes in the throttle trace. A
    // blip is a pulse that rises from (near) 0 and drops back to 0; it's flattened to 0 if it's shorter than
    // BlipMaxSamples or the brake is on for at least half of it. A share of it, not any brake at all: over a whole
    // lap a real pulse runs from one corner's exit to the next corner's braking, and it nearly always overlaps the
    // brake for a few samples at one end (trailing off the brake into the throttle, or squeezing the brake before
    // the lift is finished), which used to flatten a whole straight's throttle. Throttle that was already on (the
    // lift as braking starts) and a pickup that stays on are real and kept. The same as the website's
    // withoutThrottleBlips (src/lib/lapData.ts).
    private const double PedalOff = 0.02;
    private const int BlipMaxSamples = 24; // 0.4 s at 60 Hz

    private static double[] WithoutThrottleBlips(double[] brakes, double[] throttles)
    {
        var output = (double[])throttles.Clone();
        for (var i = 1; i < output.Length; i++)
        {
            if (output[i] <= PedalOff || output[i - 1] > PedalOff)
                continue;
            // A pulse starts at i (the previous sample is off); find where it ends
            var j = i;
            var braking = 0;
            while (j < output.Length && output[j] > PedalOff)
            {
                if (brakes[j] > PedalOff)
                    braking++;
                j++;
            }
            // Only pulses that drop back to off before the lap ends are judged
            if (j < output.Length && (j - i < BlipMaxSamples || braking * 2 >= j - i))
                Array.Fill(output, 0, i, j - i);
            i = j;
        }
        return output;
    }

    private void ShowStatus(bool live)
    {
        var (status, message, warning) = _target.Status(live, _position is not null);
        if (StatusText.Text != status)
            StatusText.Text = status;
        StatusText.Foreground = warning ? WarningBrush : LabelBrush;
        OverlayStatusText.Foreground = _target.Lap?.SameTrack == false ? WarningBrush : LabelBrush;
        MessageText.Text = message ?? "";
        MessageText.Visibility = message is null ? Visibility.Collapsed : Visibility.Visible;
    }

    private void Draw(float position, double lengthFeet)
    {
        _drawn = (position, lengthFeet, Plot.ActualWidth, Plot.ActualHeight, _engine.TargetAdjustment);
        _targetBrakeAtCar = null;
        var width = Plot.ActualWidth;
        if (width <= 0 || _pcts.Length == 0)
            return;

        // The Target Lap's samples within the window, by distance from the car (negative is behind it)
        var points = new List<(double Feet, double Brake, double Throttle)>();
        for (var i = 0; i < _pcts.Length; i++)
        {
            var feet = TargetFeetFromCar(_pcts[i], position, lengthFeet);
            if (feet >= -BehindFeet - MarginFeet && feet <= SpanFeet - BehindFeet + MarginFeet)
                points.Add((feet, _brakes[i], _throttles[i]));
        }
        points.Sort((a, b) => a.Feet.CompareTo(b.Feet));

        // The Target Lap's throttle (none from sites before it was sent)
        var throttle = new PointCollection(points.Count);
        foreach (var point in points)
            if (!double.IsNaN(point.Throttle))
                throttle.Add(new Point(X(point.Feet), Y(point.Throttle)));
        _throttleTrace.Points = throttle;

        var trace = new PointCollection(points.Count);
        double? atCar = null;
        for (var i = 0; i < points.Count; i++)
        {
            trace.Add(new Point(X(points[i].Feet), Y(points[i].Brake)));
            if (i > 0 && points[i - 1].Feet <= 0 && points[i].Feet >= 0)
            {
                var (f0, b0, _) = points[i - 1];
                var (f1, b1, _) = points[i];
                atCar = f1 > f0 ? b0 + (b1 - b0) * (0 - f0) / (f1 - f0) : b1;
            }
        }
        _trace.Points = trace;
        _targetBrakeAtCar = atCar;
        DrawGears(position, lengthFeet);
        BrakeReadout.Text = atCar is { } brake ? $"{brake.ToString("0", Loc.Culture(_language))}%" : "—";

        // The area under the trace, down to 0%
        var fill = new PointCollection(trace.Count + 2);
        if (trace.Count > 0)
        {
            fill.Add(new Point(trace[0].X, Y(0)));
            foreach (var p in trace)
                fill.Add(p);
            fill.Add(new Point(trace[^1].X, Y(0)));
        }
        _fill.Points = fill;

        // The driver's brake behind the car, up to the car's line, and with Show Throttle their throttle
        var driver = new PointCollection(_driverBrakes.Count);
        var driverThrottle = new PointCollection(_showThrottle ? _driverBrakes.Count : 0);
        foreach (var (pct, driverBrake, throttlePct) in _driverBrakes)
        {
            var x = X(FeetFromCar(pct, position, lengthFeet));
            driver.Add(new Point(x, Y(driverBrake)));
            if (_showThrottle && !double.IsNaN(throttlePct))
                driverThrottle.Add(new Point(x, Y(throttlePct)));
        }
        _driverTrace.Points = driver;
        _driverThrottleTrace.Points = driverThrottle;
    }

    // Adds the driver's brake and throttle at a new position, and drops what's gone off the left edge
    private void RecordDriverBrake(float pct, float? brake, float? throttle, double lengthFeet)
    {
        if (lengthFeet <= 0)
        {
            _driverBrakes.Clear();
            return;
        }
        if (_driverBrakes.Count > 0)
        {
            var step = (double)pct - _driverBrakes[^1].Pct;
            step -= Math.Floor(step + 0.5); // across the start/finish line
            if (step == 0)
                return;
            if (step < 0 || step > JumpPct)
                _driverBrakes.Clear();
        }
        _driverBrakes.Add((pct, Math.Clamp(brake ?? 0, 0, 1) * 100.0,
            throttle is { } value ? Math.Clamp(value, 0, 1) * 100.0 : double.NaN));
        var keep = (BehindFeet + MarginFeet) / lengthFeet;
        var drop = 0;
        while (drop < _driverBrakes.Count - 1 && Behind(_driverBrakes[drop].Pct, pct) > keep)
            drop++;
        _driverBrakes.RemoveRange(0, drop);
    }

    // How far (a share of the lap, 0-1) a position is behind the car, across the start/finish line
    private static double Behind(float pct, float car) => ((car - pct) % 1 + 1) % 1;

    // Each gear change of the Target Lap within the window: the gear it shifted into, across the top, centered on
    // where it shifted (blue up, amber down)
    private void DrawGears(float position, double lengthFeet)
    {
        _gears.Children.Clear();
        foreach (var (pct, gear, up) in _gearChanges)
        {
            var feet = TargetFeetFromCar(pct, position, lengthFeet);
            if (feet < -BehindFeet - MarginFeet || feet > SpanFeet - BehindFeet + MarginFeet)
                continue;
            var brush = up ? UpshiftBrush : DownshiftBrush;
            var label = new Border
            {
                Width = 22, Height = GearBand - 4, CornerRadius = new CornerRadius(4),
                BorderBrush = brush, BorderThickness = new Thickness(1.5), Background = PlotBackground,
                Child = new TextBlock
                {
                    Text = gear.ToString(Culture), Foreground = brush, FontWeight = FontWeights.Bold, FontSize = 13,
                    HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
                },
            };
            Canvas.SetLeft(label, X(feet) - 11);
            Canvas.SetTop(label, 2);
            _gears.Children.Add(label);
        }
    }

    // How far a point of the lap (0-1) is from the car, in feet: -0.5 to 0.5 of a lap, across the start/finish line
    // (negative is behind the car)
    private static double FeetFromCar(double pct, float position, double lengthFeet)
    {
        var ahead = pct - position;
        ahead -= Math.Floor(ahead + 0.5);
        return ahead * lengthFeet;
    }

    // The same for a point of the Target Lap, moved by Cold, Warm, Push or Push+
    private double TargetFeetFromCar(double pct, float position, double lengthFeet) =>
        FeetFromCar(TargetLapShift.MovePct(pct, TargetLapShift.SoonerFeet(_engine.TargetAdjustment), lengthFeet), position, lengthFeet);

    // The driver's brake (0-1) as a bar on the car's line; hidden at 0 or without live telemetry
    private void DrawBrakeBar(float? brake)
    {
        if (brake is not { } value || value <= 0)
        {
            _brakeBar.Visibility = Visibility.Collapsed;
            return;
        }
        var x = X(0);
        var y = Y(Math.Clamp(value, 0, 1) * 100);
        _brakeBar.X1 = x - BrakeBarHalfWidth;
        _brakeBar.X2 = x + BrakeBarHalfWidth;
        _brakeBar.Y1 = _brakeBar.Y2 = y;
        _brakeBar.Visibility = Visibility.Visible;
    }

    // The guide lines, the car's line and the axis labels; redrawn when the window is resized
    private void Plot_SizeChanged(object sender, SizeChangedEventArgs e) => DrawAxes();

    private void DrawAxes()
    {
        Plot.Children.Clear();
        YAxis.Children.Clear();
        XAxis.Children.Clear();
        foreach (var level in GuideLines)
        {
            var y = Y(level);
            Plot.Children.Add(new Line
            {
                X1 = 0, X2 = Plot.ActualWidth, Y1 = y, Y2 = y,
                Stroke = GuideBrush, StrokeThickness = 1,
                StrokeDashArray = level == 100 ? null : [4, 4],
            });
            AddLabel(YAxis, $"{level:0}%", 0, y - 8, YAxis.ActualWidth - 6, TextAlignment.Right);
        }
        Plot.Children.Add(_fill);
        Plot.Children.Add(_throttleTrace);
        Plot.Children.Add(_driverThrottleTrace);
        Plot.Children.Add(_trace);
        Plot.Children.Add(_driverTrace);

        _car.X1 = _car.X2 = X(0);
        _car.Y1 = 0;
        _car.Y2 = Plot.ActualHeight;
        Plot.Children.Add(_car);
        Plot.Children.Add(_brakeBar);
        Plot.Children.Add(_gears); // over the car's line, so the gear at the car is readable

        // Distance from the car: every 50 ft, or 25 m for Metric Preferred Units
        var step = _target.Metric ? 25 * FeetPerMeter : 50;
        var unit = Loc.DistanceUnit(_target.Metric);
        for (var feet = -Math.Floor(BehindFeet / step) * step; feet <= SpanFeet - BehindFeet; feet += step)
        {
            var value = Math.Round(_target.Metric ? feet / FeetPerMeter : feet);
            var text = value == 0 ? Loc.T(_language, "car") : $"{value.ToString("+0;−0", Culture)} {unit}";
            AddLabel(XAxis, text, X(feet) - 30, 2, 60, TextAlignment.Center);
        }
        _drawn = null;
    }

    private static void AddLabel(Canvas canvas, string text, double left, double top, double width, TextAlignment alignment)
    {
        var label = new TextBlock { Text = text, Foreground = LabelBrush, FontSize = 11, Width = Math.Max(0, width), TextAlignment = alignment };
        Canvas.SetLeft(label, left);
        Canvas.SetTop(label, top);
        canvas.Children.Add(label);
    }

    // Feet from the car (negative is behind it) to the plot's x
    private double X(double feet) => Plot.ActualWidth * (feet + BehindFeet) / SpanFeet;

    // 0% at the bottom of the plot, 100% just under the top
    private double Y(double percent) => TopPad + (Plot.ActualHeight - TopPad) * (1 - percent / 100);

    private void Window_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState == MouseButtonState.Pressed)
            DragMove();
    }

    // The adjustment buttons' tooltips name their hotkeys as they are now
    private void Adjust_ToolTipOpening(object sender, ToolTipEventArgs e)
    {
        var button = (Button)sender;
        var action = Enum.Parse<AdjusterAction>((string)button.Tag);
        button.ToolTip = Loc.T(Loc.Normalize(_language), Loc.GetToolTip(button)!, _engine.HotKeyText(action));
    }

    private void Cold_Click(object sender, RoutedEventArgs e) => _engine.AdjustTarget(TargetLapAdjustment.Cold);

    private void Warm_Click(object sender, RoutedEventArgs e) => _engine.AdjustTarget(TargetLapAdjustment.Warm);

    private void Target_Click(object sender, RoutedEventArgs e) => _engine.AdjustTarget(TargetLapAdjustment.Target);

    private void Push_Click(object sender, RoutedEventArgs e) => _engine.AdjustTarget(TargetLapAdjustment.Push);

    private void PushPlus_Click(object sender, RoutedEventArgs e) => _engine.AdjustTarget(TargetLapAdjustment.PushPlus);

    // Target, by its button or shortcut: loads the Target Lap again on the next frame, e.g. after changing it in Debrief
    // Coach, and with it the focus areas' targets, which come from it (the engine reloads the brake beeps)
    private void OnTargetReload()
    {
        _target.Reload();
        _feed?.Reload();
    }

    // Shows or hides the driver's own throttle trace, and remembers the choice
    private void ShowThrottle_Click(object sender, RoutedEventArgs e)
    {
        _showThrottle = ShowThrottleCheck.IsChecked == true;
        _drawn = null;
        if (!_showThrottle)
            _driverThrottleTrace.Points = [];
        var settings = CollectorSettings.Load();
        settings.ShowThrottle = _showThrottle;
        settings.Save();
    }

    // Turns Incident Flash on or off, and remembers the choice
    private void IncidentFlash_Click(object sender, RoutedEventArgs e)
    {
        _incidentFlash = IncidentFlashCheck.IsChecked == true;
        if (!_incidentFlash)
        {
            IncidentFlashLayer.BeginAnimation(OpacityProperty, null);
            IncidentFlashLayer.Opacity = 0;
            _flashUntil = 0;
        }
        var settings = CollectorSettings.Load();
        settings.IncidentFlash = _incidentFlash;
        settings.Save();
    }

    // A new incident (the count went up in the same session) flashes the window, when Incident Flash is on. The count
    // is followed either way, so turning it on doesn't flash for incidents from before
    private void WatchIncidents(int? incidents)
    {
        if (incidents is not { } count || count < 0)
            return;
        if (_incidentFlash && _lastIncidents is { } before && count > before)
            FlashIncident();
        _lastIncidents = count;
    }

    // Light red over the whole window, on and off twice, quickly (about 0.6 s)
    private void FlashIncident()
    {
        var step = TimeSpan.FromMilliseconds(150);
        var flash = new DoubleAnimationUsingKeyFrames { Duration = step * 4 };
        flash.KeyFrames.Add(new DiscreteDoubleKeyFrame(ShadeOpacity, KeyTime.FromTimeSpan(TimeSpan.Zero)));
        flash.KeyFrames.Add(new DiscreteDoubleKeyFrame(0, KeyTime.FromTimeSpan(step)));
        flash.KeyFrames.Add(new DiscreteDoubleKeyFrame(ShadeOpacity, KeyTime.FromTimeSpan(step * 2)));
        flash.KeyFrames.Add(new DiscreteDoubleKeyFrame(0, KeyTime.FromTimeSpan(step * 3)));
        _flashUntil = Environment.TickCount64 + (long)flash.Duration.TimeSpan.TotalMilliseconds;
        IncidentFlashLayer.BeginAnimation(OpacityProperty, flash);
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    protected override void OnClosed(EventArgs e)
    {
        CompositionTarget.Rendering -= OnRendering;
        _overlayTimer.Stop();
        _engine.TargetReloadRequested -= OnTargetReload;
        _engine.Adjuster.Changed -= OnAdjusted;
        base.OnClosed(e);
    }
}
