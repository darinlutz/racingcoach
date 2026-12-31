using System.Text.Json;

namespace RacingCoach.Collector.RaceDirector;

public enum RaceApiOutcome { Ok, Refused, Unauthorized, NotAllowed, RetryLater }

/// <summary>What the site answered to a race's metadata: its ID there and the chunks it already has.</summary>
public sealed record RaceBegun(string RaceId, IReadOnlyList<RaceChunkHave> Have);
public sealed record RaceChunkHave(int Seq, string Sha256);

/// <summary>The site's side of the uploads (RacingCoachApi in the collector; a stand-in in the tests).</summary>
public interface IRaceTimelineApi
{
    Task<(RaceApiOutcome Outcome, RaceBegun? Value, string Message)> BeginRaceAsync(string metaJson, CancellationToken ct);
    Task<(RaceApiOutcome Outcome, string Message)> UploadRaceChunkAsync(string raceId, RaceChunk chunk, byte[] body, CancellationToken ct);
    Task<(RaceApiOutcome Outcome, RaceCounts? Value, string Message)> FinalizeRaceAsync(string raceId, int chunks, bool sawFinish, CancellationToken ct);
}

/// <summary>
/// Sends saved race timelines to the site on its own task, a chunk at a time: while the race goes on, after it, and at
/// the next start for whatever is left. The site says which chunks it has, so nothing goes twice and an upload cut off
/// carries on. A chunk is deleted here only once the site has finalized the race with every one of them.
/// </summary>
public sealed class RaceTimelineUploader : IAsyncDisposable
{
    public static readonly TimeSpan FirstRetry = TimeSpan.FromSeconds(30), LastRetry = TimeSpan.FromMinutes(10);

    private readonly RaceTimelineStore _store;
    private readonly Action<string, bool> _log;
    private readonly SemaphoreSlim _wake = new(0, 1), _running = new(1, 1);
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _task;
    private volatile IRaceTimelineApi? _api;
    private readonly HashSet<string> _refused = []; // this run
    private int _failures;

    public RaceTimelineUploader(RaceTimelineStore store, Action<string, bool> log)
    {
        (_store, _log) = (store, log);
        _task = Task.Run(RunAsync);
    }

    /// <summary>How many chunks still have to go up, for the window.</summary>
    public int Waiting { get; private set; }
    public RaceCounts? LastCounts { get; private set; }

    public void UseApi(IRaceTimelineApi? api)
    {
        _api = api;
        lock (_refused)
            _refused.Clear();
        _failures = 0;
        Wake();
    }

    /// <summary>Tries a race again that the site refused earlier.</summary>
    public void Retry(string key)
    {
        lock (_refused)
            _refused.Remove(key);
        Wake();
    }

    /// <summary>Something new to send.</summary>
    public void Wake()
    {
        try
        {
            _wake.Release();
        }
        catch (SemaphoreFullException)
        {
            // already awake
        }
    }

    private async Task RunAsync()
    {
        try
        {
            while (true)
            {
                var wait = _failures == 0 ? Timeout.InfiniteTimeSpan
                    : TimeSpan.FromSeconds(Math.Min(LastRetry.TotalSeconds, FirstRetry.TotalSeconds * Math.Pow(2, _failures - 1)));
                await _wake.WaitAsync(wait, _stop.Token);
                await SendAllAsync(_stop.Token);
            }
        }
        catch (OperationCanceledException)
        {
            // closing; the rest goes next run
        }
    }

    /// <summary>Sends everything there is once. True when nothing is left waiting.</summary>
    public async Task<bool> SendAllAsync(CancellationToken ct)
    {
        await _running.WaitAsync(ct);
        try
        {
            if (_api is not { } api)
                return false;
            var outcome = RaceApiOutcome.Ok;
            foreach (var key in _store.Keys())
            {
                lock (_refused)
                    if (_refused.Contains(key))
                        continue;
                try
                {
                    outcome = await SendAsync(api, key, ct);
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
                {
                    _log($"AI Race Director: could not read a saved race timeline: {e.Message}", true);
                    lock (_refused)
                        _refused.Add(key);
                }
                if (outcome is RaceApiOutcome.RetryLater or RaceApiOutcome.Unauthorized or RaceApiOutcome.NotAllowed)
                    break; // the same would happen to the next one
            }
            _failures = outcome == RaceApiOutcome.RetryLater ? _failures + 1 : 0;
            _store.Tidy(DateTimeOffset.UtcNow);
            Waiting = _store.Keys().Sum(k => _store.Load(k)?.Chunks.Count(c => !c.Uploaded) ?? 0);
            return outcome == RaceApiOutcome.Ok && Waiting == 0;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            _log($"AI Race Director: {e.Message}", true);
            return false;
        }
        finally
        {
            _running.Release();
        }
    }

    private async Task<RaceApiOutcome> SendAsync(IRaceTimelineApi api, string key, CancellationToken ct)
    {
        if (_store.Load(key) is not { Meta: { } meta } record || record.Chunks.Count == 0)
            return RaceApiOutcome.Ok;
        var toSend = record.Chunks.Where(c => !c.Uploaded).OrderBy(c => c.Seq).ToList();
        var toFinalize = record.Ended && (record.FinalizedChunks != record.Chunks.Count || record.MetaChanged);
        if (toSend.Count == 0 && !toFinalize)
            return RaceApiOutcome.Ok;

        var raceId = record.RaceId;
        if (raceId is null || record.MetaChanged || toSend.Count > 1)
        {
            var (began, begun, message) = await api.BeginRaceAsync(JsonSerializer.Serialize(meta, RaceMeta.Json), ct);
            if (began != RaceApiOutcome.Ok || begun is null)
                return Failed(key, began, message);
            raceId = begun.RaceId;
            _store.Update(key, r =>
            {
                r.RaceId = begun.RaceId;
                r.Error = null;
                // Unless it changed again meanwhile
                r.MetaChanged = JsonSerializer.Serialize(r.Meta, RaceMeta.Json) != JsonSerializer.Serialize(meta, RaceMeta.Json);
                foreach (var chunk in r.Chunks)
                    chunk.Uploaded |= begun.Have.Any(h => h.Seq == chunk.Seq && h.Sha256 == chunk.Sha256);
            });
        }

        foreach (var chunk in toSend)
        {
            if (_store.Load(key)?.Chunks.FirstOrDefault(c => c.Seq == chunk.Seq) is { Uploaded: true })
                continue;
            var body = await File.ReadAllBytesAsync(_store.ChunkPath(key, chunk.Seq), ct);
            var (sent, message) = await api.UploadRaceChunkAsync(raceId, chunk, body, ct);
            if (sent != RaceApiOutcome.Ok)
                return Failed(key, sent, message);
            _store.Update(key, r => r.Chunks.First(c => c.Seq == chunk.Seq).Uploaded = true);
        }

        if (!toFinalize)
            return RaceApiOutcome.Ok;
        var (finalized, counts, why) = await api.FinalizeRaceAsync(raceId, record.Chunks.Count, record.SawFinish, ct);
        if (finalized == RaceApiOutcome.RetryLater)
            // It may be missing a chunk it said it had: the next try asks it again which it has
            _store.Update(key, r =>
            {
                r.MetaChanged = true;
                r.Chunks.ForEach(c => c.Uploaded = false);
            });
        if (finalized != RaceApiOutcome.Ok)
            return Failed(key, finalized, why);
        var first = record.FinalizedChunks != record.Chunks.Count;
        _store.Update(key, r =>
        {
            r.FinalizedChunks = record.Chunks.Count;
            r.Counts = counts;
        });
        LastCounts = counts;
        if (counts is not null && first)
            _log($"AI Race Director: the race timeline is on RacingCoach.app: {counts.Events} events, {counts.Overtakes} overtakes, {counts.Battles} battles, {counts.Incidents} incidents.", false);
        return RaceApiOutcome.Ok;
    }

    private RaceApiOutcome Failed(string key, RaceApiOutcome outcome, string message)
    {
        if (outcome == RaceApiOutcome.Refused)
        {
            _store.Update(key, r => r.Error = message);
            lock (_refused)
                _refused.Add(key);
            _log($"RacingCoach.app did not accept a race timeline: {message}", true);
        }
        else if (outcome == RaceApiOutcome.RetryLater && _failures == 0)
        {
            _log($"AI Race Director: the race timeline will be sent later ({message}).", false);
        }
        return outcome;
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        await _task;
    }
}
