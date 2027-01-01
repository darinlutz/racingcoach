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

    [Fact]
    public void The_profiles_keep_their_places()
    {
        Assert.Equal([Cold, Warm, Target, Push, PushPlus], Enum.GetValues<TargetLapAdjustment>());
        Assert.Equal([0, 1, 2, 3, 4], Enum.GetValues<TargetLapAdjustment>().Select(p => (int)p));
        Assert.Equal(Target, new TelemetryAdjuster(_ => { }, (_, _) => { }).Current);
    }

    [Theory]
    [InlineData(Cold, 1, Warm)]
    [InlineData(Warm, 1, Target)]
    [InlineData(Target, 1, Push)]
    [InlineData(Push, 1, PushPlus)]
    [InlineData(PushPlus, 1, PushPlus)]
    [InlineData(PushPlus, -1, Push)]
    [InlineData(Push, -1, Target)]
    [InlineData(Target, -1, Warm)]
    [InlineData(Warm, -1, Cold)]
    [InlineData(Cold, -1, Cold)]
    [InlineData(Target, 20, PushPlus)]
    [InlineData(Target, -20, Cold)]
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
        var adjuster = At(Cold);
        adjuster.Select(Push, AdjustmentSource.DirectHotkey);
        Assert.Equal(Push, adjuster.Current);
        Turn(adjuster, 1);
        Assert.Equal(PushPlus, adjuster.Current);
        adjuster.Select(Warm, AdjustmentSource.CollectorUI);
        Turn(adjuster, -1);
        Assert.Equal(Cold, adjuster.Current);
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
        Assert.Equal(Enumerable.Range(0, 1000).Select(i => i % 2 == 0 ? Push : Target), _applied);
    }

    [Fact]
    public void A_change_says_what_happened()
    {
        var at = new DateTimeOffset(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);
        var adjuster = new TelemetryAdjuster(_ => { }, (text, error) => _log.Add((text, error)), new FixedTime(at));
        adjuster.Changed += _changes.Add;
        Turn(adjuster, 1);
        Turn(adjuster, -1);
        Assert.Equal(new AdjustmentChange(1, Target, Push, AdjustmentSource.RotaryEncoder, at), _changes[0]);
        Assert.Equal((3, "increase"), (_changes[0].Index, _changes[0].Direction));
        Assert.Equal((2, "decrease"), (_changes[1].Index, _changes[1].Direction));
        Assert.Equal(("[TelemetryAdjuster] Target (2) -> Push (3), rotaryEncoder", false), _log[0]);
        Assert.Equal(["rotaryEncoder", "directHotkey", "collectorUI", "webUI", "reset", "startup"],
            Enum.GetValues<AdjustmentSource>().Select(TelemetryAdjuster.WireName));
    }

    [Fact]
    public void A_profile_that_cant_be_applied_isnt_on()
    {
        var adjuster = At(Target);
        _failing = Push;
        Assert.Equal(AdjustmentOutcome.Failed, adjuster.Increase(AdjustmentSource.RotaryEncoder));
        Assert.Equal(Target, adjuster.Current);
        Assert.Empty(_changes);
        Assert.Equal([Target], _applied); // put back
        Assert.True(Assert.Single(_log).Error);
        _failing = null;
        Assert.Equal(AdjustmentOutcome.Changed, adjuster.Increase(AdjustmentSource.RotaryEncoder));
        Assert.Equal(Push, adjuster.Current);
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(5)]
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
            Task.Run(() => { for (var i = 0; i < 5000; i++) adjuster.Select(Target, AdjustmentSource.DirectHotkey); }));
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
    [InlineData("""{"startup":"cold","lastProfile":"Push"}""", Cold, false)]
    [InlineData("""{"startup":"last","lastProfile":"Turbo"}""", Target, true)]
    [InlineData("""{"startup":"last","lastProfile":"9"}""", Target, true)]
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
        Turn(first, 2);
        var saved = JsonSerializer.Serialize(new TelemetryAdjusterSettings { Startup = TelemetryAdjusterSettings.StartLast, LastProfile = first.Current.ToString() }, Json);

        var second = new TelemetryAdjuster(_ => { }, (_, _) => { });
        second.Start(JsonSerializer.Deserialize<TelemetryAdjusterSettings>(saved, Json)!.StartingProfile((_, _) => { }));
        Assert.Equal(PushPlus, second.Current);
        Assert.Equal((AdjustmentSource.Startup, null, null), (second.State.Source, second.State.Previous, second.State.Direction));
        Turn(second, -1);
        Assert.Equal(Push, second.Current);
    }

    private sealed class FixedTime(DateTimeOffset at) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => at;
    }
}
