using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class CarDamageTests
{
    [Fact]
    public void IRacingGivesRepairTimesWithoutAreas()
    {
        var reading = CarDamage.FromIRacing(23.44f, 8f, replayPlaying: false)!;
        Assert.Equal(23.4, reading.RepairSeconds);
        Assert.Equal(8, reading.OptionalRepairSeconds);
        Assert.Null(reading.Areas);
        Assert.True(reading.Damaged);
    }

    [Fact]
    public void NoRepairsIsUndamaged()
    {
        var reading = CarDamage.FromIRacing(0f, 0.01f, replayPlaying: false)!;
        Assert.Equal(0, reading.RepairSeconds);
        Assert.Equal(0, reading.OptionalRepairSeconds);
        Assert.False(reading.Damaged);
    }

    [Fact]
    public void UnknownWithoutTheVariablesOrInAReplay()
    {
        Assert.Null(CarDamage.FromIRacing(null, null, replayPlaying: false));
        Assert.Null(CarDamage.FromIRacing(10f, 0f, replayPlaying: true));
        Assert.Null(CarDamage.FromIRacing(float.NaN, null, replayPlaying: false)!.RepairSeconds);
    }

    [Fact]
    public void AccAreasAreDamagedAboveZero()
    {
        var reading = CarDamage.FromAcc(new AccCarDamage(0, 3.5f, 0, 1.2f, 0));
        Assert.Equal(new CarDamageAreas(false, true, false, true, false), reading.Areas);
        Assert.True(reading.Damaged);
        Assert.False(CarDamage.FromAcc(new AccCarDamage(0, 0, 0, 0, float.NaN)).Damaged);
    }
}
