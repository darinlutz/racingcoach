using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class TargetLapLabelTests
{
    [Theory]
    [InlineData("RacingCoach - Darin Lutz - Ferrari 296 GT3 - Road Atlanta - 01.25.123 - S0L005.csv", "RacingCoach - Ferrari 296 GT3 - Road Atlanta - 01.25.123 - S0L005")]
    [InlineData("Garage 61 - Jane Doe - BMW M4 GT3 - Spa - 02.18.004.csv", "Garage 61 - BMW M4 GT3 - Spa - 02.18.004")]
    [InlineData("RacingCoach - Darin Lutz - Ferrari 296 GT3 - Road Atlanta - 01.25.123 - Optimal.csv", "RacingCoach - Ferrari 296 GT3 - Road Atlanta - 01.25.123 - Optimal")]
    [InlineData("my fast lap.csv", "my fast lap")]
    [InlineData("Some - Other - Name - With - Parts.csv", "Some - Other - Name - With - Parts")]
    public void TheDriverIsLeftOut(string fileName, string shown) => Assert.Equal(shown, TargetLapLabel.WithoutDriver(fileName));
}
