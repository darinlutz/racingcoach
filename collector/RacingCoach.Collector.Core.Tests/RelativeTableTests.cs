using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class RelativeTableTests
{
    private static readonly int[] Cars = [0, 1, 2, 3, 4, 5];

    [Fact]
    public void Cars_ahead_are_above_and_behind_below_nearest_to_the_driver()
    {
        //                  me    +1s    -2s    +3s   -0.5s  off
        float[] pcts = [0.50f, 0.51f, 0.48f, 0.53f, 0.495f, -1f];
        var rows = RelativeTable.Build(0, Cars, pcts, null, null, null, 100, 3, 3);
        Assert.Equal([3, 1, 0, 4, 2], rows.Select(r => r.CarIdx));
        Assert.True(rows[2].IsPlayer);
        Assert.Equal(3, rows[0].GapSeconds, 3);
        Assert.Equal(-0.5, rows[3].GapSeconds, 3);
    }

    [Fact]
    public void Only_the_nearest_rows_each_side_are_kept()
    {
        float[] pcts = [0.50f, 0.51f, 0.48f, 0.53f, 0.495f];
        var rows = RelativeTable.Build(0, Cars, pcts, null, null, null, 100, 1, 1);
        Assert.Equal([1, 0, 4], rows.Select(r => r.CarIdx));
    }

    [Fact]
    public void A_car_just_over_the_line_is_close_not_a_lap_away()
    {
        float[] pcts = [0.99f, 0.01f, 0.97f];
        var rows = RelativeTable.Build(0, [0, 1, 2], pcts, null, [5, 6, 5], null, 100, 3, 3);
        var ahead = rows.Single(r => r.CarIdx == 1);
        Assert.Equal(2, ahead.GapSeconds, 3);
        Assert.Equal(0, ahead.LapDelta);
    }

    [Fact]
    public void Laps_up_and_down_are_told_apart_from_the_road_gap()
    {
        float[] pcts = [0.50f, 0.52f, 0.45f];
        int[] laps = [5, 6, 4];
        var rows = RelativeTable.Build(0, [0, 1, 2], pcts, null, laps, null, 100, 3, 3);
        Assert.Equal(1, rows.Single(r => r.CarIdx == 1).LapDelta);
        Assert.Equal(-1, rows.Single(r => r.CarIdx == 2).LapDelta);
    }

    [Fact]
    public void Estimated_times_are_used_when_given_and_wrapped_round_the_lap()
    {
        float[] pcts = [0.98f, 0.02f];
        float[] est = [98f, 1.5f];
        var rows = RelativeTable.Build(0, [0, 1], pcts, est, null, [false, true], 100, 3, 3);
        var other = rows.Single(r => r.CarIdx == 1);
        Assert.Equal(3.5, other.GapSeconds, 3);
        Assert.True(other.OnPitRoad);
    }

    [Fact]
    public void Nothing_without_the_drivers_position_or_a_lap_time()
    {
        Assert.Empty(RelativeTable.Build(0, Cars, [-1f, 0.5f], null, null, null, 100, 3, 3));
        Assert.Empty(RelativeTable.Build(0, Cars, [0.5f, 0.5f], null, null, null, 0, 3, 3));
    }

    [Fact]
    public void The_reference_lap_prefers_best_then_last_then_the_estimate()
    {
        Assert.Equal(90.5, RelativeTable.ReferenceLap(90.5, 91, 95));
        Assert.Equal(91, RelativeTable.ReferenceLap(-1, 91, 95));
        Assert.Equal(95, RelativeTable.ReferenceLap(null, 0, 95));
        Assert.Null(RelativeTable.ReferenceLap(null, null, null));
    }
}
