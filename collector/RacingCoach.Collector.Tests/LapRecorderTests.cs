using SVappsLAB.iRacingTelemetrySDK;
using static RacingCoach.Collector.Tests.SyntheticTelemetry;

namespace RacingCoach.Collector.Tests;

/// <summary>The out lap, a lap cut off at the line (Lone Qualify's checkered flag) and the flags shown during a lap.</summary>
public sealed class LapRecorderTests
{
    private const int Lap = (int)(LapSeconds * Hz);

    private static (List<CompletedLap> Laps, List<string> Discarded) Record(IEnumerable<TelemetryData> samples)
    {
        var laps = new List<CompletedLap>();
        var discarded = new List<string>();
        var recorder = new LapRecorder(laps.Add, discarded.Add);
        foreach (var sample in samples)
            recorder.OnSample(sample);
        return (laps, discarded);
    }

    [Fact]
    public void The_drive_out_of_the_pit_stall_is_an_out_lap()
    {
        // In the car on pit road, moving off; the line is 15 s away and pit road ends 5 s in
        var samples = Enumerable.Range(0, 900 + 2 * Lap + 10)
            .Select(t => Sample(t, startOffsetTicks: 900) with { OnPitRoad = t < 300 });
        var (laps, discarded) = Record(samples);

        Assert.Empty(discarded);
        Assert.Equal(3, laps.Count);
        Assert.True(laps[0].OutLap);
        Assert.True(laps[0].PitOut);
        Assert.True(laps[0].OnPitRoad);
        Assert.InRange(laps[0].LapTimeSeconds, 14.95, 15.0);
        Assert.All(laps.Skip(1), lap => Assert.False(lap.PitOut || lap.OutLap));
    }

    [Fact]
    public void No_out_lap_when_getting_in_the_car_on_track()
    {
        var (laps, _) = Record(Enumerable.Range(0, 900 + Lap + 10).Select(t => Sample(t, startOffsetTicks: 900)));
        Assert.Single(laps);
        Assert.False(laps[0].OutLap);
    }

    [Fact]
    public void No_out_lap_from_a_pit_stall_just_before_the_line()
    {
        // The line comes 0.5 s after moving off: too short for a lap, so the first lap starts at the line as before
        var samples = Enumerable.Range(0, 2 * Lap).Select(t => Sample(t) with { OnPitRoad = t < 20 });
        var (laps, _) = Record(samples);
        Assert.Single(laps);
        Assert.False(laps[0].OutLap);
    }

    // The car is taken away (IsOnTrack false) on the sample before the line, and iRacing's lap time changes after
    private static IEnumerable<TelemetryData> CutOffAtTheLine(int cutTick, float before, float after, int lapTimeTick) =>
        Enumerable.Range(0, cutTick + 300).Select(t => Sample(t) with
        {
            IsOnTrack = t < cutTick,
            LapLastLapTime = t >= lapTimeTick ? after : before,
            SessionFlags = t >= cutTick - 120 ? (SessionFlags)0x1 : (SessionFlags)0,
        });

    [Fact]
    public void A_lap_cut_off_at_the_line_is_saved_when_iRacing_counts_it()
    {
        var (laps, discarded) = Record(CutOffAtTheLine(Lap + 29, before: 21.5f, after: 20.0f, lapTimeTick: Lap + 33));

        Assert.Empty(discarded);
        var lap = Assert.Single(laps);
        Assert.Equal(20.0, lap.LapTimeSeconds, 3);
        Assert.Equal(["checkered"], lap.Flags);
    }

    [Fact]
    public void A_lap_cut_off_at_the_line_is_discarded_when_iRacing_never_counts_it()
    {
        var (laps, discarded) = Record(CutOffAtTheLine(Lap + 29, before: 21.5f, after: 21.5f, lapTimeTick: 0));
        Assert.Empty(laps);
        Assert.Equal(["Lap 1 not saved: left the car or watching a replay."], discarded);
    }

    [Fact]
    public void A_lap_cut_off_mid_lap_is_discarded_whatever_the_lap_time_does()
    {
        var (laps, discarded) = Record(CutOffAtTheLine(600, before: 21.5f, after: 20.0f, lapTimeTick: 610));
        Assert.Empty(laps);
        Assert.Single(discarded);
    }

    [Fact]
    public void A_lap_records_the_flags_shown_during_it()
    {
        var samples = Enumerable.Range(0, 2 * Lap + 40).Select(t => Sample(t) with
        {
            SessionFlags = t switch
            {
                >= 100 and < 200 => (SessionFlags)0x4,          // green
                >= 500 and < 520 => (SessionFlags)0x10000,      // black
                >= Lap + 100 and < Lap + 110 => (SessionFlags)0x2, // white
                _ => (SessionFlags)0,
            },
        });
        var (laps, _) = Record(samples);

        Assert.Equal(2, laps.Count);
        Assert.Equal(["green", "black"], laps[0].Flags);
        Assert.Equal(["white"], laps[1].Flags);
    }

    [Fact]
    public void A_pit_stop_lap_left_pit_road()
    {
        var samples = Enumerable.Range(0, 2 * Lap + 40).Select(t => Sample(t) with { OnPitRoad = t is >= 700 and < 800 });
        var (laps, _) = Record(samples);
        Assert.True(laps[0].PitOut);
        Assert.False(laps[0].OutLap);
        Assert.False(laps[1].PitOut);
    }
}
