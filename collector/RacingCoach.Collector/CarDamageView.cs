using System.Windows;
using System.Windows.Media;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// The Live Racing tab's car diagram: the car from above, nose up. The zones the collector's impact estimate says were
/// hit (ImpactDamageEstimator in Core: front, the corners, the sides, rear) are shaded by how bad they are: yellow for
/// minor (1-3), orange for moderate (4-6), red for severe (7-10), and stay so until the car is reset to the pits. Areas
/// the simulator itself reports damaged (ACC's front, rear, left, right and centre, iRacing's damage variables) with no
/// impact measured there are shaded orange, as their severity isn't known; a damaged iRacing car with neither gets a
/// red outline. The same drawing as the website's (src/components/CarDamageDiagram.tsx), in a 60 by 120 box.
///
/// It sizes itself to fit what it's given, keeping the box's shape: it used to ask for 60 by 120 whatever it was
/// given, so WPF drew it full size and clipped it to the 40 by 80 the window allows, leaving only the top left of the
/// car. The window sets Damage; it redraws only when it changes.
/// </summary>
internal sealed class CarDamageView : FrameworkElement
{
    private const double BoxWidth = 60, BoxHeight = 120;
    private static readonly Geometry Body = Frozen(Geometry.Parse(
        "M 30,2 C 42,2 49,8 50,20 L 52,44 C 53,60 53,80 52,96 L 51,108 C 50,115 45,118 38,118 L 22,118 C 15,118 10,115 9,108 L 8,96 C 7,80 7,60 8,44 L 10,20 C 11,8 18,2 30,2 Z"));
    private static readonly Geometry Glass = Frozen(Geometry.Parse("M 17,38 C 22,34 38,34 43,38 L 41,50 C 34,48 26,48 19,50 Z"));
    private static readonly Geometry RearGlass = Frozen(Geometry.Parse("M 19,84 C 26,86 34,86 41,84 L 42,92 C 34,94 26,94 18,92 Z"));
    private static readonly Rect[] Wheels = [new(2, 22, 8, 18), new(50, 22, 8, 18), new(2, 82, 8, 18), new(50, 82, 8, 18)];

    // The impact zones, as the website's ZONES: the nose and tail across the car, the corners, the sides between them
    private static readonly Dictionary<DamageZone, Rect> Zones = new()
    {
        [DamageZone.Front] = new(14, 0, 32, 30),
        [DamageZone.FrontLeft] = new(0, 0, 22, 44),
        [DamageZone.FrontRight] = new(38, 0, 22, 44),
        [DamageZone.Left] = new(0, 40, 20, 40),
        [DamageZone.Right] = new(40, 40, 20, 40),
        [DamageZone.RearLeft] = new(0, 76, 22, 44),
        [DamageZone.RearRight] = new(38, 76, 22, 44),
        [DamageZone.Rear] = new(14, 90, 32, 30),
    };
    // The simulator's own areas, as the website's AREAS
    private static readonly Rect Front = new(0, 0, BoxWidth, 32);
    private static readonly Rect Rear = new(0, 88, BoxWidth, 32);
    private static readonly Rect Left = new(0, 32, 20, 56);
    private static readonly Rect Right = new(40, 32, 20, 56);
    private static readonly Rect Centre = new(20, 32, 20, 56);

    private static readonly Brush BodyFill = FrozenBrush("#3A3D45");
    private static readonly Pen BodyPen = FrozenPen("#9A9CA3", 1.5);
    private static readonly Pen DamagedPen = FrozenPen("#EF4444", 3);
    private static readonly Brush GlassFill = FrozenBrush("#1F2937");
    private static readonly Brush WheelFill = FrozenBrush("#111113");
    // Minor, moderate and severe, as the website's BAND_COLORS
    private static readonly Brush MinorFill = FrozenBrush("#DDFACC15");
    private static readonly Brush ModerateFill = FrozenBrush("#DDF97316");
    private static readonly Brush SevereFill = FrozenBrush("#DDEF4444");
    private static readonly Brush MinorText = FrozenBrush("#FACC15");
    private static readonly Brush ModerateText = FrozenBrush("#F97316");
    private static readonly Brush SevereText = FrozenBrush("#EF4444");

    /// <summary>The text color of a severity band, for the window's damage line.</summary>
    public static Brush BandBrush(DamageBand band) => band switch
    {
        DamageBand.Severe => SevereText,
        DamageBand.Moderate => ModerateText,
        _ => MinorText,
    };

    private static Brush BandFill(DamageBand band) => band switch
    {
        DamageBand.Severe => SevereFill,
        DamageBand.Moderate => ModerateFill,
        _ => MinorFill,
    };

    private CarDamageReading? _damage;

    public CarDamageReading? Damage
    {
        get => _damage;
        set
        {
            if (Equals(value, _damage))
                return;
            _damage = value;
            InvalidateVisual();
        }
    }

    // The largest box of the car's shape that fits what's available (the window sets Width and Height)
    protected override Size MeasureOverride(Size available)
    {
        var scale = Math.Min(
            double.IsFinite(available.Width) ? available.Width / BoxWidth : double.PositiveInfinity,
            double.IsFinite(available.Height) ? available.Height / BoxHeight : double.PositiveInfinity);
        if (!double.IsFinite(scale))
            scale = 1;
        return new Size(BoxWidth * scale, BoxHeight * scale);
    }

    protected override Size ArrangeOverride(Size finalSize) => finalSize;

    protected override void OnRender(DrawingContext dc)
    {
        var scale = Math.Min(ActualWidth / BoxWidth, ActualHeight / BoxHeight);
        if (!(scale > 0))
            return;
        dc.PushTransform(new TranslateTransform((ActualWidth - BoxWidth * scale) / 2, (ActualHeight - BoxHeight * scale) / 2));
        dc.PushTransform(new ScaleTransform(scale, scale));
        foreach (var wheel in Wheels)
            dc.DrawRoundedRectangle(WheelFill, null, wheel, 2, 2);
        dc.DrawGeometry(BodyFill, null, Body);

        var impacts = _damage?.Impacts is { Any: true } i ? i : null;
        dc.PushClip(Body);
        if (_damage?.Areas is { } areas)
        {
            // The simulator's areas, unless an impact was measured there (severity unknown, so moderate)
            foreach (var (hit, area) in new[] { (areas.Front, Front), (areas.Rear, Rear), (areas.Left, Left), (areas.Right, Right), (areas.Centre, Centre) })
            {
                if (hit && !Zones.Any(z => impacts?.Zones.ContainsKey(z.Key) == true && z.Value.IntersectsWith(area)))
                    dc.DrawRectangle(ModerateFill, null, area);
            }
        }
        if (impacts is not null)
        {
            // Least severe first, so the worst is on top where zones overlap
            foreach (var (zone, severity) in impacts.Zones.OrderBy(z => z.Value))
                dc.DrawRectangle(BandFill(ImpactDamage.Band(severity)), null, Zones[zone]);
        }
        dc.Pop();

        dc.DrawGeometry(GlassFill, null, Glass);
        dc.DrawGeometry(GlassFill, null, RearGlass);
        var outlineOnly = _damage is { Damaged: true } d && d.Areas is not { Any: true } && impacts is null;
        dc.DrawGeometry(null, outlineOnly ? DamagedPen : BodyPen, Body);
        dc.Pop();
        dc.Pop();
    }

    private static Geometry Frozen(Geometry g)
    {
        g.Freeze();
        return g;
    }

    private static Brush FrozenBrush(string color)
    {
        var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(color));
        brush.Freeze();
        return brush;
    }

    private static Pen FrozenPen(string color, double width)
    {
        var pen = new Pen(FrozenBrush(color), width) { LineJoin = PenLineJoin.Round };
        pen.Freeze();
        return pen;
    }
}
