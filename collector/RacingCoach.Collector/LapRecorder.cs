using RacingCoach.Collector.Simulators;
using SVappsLAB.iRacingTelemetrySDK;

namespace RacingCoach.Collector;

/// <summary>Track, car and session details from iRacing's session info, saved with each lap.</summary>
internal sealed record SessionContext(
    string Track,
    string Car,
    string Driver,
    int SessionId,
    int SubSessionId,
    IReadOnlyDictionary<int, string> SessionTypes,
    // The car's fuel density (kg per liter, DriverInfo.DriverCarFuelKgPerLtr), saved with each lap so the
    // website can turn FuelLevel (liters) into a weight
    double? FuelKgPerLtr = null,
    // Each session's track usage by SessionNum (SessionInfo.Sessions[].SessionTrackRubberState, e.g. "moderate usage")
    IReadOnlyDictionary<int, string>? TrackUsage = null,
    // Which simulator's adapter the session came from, and its version
    string Simulator = IRacingAdapter.Id,
    string? AdapterVersion = null,
    // That simulator's own ids for the car and track; iRacing's car is its CarPath, and its track keys are in TrackKeys
    string? CarKey = null,
    string? TrackKey = null,
    // The car's tire compounds by TireIndex (session info's DriverInfo.DriverTires: TireCompoundType), which names
    // the fitted compound (PlayerTireCompound) in each lap's conditions
    IReadOnlyDictionary<int, string>? TireTypes = null);

/// <summary>A finished lap, handed from the recorder to the writer.</summary>
internal sealed record CompletedLap(
    SessionContext? Session,
    int LapNumber,
    int SessionNum,
    double LapTimeSeconds,
    LapSamples Samples,
    int MissingSamples,
    int Incidents,
    bool OnPitRoad,
    bool OffTrack,
    // The lap left pit road: an out lap from the pit stall (OutLap), or one with a pit stop in it
    bool PitOut = false,
    // Started in the pit stall rather than at the start/finish line, so it's less than a full lap
    bool OutLap = false,
    // The flags iRacing showed during the lap (LapFlags.Names: green, white, checkered, black), none for other simulators
    IReadOnlyList<string>? Flags = null);

/// <summary>iRacing's session flags (SessionFlags, irsdk_Flags) a lap records, by the names the website shows them by.</summary>
internal static class LapFlags
{
    private static readonly (uint Bit, string Name)[] Shown =
        [(0x4, "green"), (0x2, "white"), (0x1, "checkered"), (0x10000, "black")];

    public static uint Bits(in TelemetryData d) => d.SessionFlags is { } flags ? (uint)flags : 0u;

    /// <summary>The names of the shown flags among these bits, in a fixed order, or null for none.</summary>
    public static IReadOnlyList<string>? Names(uint bits)
    {
        var names = Shown.Where(f => (bits & f.Bit) != 0).Select(f => f.Name).ToArray();
        return names.Length > 0 ? names : null;
    }
}

/// <summary>
/// Splits the 60 Hz telemetry stream into laps. A lap is only completed when the car
/// drives from the start/finish line all the way around to it again without a break:
/// resets, tows, session changes, replays and gaps throw the lap in progress away, and so does
/// sitting still in the car for over 10 minutes (StandstillWatch). Two exceptions: the out lap, from the car first moving
/// in the pit stall to the line, is saved too (OutLap), and a lap the car reached the line on just as iRacing took the
/// car away (the checkered flag in Lone Qualify) is saved once iRacing's own LapLastLapTime confirms it (Pending).
/// Called only from the SDK's telemetry handler, so it needs no locking; it does no I/O.
/// </summary>
internal sealed class LapRecorder(Action<CompletedLap> onLapCompleted, Action<string> onLapDiscarded)
{
    // LapDistPct moving more than this in one 1/60 s sample means the car was moved (reset, tow).
    private const float MaxPctStepPerSample = 0.02f;
    // A tick gap this large (0.5 s) means telemetry stopped (pause, alt-tab, reconnect).
    private const int MaxTickGap = 30;
    // Shorter "laps" come from rocking back and forth over the line.
    private const double MinLapSeconds = 10;
    // A lap broken off this close to the line may have reached it in the same moment (Pending)
    private const float NearLinePct = 0.97f;
    // How long, in samples, to wait for iRacing's lap time to confirm such a lap (3 s)
    private const int PendingSamples = 180;
    // How far iRacing's lap time may be from the lap's last sample: it reached the line after it, a few seconds at most
    private const double PendingEarlySeconds = 0.05, PendingLateSeconds = 6;
    // The car is moving off in the pit stall (m/s)
    private const float PitStallMoving = 0.5f;

    private List<TelemetryData>? _lap;   // samples since the last start/finish crossing; null until the car crosses it
    private double _lapStartTime;         // interpolated SessionTime of that crossing
    private int _missingSamples;
    private bool _outLap;                 // _lap started in the pit stall
    private bool _fromPits;               // got in the car on pit road and hasn't started a lap yet
    private Pending? _pending;
    private TelemetryData? _prev;
    private readonly StandstillWatch _still = new();

    // A lap broken off at the line, waiting for iRacing's lap time (LapLastLapTime) to say it was completed
    private sealed record Pending(List<TelemetryData> Samples, double Estimate, float? Before, int MissingSamples, bool OutLap, string Reason)
    {
        public int Waited;
        public uint Flags;
    }

    /// <summary>Latest session info; replaced from the SDK's session info handler (another thread).</summary>
    public volatile SessionContext? Session;

    public string Status => _lap is null
        ? "waiting for the start/finish line"
        : $"lap {_lap[^1].Lap} ({_lap.Count:N0} samples)";

    public void OnSample(in TelemetryData d)
    {
        var prev = _prev;
        _prev = d;
        if (_pending is not null)
            CheckPending(d);

        // Only record the player driving: not in the garage, not watching a replay.
        if (d.IsOnTrack != true || d.IsReplayPlaying == true || d.LapDistPct is not { } pct || pct < 0
            || d.SessionTime is not { } time || d.SessionTick is not { } tick)
        {
            Discard("left the car or watching a replay", d);
            _prev = null;
            _still.Reset();
            return;
        }
        if (prev is not { LapDistPct: { } prevPct, SessionTime: { } prevTime, SessionTick: { } prevTick } p)
        {
            // First usable sample; need two to detect a crossing. Getting in the car on pit road starts an out lap.
            _fromPits = d.OnPitRoad == true;
            return;
        }

        if (d.SessionNum != p.SessionNum)
        {
            Discard("session changed", d);
            return;
        }
        if (tick <= prevTick || time < prevTime)
        {
            Discard("session time went backwards", d);
            return;
        }
        if (tick - prevTick > MaxTickGap)
        {
            Discard("telemetry paused", d);
            return;
        }

        var crossedForward = prevPct > 0.9f && pct < 0.1f;
        var crossedBackward = prevPct < 0.1f && pct > 0.9f;
        if (crossedBackward)
        {
            Discard("drove backwards over the start/finish line", d);
            return;
        }
        if (!crossedForward && Math.Abs(pct - prevPct) > MaxPctStepPerSample)
        {
            Discard("car was moved (reset or tow)", d);
            // Towed to the pit stall: the drive out of it is an out lap
            _fromPits = d.OnPitRoad == true;
            return;
        }
        // Sitting in the car without moving: the lap would only grow too big to upload. Nothing is recorded again
        // until the car next crosses the start/finish line.
        if (_still.Update(d.Speed, time))
        {
            _fromPits = false;
            Discard($"the car sat still for over {StandstillWatch.MaxStillSeconds / 60:0} minutes");
            return;
        }

        // The out lap starts when the car moves off in the pit stall; none if the car reaches the track or the line first
        if (_lap is null && _fromPits)
        {
            if (d.OnPitRoad != true || crossedForward)
                _fromPits = false;
            else if (d.Speed is { } speed && speed > PitStallMoving)
            {
                _fromPits = false;
                _lap = [];
                _lapStartTime = time;
                _missingSamples = 0;
                _outLap = true;
            }
        }

        if (_lap is not null)
        {
            _missingSamples += _lap.Count > 0 ? tick - prevTick - 1 : 0;
            _lap.Add(d); // on a crossing this is the first sample of the next lap
        }
        if (!crossedForward)
            return;

        // Interpolate the moment the car was exactly on the line.
        var fraction = (1 - prevPct) / ((1 - prevPct) + pct);
        var crossingTime = prevTime + fraction * (time - prevTime);

        if (_lap is not null)
        {
            var lapTime = crossingTime - _lapStartTime;
            if (lapTime >= MinLapSeconds)
                onLapCompleted(Complete(_lap, lapTime, _missingSamples, _outLap, 0));
        }

        _lap = [d];
        _lapStartTime = crossingTime;
        _missingSamples = 0;
        _outLap = false;
    }

    // A lap broken off just short of the line is saved when iRacing's lap time changes, within a few seconds, to a time
    // that fits it: iRacing counted it as completed. Otherwise it's discarded as before.
    private void CheckPending(in TelemetryData d)
    {
        var pending = _pending!;
        pending.Waited++;
        pending.Flags |= LapFlags.Bits(d);
        if (d.LapLastLapTime is { } lapTime && lapTime > 0 && lapTime != pending.Before
            && lapTime >= pending.Estimate - PendingEarlySeconds && lapTime <= pending.Estimate + PendingLateSeconds)
        {
            _pending = null;
            if (lapTime >= MinLapSeconds)
                onLapCompleted(Complete(pending.Samples, lapTime, pending.MissingSamples, pending.OutLap, pending.Flags));
            return;
        }
        if (pending.Waited >= PendingSamples)
        {
            _pending = null;
            onLapDiscarded($"Lap {pending.Samples[^1].Lap} not saved: {pending.Reason}.");
        }
    }

    private CompletedLap Complete(List<TelemetryData> samples, double lapTime, int missingSamples, bool outLap, uint extraFlags)
    {
        var first = samples[0];
        var last = samples[^1];
        var incidents = Math.Max(0, (last.PlayerCarMyIncidentCount ?? 0) - (first.PlayerCarMyIncidentCount ?? 0));
        return new CompletedLap(
            Session,
            // The lap counter can lag the line by a sample, so take it from mid-lap.
            LapNumber: samples[samples.Count / 2].Lap ?? 0,
            SessionNum: first.SessionNum ?? 0,
            LapTimeSeconds: lapTime,
            Samples: new IRacingLapSamples(samples),
            MissingSamples: missingSamples,
            Incidents: incidents,
            OnPitRoad: samples.Any(s => s.OnPitRoad == true),
            // PlayerTrackSurface flickers to OffTrack for a sample or two when the car runs wide over a curb with
            // wheels still on the track, which iRacing doesn't count as off track. A real off track (all four
            // wheels off) always costs an incident, so the lap must have one too.
            OffTrack: incidents > 0 && samples.Any(s => s.PlayerTrackSurface == TrackLocation.OffTrack),
            PitOut: outLap || LeftPitRoad(samples),
            OutLap: outLap,
            Flags: LapFlags.Names(samples.Aggregate(extraFlags, (bits, s) => bits | LapFlags.Bits(s))));
    }

    private static bool LeftPitRoad(List<TelemetryData> samples)
    {
        for (var i = 1; i < samples.Count; i++)
            if (samples[i - 1].OnPitRoad == true && samples[i].OnPitRoad == false)
                return true;
        return false;
    }

    // `current` is the sample that broke the lap off: a lap that had nearly reached the line waits for iRacing's lap
    // time (CheckPending), starting with this sample
    private void Discard(string reason, TelemetryData? current = null)
    {
        var lap = _lap;
        var outLap = _outLap;
        _lap = null;
        _outLap = false;
        if (lap is not { Count: > 0 })
            return;
        if (current is { } d && _pending is null && lap.Count > 1 && lap[^1] is { LapDistPct: >= NearLinePct, SessionTime: { } lastTime })
        {
            _pending = new Pending(lap, lastTime - _lapStartTime, lap[^1].LapLastLapTime, _missingSamples, outLap, reason);
            CheckPending(d);
            return;
        }
        onLapDiscarded($"Lap {lap[^1].Lap} not saved: {reason}.");
    }
}
