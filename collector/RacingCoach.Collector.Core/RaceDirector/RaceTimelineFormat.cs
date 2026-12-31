using System.Text;

namespace RacingCoach.Collector.RaceDirector;

/// <summary>One car at one moment, in whole numbers as the timeline file keeps them. What iRacing didn't give is the
/// value it uses itself for "none" (-1, or 0 for a position), never a made-up 0.</summary>
public struct CarSample
{
    /// <summary>Millionths of a lap past the start/finish line, or -1 when unknown.</summary>
    public int Pct;
    public int Lap;
    public int LapsCompleted;
    /// <summary>iRacing's official race position, overall and in class, 1-based; 0 when it has none.</summary>
    public int Position;
    public int ClassPosition;
    /// <summary>iRacing's track surface: -1 not in the world, 0 off track, 1 pit stall, 2 approaching pits, 3 on track.</summary>
    public int Surface;
    public bool OnPitRoad;
    /// <summary>CarIdxF2Time (the race gap to the leader), last lap and best lap in ms, or -1.</summary>
    public int GapMs, LastLapMs, BestLapMs;

    public static readonly CarSample Missing = new() { Pct = -1, Lap = -1, LapsCompleted = -1, Surface = -1, GapMs = -1, LastLapMs = -1, BestLapMs = -1 };
    public readonly bool Present => Surface >= 0 && Pct >= 0;
}

/// <summary>The driver's own car, which iRacing says more about. Null: not available.</summary>
public readonly record struct PlayerSample(int? SpeedCms, int? Incidents, int? TeamIncidents, int? YawMradS, int? LatCms2,
    int? LongCms2, bool InCar, bool InPitStall);

/// <summary>The race itself: iRacing's flag bits and session state, and what's left of it. Null: not available.</summary>
public readonly record struct SessionSample(uint? Flags, int? State, int? TimeRemainMs, int? LapsRemain);

/// <summary>Everything the collector copies out of one telemetry sample for the race timeline.</summary>
public sealed class RaceFrame
{
    public required int SessionNum { get; init; }
    /// <summary>iRacing's SessionTime in ms, the timeline's clock (and, later, the replay's).</summary>
    public required long TimeMs { get; init; }
    /// <summary>By CarIdx; CarSample.Missing where there's no car.</summary>
    public required CarSample[] Cars { get; init; }
    public int PlayerCarIdx { get; init; } = -1;
    public PlayerSample? Player { get; init; }
    public SessionSample Session { get; init; }
}

/// <summary>
/// The race timeline's file format, "RDT1", read by the website's src/lib/raceDirector/timelineFormat.ts: change both
/// together, with the shared fixture in scripts/fixtures/race-timeline-v1.json. A chunk is the four letters and then
/// records, each a kind byte, the ms since the record before (from 0 for a chunk's first, so chunks stand alone) and:
///   1 field:   car count, then per car its CarIdx, a mask of what changed since that car's last record in this chunk,
///              and each changed value as a zigzag difference
///   2 player:  seven values, each 0 for missing, else the zigzag value plus 1; the last holds the in-car and stall bits
///   3 session: flags, state, time remaining, laps remaining, each 0 for missing, else the value plus 1
///   4 marker:  a UTF-8 JSON object with a "kind" (gap, weather, driver, resume)
/// Every number is a variable-length unsigned integer, 7 bits a byte. A file cut off mid-record is read up to there.
/// </summary>
public sealed class RaceTimelineEncoder
{
    public static readonly byte[] Magic = "RDT1"u8.ToArray();
    public const byte FieldRecord = 1, PlayerRecord = 2, SessionRecord = 3, MarkerRecord = 4;
    public const int MaxCars = 128, MaxMarkerBytes = 8192;

    private readonly MemoryStream _buffer = new();
    private readonly CarSample[] _last = new CarSample[MaxCars];
    private long _timeMs;

    public RaceTimelineEncoder() => Reset();

    /// <summary>Bytes written since the last Take.</summary>
    public int Pending => (int)_buffer.Length;

    /// <summary>Starts a new chunk.</summary>
    public void Reset()
    {
        _buffer.SetLength(0);
        _buffer.Write(Magic);
        Array.Clear(_last);
        _timeMs = 0;
    }

    /// <summary>The bytes since the last call, whole records only.</summary>
    public byte[] Take()
    {
        var bytes = _buffer.ToArray();
        _buffer.SetLength(0);
        return bytes;
    }

    public void WriteField(long timeMs, IReadOnlyList<(int CarIdx, CarSample Sample)> cars)
    {
        if (cars.Count == 0)
            return;
        Start(FieldRecord, timeMs);
        Unsigned((ulong)cars.Count);
        foreach (var (idx, now) in cars)
        {
            ref var was = ref _last[idx];
            var status = now.Surface + 1 + (now.OnPitRoad ? 8 : 0);
            var wasStatus = was.Surface + 1 + (was.OnPitRoad ? 8 : 0);
            Span<int> differences =
            [
                now.Pct - was.Pct, now.Lap - was.Lap, now.LapsCompleted - was.LapsCompleted, now.Position - was.Position,
                now.ClassPosition - was.ClassPosition, status - wasStatus, now.GapMs - was.GapMs, now.LastLapMs - was.LastLapMs,
                now.BestLapMs - was.BestLapMs,
            ];
            var mask = 0;
            for (var i = 0; i < differences.Length; i++)
                if (differences[i] != 0)
                    mask |= 1 << i;
            Unsigned((ulong)idx);
            Unsigned((ulong)mask);
            foreach (var difference in differences)
                if (difference != 0)
                    Signed(difference);
            was = now;
        }
    }

    public void WritePlayer(long timeMs, PlayerSample p)
    {
        Start(PlayerRecord, timeMs);
        Optional(p.SpeedCms);
        Optional(p.Incidents);
        Optional(p.TeamIncidents);
        Optional(p.YawMradS);
        Optional(p.LatCms2);
        Optional(p.LongCms2);
        Unsigned((p.InCar ? 1u : 0u) | (p.InPitStall ? 2u : 0u));
    }

    public void WriteSession(long timeMs, SessionSample s)
    {
        Start(SessionRecord, timeMs);
        Unsigned(s.Flags is { } flags ? flags + 1UL : 0);
        Unsigned(s.State is >= 0 and { } state ? (ulong)state + 1 : 0);
        Unsigned(s.TimeRemainMs is >= 0 and { } time ? (ulong)time + 1 : 0);
        Unsigned(s.LapsRemain is >= 0 and { } laps ? (ulong)laps + 1 : 0);
    }

    public void WriteMarker(long timeMs, string json)
    {
        var bytes = Encoding.UTF8.GetBytes(json);
        if (bytes.Length > MaxMarkerBytes)
            return;
        Start(MarkerRecord, timeMs);
        Unsigned((ulong)bytes.Length);
        _buffer.Write(bytes);
    }

    private void Start(byte kind, long timeMs)
    {
        _buffer.WriteByte(kind);
        // Time never goes back within a chunk: the recorder starts another one when iRacing's does
        Unsigned((ulong)Math.Max(0, timeMs - _timeMs));
        _timeMs = Math.Max(_timeMs, timeMs);
    }

    private void Optional(int? value) => Unsigned(value is { } v ? ZigZag(v) + 1 : 0);
    private void Signed(int value) => Unsigned(ZigZag(value));
    private static ulong ZigZag(long v) => (ulong)((v << 1) ^ (v >> 63));

    private void Unsigned(ulong value)
    {
        while (value >= 0x80)
        {
            _buffer.WriteByte((byte)(value | 0x80));
            value >>= 7;
        }
        _buffer.WriteByte((byte)value);
    }
}

/// <summary>Walks a chunk's records without unpacking them, to recover one the collector was writing when it stopped.</summary>
public static class RaceTimelineScan
{
    /// <summary>How many bytes of the chunk are whole records, and the first and last record's times. Length 0: not a
    /// timeline, or nothing whole in it.</summary>
    public static (int Length, long FirstMs, long LastMs, int Records) Whole(ReadOnlySpan<byte> bytes)
    {
        if (!bytes.StartsWith(RaceTimelineEncoder.Magic))
            return default;
        int at = 4, whole = 0, records = 0;
        long time = 0, first = 0;
        while (at < bytes.Length)
        {
            var kind = bytes[at++];
            if (!Unsigned(bytes, ref at, out var dt))
                break;
            var ok = true;
            switch (kind)
            {
                case RaceTimelineEncoder.FieldRecord:
                    ok = Unsigned(bytes, ref at, out var cars) && cars <= RaceTimelineEncoder.MaxCars;
                    for (ulong c = 0; ok && c < cars; c++)
                    {
                        ok = Unsigned(bytes, ref at, out _) & Unsigned(bytes, ref at, out var mask);
                        for (var n = System.Numerics.BitOperations.PopCount(mask); ok && n > 0; n--)
                            ok = Unsigned(bytes, ref at, out _);
                    }
                    break;
                case RaceTimelineEncoder.PlayerRecord:
                    for (var i = 0; ok && i < 7; i++)
                        ok = Unsigned(bytes, ref at, out _);
                    break;
                case RaceTimelineEncoder.SessionRecord:
                    for (var i = 0; ok && i < 4; i++)
                        ok = Unsigned(bytes, ref at, out _);
                    break;
                case RaceTimelineEncoder.MarkerRecord:
                    ok = Unsigned(bytes, ref at, out var length) && length <= (ulong)(bytes.Length - at);
                    if (ok)
                        at += (int)length;
                    break;
                default:
                    ok = false;
                    break;
            }
            if (!ok)
                break;
            time += (long)dt;
            if (records++ == 0)
                first = time;
            whole = at;
        }
        return (whole, first, time, records);
    }

    private static bool Unsigned(ReadOnlySpan<byte> bytes, ref int at, out ulong value)
    {
        value = 0;
        for (var shift = 0; shift < 64 && at < bytes.Length; shift += 7)
        {
            var b = bytes[at++];
            value |= (ulong)(b & 0x7F) << shift;
            if (b < 0x80)
                return true;
        }
        return false;
    }
}
