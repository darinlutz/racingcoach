using RacingCoach.Collector;
using SVappsLAB.iRacingTelemetrySDK;
using Xunit;

namespace RacingCoach.Collector.Tests;

public sealed class PitStallTiresTests
{
    private static TelemetryData Sample(double time, bool inStall, float speed, float wear = 0.9f) => new()
    {
        SessionTime = time,
        SessionNum = 2,
        PlayerCarInPitStall = inStall,
        IsOnTrack = true,
        Speed = speed,
        LFtempCL = 80, LFtempCM = 82, LFtempCR = 85,
        RFtempCL = 84, RFtempCM = 81, RFtempCR = 79,
        LRtempCL = 75, LRtempCM = 76, LRtempCR = 78,
        RRtempCL = 77, RRtempCM = 75, RRtempCR = 74,
        LFwearL = wear, LFwearM = wear, LFwearR = wear,
        RFwearL = wear, RFwearM = wear, RFwearR = wear,
        LRwearL = wear, LRwearM = wear, LRwearR = wear,
        RRwearL = wear, RRwearM = wear, RRwearR = wear,
    };

    private static List<(int Session, TireReading Reading)> Run(IEnumerable<TelemetryData> samples)
    {
        var readings = new List<(int, TireReading)>();
        var tires = new PitStallTires((session, reading) => readings.Add((session, reading)));
        foreach (var sample in samples)
            tires.OnSample(sample);
        return readings;
    }

    [Fact]
    public void Driving_into_the_stall_takes_one_reading_a_second_later()
    {
        var samples = new List<TelemetryData>();
        for (var t = 0.0; t < 10; t += 0.5)
            samples.Add(Sample(t, inStall: false, speed: 20));
        for (var t = 10.0; t < 20; t += 0.25)
            samples.Add(Sample(t, inStall: true, speed: 0, wear: 0.8765f));

        var readings = Run(samples);

        var (session, reading) = Assert.Single(readings);
        Assert.Equal(2, session);
        Assert.Equal([80.0, 82.0, 85.0], reading.Lf.TempC);
        Assert.Equal([0.8765, 0.8765, 0.8765], reading.Rr.Wear);
    }

    [Fact]
    public void Getting_in_the_car_in_the_stall_takes_no_reading()
    {
        var samples = Enumerable.Range(0, 40).Select(i => Sample(i * 0.25, inStall: true, speed: 0));
        Assert.Empty(Run(samples));
    }

    [Fact]
    public void Each_stop_after_driving_gives_its_own_reading()
    {
        var samples = new List<TelemetryData>();
        var t = 0.0;
        for (var stop = 0; stop < 2; stop++)
        {
            for (var i = 0; i < 20; i++, t += 0.5)
                samples.Add(Sample(t, inStall: false, speed: 30));
            for (var i = 0; i < 20; i++, t += 0.5)
                samples.Add(Sample(t, inStall: true, speed: 0));
        }
        Assert.Equal(2, Run(samples).Count);
    }

    [Fact]
    public void Missing_wear_gives_no_reading()
    {
        var sample = Sample(0, inStall: true, speed: 0) with { LFwearM = null };
        Assert.Null(PitStallTires.Read(sample));
    }
}
