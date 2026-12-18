using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class FocusTimerTests
{
    [Fact]
    public void ComparesCompletePassesAcrossFinishWithFastest()
    {
        var timer = new FocusTimer();
        string Pass(double time, double duration)
        {
            timer.Observe(null, null, .98, .02);
            timer.Observe(.98, time, .98, .02);
            timer.Observe(0, time + duration / 2, .98, .02);
            timer.Observe(.02, time + duration, .98, .02);
            timer.Observe(.03, time + duration + .1, .98, .02);
            return timer.Display;
        }
        Assert.Equal("BEST", Pass(0, 1));
        Assert.Equal("+0.23 s", Pass(4, 1.234));
        Assert.Equal("+0.10 s", Pass(8, 1.1));
        Assert.Equal("BEST", Pass(12, .9));
        Assert.Equal("BEST", Pass(16, .9));
    }
}
