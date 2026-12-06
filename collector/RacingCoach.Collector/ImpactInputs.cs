using RacingCoach.Collector.Simulators;
using SVappsLAB.iRacingTelemetrySDK;

namespace RacingCoach.Collector;

/// <summary>A live sample's inputs to the impact damage estimator (ImpactDamageEstimator in Core). ACC's samples
/// (AccLiveTelemetry) have no pit stall flag, so for them stopped on pit road counts as in the pit box.</summary>
internal static class ImpactInputs
{
    private const float StoppedMps = 0.5f;

    public static ImpactInput From(in TelemetryData d) => new(
        d.SessionTime,
        d.LatAccel,
        d.LongAccel,
        d.Speed,
        d.YawRate,
        d.IsOnTrack,
        d.PlayerCarInPitStall ?? (d.OnPitRoad == true && d.Speed is { } speed && speed < StoppedMps),
        d.IsReplayPlaying);

    public static ImpactInput From(TelemetryFrame f) => new(
        f.SessionTimeSeconds,
        f.LatAccelMps2,
        f.LongAccelMps2,
        f.SpeedMps,
        f.YawRateRadiansPerSecond,
        f.IsOnTrack,
        f.OnPitRoad == true && f.SpeedMps is { } speed && speed < StoppedMps,
        f.IsReplay);
}
