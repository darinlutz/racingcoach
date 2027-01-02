using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class TargetLapShiftTests
{
    [Theory]
    [InlineData(TargetLapAdjustment.Wet, 25)]
    [InlineData(TargetLapAdjustment.Cold1, 20)]
    [InlineData(TargetLapAdjustment.Cold2, 15)]
    [InlineData(TargetLapAdjustment.Warm1, 10)]
    [InlineData(TargetLapAdjustment.Warm2, 5)]
    [InlineData(TargetLapAdjustment.Target, 0)]
    [InlineData(TargetLapAdjustment.Push1, -5)]
    [InlineData(TargetLapAdjustment.Push2, -10)]
    [InlineData(TargetLapAdjustment.PushPlus, -15)]
    [InlineData(TargetLapAdjustment.PushPlus2, -20)]
    public void Each_adjustment_moves_the_lap_its_own_distance(TargetLapAdjustment adjustment, int sooner) =>
        Assert.Equal(sooner, TargetLapShift.SoonerFeet(adjustment));

    [Theory]
    [InlineData(0.5, 20, 0.498)]
    [InlineData(0.5, 10, 0.499)]
    [InlineData(0.5, 0, 0.5)]
    [InlineData(0.5, -10, 0.501)]
    [InlineData(0.001, 20, 0.999)] // back across the start/finish line
    [InlineData(0.9995, -10, 0.0005)] // on across it
    public void Moves_a_place_on_the_lap(double pct, double sooner, double expected) =>
        Assert.Equal(expected, TargetLapShift.MovePct(pct, sooner, 10_000), 9);

    [Fact]
    public void Leaves_a_place_alone_without_the_tracks_length() =>
        Assert.Equal(0.001, TargetLapShift.MovePct(0.001, 20, 0));

    [Theory]
    [InlineData(1500, 20, 10_000, 1480)]
    [InlineData(1500, 10, 10_000, 1490)]
    [InlineData(1500, 0, 10_000, 1500)]
    [InlineData(1500, -10, 10_000, 1510)]
    [InlineData(5, 20, 10_000, 9985)] // braked just after the line
    [InlineData(20, 20, 10_000, 10_000)] // on the line: never 0, which means no target
    [InlineData(9995, -10, 10_000, 5)] // braked just before the line
    [InlineData(9990, -10, 10_000, 10_000)]
    [InlineData(5, 20, 0, 1)]
    [InlineData(5, -10, 0, 15)]
    [InlineData(0, 20, 10_000, 0)] // no target
    [InlineData(0, -10, 10_000, 0)]
    public void Moves_a_target_in_feet(double feet, double sooner, double length, double expected) =>
        Assert.Equal(expected, TargetLapShift.MoveFeet(feet, sooner, length));
}
