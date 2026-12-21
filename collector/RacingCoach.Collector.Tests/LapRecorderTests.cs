using SVappsLAB.iRacingTelemetrySDK;
using static RacingCoach.Collector.Tests.SyntheticTelemetry;

namespace RacingCoach.Collector.Tests;

/// <summary>The out lap, a lap cut off at the line (Lone Qualify's checkered flag) and the flags shown during a lap.</summary>
public sealed class LapRecorderTests
{
    private const int Lap = (int)(LapSeconds * Hz);

    private static (List<CompletedLap> Laps, List<string> Discarded) Record(IEnumerable<TelemetryData> samples, IReadOnlyList<double>? sectorStarts = null)
    {
        var laps = new List<CompletedLap>();
        var discarded = new List<string>();
        var recorder = new LapRecorder(laps.Add, discarded.Add);
        if (sectorStarts is not null)
            recorder.Session = new SessionContext("Track", "Car", "Driver", 1, 1, new Dictionary<int, string>(), SectorStarts: sectorStarts);
        foreach (var sample in samples)
            recorder.OnSample(sample);
        return (laps, discarded);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(-1f)]
    [InlineData(0.999f)]
    public void Official_finish_before_distance_reset_saves_once_and_starts_the_next_lap(float? delayedPosition)
    {
        var recovered = new List<string>();
        var laps = new List<CompletedLap>();
        var recorder = new LapRecorder(laps.Add, reason => Assert.Fail(reason), recovered.Add);
        for (var tick = 0; tick <= 2 * Lap + 35; tick++)
        {
            var sample = Sample(tick);
            recorder.OnSample(sample with
            {
                LapDistPct = tick is >= Lap + 30 and < Lap + 38 ? delayedPosition : sample.LapDistPct,
                LapLastLapTime = tick >= Lap + 33 ? 20f : 21f,
            });
        }
        Assert.Single(recovered);
        Assert.Equal([1, 2], laps.Select(lap => lap.LapNumber));
        Assert.All(laps, lap => Assert.Equal(20, lap.LapTimeSeconds, 3));
    }

    [Theory]
    [InlineData(1, 20f)]
    [InlineData(3, 20f)]
    [InlineData(2, 21f)]
    [InlineData(2, 12f)]
    public void A_stuck_position_requires_one_lap_advance_and_a_new_matching_time(int counter, float official)
    {
        var samples = Enumerable.Range(0, Lap + 40).Select(tick => tick < Lap + 30
            ? Sample(tick) with { LapLastLapTime = 21f }
            : Sample(tick) with { Lap = counter, LapDistPct = 0.999f, LapLastLapTime = official });
        Assert.Empty(Record(samples).Laps);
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
        Assert.NotNull(laps[0].PitLaneEntryPct);
        Assert.NotNull(laps[0].PitLaneExitPct);
        Assert.InRange(laps[0].PitLaneEntryPct!.Value, 0.55, 0.65);
        Assert.InRange(laps[0].PitLaneExitPct!.Value, 0.63, 0.73);
        Assert.Null(laps[1].PitLaneEntryPct);
        Assert.Null(laps[1].PitLaneExitPct);
    }

    [Fact]
    public void A_lap_records_a_blue_flag()
    {
        var samples = Enumerable.Range(0, Lap + 40).Select(t => Sample(t) with
        {
            SessionFlags = t is >= 300 and < 400 ? (SessionFlags)0x20 : (SessionFlags)0,
        });
        var (laps, _) = Record(samples);
        Assert.Equal(["blue"], Assert.Single(laps).Flags);
    }

    [Fact]
    public void A_lap_records_each_sector_time()
    {
        // The synthetic car goes round at a steady pace: 20 s a lap
        var starts = SectorTimes.Starts([0, 0.25, 0.6])!;
        var (laps, _) = Record(Enumerable.Range(0, 2 * Lap + 40).Select(t => Sample(t)), starts);

        Assert.Equal(2, laps.Count);
        Assert.All(laps, lap =>
        {
            Assert.NotNull(lap.SectorTimes);
            Assert.Equal(3, lap.SectorTimes!.Count);
            Assert.Equal(5.0, lap.SectorTimes[0]!.Value, 2);
            Assert.Equal(7.0, lap.SectorTimes[1]!.Value, 2);
            Assert.Equal(8.0, lap.SectorTimes[2]!.Value, 2);
            Assert.Equal(lap.LapTimeSeconds, lap.SectorTimes.Sum(t => t!.Value), 2);
        });
    }

    [Fact]
    public void The_out_lap_has_no_time_for_the_sectors_it_started_in()
    {
        // Moves off in the pit stall 25% of the way round the lap
        var starts = SectorTimes.Starts([0, 0.4, 0.7])!;
        var samples = Enumerable.Range(0, 900 + Lap + 10).Select(t => Sample(t, startOffsetTicks: 900) with { OnPitRoad = t < 300 });
        var (laps, _) = Record(samples, starts);

        Assert.True(laps[0].OutLap);
        Assert.Null(laps[0].SectorTimes![0]);
        Assert.Equal(6.0, laps[0].SectorTimes![1]!.Value, 2);
        Assert.Equal(6.0, laps[0].SectorTimes![2]!.Value, 2);
        Assert.All(laps[1].SectorTimes!, time => Assert.NotNull(time));
    }

    [Fact]
    public void No_sector_times_without_usable_sectors()
    {
        Assert.Null(SectorTimes.Starts(null));
        Assert.Null(SectorTimes.Starts([0]));
        Assert.Null(SectorTimes.Starts([0.1, 0.5]));
        Assert.Null(SectorTimes.Starts([0, 0.5, 0.4]));
        var (laps, _) = Record(Enumerable.Range(0, Lap + 40).Select(t => Sample(t)));
        Assert.Null(Assert.Single(laps).SectorTimes);
    }
}
