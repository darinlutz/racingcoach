using System.Text.Json;
using RacingCoach.Collector.Simulators;
using static RacingCoach.Collector.Simulators.TargetLapAdjustment;

namespace RacingCoach.Collector.Core.Tests;

public class TelemetryAdjusterTests
{
    private readonly List<TargetLapAdjustment> _applied = [];
    private readonly List<(string Text, bool Error)> _log = [];
    private readonly List<AdjustmentChange> _changes = [];
    private TargetLapAdjustment? _failing;

    private TelemetryAdjuster At(TargetLapAdjustment profile)
    {
        var adjuster = new TelemetryAdjuster(p =>
        {
            if (p == _failing)
                throw new InvalidOperationException("no");
            _applied.Add(p);
        }, (text, error) => _log.Add((text, error)));
        adjuster.Start(profile);
        _applied.Clear();
        _log.Clear();
        adjuster.Changed += _changes.Add;
        return adjuster;
    }

    private static void Turn(TelemetryAdjuster adjuster, int detents)
    {
        for (var i = 0; i < Math.Abs(detents); i++)
            _ = detents > 0 ? adjuster.Increase(AdjustmentSource.RotaryEncoder) : adjuster.Decrease(AdjustmentSource.RotaryEncoder);
    }

    /// <summary>The driver's list: the names, their order and how far each is from Target.</summary>
    [Fact]
    public void The_ten_profiles_in_order()
    {
        Assert.Equal(
            ["Wet -25", "Cold 1 -20", "Cold 2 -15", "Warm 1 -10", "Warm 2 -5", "Target ", "Push 1 +5", "Push 2 +10", "Push + +15", "Push + 2 +20"],
            Enum.GetValues<TargetLapAdjustment>().Select(p => $"{TelemetryAdjuster.Name(p)} {TargetLapShift.DistanceText(p)}"));
        Assert.Equal(Enumerable.Range(0, TelemetryAdjuster.Count), Enum.GetValues<TargetLapAdjustment>().Select(p => (int)p));
        Assert.Equal(Target, new TelemetryAdjuster(_ => { }, (_, _) => { }).Current);
    }

    [Theory]
    [InlineData(Wet, 1, Cold1)]
    [InlineData(Cold1, 1, Cold2)]
    [InlineData(Cold2, 1, Warm1)]
    [InlineData(Warm1, 1, Warm2)]
    [InlineData(Warm2, 1, Target)]
    [InlineData(Target, 1, Push1)]
    [InlineData(Push1, 1, Push2)]
    [InlineData(Push2, 1, PushPlus)]
    [InlineData(PushPlus, 1, PushPlus2)]
    [InlineData(PushPlus2, 1, PushPlus2)]
    [InlineData(PushPlus2, -1, PushPlus)]
    [InlineData(Target, -1, Warm2)]
    [InlineData(Cold1, -1, Wet)]
    [InlineData(Wet, -1, Wet)]
    [InlineData(Wet, 9, PushPlus2)]
    [InlineData(Target, 20, PushPlus2)]
    [InlineData(Target, -20, Wet)]
    public void Turns_one_profile_per_detent_and_stops_at_the_ends(TargetLapAdjustment from, int detents, TargetLapAdjustment to)
    {
        var adjuster = At(from);
        Turn(adjuster, detents);
        Assert.Equal(to, adjuster.Current);
        // Each profile on the way applied and told once, in order, and nothing more at the end
        var steps = Math.Abs((int)to - (int)from);
        var expected = Enumerable.Range(1, steps).Select(i => from + i * Math.Sign(detents)).ToList();
        Assert.Equal(expected, _applied);
        Assert.Equal(expected, _changes.Select(c => c.Current));
    }

    [Fact]
    public void Reset_goes_back_to_Target()
    {
        var adjuster = At(PushPlus);
        Assert.Equal(AdjustmentOutcome.Changed, adjuster.Reset());
        Assert.Equal(Target, adjuster.Current);
        Assert.Equal(AdjustmentSource.Reset, adjuster.State.Source);
        Assert.Equal(AdjustmentOutcome.Unchanged, adjuster.Reset());
        Assert.Single(_applied);
    }

    [Fact]
    public void The_encoder_carries_on_from_a_profile_picked_directly()
    {
        var adjuster = At(Cold1);
        adjuster.Select(Push2, AdjustmentSource.CollectorUI);
        Assert.Equal(Push2, adjuster.Current);
        Turn(adjuster, 1);
        Assert.Equal(PushPlus, adjuster.Current);
        adjuster.Select(Warm1, AdjustmentSource.CollectorUI);
        Turn(adjuster, -1);
        Assert.Equal(Cold2, adjuster.Current);
    }

    [Fact]
    public void Quick_turns_back_and_forth_lose_nothing()
    {
        var adjuster = At(Target);
        for (var i = 0; i < 500; i++)
        {
            Turn(adjuster, 1);
            Turn(adjuster, -1);
        }
        Assert.Equal(Target, adjuster.Current);
        Assert.Equal(1000, _changes.Count);
        Assert.Equal(Enumerable.Range(0, 1000).Select(i => i % 2 == 0 ? Push1 : Target), _applied);
    }

    [Fact]
    public void A_change_says_what_happened()
    {
        var at = new DateTimeOffset(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var adjuster = new TelemetryAdjuster(_ => { }, (text, error) => _log.Add((text, error)), new FixedTime(at));
        adjuster.Changed += _changes.Add;
        Turn(adjuster, 1);
        Turn(adjuster, -1);
        Assert.Equal(new AdjustmentChange(1, Target, Push1, AdjustmentSource.RotaryEncoder, at), _changes[0]);
        Assert.Equal((6, "increase"), (_changes[0].Index, _changes[0].Direction));
        Assert.Equal((5, "decrease"), (_changes[1].Index, _changes[1].Direction));
        Assert.Equal(("[TelemetryAdjuster] Target (5) -> Push 1 (6), rotaryEncoder", false), _log[0]);
        Assert.Equal(["rotaryEncoder", "collectorUI", "webUI", "reset", "startup"],
            Enum.GetValues<AdjustmentSource>().Select(TelemetryAdjuster.WireName));
    }

    [Fact]
    public void A_profile_that_cant_be_applied_isnt_on()
    {
        var adjuster = At(Target);
        _failing = Push1;
        Assert.Equal(AdjustmentOutcome.Failed, adjuster.Increase(AdjustmentSource.RotaryEncoder));
        Assert.Equal(Target, adjuster.Current);
        Assert.Empty(_changes);
        Assert.Equal([Target], _applied); // put back
        Assert.True(Assert.Single(_log).Error);
        _failing = null;
        Assert.Equal(AdjustmentOutcome.Changed, adjuster.Increase(AdjustmentSource.RotaryEncoder));
        Assert.Equal(Push1, adjuster.Current);
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(10)]
    public void A_profile_that_doesnt_exist_is_refused(int profile)
    {
        var adjuster = At(Target);
        Assert.Equal(AdjustmentOutcome.Failed, adjuster.Select((TargetLapAdjustment)profile, AdjustmentSource.WebUI));
        Assert.Equal(Target, adjuster.Current);
        Assert.Empty(_applied);
        Assert.True(Assert.Single(_log).Error);
    }

    [Fact]
    public void A_handler_that_fails_stops_neither_the_change_nor_the_others()
    {
        var adjuster = new TelemetryAdjuster(_ => { }, (text, error) => _log.Add((text, error)));
        adjuster.Changed += _ => throw new InvalidOperationException("window gone");
        adjuster.Changed += _changes.Add;
        Assert.Equal(AdjustmentOutcome.Changed, adjuster.Increase(AdjustmentSource.CollectorUI));
        Assert.Single(_changes);
        Assert.Contains(_log, l => l.Error && l.Text.Contains("window gone"));
    }

    [Fact]
    public async Task Changes_from_several_threads_happen_one_at_a_time_and_in_order()
    {
        var applied = new List<TargetLapAdjustment>();
        var inside = 0;
        var overlapped = false;
        var adjuster = new TelemetryAdjuster(p =>
        {
            overlapped |= Interlocked.Increment(ref inside) != 1;
            applied.Add(p);
            Interlocked.Decrement(ref inside);
        }, (_, _) => { });
        adjuster.Changed += _changes.Add;
        await Task.WhenAll(
            Task.Run(() => { for (var i = 0; i < 5000; i++) adjuster.Increase(AdjustmentSource.RotaryEncoder); }),
            Task.Run(() => { for (var i = 0; i < 5000; i++) adjuster.Decrease(AdjustmentSource.CollectorUI); }),
            Task.Run(() => { for (var i = 0; i < 5000; i++) adjuster.Select(Target, AdjustmentSource.Reset); }));
        Assert.False(overlapped);
        Assert.Equal(applied, _changes.Select(c => c.Current));
        Assert.Equal(Enumerable.Range(1, _changes.Count).Select(i => (long)i), _changes.Select(c => c.Sequence));
        Assert.All(_changes.Zip(_changes.Skip(1)), pair => Assert.Equal(pair.First.Current, pair.Second.Previous));
        Assert.Equal(_changes[^1].Current, adjuster.Current);
    }

    // ---- collector.json ----

    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    [Theory]
    [InlineData("{}", Target, false)]
    [InlineData("""{"startup":"target","lastProfile":"Push"}""", Target, false)]
    [InlineData("""{"startup":"last","lastProfile":"PushPlus"}""", PushPlus, false)]
    [InlineData("""{"startup":"last"}""", Target, false)]
    [InlineData("""{"startup":"last","lastProfile":"PushPlus2"}""", PushPlus2, false)]
    // Saved by 1.154.0, by the same distance
    [InlineData("""{"startup":"last","lastProfile":"Cold"}""", Cold1, false)]
    [InlineData("""{"startup":"last","lastProfile":"Warm"}""", Warm1, false)]
    [InlineData("""{"startup":"last","lastProfile":"Push"}""", Push2, false)]
    [InlineData("""{"startup":"cold","lastProfile":"Push2"}""", Cold1, false)]
    [InlineData("""{"startup":"last","lastProfile":"Turbo"}""", Target, true)]
    [InlineData("""{"startup":"last","lastProfile":"12"}""", Target, true)]
    [InlineData("""{"startup":"whenever"}""", Target, true)]
    public void Starts_in_the_saved_profile(string saved, TargetLapAdjustment expected, bool error)
    {
        var settings = JsonSerializer.Deserialize<TelemetryAdjusterSettings>(saved, Json)!;
        Assert.Equal(expected, settings.StartingProfile((text, isError) => _log.Add((text, isError))));
        Assert.Equal(error, _log.Any(l => l.Error));
    }

    [Fact]
    public void A_restart_carries_on_from_the_last_profile_without_calling_it_a_change_by_the_driver()
    {
        var first = At(Target);
        Turn(first, 3);
        var saved = JsonSerializer.Serialize(new TelemetryAdjusterSettings { Startup = TelemetryAdjusterSettings.StartLast, LastProfile = first.Current.ToString() }, Json);

        var second = new TelemetryAdjuster(_ => { }, (_, _) => { });
        second.Start(JsonSerializer.Deserialize<TelemetryAdjusterSettings>(saved, Json)!.StartingProfile((_, _) => { }));
        Assert.Equal(PushPlus, second.Current);
        Assert.Equal((AdjustmentSource.Startup, null, null), (second.State.Source, second.State.Previous, second.State.Direction));
        Turn(second, -1);
        Assert.Equal(Push2, second.Current);
    }

    private sealed class FixedTime(DateTimeOffset at) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => at;
    }
}
