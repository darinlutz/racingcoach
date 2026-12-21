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
    IReadOnlyDictionary<int, string>? TireTypes = null,
    // Where each of the track's timing sectors starts, as a share of the lap from the line (session info's
    // SplitTimeInfo.Sectors: SectorStartPct, the first 0), for each lap's sector times; null for other simulators
    IReadOnlyList<double>? SectorStarts = null,
    // The car's setup (session info's DriverSetupName) and whether the session's setup is fixed (WeekendOptions.IsFixedSetup,
    // or the load type "fixed"), saved with each lap for Session Debrief; null for other simulators
    string? SetupName = null,
    bool? SetupFixed = null);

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
    // The flags iRacing showed during the lap (LapFlags.Names: green, white, checkered, blue, black), none for other simulators
    IReadOnlyList<string>? Flags = null,
    // Each timing sector's time in seconds (SectorTimes.Of), null for a sector the lap didn't drive all of (the out
    // lap's before it left the pit stall); null without the track's sectors
    IReadOnlyList<double?>? SectorTimes = null,
    // From 1.138.0: lap share where OnPitRoad (ACC/AC isInPitLane) became true and false; null when that edge is not
    // in this lap. Pit road leaving the racing line is measured on the website from the car's position.
    double? PitLaneEntryPct = null,
    double? PitLaneExitPct = null);

/// <summary>iRacing's session flags (SessionFlags, irsdk_Flags) a lap records, by the names the website shows them by.</summary>
internal static class LapFlags
{
    private static readonly (uint Bit, string Name)[] Shown =
        [(0x4, "green"), (0x2, "white"), (0x1, "checkered"), (0x20, "blue"), (0x10000, "black")];

    public static uint Bits(in TelemetryData d) => d.SessionFlags is { } flags ? (uint)flags : 0u;

    /// <summary>The names of the shown flags among these bits, in a fixed order, or null for none.</summary>
    public static IReadOnlyList<string>? Names(uint bits)
    {
        var names = Shown.Where(f => (bits & f.Bit) != 0).Select(f => f.Name).ToArray();
        return names.Length > 0 ? names : null;
    }
}

/// <summary>Each timing sector's time in a lap, from the moments the car crossed the sectors' starts.</summary>
internal static class SectorTimes
{
    /// <summary>
    /// The track's sector starts (shares of the lap, the first 0), or null when session info's aren't usable: fewer
    /// than two sectors, the first not at the line, or not in order.
    /// </summary>
    public static IReadOnlyList<double>? Starts(IEnumerable<double>? starts)
    {
        if (starts is null)
            return null;
        var list = starts.ToList();
        if (list.Count < 2 || list.Count > 20 || Math.Abs(list[0]) > 0.001)
            return null;
        for (var i = 1; i < list.Count; i++)
            if (!(list[i] > list[i - 1]) || list[i] >= 1)
                return null;
        list[0] = 0;
        return list;
    }

    /// <summary>
    /// The lap's sector times, rounded to the millisecond. Sector 1 starts at the line (lapStart, unknown for the out
    /// lap, which starts in the pit stall) and the last ends at it (lapStart + lapTime); between them, each sector start
    /// is interpolated where the car crossed it. A sector whose start or end the lap doesn't hold is null.
    /// </summary>
    public static IReadOnlyList<double?>? Of(IReadOnlyList<double>? starts, IReadOnlyList<TelemetryData> samples,
        double lapStart, double lapTime, bool outLap)
    {
        if (starts is null || samples.Count < 2)
            return null;
        var crossings = new double?[starts.Count + 1];
        crossings[0] = outLap ? null : lapStart;
        crossings[^1] = lapStart + lapTime;
        for (var k = 1; k < starts.Count; k++)
            crossings[k] = Crossing(samples, starts[k]);
        var times = new double?[starts.Count];
        for (var k = 0; k < starts.Count; k++)
            if (crossings[k] is { } from && crossings[k + 1] is { } to && to > from)
                times[k] = Math.Round(to - from, 3);
        return times.Any(t => t is not null) ? times : null;
    }

    // When the car first crossed this share of the lap, interpolated between samples; null if it never did. Stops at
    // the line: a lap's last sample is the first of the next lap.
    private static double? Crossing(IReadOnlyList<TelemetryData> samples, double at)
    {
        for (var i = 1; i < samples.Count; i++)
        {
            if (samples[i - 1] is not { LapDistPct: { } p0, SessionTime: { } t0 } || samples[i] is not { LapDistPct: { } p1, SessionTime: { } t1 })
                continue;
            if (p1 < p0 - 0.5f)
                return null;
            if (p0 < at && p1 >= at)
                return t0 + (at - p0) / (p1 - p0) * (t1 - t0);
        }
        return null;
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
internal sealed class LapRecorder(Action<CompletedLap> onLapCompleted, Action<string> onLapDiscarded, Action<string>? onRecovery = null)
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
    private double? _confirmedStart;
    private TelemetryData? _prev;
    private readonly StandstillWatch _still = new();
    // Impacts in the accelerations (ImpactDamageEstimator in Core), fed every sample; a copy just after each lap's
    // first sample goes with the lap, which replays it over its samples for the lap file's damage columns
    private readonly ImpactDamageEstimator _damage = new();
    private ImpactDamageEstimator? _lapDamageStart;

    // A lap broken off at the line, waiting for iRacing's lap time (LapLastLapTime) to say it was completed
    private sealed record Pending(List<TelemetryData> Samples, double LapStart, double Estimate, float? Before, int MissingSamples, bool OutLap, string Reason, ImpactDamageEstimator? DamageStart)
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
        var validPosition = d.LapDistPct is >= 0 and <= 1;
        _prev = validPosition ? d : null;
        _damage.Update(ImpactInputs.From(d));
        if (_pending is not null)
            CheckPending(d);

        // Only record the player driving: not in the garage, not watching a replay.
        if (d.IsOnTrack != true || d.IsReplayPlaying == true || (!validPosition && prev?.LapDistPct is not >= NearLinePct)
            || d.SessionTime is not { } time || d.SessionTick is not { } tick)
        {
            Discard("left the car or watching a replay", d);
            _prev = null;
            _still.Reset();
            return;
        }
        var pct = d.LapDistPct.GetValueOrDefault();
        if (prev is not { LapDistPct: { } prevPct, SessionTime: { } prevTime, SessionTick: { } prevTick } p)
        {
            if (!validPosition) return;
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

        if (_confirmedStart is { } start)
        {
            if (time - start <= 0.5 && (!validPosition || pct >= NearLinePct))
            {
                _prev = prev;
                return;
            }
            _confirmedStart = null;
            if (validPosition && pct < 0.1f && time - start <= 0.5)
            {
                StartLap(d, start);
                return;
            }
        }
        if (prevPct >= NearLinePct && (!validPosition || pct >= NearLinePct))
        {
            if (_lap is { Count: > 0 } samples && !_outLap && samples[samples.Count / 2].Lap is { } number
                && d.Lap == number + 1 && d.LapLastLapTime is { } official && official >= MinLapSeconds
                && official != samples[samples.Count / 2].LapLastLapTime
                && time - _lapStartTime - official is >= -PendingEarlySeconds and <= 0.5)
            {
                onLapCompleted(Complete(samples, _lapStartTime, official, _missingSamples, false, LapFlags.Bits(d), _lapDamageStart));
                _confirmedStart = _lapStartTime + official;
                onRecovery?.Invoke($"Lap {number} recovered from iRacing's lap counter and official time ({official:F3} s) before the distance reset.");
                _lap = null;
                _prev = prev;
                return;
            }
            if (!validPosition)
            {
                _prev = prev;
                return;
            }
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
            if (_lap.Count == 1)
                _lapDamageStart = _damage.Clone(); // an out lap's first sample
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
                onLapCompleted(Complete(_lap, _lapStartTime, lapTime, _missingSamples, _outLap, 0, _lapDamageStart));
        }

        StartLap(d, crossingTime);
    }

    private void StartLap(in TelemetryData d, double crossingTime)
    {
        _lap = [d];
        _lapDamageStart = _damage.Clone();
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
                onLapCompleted(Complete(pending.Samples, pending.LapStart, lapTime, pending.MissingSamples, pending.OutLap, pending.Flags, pending.DamageStart));
            return;
        }
        if (pending.Waited >= PendingSamples)
        {
            _pending = null;
            onLapDiscarded($"Lap {pending.Samples[^1].Lap} not saved: {pending.Reason}.");
        }
    }

    private CompletedLap Complete(List<TelemetryData> samples, double lapStart, double lapTime, int missingSamples, bool outLap, uint extraFlags, ImpactDamageEstimator? damageStart)
    {
        var session = Session;
        var first = samples[0];
        var last = samples[^1];
        var incidents = Math.Max(0, (last.PlayerCarMyIncidentCount ?? 0) - (first.PlayerCarMyIncidentCount ?? 0));
        var pitLane = PitLaneExtents.Of(samples.Select(s => ((double?)s.LapDistPct, s.OnPitRoad)));
        return new CompletedLap(
            session,
            // The lap counter can lag the line by a sample, so take it from mid-lap.
            LapNumber: samples[samples.Count / 2].Lap ?? 0,
            SessionNum: first.SessionNum ?? 0,
            LapTimeSeconds: lapTime,
            Samples: new IRacingLapSamples(samples, damageStart),
            MissingSamples: missingSamples,
            Incidents: incidents,
            OnPitRoad: samples.Any(s => s.OnPitRoad == true),
            // PlayerTrackSurface flickers to OffTrack for a sample or two when the car runs wide over a curb with
            // wheels still on the track, which iRacing doesn't count as off track. A real off track (all four
            // wheels off) always costs an incident, so the lap must have one too.
            OffTrack: incidents > 0 && samples.Any(s => s.PlayerTrackSurface == TrackLocation.OffTrack),
            PitOut: outLap || LeftPitRoad(samples),
            OutLap: outLap,
            Flags: LapFlags.Names(samples.Aggregate(extraFlags, (bits, s) => bits | LapFlags.Bits(s))),
            SectorTimes: SectorTimes.Of(session?.SectorStarts, samples, lapStart, lapTime, outLap),
            PitLaneEntryPct: pitLane.Entry,
            PitLaneExitPct: pitLane.Exit);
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
        _confirmedStart = null;
        var lap = _lap;
        var outLap = _outLap;
        _lap = null;
        _outLap = false;
        if (lap is not { Count: > 0 })
            return;
        if (current is { } d && _pending is null && lap.Count > 1 && lap[^1] is { LapDistPct: >= NearLinePct, SessionTime: { } lastTime })
        {
            _pending = new Pending(lap, _lapStartTime, lastTime - _lapStartTime, lap[^1].LapLastLapTime, _missingSamples, outLap, reason, _lapDamageStart);
            CheckPending(d);
            return;
        }
        onLapDiscarded($"Lap {lap[^1].Lap} not saved: {reason}.");
    }
}
