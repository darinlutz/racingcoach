namespace RacingCoach.Collector.RaceDirector;

/// <summary>
/// Decides which of the 10 Hz frames are kept, car by car: twice a second normally, 5 times a second for cars racing
/// closely, and all of them for cars that may be in an incident. Frames wait here for BufferMs before they're
/// written, so an incident is kept at the full rate from before it happened. Not thread safe; no I/O.
/// </summary>
public sealed class RaceTimelineSampler(Action<RaceFrame, IReadOnlyList<(int CarIdx, CarSample Sample)>> write)
{
    public const int BaseMs = 500, BattleMs = 200, BufferMs = 6000, BurstAfterMs = 6000, BattleHoldMs = 3000;
    /// <summary>Before the field moves off (state under 3, sitting on the grid) a car is kept this often.</summary>
    public const int WaitingMs = 2000;
    /// <summary>Cars this close on the road (seconds) are racing closely.</summary>
    public const double BattleGapSeconds = 1.0;
    /// <summary>Cars this close to one in trouble (share of the lap) are kept at the full rate too.</summary>
    public const double NearbyLaps = 0.012;
    // A car that loses half its speed within a second, harder than any braking zone does it
    private const double SuddenSlowShare = 0.5;

    private readonly Queue<RaceFrame> _buffer = new();
    private readonly long[] _kept = Filled(), _battleUntil = Filled(), _burstFrom = Filled(), _burstUntil = Filled();
    private readonly bool[] _wasPresent = new bool[RaceTimelineEncoder.MaxCars];
    private readonly List<(int, CarSample)> _out = [];
    private readonly List<(int Idx, int Pct)> _order = [];
    private RaceFrame? _previous, _secondAgo;
    private readonly double[] _rate = new double[RaceTimelineEncoder.MaxCars];
    private readonly double[] _rateSecondAgo = new double[RaceTimelineEncoder.MaxCars];
    private int? _incidents;

    public void Push(RaceFrame frame)
    {
        if (_previous is { } last && frame.TimeMs <= last.TimeMs)
            return;
        Triggers(frame);
        _buffer.Enqueue(frame);
        _previous = frame;
        while (_buffer.Count > 0 && frame.TimeMs - _buffer.Peek().TimeMs >= BufferMs)
            Emit(_buffer.Dequeue());
    }

    /// <summary>Writes everything still waiting, at the end of a race or when recording stops.</summary>
    public void Flush()
    {
        while (_buffer.Count > 0)
            Emit(_buffer.Dequeue());
        _previous = _secondAgo = null;
    }

    /// <summary>After a new chunk starts, every car's next frame is written.</summary>
    public void NewChunk() => Array.Fill(_kept, long.MinValue / 2);

    private void Triggers(RaceFrame frame)
    {
        var cars = frame.Cars;
        if (frame.Player?.Incidents is { } incidents)
        {
            if (_incidents is { } before && incidents > before && frame.PlayerCarIdx >= 0)
                Burst(frame, frame.PlayerCarIdx);
            _incidents = incidents;
        }
        if (_previous is { } previous)
        {
            // Speeds (laps a second) over about a second, to notice a sudden stop
            if (_secondAgo is null || frame.TimeMs - _secondAgo.TimeMs >= 1000)
            {
                if (_secondAgo is { } from)
                    for (var i = 0; i < cars.Length; i++)
                    {
                        _rateSecondAgo[i] = _rate[i];
                        _rate[i] = cars[i].Present && from.Cars[i].Present
                            ? Wrapped(cars[i].Pct - from.Cars[i].Pct) / (double)(frame.TimeMs - from.TimeMs)
                            : 0;
                        if (cars[i].Surface == 3 && !cars[i].OnPitRoad && _rateSecondAgo[i] > 1 && _rate[i] < _rateSecondAgo[i] * SuddenSlowShare)
                            Burst(frame, i);
                    }
                _secondAgo = frame;
            }
            for (var i = 0; i < cars.Length; i++)
            {
                if (cars[i].Surface == 0 && previous.Cars[i].Surface == 3)
                    Burst(frame, i);
            }
        }

        _order.Clear();
        for (var i = 0; i < cars.Length; i++)
            if (cars[i].Present && !cars[i].OnPitRoad)
                _order.Add((i, cars[i].Pct));
        _order.Sort((a, b) => a.Pct.CompareTo(b.Pct));
        for (var k = 0; _order.Count > 1 && k < _order.Count; k++)
        {
            var (behind, pct) = _order[k];
            var (ahead, aheadPct) = _order[(k + 1) % _order.Count];
            var gap = aheadPct - pct;
            if (gap < 0)
                gap += 1_000_000;
            // The follower's own speed turns the distance into time; a crawling field (the grid, a caution) isn't a battle
            if (_rate[behind] > 0.8 && gap / _rate[behind] < BattleGapSeconds * 1000)
                _battleUntil[behind] = _battleUntil[ahead] = frame.TimeMs + BattleHoldMs;
        }
    }

    private void Burst(RaceFrame frame, int car)
    {
        if (car >= frame.Cars.Length)
            return;
        Mark(car);
        if (!frame.Cars[car].Present)
            return;
        for (var i = 0; i < frame.Cars.Length; i++)
            if (frame.Cars[i].Present && !frame.Cars[i].OnPitRoad && Math.Abs(Wrapped(frame.Cars[i].Pct - frame.Cars[car].Pct)) < NearbyLaps * 1e6)
                Mark(i);

        void Mark(int i)
        {
            // Two bursts that meet are one; otherwise this one starts BufferMs back, as far as the buffer goes
            if (frame.TimeMs - BufferMs > _burstUntil[i])
                _burstFrom[i] = frame.TimeMs - BufferMs;
            _burstUntil[i] = frame.TimeMs + BurstAfterMs;
        }
    }

    private void Emit(RaceFrame frame)
    {
        _out.Clear();
        var t = frame.TimeMs;
        var waiting = frame.Session.State is >= 0 and < 3;
        for (var i = 0; i < frame.Cars.Length; i++)
        {
            ref readonly var car = ref frame.Cars[i];
            if (!car.Present && !_wasPresent[i])
                continue;
            var every = t >= _burstFrom[i] && t <= _burstUntil[i] ? 0
                : waiting ? WaitingMs
                : t <= _battleUntil[i] ? BattleMs
                : BaseMs;
            // A car appearing or leaving the world is always written, once. The slack takes in the frames' own jitter
            if (car.Present == _wasPresent[i] && t - _kept[i] < every - 40)
                continue;
            _out.Add((i, car));
            _kept[i] = t;
            _wasPresent[i] = car.Present;
        }
        write(frame, _out);
    }

    private static int Wrapped(int difference) => difference > 500_000 ? difference - 1_000_000 : difference < -500_000 ? difference + 1_000_000 : difference;

    private static long[] Filled()
    {
        var values = new long[RaceTimelineEncoder.MaxCars];
        Array.Fill(values, long.MinValue / 2);
        return values;
    }
}
