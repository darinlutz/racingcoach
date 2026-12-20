namespace RacingCoach.Collector.Simulators;

/// <summary>Only known simulator and track differences warrant an orange Target Telemetry note.</summary>
public readonly record struct TargetLapWarning(bool OtherSimulator, bool OtherTrack)
{
    public bool Visible => OtherSimulator || OtherTrack;

    public static TargetLapWarning Compare(string? simulator, string? targetSimulator, bool? sameTrack) =>
        new(!string.IsNullOrWhiteSpace(simulator) && !string.IsNullOrWhiteSpace(targetSimulator) &&
            !string.Equals(simulator, targetSimulator, StringComparison.OrdinalIgnoreCase), sameTrack == false);
}
