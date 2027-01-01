namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>What the site is told of a video being made (renderSchema in src/lib/raceDirector/schemas.ts), for the limit on how
/// many a driver makes and the Admin's figures. Never the video, its name or where it is.</summary>
public sealed record ProductionReport(string JobId, string RaceId, string? StoryboardId, string State, string? Problem, int Scenes, int Filmed,
    double? Seconds, int? Width, int? Height, long? Bytes, long? FilmMs, long? EditMs, bool Graphics, int Spoken, bool? Branded, string Target, string? Version)
{
    public static ProductionReport Of(VideoJob job, string state, string? version)
    {
        var done = state == "done";
        return new ProductionReport(job.Id, job.RaceId, job.StoryboardId, state, state == "filming" ? null : job.Problem, job.Scenes.Count, job.Filmed,
            done ? job.Seconds : null, done ? job.Width : null, done ? job.Height : null, done ? job.Bytes : null, job.FilmMs > 0 ? job.FilmMs : null, done ? job.EditMs : null,
            done && job.Drawn, done ? job.Spoken : 0, done ? job.Branded : null, job.Options.Target.ToString().ToLowerInvariant(), version);
    }
}

public interface IProductionApi
{
    /// <summary>Code: productionLimit when the driver has made as many videos as they may.</summary>
    Task<VideoAnswer<object>> ReportProductionAsync(ProductionReport report, CancellationToken ct);
}

/// <summary>Tells the site how each video of a race turned out, once each, in the background and again later while it can't be
/// reached. Nothing waits for it but the question whether a new one may be filmed.</summary>
public sealed class ProductionReporter : IAsyncDisposable
{
    private readonly VideoStore _store;
    private readonly Func<IProductionApi?> _api;
    private readonly Func<string?> _filming;
    private readonly string? _version;
    private readonly TimeSpan _poll, _wait;
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _task;

    /// <param name="filming">The job being filmed, whose state isn't settled.</param>
    public ProductionReporter(VideoStore store, Func<IProductionApi?> api, Func<string?> filming, string? version, TimeSpan? poll = null)
    {
        (_store, _api, _filming, _version, _poll) = (store, api, filming, version, poll ?? TimeSpan.FromSeconds(5));
        _wait = poll ?? TimeSpan.FromMinutes(2);
        _task = Task.Run(LoopAsync);
    }

    /// <summary>How long filming waits for the site's answer.</summary>
    public TimeSpan Patience { get; init; } = TimeSpan.FromSeconds(10);

    /// <summary>Asked just before filming. False only when the site says the driver has made as many as they may: a site
    /// that can't be reached never stops a video.</summary>
    public async Task<bool> MayFilmAsync(VideoJob job, CancellationToken ct)
    {
        if (job.RaceId.Length == 0 || _api() is not { } api)
            return true;
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(Patience);
        try
        {
            return (await api.ReportProductionAsync(ProductionReport.Of(job, "filming", _version), limit.Token)).Code != "productionLimit";
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return true;
        }
    }

    private static string? Settled(VideoJob job) => job.RaceId.Length == 0 ? null : job.State switch { VideoState.Unfilmed => "unfilmed", VideoState.Done => "done", VideoState.Failed => "failed", _ => null };
    // Made again, a video has another name
    private static string Key(VideoJob job, string state) => $"{state}|{job.Filmed}|{job.Problem}|{(state == "done" ? Path.GetFileName(job.Output) : "")}";

    private async Task LoopAsync()
    {
        try
        {
            while (true)
            {
                await Task.Delay(await SendAsync() ? _poll : _wait, _stop.Token);
            }
        }
        catch (OperationCanceledException)
        {
            // closing; what's left is sent next time
        }
    }

    private async Task<bool> SendAsync()
    {
        foreach (var job in _store.Jobs)
        {
            if (Settled(job) is not { } state || job.Id == _filming() || Key(job, state) is var key && key == job.Reported)
                continue;
            if (_api() is not { } api)
                return true;
            var answer = await api.ReportProductionAsync(ProductionReport.Of(job, state, _version), _stop.Token);
            if (answer.Outcome is not (RaceApiOutcome.Ok or RaceApiOutcome.Refused))
                return false;
            try
            {
                _store.Update(job.Id, j => j with { Reported = key }); // refused, it would be again
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                return false;
            }
        }
        return true;
    }

    public async ValueTask DisposeAsync()
    {
        _stop.Cancel();
        await Task.WhenAny(_task, Task.Delay(TimeSpan.FromSeconds(2)));
    }
}
