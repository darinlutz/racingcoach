using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public sealed class BrakeBiasTests
{
    public static TheoryData<float, int, float?> AccDashCases => new()
    {
        { 0.76f, -14, 62f },
        { 0.76f, -21, 55f },
        { 0.70f, -17, 53f },
        { 57f, -14, 57f },
        { 0f, -14, null },
        { float.NaN, -14, null },
    };

    [Theory]
    [MemberData(nameof(AccDashCases))]
    public void ACC_dash_percent_uses_the_car_offset(float raw, int offset, float? expected)
    {
        var got = AccConventions.DashBrakeBias(raw, offset);
        if (expected is null) Assert.Null(got);
        else Assert.Equal(expected.Value, got!.Value, 3);
    }

    [Fact]
    public void An_unknown_ACC_car_never_applies_a_guessed_offset()
    {
        Assert.Null(AccConventions.DashBrakeBias(0.76f, null));
        Assert.Equal(57f, AccConventions.DashBrakeBias(57f, null));
        Assert.Null(AccConventions.DashBrakeBias(0f, null));
    }

    [Fact]
    public void AC_stores_front_percent_from_the_0_1_fraction()
    {
        Assert.Equal(67f, AcConventions.FrontBrakeBiasPercent(0.67f)!.Value, 3);
        Assert.Equal(55f, AcConventions.FrontBrakeBiasPercent(55f));
        Assert.Null(AcConventions.FrontBrakeBiasPercent(0));
        Assert.Null(AcConventions.FrontBrakeBiasPercent(float.NaN));
        Assert.Null(AcConventions.FrontBrakeBiasPercent(2f));
    }

    [Fact]
    public void BrakeBias_is_an_optional_trailing_column()
    {
        var empty = new TelemetryFrame { SimulatorId = "iracing" };
        var present = empty with { BrakeBias = 54.2f };
        Assert.False(LapCsvFormat.HasBrakeBias([empty]));
        Assert.True(LapCsvFormat.HasBrakeBias([present]));
        Assert.Equal(LapCsvFormat.Header, LapCsvFormat.HeaderFor(false, false, false));
        Assert.Equal(LapCsvFormat.Header + ",BrakeBias", LapCsvFormat.HeaderFor(false, false, true));
        Assert.Equal(LapCsvFormat.HeaderWithWorld + ",BrakeBias", LapCsvFormat.HeaderFor(true, false, true));
        Assert.Equal(LapCsvFormat.Header + ",DamageLocation,DamageSeverity,BrakeBias", LapCsvFormat.HeaderFor(false, true, true));
        Assert.Equal(LapCsvFormat.Header.Split(',').Length, LapCsvFormat.Row(present, null).Split(',').Length);
        var row = LapCsvFormat.Row(present, null, withBrakeBias: true).Split(',');
        Assert.Equal(LapCsvFormat.HeaderFor(false, false, true).Split(',').Length, row.Length);
        Assert.Equal("54.2", row[^1]);
        Assert.Equal("", LapCsvFormat.Row(empty, null, withBrakeBias: true).Split(',')[^1]);
    }

    [Fact]
    public void ChannelGate_keeps_ACC_and_AC_bias_only_when_collected()
    {
        var frame = new TelemetryFrame { SimulatorId = "acc", BrakeBias = 62 };
        var documented = new SimulatorDescription("acc", "ACC", "p1", SimulatorStatus.Documented,
            new Dictionary<string, ChannelSupport> { ["brakeBias"] = ChannelSupport.Documented });
        Assert.Null(ChannelGate.ForLapFile(frame, documented).BrakeBias);
        var collected = SimulatorCatalog.Shared.Find("acc");
        Assert.Equal(62f, ChannelGate.ForLapFile(frame, collected).BrakeBias);
        var ac = ChannelGate.ForLapFile(frame with { SimulatorId = "ac", BrakeBias = 67 }, SimulatorCatalog.Shared.Find("ac"));
        Assert.Equal(67f, ac.BrakeBias);
        var iracing = frame with { SimulatorId = "iracing", BrakeBias = 0.4f };
        Assert.Equal(0.4f, ChannelGate.ForLapFile(iracing, SimulatorCatalog.Shared.Find("iracing")).BrakeBias);
    }
}
