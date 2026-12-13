using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class RadarMotionTests
{
    private static RadarView View(double ahead, RadarSide side, double spotted) =>
        new([new RadarCar(1, ahead, side) { LastSpotterSeconds = spotted }], side == RadarSide.Left, side == RadarSide.Right);

    [Fact]
    public void ViewShowsSixtyFeetAheadAndOneHundredTwentyBehind()
    {
        Assert.True(RadarViewport.Contains(60 * 0.3048));
        Assert.True(RadarViewport.Contains(-120 * 0.3048));
        Assert.False(RadarViewport.Contains(61 * 0.3048));
        Assert.False(RadarViewport.Contains(-121 * 0.3048));
        Assert.False(RadarViewport.Contains(double.NaN));
        Assert.Equal(0, RadarViewport.VerticalFraction(RadarViewport.AheadMeters), 10);
        Assert.Equal(1, RadarViewport.VerticalFraction(-RadarViewport.BehindMeters), 10);
        Assert.Equal(1.0 / 3, RadarViewport.VerticalFraction(0), 10);
    }

    [Theory]
    [InlineData(RadarSide.Left, 1)]
    [InlineData(RadarSide.Right, 1)]
    [InlineData(RadarSide.Left, -1)]
    [InlineData(RadarSide.Right, -1)]
    public void PassingInEitherDirectionSlidesOutAndBackWithoutSnapping(RadarSide side, int direction)
    {
        var motion = new RadarMotion();
        motion.Update(View(-8 * direction, RadarSide.InLine, 0), 10);
        motion.Update(View(-4 * direction, side, 10.05), 10.05);
        var first = Math.Abs(motion.Offset(1));
        Assert.InRange(first, 0.01, 0.5);
        for (var i = 2; i <= 20; i++)
            motion.Update(View(0, side, 10 + i * 0.05), 10 + i * 0.05);
        var alongside = Math.Abs(motion.Offset(1));
        Assert.InRange(alongside, 0.95, 1);
        motion.Update(View(10 * direction, side, 11), 11.05);
        var clearing = Math.Abs(motion.Offset(1));
        Assert.InRange(clearing, 0.5, alongside);
        motion.Update(View(12 * direction, RadarSide.InLine, 0), 11.1);
        Assert.InRange(Math.Abs(motion.Offset(1)), 0.1, clearing);
        for (var i = 3; i <= 70; i++)
            motion.Update(View(15 * direction, RadarSide.InLine, 0), 11 + i * 0.05);
        Assert.InRange(Math.Abs(motion.Offset(1)), 0, 0.001);
    }

    [Fact]
    public void PausedTelemetryDoesNotAdvanceAnimationAndMissingCarsLoseHistory()
    {
        var motion = new RadarMotion();
        motion.Update(View(0, RadarSide.Left, 10), 10);
        motion.Update(View(0, RadarSide.InLine, 0), 10);
        Assert.Equal(-1, motion.Offset(1));
        motion.Update(new([], false, false), 10.05);
        Assert.Equal(0, motion.Offset(1));
        motion.Update(View(0, RadarSide.InLine, 0), 10.1);
        Assert.Equal(0, motion.Offset(1));
    }

    [Fact]
    public void ResetAndTimeDiscontinuitiesDiscardOldPositions()
    {
        var motion = new RadarMotion();
        motion.Update(View(0, RadarSide.Left, 10), 10);
        motion.Update(View(0, RadarSide.InLine, 0), 9);
        Assert.Equal(0, motion.Offset(1));
        motion.Update(View(0, RadarSide.Right, 10), 10);
        motion.Update(View(0, RadarSide.InLine, 0), 20);
        Assert.Equal(0, motion.Offset(1));
        motion.Reset();
        Assert.Equal(0, motion.Offset(1));
    }

    [Fact]
    public void TwoCarsOnOneSideRemainDistinctAndOpponentsAnimateIndependently()
    {
        var motion = new RadarMotion();
        motion.Update(new([
            new RadarCar(1, 0, RadarSide.Right) { Lane = 1, LastSpotterSeconds = 10 },
            new RadarCar(2, 1, RadarSide.Right) { Lane = 2, LastSpotterSeconds = 10 }
        ], false, true), 10);
        Assert.Equal(1, motion.Offset(1));
        Assert.Equal(2, motion.Offset(2));
        motion.Update(new([
            new RadarCar(1, 10, RadarSide.InLine),
            new RadarCar(2, 1, RadarSide.Right) { Lane = 2, LastSpotterSeconds = 10.05 }
        ], false, true), 10.05);
        Assert.InRange(motion.Offset(1), 0, 1);
        Assert.Equal(2, motion.Offset(2));
    }

    [Fact]
    public void MovingCarsWanderSmoothlyAndIndependentlyWithinOneCarWidth()
    {
        Assert.Equal(RadarMotion.DriftAt(1, -10, 5), RadarMotion.DriftAt(1, 10, 5));
        Assert.Equal(0, RadarMotion.DriftAt(1, 0, 5));
        Assert.Equal(0, RadarMotion.DriftAt(1, -20, double.NaN));
        double min = 0, max = 0, previous = RadarMotion.DriftAt(1, -20, 0), apart = 0;
        for (var t = 0.05; t <= 120; t += 0.05)
        {
            var d = RadarMotion.DriftAt(1, -20, t);
            Assert.InRange(d, -1, 1);
            Assert.True(Math.Abs(d - previous) < 0.06, "smooth from frame to frame");
            (min, max, previous) = (Math.Min(min, d), Math.Max(max, d), d);
            apart = Math.Max(apart, Math.Abs(d - RadarMotion.DriftAt(2, -20, t)));
        }
        Assert.True(min < -0.5 && max > 0.5, "wanders both ways");
        Assert.True(apart > 0.5, "each car its own way");
        // Fades in just behind the driver, so a car going from ahead to behind never jumps
        Assert.True(Math.Abs(RadarMotion.DriftAt(1, -0.05, 30)) < 0.02);

    }

    [Fact]
    public void DriftRequiresEachOpponentsOwnForwardProgressAcrossTheFinishLine()
    {
        static RadarView Frame(float driver, float behind, float ahead) =>
            RadarPicture.Build(0, [0, 1, 2], [driver, behind, ahead], null, 1000, 0, 36);

        var motion = new RadarMotion();
        motion.Update(Frame(.990f, .980f, .999f), 30);
        motion.Update(Frame(.992f, .980f, .999f), 30.1);
        Assert.Equal(0, motion.Drift(1));
        Assert.Equal(0, motion.Drift(2));
        motion.Update(Frame(.994f, .982f, .001f), 30.2);
        Assert.NotEqual(0, motion.Drift(1));
        Assert.NotEqual(0, motion.Drift(2));
        motion.Update(Frame(.995f, .982f, .999f), 30.3);
        Assert.Equal(0, motion.Drift(1));
        Assert.Equal(0, motion.Drift(2));
        Assert.Equal(0, motion.Offset(1));
    }
}
