using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace RacingCoach.Collector;

/// <summary>
/// The Live Racing tab's map: the track's outline (LiveRacing.Map) fitted to the control, its focus areas in red
/// (the one the car is in brighter), the start/finish line, and the car as a dot at its live LapDistPct. Under an
/// exact outline, the satellite imagery (SatelliteTiles), as see-through as ImageryOpacity says, like the website's
/// Live Racing page. The window sets Map and CarPct every frame while the tab is showing; it redraws only when they
/// change, or a tile arrives. With Circle (the tab's Track map / Circle switch, like the website's), the lap is drawn
/// as a circle instead, start/finish at the top and clockwise, its thirds colored as sectors 1-3 (red, blue, yellow,
/// as the website's SECTOR_COLORS) with the focus areas over them, and no imagery. The session's other cars
/// (FieldCars) go round it too, smaller, numbered, each in the color the website's Live Racing page and TV give that
/// driver (DriverColors; the other RacingCoach.app drivers in their own, a little larger with a white ring), and the
/// driver's own car in red; in the Circle view every dot is CircleDotScale times larger.
/// </summary>
internal sealed class TrackMapView : FrameworkElement
{
    private const double Inset = 28;
    private static readonly Pen Casing = FrozenPen("#303136", 16);
    private static readonly Pen Track = FrozenPen("#9A9CA3", 5);
    private static readonly Pen ApproximateTrack = FrozenPen("#9A9CA3", 5, dashed: true);
    private static readonly Pen Area = FrozenPen("#99DE3341", 5);
    private static readonly Pen CurrentArea = FrozenPen("#DE3341", 7);
    private static readonly Pen StartFinish = FrozenPen("#F3F4F6", 3);
    private static readonly Pen DotOutline = FrozenPen("#FFFFFF", 2.5);
    private static readonly Brush Dot = FrozenBrush(DriverColors.MeColor);
    private static readonly Pen FieldDotOutline = FrozenPen("#99000000", 1);
    private static readonly Typeface NumberFace = new(new FontFamily("Segoe UI"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
    private static readonly Dictionary<string, Brush> ColorBrushes = [];
    // The dots' radii on the track map, and how much larger they are in the Circle view
    private const double CarRadius = 8;
    private const double FieldCarRadius = 6;
    private const double RacingCoachCarRadius = 7;
    private static readonly Pen RacingCoachDotOutline = FrozenPen("#FFFFFF", 2);
    private const double CircleDotScale = 3;
    private static readonly Brush Label = FrozenBrush("#9A9CA3");
    private static readonly Typeface LabelFace = new("Segoe UI");
    private static readonly Brush AttributionText = FrozenBrush("#CCFFFFFF");
    private static readonly Brush AttributionBackground = FrozenBrush("#73000000");
    // The Circle view: the room its focus areas' names need outside the ring, its sectors and focus areas
    private const double CircleLabelRoom = 34;
    private static readonly Pen[] Sectors = [SectorPen("#D9EF4444"), SectorPen("#D93B82F6"), SectorPen("#D9EAB308")];
    private static readonly Pen CircleArea = FrozenPen("#CCF3F4F6", 5);
    private static readonly Pen CircleCurrentArea = FrozenPen("#FFFFFF", 8);
    private static readonly Brush CurrentLabel = FrozenBrush("#F3F4F6");

    private TrackMap? _map;
    private double? _carPct;
    private IReadOnlyList<MapFieldCar> _fieldCars = [];
    // The outline in the control's pixels, for the current map and size
    private Point[]? _pixels;
    private Size _pixelsFor;
    // How the outline's meters were fitted: screen pixels per meter, and the screen's top left in meters
    private double _perMeter, _leftMeters, _topMeters;
    private SatelliteTiles? _imagery;
    private double _imageryOpacity;
    private bool _circle;

    public TrackMapView() => ClipToBounds = true;

    /// <summary>Where the satellite imagery comes from, or null for none.</summary>
    public SatelliteTiles? Imagery
    {
        get => _imagery;
        set
        {
            if (_imagery == value)
                return;
            if (_imagery is not null)
                _imagery.Changed -= OnImageryChanged;
            _imagery = value;
            if (_imagery is not null)
                _imagery.Changed += OnImageryChanged;
            InvalidateVisual();
        }
    }

    /// <summary>The satellite imagery's opacity (0-1, 0 hides it).</summary>
    public double ImageryOpacity
    {
        get => _imageryOpacity;
        set
        {
            if (_imageryOpacity == value)
                return;
            _imageryOpacity = value;
            InvalidateVisual();
        }
    }

    private void OnImageryChanged() => Dispatcher.BeginInvoke(InvalidateVisual);

    /// <summary>Draw the lap as a circle in place of the track's shape.</summary>
    public bool Circle
    {
        get => _circle;
        set
        {
            if (_circle == value)
                return;
            _circle = value;
            _pixels = null;
            InvalidateVisual();
        }
    }

    public TrackMap? Map
    {
        get => _map;
        set
        {
            if (ReferenceEquals(_map, value))
                return;
            _map = value;
            _pixels = null;
            InvalidateVisual();
        }
    }

    /// <summary>The car's LapDistPct (0-1), or null when it isn't on track.</summary>
    public double? CarPct
    {
        get => _carPct;
        set
        {
            if (_carPct == value)
                return;
            _carPct = value;
            InvalidateVisual();
        }
    }

    /// <summary>The session's other cars on the map.</summary>
    public IReadOnlyList<MapFieldCar> FieldCars
    {
        get => _fieldCars;
        set
        {
            if (_fieldCars.SequenceEqual(value))
                return;
            _fieldCars = value;
            InvalidateVisual();
        }
    }

    /// <summary>The focus area the car is in, or null.</summary>
    public TrackMapArea? AreaAt(double pct) =>
        _map?.Areas.FirstOrDefault(a => a.End >= a.Start ? pct >= a.Start && pct <= a.End : pct >= a.Start || pct <= a.End);

    protected override void OnRender(DrawingContext dc)
    {
        if (ActualWidth < 2 * Inset || ActualHeight < 2 * Inset)
            return;
        // The Circle view needs no outline, only the focus areas when there are some
        var map = _map is { Points.Count: > 2 } m ? m : null;
        if (map is null && !_circle)
            return;
        var pixels = _circle ? CirclePixels() : Pixels(map!);
        var n = pixels.Length;
        var dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        var center = new Point(ActualWidth / 2, ActualHeight / 2);

        if (!_circle && map!.Mercator is { } mercator && _imageryOpacity > 0 && _imagery?.Available is { } settings)
            DrawImagery(dc, mercator, settings, dpi);

        var outline = Geometry(pixels, 0, n);
        dc.DrawGeometry(null, Casing, outline);
        if (_circle)
            for (var i = 0; i < Sectors.Length; i++)
            {
                var from = i * n / Sectors.Length;
                dc.DrawGeometry(null, Sectors[i], Geometry(pixels, from, (i + 1) * n / Sectors.Length - from));
            }
        else
            dc.DrawGeometry(null, map!.Exact ? Track : ApproximateTrack, outline);

        var current = _carPct is { } carPct ? AreaAt(carPct) : null;
        foreach (var area in map?.Areas ?? [])
        {
            var from = (int)Math.Floor(area.Start * n);
            var to = (int)Math.Ceiling((area.End < area.Start ? area.End + 1 : area.End) * n);
            var pen = _circle ? area == current ? CircleCurrentArea : CircleArea : area == current ? CurrentArea : Area;
            dc.DrawGeometry(null, pen, Geometry(pixels, from, to - from));
            var middle = pixels[((from + to) / 2 % n + n) % n];
            var text = new FormattedText(area.Name, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, LabelFace, 11,
                area == current ? _circle ? CurrentLabel : Dot : Label, dpi);
            if (_circle)
            {
                // Outside the ring, away from the middle
                var outward = middle - center;
                if (outward.Length > 0)
                    outward.Normalize();
                var at = middle + outward * 14;
                var x = Math.Abs(outward.X) < 0.15 ? at.X - text.Width / 2 : outward.X > 0 ? at.X : at.X - text.Width;
                dc.DrawText(text, new Point(x, at.Y - text.Height / 2 + outward.Y * text.Height / 2));
            }
            else
                dc.DrawText(text, new Point(middle.X + 10, middle.Y - text.Height - 4));
        }

        // Across the track at its first point
        var direction = pixels[1 % n] - pixels[0];
        if (direction.Length > 0)
        {
            direction.Normalize();
            var across = new Vector(-direction.Y, direction.X) * (_circle ? 14 : 11);
            dc.DrawLine(StartFinish, pixels[0] - across, pixels[0] + across);
        }

        var scale = _circle ? CircleDotScale : 1;
        var fieldRadius = FieldCarRadius * scale;
        // The other RacingCoach.app drivers over the rest of the field, a little larger with a white ring
        foreach (var car in _fieldCars.OrderBy(c => c.RacingCoach))
        {
            var at = PointAt(pixels, car.Pct);
            var radius = car.RacingCoach ? RacingCoachCarRadius * scale : fieldRadius;
            if (car.Dim)
                dc.PushOpacity(0.45);
            dc.DrawEllipse(BrushOf(car.Color), car.RacingCoach ? RacingCoachDotOutline : FieldDotOutline, at, radius, radius);
            if (car.Number.Length > 0)
            {
                var number = new FormattedText(car.Number, CultureInfo.InvariantCulture, FlowDirection.LeftToRight, NumberFace,
                    radius * 1.1, DriverColors.DarkTextOn(car.Color) ? Brushes.Black : Brushes.White, dpi);
                dc.DrawText(number, new Point(at.X - number.Width / 2, at.Y - number.Height / 2));
            }
            if (car.Dim)
                dc.Pop();
        }
        if (_carPct is { } pct)
            dc.DrawEllipse(Dot, DotOutline, PointAt(pixels, pct), CarRadius * scale, CarRadius * scale);
    }

    private static Brush BrushOf(string color)
    {
        if (!ColorBrushes.TryGetValue(color, out var brush))
        {
            try
            {
                brush = FrozenBrush(color);
            }
            catch (FormatException)
            {
                brush = Brushes.LightGray;
            }
            ColorBrushes[color] = brush;
        }
        return brush;
    }

    // The Circle view's lap in the control's pixels: start/finish at the top, clockwise, room left for the labels
    private Point[] CirclePixels()
    {
        var size = new Size(ActualWidth, ActualHeight);
        if (_pixels is not null && _pixelsFor == size)
            return _pixels;
        var radius = Math.Max(Math.Min(size.Width, size.Height) / 2 - Inset - CircleLabelRoom, 10);
        var (cx, cy) = (size.Width / 2, size.Height / 2);
        const int count = 500;
        _pixels = Enumerable.Range(0, count)
            .Select(i => 2 * Math.PI * i / count)
            .Select(a => new Point(cx + radius * Math.Sin(a), cy - radius * Math.Cos(a)))
            .ToArray();
        _pixelsFor = size;
        return _pixels;
    }

    // The tiles covering the whole control, at the zoom its size on screen needs, placed by the outline's meters (the
    // website's viewTiles), then the provider's credit line in the bottom right
    private void DrawImagery(DrawingContext dc, MercatorOrigin mercator, MapSettings settings, double dpi)
    {
        var (width, height) = (ActualWidth, ActualHeight);
        var scale = _perMeter * mercator.K; // screen pixels per zoom-0 pixel
        var left = mercator.X0 + _leftMeters / mercator.K;
        var top = mercator.Y0 - _topMeters / mercator.K;
        var zoom = Math.Clamp((int)Math.Ceiling(Math.Log2(scale)), 0, SatelliteTiles.MaxZoom);
        var tileWorld = (double)SatelliteTiles.TileSize / (1 << zoom);
        // Half a pixel over, so no seams show between tiles
        var size = tileWorld * scale + 0.5;
        var count = 1 << zoom;
        dc.PushOpacity(_imageryOpacity);
        for (var tx = (int)Math.Floor(left / tileWorld); tx <= (int)Math.Floor((left + width / scale) / tileWorld); tx++)
            for (var ty = (int)Math.Floor(top / tileWorld); ty <= (int)Math.Floor((top + height / scale) / tileWorld); ty++)
            {
                if (tx < 0 || ty < 0 || tx >= count || ty >= count || _imagery!.Tile(zoom, tx, ty) is not { } tile)
                    continue;
                dc.DrawImage(tile, new Rect((tx * tileWorld - left) * scale, (ty * tileWorld - top) * scale, size, size));
            }
        dc.Pop();

        if (settings.Attribution is { Length: > 0 } attribution)
        {
            var text = new FormattedText(attribution, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, LabelFace, 10,
                AttributionText, dpi);
            var box = new Rect(width - text.Width - 12, height - text.Height - 4, text.Width + 12, text.Height + 4);
            dc.DrawRectangle(AttributionBackground, null, box);
            dc.DrawText(text, new Point(box.X + 6, box.Y + 2));
        }
    }

    // The outline fitted into the control, north (or the drawn lap's start) up
    private Point[] Pixels(TrackMap map)
    {
        var size = new Size(ActualWidth, ActualHeight);
        if (_pixels is not null && _pixelsFor == size)
            return _pixels;
        var (minX, maxX) = (map.Points.Min(p => p.X), map.Points.Max(p => p.X));
        var (minY, maxY) = (map.Points.Min(p => p.Y), map.Points.Max(p => p.Y));
        var scale = Math.Min((size.Width - 2 * Inset) / Math.Max(maxX - minX, 1), (size.Height - 2 * Inset) / Math.Max(maxY - minY, 1));
        var offsetX = (size.Width - (maxX - minX) * scale) / 2;
        var offsetY = (size.Height - (maxY - minY) * scale) / 2;
        (_perMeter, _leftMeters, _topMeters) = (scale, minX - offsetX / scale, maxY + offsetY / scale);
        _pixels = map.Points.Select(p => new Point(offsetX + (p.X - minX) * scale, offsetY + (maxY - p.Y) * scale)).ToArray();
        _pixelsFor = size;
        return _pixels;
    }

    private static Point PointAt(Point[] pixels, double pct)
    {
        var f = (pct % 1 + 1) % 1 * pixels.Length;
        var i = (int)Math.Floor(f) % pixels.Length;
        var t = f - Math.Floor(f);
        var (a, b) = (pixels[i], pixels[(i + 1) % pixels.Length]);
        return new Point(a.X + (b.X - a.X) * t, a.Y + (b.Y - a.Y) * t);
    }

    // count points from start round the outline (closed when it's all of it)
    private static StreamGeometry Geometry(Point[] pixels, int start, int count)
    {
        var n = pixels.Length;
        var closed = count >= n;
        var geometry = new StreamGeometry();
        using (var ctx = geometry.Open())
        {
            ctx.BeginFigure(pixels[(start % n + n) % n], false, closed);
            for (var i = 1; i <= Math.Min(count, closed ? n - 1 : count); i++)
                ctx.LineTo(pixels[((start + i) % n + n) % n], true, true);
        }
        geometry.Freeze();
        return geometry;
    }

    private static Pen FrozenPen(string color, double thickness, bool dashed = false)
    {
        var pen = new Pen(FrozenBrush(color), thickness) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round, LineJoin = PenLineJoin.Round };
        if (dashed)
            pen.DashStyle = new DashStyle([0.5, 2.5], 0);
        pen.Freeze();
        return pen;
    }

    private static Pen SectorPen(string color)
    {
        var pen = new Pen(FrozenBrush(color), 10) { StartLineCap = PenLineCap.Flat, EndLineCap = PenLineCap.Flat, LineJoin = PenLineJoin.Round };
        pen.Freeze();
        return pen;
    }

    private static SolidColorBrush FrozenBrush(string color)
    {
        var brush = (SolidColorBrush)new BrushConverter().ConvertFromString(color)!;
        brush.Freeze();
        return brush;
    }
}
