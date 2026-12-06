using System.Windows;
using System.Windows.Media;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// The Live Racing tab's car diagram: the car from above, nose up, with each area the simulator reports damaged
/// (ACC's front, rear, left, right and centre; CarDamage in Core) shaded red, so a hit to the right rear lights the
/// rear and the right side. iRacing only says how long the repairs would take, not where, so a damaged iRacing car is
/// drawn with a red outline and no area shaded. The same drawing as the website's (src/components/CarDamageDiagram.tsx),
/// in a 60 by 120 box. The window sets Damage; it redraws only when it changes.
/// </summary>
internal sealed class CarDamageView : FrameworkElement
{
    private const double BoxWidth = 60, BoxHeight = 120;
    private static readonly Geometry Body = Frozen(Geometry.Parse(
        "M 30,2 C 42,2 49,8 50,20 L 52,44 C 53,60 53,80 52,96 L 51,108 C 50,115 45,118 38,118 L 22,118 C 15,118 10,115 9,108 L 8,96 C 7,80 7,60 8,44 L 10,20 C 11,8 18,2 30,2 Z"));
    private static readonly Geometry Glass = Frozen(Geometry.Parse("M 17,38 C 22,34 38,34 43,38 L 41,50 C 34,48 26,48 19,50 Z"));
    private static readonly Geometry RearGlass = Frozen(Geometry.Parse("M 19,84 C 26,86 34,86 41,84 L 42,92 C 34,94 26,94 18,92 Z"));
    private static readonly Rect[] Wheels = [new(2, 22, 8, 18), new(50, 22, 8, 18), new(2, 82, 8, 18), new(50, 82, 8, 18)];
    // The areas, as the website's AREAS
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
    private static readonly Brush DamageFill = FrozenBrush("#CCEF4444");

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

    protected override Size MeasureOverride(Size available) => new(BoxWidth, BoxHeight);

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
        if (_damage?.Areas is { } areas)
        {
            dc.PushClip(Body);
            foreach (var (hit, area) in new[] { (areas.Front, Front), (areas.Rear, Rear), (areas.Left, Left), (areas.Right, Right), (areas.Centre, Centre) })
            {
                if (hit)
                    dc.DrawRectangle(DamageFill, null, area);
            }
            dc.Pop();
        }
        dc.DrawGeometry(GlassFill, null, Glass);
        dc.DrawGeometry(GlassFill, null, RearGlass);
        dc.DrawGeometry(null, _damage is { Damaged: true } d && d.Areas is not { Any: true } ? DamagedPen : BodyPen, Body);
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
