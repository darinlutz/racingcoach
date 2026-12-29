using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class ColdTargetLapTests
{
    [Fact]
    public void Moves_a_place_on_the_lap_20_feet_sooner() =>
        Assert.Equal(0.498, ColdTargetLap.MovePct(0.5, 10_000), 9);

    [Fact]
    public void Moves_across_the_start_finish_line() =>
        Assert.Equal(0.999, ColdTargetLap.MovePct(0.001, 10_000), 9);

    [Fact]
    public void Leaves_a_place_alone_without_the_tracks_length() =>
        Assert.Equal(0.001, ColdTargetLap.MovePct(0.001, 0));

    [Theory]
    [InlineData(1500, 10_000, 1480)]
    [InlineData(5, 10_000, 9985)] // braked just after the line
    [InlineData(20, 10_000, 10_000)] // on the line: never 0, which means no target
    [InlineData(5, 0, 1)]
    [InlineData(0, 10_000, 0)] // no target
    public void Moves_a_target_in_feet(double feet, double length, double expected) =>
        Assert.Equal(expected, ColdTargetLap.MoveFeet(feet, length));
}
