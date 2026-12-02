using RacingCoach.Collector;
using Xunit;

namespace RacingCoach.Collector.Tests;

// The Live Racing tab's car colors must be the website's (src/lib/driverColors.ts): the expected values below are what
// the website gives (scripts/tv-broadcast.test.mjs checks its side)
public sealed class DriverColorsTests
{
    [Fact]
    public void CarsGetTheWebsitesColors()
    {
        var colors = DriverColors.SessionCarColors([12, 0, 3, 4, 9, 50], myCarIdx: 4);
        Assert.Equal(DriverColors.MeColor, colors[4]);
        Assert.Equal("#00C2FF", colors[0]);
        Assert.Equal("#FFD400", colors[3]);
        Assert.Equal("#FF6FD8", colors[9]);
        Assert.Equal("#9B8CFF", colors[12]);
        Assert.Equal("#FF8A5B", colors[50]);
    }

    [Theory]
    [InlineData(32, "#E78655")]
    [InlineData(33, "#20DF97")]
    [InlineData(47, "#A820DF")]
    [InlineData(70, "#55A9E7")]
    public void MadeColorsMatchTheWebsites(int n, string expected) => Assert.Equal(expected, DriverColors.PaletteColor(n));

    [Fact]
    public void AFullFieldHasNoTwoAlike()
    {
        var colors = DriverColors.SessionCarColors(Enumerable.Range(0, 64), myCarIdx: 10);
        Assert.Equal(64, colors.Values.Distinct(StringComparer.OrdinalIgnoreCase).Count());
    }

    [Fact]
    public void NumbersReadOnTheirDot()
    {
        Assert.True(DriverColors.DarkTextOn("#FFD400"));
        Assert.False(DriverColors.DarkTextOn("#1E3A8A"));
    }
}
