using System.Diagnostics;
using System.Text.Json;
using System.Threading.Channels;

namespace RacingCoach.Collector.RaceDirector;

public enum RaceRecorderState { Off, Waiting, Recording }

/// <summary>What the window shows about the recorder.</summary>
public sealed record RaceRecorderStatus(RaceRecorderState State, string? Race, long Frames, long Dropped, long BytesWritten, double WorkerMs);

/// <summary>
/// Records a lightweight timeline of every race, for the website's AI Race Director. The telemetry thread only copies
/// a frame ten times a second and leaves it in a bounded queue (Offer); a worker does the rest, so a slow disk can
/// never hold up the telemetry: a full queue drops frames and counts them. A failure here is logged and stops only this.
/// </summary>
public sealed class RaceTimelineRecorder : IAsyncDisposable
{
    public const int FrameMs = 100, PlayerMs = 500, FlushMs = 5000, ChunkMs = 180_000, ChunkBytes = 512 * 1024, QueueSize = 256;
    /// <summary>Recording goes on this long into the cool-down, for the cars still finishing.</summary>
    public const int CoolDownMs = 90_000;

    private abstract record Message;
    private sealed record FrameMessage(RaceFrame Frame) : Message;
    private sealed record MetaMessage(IReadOnlyList<RaceMeta> Races) : Message;
    private sealed record MarkerMessage(string Kind, object Detail) : Message;
    private sealed record StopMessage(TaskCompletionSource Done) : Message;

    private readonly RaceTimelineStore _store;
    private readonly Action<string, bool> _log;
    private readonly Action<string>? _raceChanged;
    private readonly Channel<Message> _queue = Channel.CreateBounded<Message>(new BoundedChannelOptions(QueueSize) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
    private readonly Task _worker;

    // The telemetry thread's own
    private HashSet<int> _raceSessions = [];
    private long _offeredMs = long.MinValue;
    private int _offeredSession = -1;
    private long _dropped, _frames, _bytes, _workerTicks;
    private volatile bool _enabled;
    private volatile string? _race;

    // The worker's own
    private readonly RaceTimelineEncoder _encoder = new();
    private readonly RaceTimelineSampler _sampler;
    private IReadOnlyList<RaceMeta> _races = [];
    private RaceMeta? _open;
    private string _key = "";
    private int _seq;
    private long _chunkStartMs = -1, _lastMs, _flushedMs, _playerMs, _sessionMs, _coolDownMs = -1, _droppedAtOpen;
    private int _chunkBytes;
    private SessionSample? _session;
    private bool _closed; // this race is over; its later frames are ignored

    public RaceTimelineRecorder(RaceTimelineStore store, Action<string, bool> log, Action<string>? raceChanged = null)
    {
        (_store, _log, _raceChanged) = (store, log, raceChanged);
        _sampler = new RaceTimelineSampler(WriteField);
        _worker = Task.Run(WorkAsync);
    }

    /// <summary>Off until the account may use AI Race Director. Turned off mid-race, what's recorded stays.</summary>
    public bool Enabled
    {
        get => _enabled;
        set
        {
            if (_enabled && !value)
                _ = StopAsync();
            _enabled = value;
        }
    }

    public RaceRecorderStatus Status => new(!_enabled ? RaceRecorderState.Off : _race is null ? RaceRecorderState.Waiting : RaceRecorderState.Recording,
        _race, Interlocked.Read(ref _frames), Interlocked.Read(ref _dropped), Interlocked.Read(ref _bytes),
        Interlocked.Read(ref _workerTicks) * 1000.0 / Stopwatch.Frequency);

    /// <summary>Frames waiting for the worker.</summary>
    public int Backlog => _queue.Reader.Count;

    /// <summary>The race sessions of the event, from session info, each time it changes.</summary>
    public void SetRaces(IReadOnlyList<RaceMeta> races)
    {
        _raceSessions = [.. races.Select(r => r.SessionNum)];
        if (_enabled && races.Count > 0)
            _queue.Writer.TryWrite(new MetaMessage(races));
    }

    /// <summary>Whether a sample is due, so the telemetry thread copies nothing it won't use.</summary>
    public bool Wants(int sessionNum, double sessionTime)
    {
        if (!_enabled || !_raceSessions.Contains(sessionNum))
            return false;
        var ms = (long)(sessionTime * 1000);
        if (sessionNum == _offeredSession && ms >= _offeredMs && ms - _offeredMs < FrameMs - 5)
            return false;
        (_offeredSession, _offeredMs) = (sessionNum, ms);
        return true;
    }

    /// <summary>Takes a frame; never waits.</summary>
    public void Offer(RaceFrame frame)
    {
        if (_queue.Writer.TryWrite(new FrameMessage(frame)))
            Interlocked.Increment(ref _frames);
        else
            Interlocked.Increment(ref _dropped);
    }

    /// <summary>Notes something that isn't in the samples (weather, a measured impact).</summary>
    public void Mark(string kind, object detail)
    {
        if (_enabled && _race is not null)
            _queue.Writer.TryWrite(new MarkerMessage(kind, detail));
    }

    /// <summary>Leaving the race (iRacing closed, the collector closing): what's there is saved and can be uploaded.</summary>
    public async Task StopAsync()
    {
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            await _queue.Writer.WriteAsync(new StopMessage(done));
            await done.Task;
        }
        catch (ChannelClosedException)
        {
        }
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        _queue.Writer.TryComplete();
        await _worker;
    }

    private async Task WorkAsync()
    {
        await foreach (var message in _queue.Reader.ReadAllAsync())
        {
            var started = Stopwatch.GetTimestamp();
            try
            {
                switch (message)
                {
                    case FrameMessage f: OnFrame(f.Frame); break;
                    case MetaMessage m: OnRaces(m.Races); break;
                    case MarkerMessage m when _open is not null: WriteMarker(m.Kind, m.Detail); break;
                    case StopMessage s: Close(); _closed = false; break;
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or ArgumentException)
            {
                _log($"AI Race Director: could not save the race timeline ({e.Message}). Recording it stops until the next race; laps and everything else carry on.", true);
                _open = null;
                _race = null;
                _closed = true;
            }
            finally
            {
                if (message is StopMessage s)
                    s.Done.TrySetResult();
                Interlocked.Add(ref _workerTicks, Stopwatch.GetTimestamp() - started);
            }
        }
    }

    private void OnRaces(IReadOnlyList<RaceMeta> races)
    {
        var before = _races;
        _races = races;
        // Results come in, and turn official, after the race too: any race already on disk takes them
        foreach (var race in races)
        {
            var key = _open is not null && race.SessionNum == _open.SessionNum && SameEvent(race, _open) ? _key : race.RaceKey;
            if (before.FirstOrDefault(r => r.RaceKey == race.RaceKey) is { } was && Same(was, race))
                continue;
            if (key == _key && _open is not null)
            {
                foreach (var driver in race.Drivers)
                    if (_open.Drivers.FirstOrDefault(d => d.CarIdx == driver.CarIdx) is { } old && old.Name != driver.Name)
                        WriteMarker("driver", new { carIdx = driver.CarIdx, name = driver.Name, customerId = driver.CustomerId, from = old.Name });
                _open = race with { RaceKey = key, StartedAt = _open.StartedAt };
                SaveMeta(key, _open);
            }
            else if (RaceTimelineStore.ValidKey(key) && !key.StartsWith("local-", StringComparison.Ordinal) && _store.Load(key)?.Meta is { } saved)
            {
                SaveMeta(key, race with { StartedAt = saved.StartedAt });
                _raceChanged?.Invoke(key);
            }
        }
    }

    // Drivers who left are no longer in session info; the race keeps them. Results only ever get better
    private void SaveMeta(string key, RaceMeta meta) => _store.Update(key, r =>
    {
        if (r.Meta is { } was)
            meta = meta with
            {
                Drivers = [.. meta.Drivers, .. was.Drivers.Where(d => meta.Drivers.All(n => n.CarIdx != d.CarIdx))],
                Grid = meta.Grid.Count > 0 ? meta.Grid : was.Grid,
                Results = was.ResultsOfficial && !meta.ResultsOfficial || meta.Results.Count == 0 ? was.Results : meta.Results,
                ResultsOfficial = was.ResultsOfficial || meta.ResultsOfficial,
                Weather = was.Weather ?? meta.Weather,
            };
        r.Meta = meta;
        r.MetaChanged = true;
    });

    private static bool SameEvent(RaceMeta a, RaceMeta b) =>
        a.SubSessionId == b.SubSessionId && a.TrackKey == b.TrackKey && a.SessionUniqueId == b.SessionUniqueId;

    private static bool Same(RaceMeta a, RaceMeta b) =>
        JsonSerializer.Serialize(a with { StartedAt = default, Weather = null }, RaceMeta.Json) == JsonSerializer.Serialize(b with { StartedAt = default, Weather = null }, RaceMeta.Json);

    private void OnFrame(RaceFrame frame)
    {
        if (_races.FirstOrDefault(r => r.SessionNum == frame.SessionNum) is not { } race)
            return;
        if (_open is not null && (_open.SessionNum != race.SessionNum || !SameEvent(_open, race)))
        {
            Close();
            _closed = false;
        }
        // iRacing's clock only goes back when an offline session restarts: that's another race. Online it's the same one
        if (_open is not null && frame.TimeMs < _lastMs - 5000)
        {
            Close();
            _closed = false;
        }
        if (_open is null)
        {
            if (_closed)
                return;
            Open(race, frame);
        }

        if (frame.Session.State == 6)
        {
            if (_coolDownMs < 0)
                _coolDownMs = frame.TimeMs;
            if (frame.TimeMs - _coolDownMs > CoolDownMs)
            {
                Close();
                _closed = true;
                return;
            }
        }

        _sawFinish |= frame.Session.State is >= 5;
        _lastMs = Math.Max(_lastMs, frame.TimeMs);
        _sampler.Push(frame);
        if (frame.TimeMs - _flushedMs >= FlushMs)
            Flush(frame.TimeMs);
    }

    private void Open(RaceMeta race, RaceFrame frame)
    {
        _key = race.SubSessionId > 0 || race.Source == "replay" ? race.RaceKey : _store.FindOffline(race, frame.TimeMs) ?? $"local-{Guid.NewGuid():n}";
        var before = _store.Load(_key);
        _open = race with { RaceKey = _key, StartedAt = before?.Meta?.StartedAt ?? DateTimeOffset.UtcNow - TimeSpan.FromMilliseconds(Math.Max(0, frame.TimeMs)) };
        SaveMeta(_key, _open);
        _store.Update(_key, r => r.Ended = false);
        _seq = _store.NextSeq(_key);
        _encoder.Reset();
        _sampler.NewChunk();
        (_chunkStartMs, _chunkBytes, _coolDownMs, _session, _sawFinish) = (-1, 0, -1, null, false);
        _lastMs = _flushedMs = frame.TimeMs;
        _playerMs = _sessionMs = long.MinValue / 2;
        _droppedAtOpen = Interlocked.Read(ref _dropped);
        _race = _key;
        if (before is { Chunks.Count: > 0 })
        {
            _pendingMarker = JsonSerializer.Serialize(new { kind = "resume", fromMs = before.Chunks.Max(c => c.ToMs), toMs = frame.TimeMs }, RaceMeta.Json);
            _log("AI Race Director: back in the race; its timeline carries on.", false);
        }
        else
        {
            _log("AI Race Director: recording this race's timeline.", false);
        }
    }

    private string? _pendingMarker;
    private int? _playerIncidents;
    private bool _sawFinish;

    // A frame leaving the sampler: the cars it kept, then the driver's own car and the session when they're due. They
    // go through the same delay as the cars, so everything is written in order
    private void WriteField(RaceFrame frame, IReadOnlyList<(int CarIdx, CarSample Sample)> cars)
    {
        var timeMs = frame.TimeMs;
        if (_chunkStartMs < 0)
            _chunkStartMs = timeMs;
        if (_pendingMarker is { } marker)
        {
            _encoder.WriteMarker(timeMs, marker);
            _pendingMarker = null;
        }
        if (_session is not { } was || was.Flags != frame.Session.Flags || was.State != frame.Session.State || timeMs - _sessionMs >= 10_000)
        {
            _encoder.WriteSession(timeMs, frame.Session);
            (_session, _sessionMs) = (frame.Session, timeMs);
        }
        if (frame.Player is { } player && (timeMs - _playerMs >= PlayerMs - 40 || player.Incidents != _playerIncidents))
        {
            _encoder.WritePlayer(timeMs, player);
            (_playerMs, _playerIncidents) = (timeMs, player.Incidents);
        }
        _encoder.WriteField(timeMs, cars);
    }

    private void WriteMarker(string kind, object detail)
    {
        // Written with the frame being written now, so it says its own time
        var fields = JsonSerializer.SerializeToNode(detail, RaceMeta.Json)!.AsObject();
        fields["kind"] = kind;
        fields["atMs"] = _lastMs;
        _encoder.WriteMarker(_chunkStartMs < 0 ? _lastMs : 0, fields.ToJsonString());
    }

    private void Flush(long nowMs)
    {
        var bytes = _encoder.Take();
        _store.Append(_key, _seq, bytes);
        _chunkBytes += bytes.Length;
        Interlocked.Add(ref _bytes, bytes.Length);
        _flushedMs = nowMs;
        if (nowMs - _chunkStartMs >= ChunkMs && _chunkStartMs >= 0 || _chunkBytes >= ChunkBytes)
            NextChunk();
    }

    private void NextChunk()
    {
        _store.Finish(_key, _seq);
        _seq++;
        _encoder.Reset();
        _sampler.NewChunk();
        (_chunkStartMs, _chunkBytes, _session) = (-1, 0, null);
        _raceChanged?.Invoke(_key);
    }

    private void Close()
    {
        if (_open is null)
            return;
        _sampler.Flush();
        var bytes = _encoder.Take();
        _store.Append(_key, _seq, bytes);
        Interlocked.Add(ref _bytes, bytes.Length);
        _store.Finish(_key, _seq);
        var sawFinish = _sawFinish;
        var dropped = Interlocked.Read(ref _dropped) - _droppedAtOpen;
        _store.Update(_key, r =>
        {
            r.Ended = true;
            r.SawFinish |= sawFinish;
            r.DroppedFrames += dropped;
        });
        _log($"AI Race Director: race timeline saved{(sawFinish ? "" : " as far as it was recorded")}{(dropped > 0 ? $" ({dropped} samples skipped)" : "")}.", false);
        var key = _key;
        (_open, _race) = (null, null);
        _raceChanged?.Invoke(key);
    }
}
