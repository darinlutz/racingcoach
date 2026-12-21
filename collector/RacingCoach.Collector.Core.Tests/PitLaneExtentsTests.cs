using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public sealed class PitLaneExtentsTests
{
    [Fact]
    public void A_stop_in_the_middle_of_the_lap_has_entry_and_exit()
    {
        var samples = Enumerable.Range(0, 100).Select(i => ((double?)i / 100d, (bool?)(i is >= 70 and < 80)));
        var (entry, exit) = PitLaneExtents.Of(samples);
        Assert.Equal(0.70, entry);
        Assert.Equal(0.80, exit);
    }

    [Fact]
    public void An_out_lap_has_only_the_exit()
    {
        var samples = Enumerable.Range(0, 50).Select(i => ((double?)i / 100d, (bool?)(i < 10)));
        var (entry, exit) = PitLaneExtents.Of(samples);
        Assert.Null(entry);
        Assert.Equal(0.10, exit);
    }

    [Fact]
    public void An_in_lap_has_only_the_entry()
    {
        var samples = Enumerable.Range(0, 50).Select(i => ((double?)i / 100d, (bool?)(i >= 40)));
        var (entry, exit) = PitLaneExtents.Of(samples);
        Assert.Equal(0.40, entry);
        Assert.Null(exit);
    }
}
