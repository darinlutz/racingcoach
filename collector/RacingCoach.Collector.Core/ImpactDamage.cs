namespace RacingCoach.Collector.Simulators;

/// <summary>Where on the car a hit landed, from above with the nose up: the eight zones around the car.</summary>
public enum DamageZone { Front, FrontRight, Right, RearRight, Rear, RearLeft, Left, FrontLeft }

/// <summary>How bad a zone's damage is, by its 1-10 severity: minor 1-3, moderate 4-6, severe 7-10.</summary>
public enum DamageBand { Minor, Moderate, Severe }

/// <summary>One hit the estimator found: the zone it came from, its severity (1-10), the peak jolt in g and when.</summary>
public sealed record ImpactHit(DamageZone Zone, int Severity, double PeakG, double SessionTime);

/// <summary>
/// The damage the lateral and longitudinal accelerations say the car has taken since it was last reset to the pits:
/// each zone's severity (1-10; a zone without a hit isn't listed) and the latest hit.
/// </summary>
public sealed record ImpactDamageState(IReadOnlyDictionary<DamageZone, int> Zones, ImpactHit? LastHit)
{
    public static readonly ImpactDamageState None = new(new Dictionary<DamageZone, int>(), null);

    public bool Any => Zones.Count > 0;

    /// <summary>The worst zone's severity, 0 with no damage.</summary>
    public int Severity => Zones.Count == 0 ? 0 : Zones.Values.Max();

    /// <summary>The damaged zones, worst first, as the lap file's DamageLocation cell: e.g. "frontRight;left", or
    /// "none". Semicolons, as the file is comma separated.</summary>
    public string Location => Zones.Count == 0
        ? "none"
        : string.Join(';', Zones.OrderByDescending(z => z.Value).ThenBy(z => z.Key).Select(z => ImpactDamage.Name(z.Key)));

    public bool Equals(ImpactDamageState? other) =>
        other is not null && LastHit == other.LastHit && Zones.Count == other.Zones.Count
        && Zones.All(z => other.Zones.TryGetValue(z.Key, out var s) && s == z.Value);

    public override int GetHashCode() => HashCode.Combine(Zones.Count, Severity, LastHit);
}

/// <summary>One sample's inputs to the estimator, in iRacing's units and signs (m/s², m/s, rad/s).</summary>
public readonly record struct ImpactInput(
    double? SessionTime,
    float? LatAccel,
    float? LongAccel,
    float? Speed,
    float? YawRate,
    bool? OnTrack,
    bool? InPitStall,
    bool? ReplayPlaying);

public static class ImpactDamage
{
    /// <summary>The zone's name as the lap file and the live update give it.</summary>
    public static string Name(DamageZone zone) => zone switch
    {
        DamageZone.Front => "front",
        DamageZone.FrontRight => "frontRight",
        DamageZone.Right => "right",
        DamageZone.RearRight => "rearRight",
        DamageZone.Rear => "rear",
        DamageZone.RearLeft => "rearLeft",
        DamageZone.Left => "left",
        _ => "frontLeft",
    };

    public static DamageBand Band(int severity) => severity >= 7 ? DamageBand.Severe : severity >= 4 ? DamageBand.Moderate : DamageBand.Minor;

    /// <summary>A hit's severity from its jolt in g, on a log scale: the threshold (2.5 g) is 1, 5 g about 3, 10 g
    /// about 6, 20 g about 8, 40 g and over 10. Crashes span orders of magnitude, so equal steps of the scale are equal
    /// ratios of force.</summary>
    public static int SeverityOf(double peakG)
    {
        if (!(peakG > 0)) return 0;
        var s = 1 + 9 * Math.Log(peakG / ImpactDamageEstimator.ThresholdG) / Math.Log(ImpactDamageEstimator.FullScaleG / ImpactDamageEstimator.ThresholdG);
        return (int)Math.Clamp(Math.Round(s), 1, 10);
    }

    /// <summary>A zone hit again: the two add like vectors (√(a² + b²)), so two minor taps make a moderate one and a
    /// tap on a badly damaged corner adds little.</summary>
    public static int Combine(int existing, int hit) =>
        existing <= 0 ? hit : (int)Math.Clamp(Math.Round(Math.Sqrt(existing * existing + hit * hit)), 1, 10);

    /// <summary>Where a jolt came from: the zone opposite the way it pushed the car. dLong is forward and dLatLeft to
    /// the left, both as the change in acceleration (any unit).</summary>
    public static DamageZone ZoneOf(double dLong, double dLatLeft)
    {
        // The blow comes from where it pushed the car away from: a nose-first hit decelerates (dLong < 0), so the
        // front; a hit on the right side pushes the car left (dLatLeft > 0), so the right
        var degrees = Math.Atan2(-dLatLeft, -dLong) * 180 / Math.PI; // 0 the nose, +90 the left side
        var sector = (int)Math.Round(degrees / 45);
        return (((sector % 8) + 8) % 8) switch
        {
            0 => DamageZone.Front,
            1 => DamageZone.FrontLeft,
            2 => DamageZone.Left,
            3 => DamageZone.RearLeft,
            4 => DamageZone.Rear,
            5 => DamageZone.RearRight,
            6 => DamageZone.Right,
            _ => DamageZone.FrontRight,
        };
    }
}

/// <summary>
/// Finds impacts in the car's lateral and longitudinal acceleration, in real time, sample by sample (any rate; iRacing
/// gives 60 Hz), and keeps the damage they did until the car is reset to the pits.
///
/// A car's own grip changes its acceleration over tenths of a second (a GT3 brakes at about 2 g, reached in 0.2-0.3
/// s), while a hit changes it by several g within a sample or two. So each sample's horizontal acceleration is
/// compared with its average 60-200 ms earlier: a change of <see cref="ThresholdG"/> or more starts an impact, whose
/// largest change (the jolt) decides the severity (<see cref="ImpactDamage.SeverityOf"/>) and whose direction decides
/// the zone (<see cref="ImpactDamage.ZoneOf"/>). The impact ends when the change falls back under half the threshold,
/// or after 0.25 s; the car's rebound off a wall in the next 0.4 s isn't counted as another hit.
///
/// LatAccel's sign isn't documented: it's taken as left positive (the car frame VelocityY uses) and checked against
/// cornering (Speed × YawRate is the acceleration toward the corner's inside, left positive), adopting the other sign
/// once that's clear, as the Rotation Model does.
///
/// Reset (damage cleared): the car in its pit stall (iRacing's reset puts it there, and a pit stop repairs it) or out
/// of the car (the garage; getting back in gives a repaired car). Replays are ignored. Pure: no I/O or clock.
/// </summary>
public sealed class ImpactDamageEstimator
{
    public const double Gravity = 9.80665;
    /// <summary>A change of horizontal acceleration this big (g) against the last 60-200 ms is an impact.</summary>
    public const double ThresholdG = 2.5;
    /// <summary>A jolt this big (g) or more is severity 10.</summary>
    public const double FullScaleG = 40;
    private const double BaselineFromSeconds = 0.06, BaselineToSeconds = 0.2;
    private const int MinBaselineSamples = 2;
    private const double MaxImpactSeconds = 0.25, ReboundSeconds = 0.4;
    // Telemetry stopping this long (pause, reconnect) starts the comparison over
    private const double MaxGapSeconds = 0.5;
    // LatAccel's sign: samples cornering harder than this (m/s²) are evidence; this many, this one-sided, decide it
    private const double SignMinCorneringMps2 = 4, SignMinSpeedMps = 10;
    private const int SignMinEvidence = 120;
    private const double SignAgreement = 0.8;

    private readonly List<(double Time, double Long, double Lat)> _history = [];
    private Dictionary<DamageZone, int> _zones = [];
    private ImpactHit? _lastHit;
    private ImpactDamageState _state = ImpactDamageState.None;
    private double? _lastTime;
    // The impact being measured: when it began and its largest change so far (forward, left, magnitude in g)
    private double? _impactStart;
    private (double Long, double Lat, double G) _peak;
    private double _reboundUntil = double.NegativeInfinity;
    private int _signAgree, _signDisagree;

    /// <summary>LatAccel's sign as learned so far: 1 left positive, -1 right positive.</summary>
    public int LatSign { get; private set; } = 1;

    /// <summary>The damage now.</summary>
    public ImpactDamageState Current => _state;

    /// <summary>A copy in exactly this state, to replay the same samples from here later and get the same answers.</summary>
    public ImpactDamageEstimator Clone()
    {
        var copy = new ImpactDamageEstimator
        {
            _zones = new Dictionary<DamageZone, int>(_zones),
            _lastHit = _lastHit,
            _state = _state,
            _lastTime = _lastTime,
            _impactStart = _impactStart,
            _peak = _peak,
            _reboundUntil = _reboundUntil,
            _signAgree = _signAgree,
            _signDisagree = _signDisagree,
            LatSign = LatSign,
        };
        copy._history.AddRange(_history);
        return copy;
    }

    /// <summary>Clears the damage (the car reset or repaired), and the comparison with it.</summary>
    public void Reset()
    {
        _zones = [];
        _lastHit = null;
        _state = ImpactDamageState.None;
        Restart();
    }

    /// <summary>Takes one sample; answers the damage after it.</summary>
    public ImpactDamageState Update(in ImpactInput input)
    {
        if (input.ReplayPlaying == true)
            return _state;
        if (input.InPitStall == true || input.OnTrack == false)
        {
            if (_zones.Count > 0 || _history.Count > 0)
                Reset();
            return _state;
        }
        if (input.SessionTime is not { } time || input.LatAccel is not { } latRaw || input.LongAccel is not { } longAccel
            || !float.IsFinite(latRaw) || !float.IsFinite(longAccel))
            return _state;
        if (_lastTime is { } last && (time <= last || time - last > MaxGapSeconds))
            Restart();
        _lastTime = time;

        LearnLatSign(latRaw, input.Speed, input.YawRate);
        var lat = latRaw * LatSign; // left positive
        var lng = (double)longAccel;

        // The average 60-200 ms ago
        double sumLong = 0, sumLat = 0;
        var n = 0;
        foreach (var h in _history)
        {
            var age = time - h.Time;
            if (age >= BaselineFromSeconds && age <= BaselineToSeconds)
            {
                sumLong += h.Long;
                sumLat += h.Lat;
                n++;
            }
        }
        _history.Add((time, lng, lat));
        _history.RemoveAll(h => time - h.Time > BaselineToSeconds);
        if (n < MinBaselineSamples)
            return _state;

        var dLong = (lng - sumLong / n) / Gravity;
        var dLat = (lat - sumLat / n) / Gravity;
        var g = Math.Sqrt(dLong * dLong + dLat * dLat);

        if (_impactStart is { } start)
        {
            if (g > _peak.G)
                _peak = (dLong, dLat, g);
            if (g < ThresholdG / 2 || time - start >= MaxImpactSeconds)
                Record(time);
        }
        else if (g >= ThresholdG && time >= _reboundUntil)
        {
            _impactStart = time;
            _peak = (dLong, dLat, g);
        }
        return _state;
    }

    private void Record(double time)
    {
        var hit = new ImpactHit(ImpactDamage.ZoneOf(_peak.Long, _peak.Lat), ImpactDamage.SeverityOf(_peak.G), Math.Round(_peak.G, 1), _impactStart ?? time);
        _impactStart = null;
        _reboundUntil = time + ReboundSeconds;
        _zones[hit.Zone] = ImpactDamage.Combine(_zones.GetValueOrDefault(hit.Zone), hit.Severity);
        _lastHit = hit;
        _state = new ImpactDamageState(new Dictionary<DamageZone, int>(_zones), hit);
    }

    // Forget the comparison (not the damage): a gap in the samples would compare across it
    private void Restart()
    {
        _history.Clear();
        _lastTime = null;
        _impactStart = null;
        _reboundUntil = double.NegativeInfinity;
    }

    private void LearnLatSign(float lat, float? speed, float? yawRate)
    {
        if (_signAgree + _signDisagree >= SignMinEvidence * 50)
            return; // long since decided
        if (speed is not { } v || yawRate is not { } r || v < SignMinSpeedMps)
            return;
        var centripetal = v * r; // toward the corner's inside, left positive
        if (Math.Abs(centripetal) < SignMinCorneringMps2 || Math.Abs(lat) < SignMinCorneringMps2)
            return;
        if (Math.Sign(lat) == Math.Sign(centripetal)) _signAgree++;
        else _signDisagree++;
        var total = _signAgree + _signDisagree;
        if (total < SignMinEvidence)
            return;
        var sign = _signDisagree >= total * SignAgreement ? -1 : _signAgree >= total * SignAgreement ? 1 : LatSign;
        if (sign != LatSign)
        {
            LatSign = sign;
            Restart(); // the samples kept so far are in the other sign
        }
    }
}
