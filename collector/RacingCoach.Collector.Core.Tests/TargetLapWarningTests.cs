using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class TargetLapWarningTests
{
    [Theory]
    [InlineData("acc", "acc", true, false, false)]
    [InlineData("acc", "iracing", true, true, false)]
    [InlineData("iracing", "iracing", false, false, true)]
    [InlineData("ac", "acc", false, true, true)]
    [InlineData("acc", null, null, false, false)]
    [InlineData(null, "ac", null, false, false)]
    public void OnlyWarnForKnownDifferences(string? current, string? target, bool? sameTrack, bool simulator, bool track)
    {
        var warning = TargetLapWarning.Compare(current, target, sameTrack);
        Assert.Equal(simulator, warning.OtherSimulator);
        Assert.Equal(track, warning.OtherTrack);
        Assert.Equal(simulator || track, warning.Visible);
    }
}
