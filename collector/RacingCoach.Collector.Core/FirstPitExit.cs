namespace RacingCoach.Collector.Simulators;

// Session numbers repeat across weekends. A new session must see its own pit lane sample before an exit.
public sealed class FirstPitExit
{
    private (int Session, int SubSession, int Number, string Track, string Car)? _session;
    private bool _inPits;
    private bool _exited;
    private int _generation;
    public int Generation => Volatile.Read(ref _generation);

    public void Disconnect()
    {
        Interlocked.Increment(ref _generation);
        _inPits = false;
        // Without a stable weekend ID (e.g. ACC), a reconnect may be a new event.
        if (_session is { Session: 0, SubSession: 0 }) _session = null;
    }

    public bool Observe(int session, int subSession, int number, string track, string car, bool? onPitRoad)
    {
        var key = (session, subSession, number, track, car);
        if (_session != key)
        {
            Interlocked.Increment(ref _generation);
            _inPits = _exited = false;
            _session = key;
        }
        if (_exited || onPitRoad is null) return false;
        _exited = _inPits && !onPitRoad.Value;
        _inPits = onPitRoad.Value;
        return _exited;
    }
}
