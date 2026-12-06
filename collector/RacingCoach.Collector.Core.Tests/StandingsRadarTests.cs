using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class StandingsTableTests
{
    private static readonly StandingsCar[] Cars =
    [
        new(0, "GT3", "#ffda59", 2000), new(1, "GT3", "#ffda59", 2500), new(2, "GT3", "#ffda59", 1500),
        new(3, "GT4", "#33ceff", 1800), new(4, "GT4", "#33ceff", 1200),
    ];

    [Fact]
    public void ClassesInClassOrderWithTheDriversFirst()
    {
        // car 3 (GT4) leads overall in this made-up order; the driver (car 2) is in GT3
        int[] classPos = [2, 1, 3, 1, 2];
        int[] pos = [3, 2, 5, 1, 4];
        float[] f2 = [5f, 2f, 9f, 0f, 7f];
        int[] laps = [10, 10, 10, 10, 10];
        var table = StandingsTable.Build(2, Cars, classPos, pos, f2, laps, null, null, null, true, 10, 3);
        Assert.Equal(["GT3", "GT4"], table.Select(c => c.Name));
        var gt3 = table[0];
        Assert.True(gt3.IsPlayersClass);
        Assert.Equal([1, 0, 2], gt3.Rows.Select(r => r.CarIdx));
        Assert.Null(gt3.Rows[0].GapSeconds);
        Assert.Equal(3, gt3.Rows[1].GapSeconds!.Value, 3);
        Assert.Equal(7, gt3.Rows[2].GapSeconds!.Value, 3);
        Assert.True(gt3.Rows[2].IsPlayer);
        Assert.NotNull(gt3.StrengthOfField);
    }

    [Fact]
    public void PracticeGapsAreBestLaps()
    {
        int[] classPos = [1, 2, 0, 1, 2];
        float[] best = [90f, 90.5f, -1f, 95f, 96f];
        var table = StandingsTable.Build(0, Cars, classPos, null, null, null, best, null, null, false, 10, 0);
        Assert.Single(table);
        Assert.Equal(0.5, table[0].Rows[1].GapSeconds!.Value, 3);
        // no time yet: last, with no place
        Assert.Null(table[0].Rows[2].ClassPosition);
    }

    [Fact]
    public void TheDriverFurtherDownShowsTheTopAndTheCarsAround()
    {
        var cars = Enumerable.Range(0, 20).Select(i => new StandingsCar(i, "GT3", null, 2000)).ToList();
        var classPos = Enumerable.Range(1, 20).ToArray();
        var table = StandingsTable.Build(15, cars, classPos, null, null, null, null, null, null, true, 8, 3);
        var rows = table[0].Rows.Select(r => r.CarIdx).ToList();
        Assert.Equal(8, rows.Count);
        Assert.Equal([0, 1, 2], rows.Take(3));
        Assert.Contains(15, rows);
        Assert.Equal(3, table[0].GapBefore);
    }

    [Fact]
    public void LapsEstimatedForATimedRace() =>
        Assert.Equal(25.4, StandingsTable.EstimatedLaps(12, 0.2, 1200, 90.9)!.Value, 1);
}

public class RadarPictureTests
{
    [Fact]
    public void CarsInRangeAheadAndBehindTheShortWayRound()
    {
        // a 5,000 m lap: car 1 is 20 m ahead, car 2 30 m behind across the line, car 3 too far
        float[] pcts = [0.002f, 0.006f, 0.9964f, 0.5f];
        var view = RadarPicture.Build(0, [0, 1, 2, 3], pcts, null, 5000, 1, 40);
        Assert.Equal([1, 2], view.Cars.Select(c => c.CarIdx));
        Assert.Equal(20, view.Cars[0].MetersAhead, 1);
        Assert.Equal(-28, view.Cars[1].MetersAhead, 1);
        Assert.All(view.Cars, c => Assert.Equal(RadarSide.InLine, c.Side));
    }

    [Fact]
    public void TheSpotterPutsOverlappingCarsBeside()
    {
        float[] pcts = [0.5f, 0.5004f, 0.4998f, 0.51f];
        var view = RadarPicture.Build(0, [1, 2, 3], pcts, null, 5000, 4, 60);
        Assert.True(view.CarLeft);
        Assert.True(view.CarRight);
        Assert.Equal(RadarSide.Left, view.Cars.Single(c => c.CarIdx == 2).Side); // the nearest first
        Assert.Equal(RadarSide.Right, view.Cars.Single(c => c.CarIdx == 1).Side);
        Assert.Equal(RadarSide.InLine, view.Cars.Single(c => c.CarIdx == 3).Side);
    }

    [Fact]
    public void PitRoadCarsLeftOutUnlessTheDriverIsThere()
    {
        float[] pcts = [0.5f, 0.501f];
        Assert.Empty(RadarPicture.Build(0, [1], pcts, [false, true], 5000, 1, 40).Cars);
        Assert.Single(RadarPicture.Build(0, [1], pcts, [true, true], 5000, 1, 40).Cars);
    }
}
