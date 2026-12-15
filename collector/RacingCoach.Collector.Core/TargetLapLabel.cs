namespace RacingCoach.Collector.Simulators;

/// <summary>
/// The Target Lap's name as the Target Telemetry and Steering overlays show it: its file name without the driver, as
/// drivers stream their screens. Lap file names are "RacingCoach - Driver - Car - Track - 01.50.486 - S0L005.csv" or
/// Garage 61's "Garage 61 - Driver - Car - Track - 01.50.486 ...", the driver always second; anything else is shown
/// as it is, without ".csv".
/// </summary>
public static class TargetLapLabel
{
    private const string Separator = " - ";

    public static string WithoutDriver(string fileName)
    {
        var name = fileName.EndsWith(".csv", StringComparison.OrdinalIgnoreCase) ? fileName[..^4] : fileName;
        var parts = name.Split(Separator);
        if (parts.Length < 5 || !(parts[0] == "RacingCoach" || parts[0] == "Garage 61"))
            return name;
        return string.Join(Separator, parts.Where((_, i) => i != 1));
    }
}
