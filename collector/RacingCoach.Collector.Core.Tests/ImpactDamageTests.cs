using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class ImpactDamageTests
{
    private const double Hz = 60;
    private const float G = (float)ImpactDamageEstimator.Gravity;

    // A stream of samples at 60 Hz; lat and lng in g, lat left positive unless the estimator learned otherwise
    private sealed class Drive
    {
        public readonly ImpactDamageEstimator Estimator = new();
        public int Tick;

        public ImpactDamageState Step(double latG, double longG, float speed = 50, float yawRate = 0, bool inPitStall = false, bool onTrack = true, bool replay = false)
        {
            var input = new ImpactInput(Tick++ / Hz, (float)latG * G, (float)longG * G, speed, yawRate, onTrack, inPitStall, replay);
            return Estimator.Update(input);
        }

        public ImpactDamageState Hold(double seconds, double latG = 0, double longG = 0, float speed = 50, float yawRate = 0)
        {
            ImpactDamageState state = Estimator.Current;
            for (var i = 0; i < seconds * Hz; i++)
                state = Step(latG, longG, speed, yawRate);
            return state;
        }

        // A hit: the change held for a few samples, then back to what it was
        public ImpactDamageState Hit(double latG, double longG, int samples = 3)
        {
            for (var i = 0; i < samples; i++)
                Step(latG, longG);
            return Hold(0.6);
        }
    }

    [Fact]
    public void HardDrivingIsNotDamage()
    {
        var drive = new Drive();
        drive.Hold(1);
        // Braking to 2.2 g in 0.25 s, held, then off
        for (var i = 1; i <= 15; i++) drive.Step(0, -2.2 * i / 15);
        drive.Hold(1.5, longG: -2.2);
        for (var i = 15; i >= 0; i--) drive.Step(0, -2.2 * i / 15);
        // Turning in to 2.5 g over 0.3 s, a left-right flick through a chicane, and a curb's bump of 1 g
        for (var i = 1; i <= 18; i++) drive.Step(2.5 * i / 18, 0, yawRate: 0.5f);
        drive.Hold(1, latG: 2.5, yawRate: 0.5f);
        for (var i = 0; i <= 24; i++) drive.Step(2.5 - 5.0 * i / 24, 0, yawRate: 0.5f - i / 24f);
        drive.Step(-1.5, 0);
        drive.Step(-2.5, 0);
        var state = drive.Hold(1, latG: -2.5, yawRate: -0.5f);
        Assert.False(state.Any);
        Assert.Equal(0, state.Severity);
        Assert.Equal("none", state.Location);
    }

    [Fact]
    public void ANoseFirstHitIsTheFront()
    {
        var drive = new Drive();
        drive.Hold(1);
        var state = drive.Hit(0, -15);
        Assert.Equal(DamageZone.Front, state.LastHit!.Zone);
        Assert.InRange(state.Severity, 5, 7);
        Assert.Equal("front", state.Location);
    }

    [Fact]
    public void ADirectionsZoneIsWhereTheBlowCameFrom()
    {
        // Pushed left: hit on the right
        Assert.Equal(DamageZone.Right, ImpactDamage.ZoneOf(0, 8));
        Assert.Equal(DamageZone.Left, ImpactDamage.ZoneOf(0, -8));
        // Pushed forward: hit from behind
        Assert.Equal(DamageZone.Rear, ImpactDamage.ZoneOf(8, 0));
        // Pushed forward and to the right: hit on the rear left
        Assert.Equal(DamageZone.RearLeft, ImpactDamage.ZoneOf(6, -6));
        // Slowed and pushed left: the front right
        Assert.Equal(DamageZone.FrontRight, ImpactDamage.ZoneOf(-6, 6));
        Assert.Equal(DamageZone.FrontLeft, ImpactDamage.ZoneOf(-6, -6));
        Assert.Equal(DamageZone.RearRight, ImpactDamage.ZoneOf(6, 6));
    }

    [Fact]
    public void SeverityIsALogScaleOfTheJolt()
    {
        Assert.Equal(0, ImpactDamage.SeverityOf(0));
        Assert.Equal(1, ImpactDamage.SeverityOf(2.5));
        Assert.Equal(3, ImpactDamage.SeverityOf(5));
        Assert.Equal(6, ImpactDamage.SeverityOf(10));
        Assert.Equal(8, ImpactDamage.SeverityOf(20));
        Assert.Equal(10, ImpactDamage.SeverityOf(40));
        Assert.Equal(10, ImpactDamage.SeverityOf(200));
        Assert.Equal(DamageBand.Minor, ImpactDamage.Band(3));
        Assert.Equal(DamageBand.Moderate, ImpactDamage.Band(4));
        Assert.Equal(DamageBand.Moderate, ImpactDamage.Band(6));
        Assert.Equal(DamageBand.Severe, ImpactDamage.Band(7));
    }

    [Fact]
    public void HitsToTheSameZoneAddUp()
    {
        Assert.Equal(3, ImpactDamage.Combine(0, 3));
        Assert.Equal(4, ImpactDamage.Combine(3, 3)); // two minor taps make a moderate one
        Assert.Equal(9, ImpactDamage.Combine(9, 2));
        Assert.Equal(10, ImpactDamage.Combine(9, 9));
    }

    [Fact]
    public void DamageStaysUntilTheCarIsResetToThePits()
    {
        var drive = new Drive();
        drive.Hold(1);
        drive.Hit(8, 0);
        var state = drive.Hit(0, 6);
        Assert.Equal(2, state.Zones.Count);
        Assert.True(state.Zones.ContainsKey(DamageZone.Right));
        Assert.True(state.Zones.ContainsKey(DamageZone.Rear));
        // Laps later, still there
        Assert.True(drive.Hold(120, latG: 1).Any);
        // A replay changes nothing
        Assert.True(drive.Step(30, 30, replay: true).Any);
        // Reset to the pit stall
        Assert.False(drive.Step(0, 0, inPitStall: true).Any);
        drive.Hold(1);
        Assert.False(drive.Estimator.Current.Any);
    }

    [Fact]
    public void LeavingTheCarClearsTheDamage()
    {
        var drive = new Drive();
        drive.Hold(1);
        Assert.True(drive.Hit(0, -10).Any);
        Assert.False(drive.Step(0, 0, onTrack: false).Any);
    }

    [Fact]
    public void TheReboundOffAWallIsNotASecondHit()
    {
        var drive = new Drive();
        drive.Hold(1);
        for (var i = 0; i < 3; i++) drive.Step(10, 0); // the right side into the wall
        for (var i = 0; i < 4; i++) drive.Step(-6, 0); // the car springs back
        var state = drive.Hold(1);
        Assert.Single(state.Zones);
        Assert.Equal(DamageZone.Right, state.LastHit!.Zone);
    }

    [Fact]
    public void LatAccelsSignIsLearnedFromCornering()
    {
        var drive = new Drive();
        // A simulator whose LatAccel is right positive: a left-hand corner (yaw rate +) reads negative
        drive.Hold(4, latG: -1.5, speed: 50, yawRate: 0.3f);
        Assert.Equal(-1, drive.Estimator.LatSign);
        drive.Hold(1);
        // Pushed left, which this simulator reads as negative: still the right side
        var state = drive.Hit(-8, 0);
        Assert.Equal(DamageZone.Right, state.LastHit!.Zone);
    }

    [Fact]
    public void AGapInTheSamplesIsNotAJolt()
    {
        var drive = new Drive();
        drive.Hold(1, longG: -2);
        drive.Tick += 120; // two seconds missing
        var state = drive.Hold(1, longG: 1.5);
        Assert.False(state.Any);
    }

    [Fact]
    public void ACopyReplaysTheSameAnswers()
    {
        var drive = new Drive();
        drive.Hold(1);
        drive.Hit(0, -12);
        drive.Step(0, 0);
        var copy = drive.Estimator.Clone();
        var tick = drive.Tick;
        var a = drive.Hit(9, 4);
        var replay = new List<ImpactDamageState>();
        for (var t = tick; t < drive.Tick; t++)
        {
            var latG = t - tick < 3 ? 9 : 0;
            var longG = t - tick < 3 ? 4 : 0;
            replay.Add(copy.Update(new ImpactInput(t / Hz, latG * G, longG * G, 50, 0, true, false, false)));
        }
        Assert.Equal(a, replay[^1]);
        Assert.Equal(2, a.Zones.Count);
    }

    [Fact]
    public void LapFilesGetDamageColumnsLastOnlyWhenDamaged()
    {
        Assert.Equal(LapCsvFormat.Header, LapCsvFormat.HeaderFor(false, false));
        Assert.Equal(LapCsvFormat.Header + ",DamageLocation,DamageSeverity", LapCsvFormat.HeaderFor(false, true));
        Assert.Equal(LapCsvFormat.HeaderWithWorld + ",DamageLocation,DamageSeverity", LapCsvFormat.HeaderFor(true, true));

        var hurt = new ImpactDamageState(new Dictionary<DamageZone, int> { [DamageZone.Left] = 3, [DamageZone.FrontRight] = 7 }, null);
        var frame = new TelemetryFrame { SimulatorId = "acc", SpeedMps = 10, Damage = hurt };
        Assert.True(LapCsvFormat.HasDamage([frame]));
        Assert.False(LapCsvFormat.HasDamage([frame with { Damage = ImpactDamageState.None }]));
        var row = LapCsvFormat.Row(frame, 0.75, withDamage: true).Split(',');
        Assert.Equal(LapCsvFormat.HeaderFor(false, true).Split(',').Length, row.Length);
        Assert.Equal(["frontRight;left", "7"], row[^2..]);
        Assert.Equal(["none", "0"], LapCsvFormat.Row(frame with { Damage = ImpactDamageState.None }, null, withDamage: true).Split(',')[^2..]);
        // Without the flag, the row is iRacing's shape
        Assert.Equal(LapCsvFormat.Header.Split(',').Length, LapCsvFormat.Row(frame, 0.75).Split(',').Length);
    }
}
