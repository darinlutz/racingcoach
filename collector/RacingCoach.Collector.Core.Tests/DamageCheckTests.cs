using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

/// <summary>What the accelerations suggest, shown only as far as iRacing says the car is damaged.</summary>
public class DamageCheckTests
{
    private const int Optional = DamageCheck.OptionalRepairBit, Mandatory = DamageCheck.MandatoryRepairBit, PitLimiter = 0x10;
    private static readonly CarDamageAreas Clear = new(false, false, false, false, false);

    private static ImpactDamageState Hit(DamageZone zone, int severity, double at = 100) =>
        new(new Dictionary<DamageZone, int> { [zone] = severity }, new ImpactHit(zone, severity, 8, at));

    [Fact]
    public void AHardHitIRacingSaysDidNoDamageIsNeverShown()
    {
        var check = new DamageCheck();
        var answers = new List<bool>();
        check.Checked += (_, damaged) => answers.Add(damaged);
        foreach (var t in new[] { 100.0, 101, 102.9, 103.1, 200 })
        {
            check.Update(t, Hit(DamageZone.Front, 6), PitLimiter, 0, null);
            Assert.False(check.Result().Impacts.Any);
            Assert.False(check.Result().Reported);
        }
        Assert.Equal([false], answers);
        // Damage later, from a hit elsewhere: only that one
        var both = new ImpactDamageState(new Dictionary<DamageZone, int> { [DamageZone.Front] = 6, [DamageZone.Rear] = 3 }, new ImpactHit(DamageZone.Rear, 3, 4, 300));
        check.Update(300.2, both, Optional, 0, null);
        Assert.Equal("rear", check.Result().Impacts.Location);
        Assert.Equal(3, check.Result().Impacts.Severity);
        Assert.True(check.Result().Reported);
        Assert.Equal([false, true], answers);
    }

    [Theory]
    [InlineData(Optional, 0u)]
    [InlineData(Mandatory, 0u)]
    [InlineData(0, DamageCheck.RepairFlagBit)]
    public void AHitIRacingReportsIsShownAndStaysUntilRepaired(int warnings, uint flags)
    {
        var check = new DamageCheck();
        check.Update(100, Hit(DamageZone.RearLeft, 5), 0, 0, null);
        check.Update(101, Hit(DamageZone.RearLeft, 5), warnings, flags, null);
        check.Update(900, Hit(DamageZone.RearLeft, 5), warnings, flags, null);
        Assert.Equal("rearLeft", check.Result().Impacts.Location);
        Assert.Equal(5, check.Result().Impacts.Severity);
        check.Update(901, ImpactDamageState.None, 0, 0, null);
        Assert.False(check.Result().Impacts.Any);
        Assert.False(check.Result().Reported);
    }

    [Fact]
    public void WhereIRacingSaysWins()
    {
        var check = new DamageCheck();
        // Measured at the front, but iRacing says the rear: the rear, as bad as the hit was
        check.Update(100, Hit(DamageZone.Front, 8), Optional, 0, Clear with { Rear = true });
        Assert.Equal(("rear", 8), (check.Result().Impacts.Location, check.Result().Impacts.Severity));
        Assert.Null(check.Result().Areas);
        // A corner is part of it
        check.Reset();
        check.Update(100, Hit(DamageZone.RearRight, 2), Optional, 0, Clear with { Rear = true });
        Assert.Equal("rearRight", check.Result().Impacts.Location);
    }

    [Theory]
    [InlineData(Optional, 4)]
    [InlineData(Mandatory, 7)]
    public void AnAreaWithNoHitMeasured(int warnings, int severity)
    {
        var check = new DamageCheck();
        check.Update(100, ImpactDamageState.None, warnings, 0, Clear with { Front = true });
        Assert.Equal(("front", severity), (check.Result().Impacts.Location, check.Result().Impacts.Severity));
    }

    [Fact]
    public void RepairsWithNoHitAndNoArea()
    {
        var check = new DamageCheck();
        check.Update(100, ImpactDamageState.None, Optional, 0, null); // a cone: the spotter says no damage
        Assert.False(check.Result().Reported);
        check.Update(101, ImpactDamageState.None, Mandatory, 0, null);
        Assert.True(check.Result().Reported);
        Assert.False(check.Result().Impacts.Any);
        Assert.True(new CarDamageReading(0, 0, null, ImpactDamageState.None, true).Damaged);
    }

    [Fact]
    public void WithoutIRacingsWordTheEstimateStands()
    {
        var check = new DamageCheck();
        check.Update(100, Hit(DamageZone.Left, 4), null, null, null);
        Assert.Equal("left", check.Result().Impacts.Location);
        Assert.Null(check.Result().Reported);
    }
}
