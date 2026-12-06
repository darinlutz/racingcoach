using System.Globalization;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class DriverBadgesTests
{
    [Theory]
    [InlineData("Porsche 911 GT3 R (992)", "Porsche")]
    [InlineData("Mercedes-AMG GT3 2020", "Mercedes-Benz")]
    [InlineData("NASCAR Cup Series Next Gen Chevrolet Camaro ZL1", "Chevrolet")]
    [InlineData("Global Mazda MX-5 Cup", "Mazda")]
    public void MakersFoundAsOnTheWebsite(string car, string maker) => Assert.Equal(maker, DriverBadges.Maker(car)?.Name);

    [Fact]
    public void NoMakerForOthers()
    {
        Assert.Null(DriverBadges.Maker("Dallara P217"));
        Assert.Null(DriverBadges.Maker(null));
    }

    [Theory]
    [InlineData("United States", "us")]
    [InlineData("Côte d’Ivoire", "ci")]
    [InlineData("Brazil", "br")]
    [InlineData("No Flair", null)]
    [InlineData("Nowhere Land", null)]
    public void FlagsFromFlairs(string flair, string? code) => Assert.Equal(code, DriverBadges.FlagCode(flair));

    [Fact]
    public void LicenseAndSafetyRating()
    {
        Assert.Equal(('B', 2.31), DriverBadges.License("B 2.31"));
        Assert.Equal(('A', (double?)null), DriverBadges.License("A"));
        Assert.Null(DriverBadges.License(" "));
    }

    [Fact]
    public void StrengthOfFieldIsIRacings()
    {
        Assert.Equal(2000, DriverBadges.StrengthOfField([2000, 2000, 2000]));
        Assert.Null(DriverBadges.StrengthOfField([null, 0]));
        // lower than the plain average, as iRacing's weighs the field's lower ratings
        Assert.InRange(DriverBadges.StrengthOfField([1000, 3000])!.Value, 1500, 1999);
    }

    [Fact]
    public void IRatingText()
    {
        Assert.Equal("2.5k", DriverBadges.IRatingText(2512, CultureInfo.InvariantCulture));
        Assert.Equal("850", DriverBadges.IRatingText(850, CultureInfo.InvariantCulture));
    }
}
