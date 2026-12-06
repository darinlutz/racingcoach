using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

/// <summary>
/// Where iRacing says the driver's car is damaged, for the damage diagrams (the Live Racing tab, and the website's and
/// the TV's through each live update): iRacing's damage telemetry variables (since its Car Damage widget, and not
/// documented) are found by name once its variables are known (<see cref="CarDamage.IsDamageVariable"/>), logged once a
/// run so their names show in the activity log, and read at most four times a second. Null when iRacing has none.
/// </summary>
internal sealed class IRacingDamage(IRacingAdapter adapter, Action<string> log)
{
    private static readonly TimeSpan LookEvery = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan ReadEvery = TimeSpan.FromMilliseconds(250);
    private readonly object _lock = new();
    private IReadOnlyList<string> _names = [];
    private DateTime _lookedAt = DateTime.MinValue;
    private CarDamageAreas? _areas;
    private DateTime _readAt = DateTime.MinValue;
    private bool _logged;

    public CarDamageAreas? Areas()
    {
        lock (_lock)
        {
            var now = DateTime.UtcNow;
            if (now - _readAt < ReadEvery)
                return _areas;
            _readAt = now;
            if (_names.Count == 0 && now - _lookedAt >= LookEvery)
            {
                _lookedAt = now;
                var (variables, names) = adapter.DamageVariableNames();
                _names = names;
                if (variables > 0 && !_logged)
                {
                    _logged = true;
                    log(names.Count > 0
                        ? $"iRacing damage variables: {string.Join(", ", names)}."
                        : $"iRacing reports no damage variables (of {variables}); the damage diagram shows the repair times only.");
                }
            }
            _areas = _names.Count == 0 ? null : CarDamage.AreasFromIRacing(_names.Select(n => KeyValuePair.Create(n, adapter.Value(n))));
            return _areas;
        }
    }
}
