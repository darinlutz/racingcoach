using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class FirstPitExitTests
{
    [Fact]
    public void OnlyAnObservedExitOncePerSession()
    {
        var exit = new FirstPitExit();
        bool Sample(bool? pits, int number = 0, int weekend = 1) =>
            exit.Observe(weekend, 2, number, "Spa", "GT3", pits);

        Assert.False(Sample(false));
        Assert.False(Sample(true));
        Assert.False(Sample(null));
        Assert.True(Sample(false));
        var first = exit.Generation;
        Assert.False(Sample(true));
        Assert.False(Sample(false));
        Assert.Equal(first, exit.Generation);
        exit.Disconnect();
        Assert.False(Sample(true));
        Assert.False(Sample(false));
        Assert.False(Sample(true, 1));
        Assert.NotEqual(first, exit.Generation);
        Assert.True(Sample(false, 1));
        Assert.False(Sample(true, 1, 2));
        Assert.False(Sample(false, 2, 2));
        Assert.False(Sample(true, 2, 2));
        Assert.True(Sample(false, 2, 2));
    }
}
