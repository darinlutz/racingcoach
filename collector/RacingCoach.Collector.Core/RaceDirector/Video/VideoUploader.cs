using System.Security.Cryptography;

namespace RacingCoach.Collector.RaceDirector.Video;

public enum UploadState { Waiting, Sending, Done, Failed }

/// <summary>A finished video on its way to the driver's library on RacingCoach.app, or there. Problem: the site's code for why
/// not, or fileGone.</summary>
public sealed record VideoUpload(UploadState State, string? Problem = null);

/// <summary>What the site is told of a video (videoDetails in src/lib/raceDirector/videoRules.ts).</summary>
public sealed record VideoToUpload(string Name, long Bytes, string Sha256, double Seconds, int Width, int Height, double Fps, string? RaceId, string? StoryboardId, string Target);
public sealed record VideoUploadBegun(string Id, bool Ready, int PartBytes, int Parts, IReadOnlyList<int> Have);
public sealed record VideoPart(int Part, string Url);
public sealed record VideoAnswer<T>(RaceApiOutcome Outcome, T? Value = null, string? Code = null, string Message = "") where T : class;

/// <summary>The site's side of an upload. The parts go straight to its private storage, at addresses it signs for each.</summary>
public interface IVideoLibraryApi
{
    Task<VideoAnswer<VideoUploadBegun>> BeginVideoAsync(VideoToUpload video, CancellationToken ct);
    Task<VideoAnswer<IReadOnlyList<VideoPart>>> VideoPartsAsync(string id, IReadOnlyList<int> parts, CancellationToken ct);
    /// <summary>False when it has to be tried again.</summary>
    Task<bool> SendPartAsync(string url, ReadOnlyMemory<byte> body, CancellationToken ct);
    Task<VideoAnswer<object>> FinishVideoAsync(string id, CancellationToken ct);
    Task CancelVideoAsync(string id, CancellationToken ct);
}

/// <summary>Puts finished videos in the driver's library, each only when they press its button, one at a time, in parts that
/// aren't sent twice, and never while they're driving. One under way goes on after the collector starts again.</summary>
public sealed class VideoUploader : IAsyncDisposable
{
    private const int PartsAtOnce = 4; // addresses asked for together; the parts themselves go one by one
    private readonly VideoStore _store;
    private readonly IVideoTools _tools;
    private readonly Func<IVideoLibraryApi?> _api;
    private readonly Func<bool> _driving;
    private readonly Action<string, bool> _log;
    private readonly TimeSpan _poll;
    private readonly CancellationTokenSource _stop = new();
    private readonly SemaphoreSlim _wake = new(0);
    private readonly Task _task;
    private CancellationTokenSource? _current;
    private DateTime _notBefore;
    private int _failures;

    public VideoUploader(VideoStore store, IVideoTools tools, Func<IVideoLibraryApi?> api, Func<bool> driving, Action<string, bool> log, TimeSpan? poll = null)
    {
        (_store, _tools, _api, _driving, _log, _poll) = (store, tools, api, driving, log, poll ?? TimeSpan.FromSeconds(1));
        _task = Task.Run(LoopAsync);
    }

    /// <summary>The job being sent and how far it is, or null.</summary>
    public (string Id, double Share)? Now { get; private set; }
    /// <summary>The site or its storage couldn't be reached, and it's being tried again.</summary>
    public bool Retrying => _failures > 0;

    /// <summary>Only from the driver's button.</summary>
    public void Upload(string id)
    {
        _store.Update(id, j => j is { State: VideoState.Done, Output: not null, Uploading: false } ? j with { Upload = new VideoUpload(UploadState.Waiting) } : j);
        (_failures, _notBefore) = (0, default);
        _wake.Release();
    }

    public void Cancel(string id)
    {
        _store.Update(id, j => j.Uploading ? j with { Upload = null } : j);
        if (Now?.Id == id)
            _current?.Cancel();
    }

    private async Task LoopAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                var next = _driving() || DateTime.UtcNow < _notBefore ? null : _store.Jobs.LastOrDefault(j => j.Uploading);
                if (next is null || _api() is not { } api)
                    await _wake.WaitAsync(_poll, _stop.Token);
                else
                    await UploadAsync(next, api);
            }
            catch (OperationCanceledException)
            {
                // closing
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                _log($"AI Race Director: video upload queue: {e.Message}", true);
                await Task.Delay(TimeSpan.FromSeconds(5));
            }
        }
    }

    private async Task UploadAsync(VideoJob job, IVideoLibraryApi api)
    {
        using var current = _current = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
        var ct = current.Token;
        Now = (job.Id, 0);
        Mark(new VideoUpload(UploadState.Sending));
        var watch = WatchAsync(current);
        string? begun = null;
        try
        {
            await using var file = new FileStream(job.Output!, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, 1 << 20, useAsync: true);
            var info = await _tools.InspectAsync(job.Output!, ct) ?? throw new FileNotFoundException("it can't be read as a video");
            var sha = Convert.ToHexStringLower(await SHA256.HashDataAsync(file, ct));
            var started = await api.BeginVideoAsync(new VideoToUpload(job.Name, file.Length, sha, info.Seconds, info.Width, info.Height, info.Fps, job.RaceId.Length > 0 ? job.RaceId : null, job.StoryboardId, job.Options.Target.ToString().ToLowerInvariant()), ct);
            if (started.Value is not { } upload)
            {
                Stopped(started.Outcome, started.Code, started.Message);
                return;
            }
            begun = upload.Id;
            if (!upload.Ready)
            {
                var done = upload.Have.Count;
                var body = new byte[upload.PartBytes];
                foreach (var parts in Enumerable.Range(1, upload.Parts).Except(upload.Have).Chunk(PartsAtOnce))
                {
                    Now = (job.Id, (double)done / upload.Parts);
                    var addresses = await api.VideoPartsAsync(upload.Id, parts, ct);
                    if (addresses.Value is null)
                    {
                        Stopped(addresses.Outcome, addresses.Code, addresses.Message);
                        return;
                    }
                    foreach (var part in addresses.Value)
                    {
                        file.Position = (long)(part.Part - 1) * upload.PartBytes;
                        var length = await file.ReadAtLeastAsync(body, body.Length, throwOnEndOfStream: false, ct);
                        if (!await api.SendPartAsync(part.Url, body.AsMemory(0, length), ct))
                        {
                            Later($"part {part.Part} of {upload.Parts} wasn't taken");
                            return;
                        }
                        _failures = 0;
                        Now = (job.Id, (double)++done / upload.Parts);
                    }
                }
                var finished = await api.FinishVideoAsync(upload.Id, ct);
                if (finished.Outcome != RaceApiOutcome.Ok)
                {
                    Stopped(finished.Outcome, finished.Code, finished.Message);
                    return;
                }
            }
            _failures = 0;
            Mark(new VideoUpload(UploadState.Done));
            _log(FormattableString.Invariant($"AI Race Director: \"{job.Name}\" is in your video library ({file.Length / 1e6:0} MB)."), false);
        }
        catch (OperationCanceledException) when (!_stop.IsCancellationRequested)
        {
            // The driver got in the car: it goes on later. Cancelled: what was sent is thrown away
            if (_store.Get(job.Id) is null or { Uploading: false } && begun is not null)
                await Quietly(api.CancelVideoAsync(begun, _stop.Token));
            else
                Mark(new VideoUpload(UploadState.Waiting));
        }
        catch (FileNotFoundException)
        {
            Failed("fileGone", "the file has been moved, deleted or changed");
        }
        catch (DirectoryNotFoundException)
        {
            Failed("fileGone", "its folder has been moved or deleted");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            Later(e.Message); // another program has it open
        }
        finally
        {
            current.Cancel();
            await watch;
            (Now, _current) = (null, null);
        }

        // Unless the driver has cancelled it or taken it off the list meanwhile
        void Mark(VideoUpload upload) => _store.Update(job.Id, j => j.Uploading ? j with { Upload = upload } : j);
        void Failed(string problem, string why)
        {
            Mark(new VideoUpload(UploadState.Failed, problem));
            _log($"AI Race Director: \"{job.Name}\" wasn't uploaded: {why}", true);
        }
        void Later(string why)
        {
            var wait = TimeSpan.FromSeconds(Math.Min(300, 5 * Math.Pow(2, _failures++)));
            _notBefore = DateTime.UtcNow + (_poll < TimeSpan.FromMilliseconds(200) ? _poll : wait); // tests don't wait
            if (_failures == 1)
                _log($"AI Race Director: the upload of \"{job.Name}\" was interrupted ({why}). It goes on by itself.", true);
        }
        void Stopped(RaceApiOutcome outcome, string? code, string message)
        {
            if (outcome == RaceApiOutcome.RetryLater)
                Later(message);
            else
                Failed(outcome switch { RaceApiOutcome.Unauthorized => "key", RaceApiOutcome.NotAllowed => "notAllowed", _ => code ?? "failed" }, message);
        }
    }

    private static async Task Quietly(Task task)
    {
        try
        {
            await task;
        }
        catch (Exception e) when (e is IOException or OperationCanceledException)
        {
            // the site drops uploads nobody finished
        }
    }

    private async Task WatchAsync(CancellationTokenSource current)
    {
        try
        {
            while (!_driving())
                await Task.Delay(_poll, current.Token);
            current.Cancel();
        }
        catch (OperationCanceledException)
        {
            // the upload is over
        }
    }

    public async ValueTask DisposeAsync()
    {
        _stop.Cancel();
        await Task.WhenAny(_task, Task.Delay(TimeSpan.FromSeconds(5)));
    }
}
