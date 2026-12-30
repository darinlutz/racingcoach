using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class BrakeMatchTests
{
    private static readonly (byte, byte, byte) Green = (0x90, 0xEE, 0x90);

    [Theory]
    [InlineData(null, 60.0)]
    [InlineData(60.0, null)]
    [InlineData(0.0, 4.0)] // off the brake, though within 5 points
    [InlineData(30.0, 0.0)] // not one of the Target Lap's braking zones
    [InlineData(44.9, 60.0)] // more than 15 under
    public void No_shade(double? driver, double? target) => Assert.Null(BrakeMatch.Shade(driver, target));

    [Theory]
    [InlineData(55)]
    [InlineData(60)]
    [InlineData(65)]
    public void Green_within_five_points_either_way(double driver) => Assert.Equal(Green, BrakeMatch.Shade(driver, 60));

    [Fact]
    public void Blue_gets_darker_as_the_gap_closes() => Darkens([45, 48, 52, 54, 54.9], blue: true);

    [Fact]
    public void Orange_gets_darker_the_further_over() => Darkens([65.1, 70, 75, 80, 90], blue: false);

    [Fact]
    public void Orange_stays_at_its_darkest() => Assert.Equal(BrakeMatch.Shade(70, 40), BrakeMatch.Shade(100, 40));

    private static void Darkens(double[] drivers, bool blue)
    {
        var last = int.MaxValue;
        foreach (var driver in drivers)
        {
            var (r, g, b) = BrakeMatch.Shade(driver, 60)!.Value;
            Assert.True(blue ? b > g && g > r : r > g && g > b);
            Assert.True(r + g + b < last);
            last = r + g + b;
        }
    }
}
