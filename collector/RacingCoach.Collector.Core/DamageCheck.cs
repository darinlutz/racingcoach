namespace RacingCoach.Collector.Simulators;

/// <summary>
/// Checks the damage the accelerations suggest (ImpactDamageEstimator) against what iRacing says, so a hard hit that did
/// no damage isn't shown as damage. iRacing gives apps no way to ask its spotter, who only ever speaks, so this reads
/// the car's own state instead: EngineWarnings' irsdk_mandRepNeeded (0x80) and irsdk_optRepNeeded (0x100), set within moments
/// of the damage, on track, until it's repaired (PitRepairLeft and PitOptRepairLeft stay 0 until the car is in its pit
/// stall); SessionFlags' repair (meatball) flag; and the areas its damage variables name, when it has any.
///
/// A hit waits up to <see cref="WaitSeconds"/> for iRacing to report damage, then is dropped. Where iRacing names the
/// area (front, rear, left, right), that's where the damage is shown: with the severity of the hits measured there,
/// else of the worst one measured elsewhere, else by whether the repair is mandatory. Optional repairs with no hit
/// measured and no area aren't shown: iRacing sets that bit for a traffic cone, which its spotter calls no damage.
/// Without EngineWarnings or any damage variable (ACC) there's nothing to check with, and the estimate stands. Pure.
/// </summary>
public sealed class DamageCheck
{
    public const int MandatoryRepairBit = 0x80, OptionalRepairBit = 0x100;
    public const uint RepairFlagBit = 0x100000;
    /// <summary>How long iRacing has to report the damage a hit did.</summary>
    public const double WaitSeconds = 3;
    // An area iRacing names with no hit measured: mandatory repairs are severe, others moderate
    private const int MandatorySeverity = 7, OptionalSeverity = 4;

    private readonly Dictionary<DamageZone, int> _confirmed = [];
    private readonly List<ImpactHit> _waiting = [];
    private ImpactDamageState _measured = ImpactDamageState.None;
    private ImpactHit? _seen, _lastConfirmed;
    private CarDamageAreas? _areas;
    private bool _known, _mandatory;

    /// <summary>A hit iRacing has answered for: true damaged the car, false didn't.</summary>
    public event Action<ImpactHit, bool>? Checked;

    public void Update(double? sessionTime, ImpactDamageState measured, int? engineWarnings, uint? sessionFlags, CarDamageAreas? areas)
    {
        _measured = measured;
        _areas = areas;
        _known = engineWarnings is not null || areas is not null;
        _mandatory = ((engineWarnings ?? 0) & MandatoryRepairBit) != 0 || ((sessionFlags ?? 0) & RepairFlagBit) != 0;
        if (measured.LastHit is not { } last)
        {
            // Nothing hit since the car was last reset or repaired
            _confirmed.Clear();
            _waiting.Clear();
            _seen = _lastConfirmed = null;
        }
        else if (last != _seen)
        {
            _seen = last;
            _waiting.Add(last);
        }
        if (!_known)
            return;
        if (_mandatory || ((engineWarnings ?? 0) & OptionalRepairBit) != 0 || areas is { Any: true })
        {
            foreach (var hit in _waiting)
            {
                _confirmed[hit.Zone] = ImpactDamage.Combine(_confirmed.GetValueOrDefault(hit.Zone), hit.Severity);
                _lastConfirmed = hit;
                Checked?.Invoke(hit, true);
            }
            _waiting.Clear();
            return;
        }
        // No damage: what there was has been repaired, and a hit that's had its time did none
        _confirmed.Clear();
        _lastConfirmed = null;
        foreach (var hit in _waiting.Where(h => sessionTime is { } now && (now - h.SessionTime > WaitSeconds || now < h.SessionTime)).ToList())
        {
            _waiting.Remove(hit);
            Checked?.Invoke(hit, false);
        }
    }

    public void Reset() => Update(null, ImpactDamageState.None, null, null, null);

    /// <summary>The damage to show: where and how badly, the areas left to shade (null once there are zones), and
    /// whether iRacing says the car is damaged (null when it can't be asked).</summary>
    public (ImpactDamageState Impacts, CarDamageAreas? Areas, bool? Reported) Result()
    {
        if (!_known)
            return (_measured, _areas, null);
        var zones = new Dictionary<DamageZone, int>(_confirmed);
        if (_areas is { } a && (a.Front || a.Rear || a.Left || a.Right))
        {
            var elsewhere = zones.Where(z => !Touches(a, z.Key)).ToList();
            foreach (var z in elsewhere)
                zones.Remove(z.Key);
            var severity = elsewhere.Count > 0 ? elsewhere.Max(z => z.Value) : _mandatory ? MandatorySeverity : OptionalSeverity;
            foreach (var (hit, zone, only) in new[]
            {
                (a.Front, DamageZone.Front, new CarDamageAreas(true, false, false, false, false)),
                (a.Rear, DamageZone.Rear, new CarDamageAreas(false, true, false, false, false)),
                (a.Left, DamageZone.Left, new CarDamageAreas(false, false, true, false, false)),
                (a.Right, DamageZone.Right, new CarDamageAreas(false, false, false, true, false)),
            })
            {
                if (hit && !zones.Keys.Any(z => Touches(only, z)))
                    zones[zone] = severity;
            }
        }
        var last = _lastConfirmed is { } l && zones.ContainsKey(l.Zone) ? l : null;
        return (new ImpactDamageState(zones, last), zones.Count > 0 ? null : _areas, zones.Count > 0 || _mandatory || _areas is { Any: true });
    }

    // `is` patterns bind tighter than &&, so each line is: this area hit, and the zone one of its three
    private static bool Touches(CarDamageAreas areas, DamageZone zone) =>
        (areas.Front && zone is DamageZone.Front or DamageZone.FrontLeft or DamageZone.FrontRight)
        || (areas.Rear && zone is DamageZone.Rear or DamageZone.RearLeft or DamageZone.RearRight)
        || (areas.Left && zone is DamageZone.Left or DamageZone.FrontLeft or DamageZone.RearLeft)
        || (areas.Right && zone is DamageZone.Right or DamageZone.FrontRight or DamageZone.RearRight);
}
