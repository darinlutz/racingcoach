using System.Security.Cryptography;
using RacingCoach.Collector.RaceDirector;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Video;
using Xunit;

namespace RacingCoach.Collector.Core.Tests;

/// <summary>Videos made for a place, and sent to the driver's library (docs/ai-race-director.md, Phase 9).</summary>
public sealed partial class ReplayDirectorTests
{
    private static readonly ClipInfo Hd = new(10, 1920, 1080, 60), Uhd = new(10, 3840, 2160, 60);

    [Fact]
    public void ATargetSetsTheShapeTheSizeAndTheBits()
    {
        var mine = new VideoOptions(Quality: VideoQuality.Small, Shape: VideoShape.Film);
        Assert.Equal(mine, mine.For(VideoTarget.None));
        Assert.Equal((VideoShape.Vertical, VideoQuality.High, VideoTarget.Shorts), mine.For(VideoTarget.Shorts) is var s ? (s.Shape, s.Quality, s.Target) : default);
        // A vertical video from a 4K film is no wider than 1080
        foreach (var target in new[] { VideoTarget.Shorts, VideoTarget.Reels, VideoTarget.TikTok })
            Assert.Equal((1080, 1920), VideoFrame.For(Uhd, target.Rules()!.Shape, target.Rules()!.Lines) is var f ? (f.Width, f.Height) : default);
        Assert.Equal((3840, 2160), VideoFrame.For(Uhd, VideoShape.Landscape, VideoTarget.YouTube.Rules()!.Lines) is var y ? (y.Width, y.Height) : default);
        var discord = VideoFrame.For(Hd, VideoShape.Landscape, 720);
        Assert.Equal((1280, 720, true), (discord.Width, discord.Height, discord.Whole));
        var options = mine.For(VideoTarget.Discord);
        foreach (var seconds in new[] { 8, 30, 60, 120 })
        {
            var e = VideoTargets.Encode(new ClipInfo(1, 1280, 720, 60), options, seconds);
            Assert.InRange((e.Bitrate + 192_000.0) * seconds / 8, 0, 20_000_000 * 0.93);
            Assert.Equal(e.Bitrate < 3_000_000 ? 30 : 60, e.Fps);
        }
        Assert.Equal(EditPlan.Encode(Hd, VideoQuality.High), VideoTargets.Encode(Hd, mine.For(VideoTarget.YouTube), 600));
    }

    [Fact]
    public async Task AVideoForDiscordIsMadeAgainUntilItFits()
    {
        using var studio = new Studio();
        var job = await studio.FilmAsync(studio.Job(Pass));
        studio.Store.Save(job with { Options = new VideoOptions(Fades: false).For(VideoTarget.Discord) });
        // An encoder that takes twice the bits it was given the first time
        studio.Tools.Size = _ => studio.Tools.Rendered.Count == 1 ? 24_000_000 : 19_000_000;
        var made = await EditAsync(studio, job.Id);
        Assert.Equal((VideoState.Done, 19_000_000L, false), (made.State, made.Bytes, made.TooBig));
        Assert.Equal(2, studio.Tools.Rendered.Count);
        Assert.True(studio.Tools.Rendered[1].Encoding.Bitrate < studio.Tools.Rendered[0].Encoding.Bitrate * 0.8);
        Assert.Equal((1280, 720), (studio.Tools.Rendered[0].Encoding.Width, studio.Tools.Rendered[0].Encoding.Height));
        Assert.Equal("Spa  my race  - Discord.mp4", Path.GetFileName(made.Output));
        // One that never fits is kept, and says so
        studio.Tools.Rendered.Clear();
        studio.Tools.Size = _ => 24_000_000;
        var again = await studio.FilmAsync(studio.Job(Pass));
        studio.Store.Save(again with { Options = new VideoOptions().For(VideoTarget.Discord) });
        made = await EditAsync(studio, again.Id);
        Assert.Equal((VideoState.Done, true, 3), (made.State, made.TooBig, studio.Tools.Rendered.Count));
    }

    /// <summary>The site and its storage, as videoStore.ts answers.</summary>
    private sealed class FakeLibrary : IVideoLibraryApi
    {
        public const int Size = 1000;
        public readonly Dictionary<int, byte[]> Parts = [];
        public readonly List<string> Calls = [];
        public VideoToUpload? Told;
        public bool Kept, Offline;
        public (RaceApiOutcome Outcome, string? Code) Begin = (RaceApiOutcome.Ok, null);
        public Func<int, CancellationToken, Task<bool>>? Sending;
        private int Count => (int)((Told!.Bytes + Size - 1) / Size);

        public Task<VideoAnswer<VideoUploadBegun>> BeginVideoAsync(VideoToUpload video, CancellationToken ct)
        {
            Calls.Add("begin");
            Told = video;
            return Task.FromResult(Offline ? new VideoAnswer<VideoUploadBegun>(RaceApiOutcome.RetryLater) : Begin.Outcome != RaceApiOutcome.Ok ? new(Begin.Outcome, Code: Begin.Code)
                : new(RaceApiOutcome.Ok, new VideoUploadBegun("v1", Kept, Size, Count, [.. Parts.Keys])));
        }
        public Task<VideoAnswer<IReadOnlyList<VideoPart>>> VideoPartsAsync(string id, IReadOnlyList<int> parts, CancellationToken ct) =>
            Task.FromResult(new VideoAnswer<IReadOnlyList<VideoPart>>(RaceApiOutcome.Ok, [.. parts.Select(p => new VideoPart(p, $"{p}"))]));
        public async Task<bool> SendPartAsync(string url, ReadOnlyMemory<byte> body, CancellationToken ct)
        {
            var part = int.Parse(url);
            Calls.Add($"part {part}");
            if (Sending is not null && !await Sending(part, ct))
                return false;
            Parts[part] = body.ToArray();
            return true;
        }
        public Task<VideoAnswer<object>> FinishVideoAsync(string id, CancellationToken ct)
        {
            Kept = Parts.Count == Count;
            return Task.FromResult(Kept ? new VideoAnswer<object>(RaceApiOutcome.Ok, new object()) : new(RaceApiOutcome.RetryLater, Code: "partsMissing"));
        }
        public Task CancelVideoAsync(string id, CancellationToken ct)
        {
            Calls.Add("cancel");
            Parts.Clear();
            return Task.CompletedTask;
        }
        public byte[] Whole => [.. Parts.OrderBy(p => p.Key).SelectMany(p => p.Value)];
    }

    private static async Task<VideoJob> FinishedAsync(Studio studio, int bytes = 5500)
    {
        studio.Tools.Size = _ => bytes;
        return await EditAsync(studio, (await studio.FilmAsync(studio.Job(Pass))).Id);
    }
    private static async Task UntilAsync(Func<bool> done)
    {
        for (var i = 0; i < 1000 && !done(); i++)
            await Task.Delay(10, None);
        Assert.True(done());
    }
    private static VideoUploader Uploader(Studio studio, FakeLibrary library, Func<bool>? driving = null) =>
        new(studio.Store, studio.Tools, () => library, driving ?? (() => false), (_, _) => { }, TimeSpan.FromMilliseconds(10));

    [Fact]
    public async Task AVideoIsUploadedOnlyWhenAskedAndWhole()
    {
        using var studio = new Studio();
        var job = await FinishedAsync(studio);
        var library = new FakeLibrary();
        await using var uploads = Uploader(studio, library);
        await Task.Delay(100, None);
        Assert.Empty(library.Calls); // finished, and going nowhere by itself
        uploads.Upload(job.Id);
        await UntilAsync(() => studio.Store.Get(job.Id)!.Upload?.State == UploadState.Done);
        var file = await File.ReadAllBytesAsync(job.Output!, None);
        Assert.Equal(file, library.Whole);
        Assert.Equal((6, 500), (library.Parts.Count, library.Parts[6].Length));
        Assert.Equal((Convert.ToHexStringLower(SHA256.HashData(file)), 5500L, null, "none"), (library.Told!.Sha256, library.Told.Bytes, library.Told.RaceId, library.Told.Target));
        Assert.True(File.Exists(job.Output));
        Assert.Equal(UploadState.Done, new VideoStore(studio.Store.Folder).Get(job.Id)!.Upload!.State); // remembered
        // The same one again: the site has it, so nothing is sent
        library.Calls.Clear();
        uploads.Upload(job.Id);
        await UntilAsync(() => library.Calls.Count > 0 && studio.Store.Get(job.Id)!.Upload?.State == UploadState.Done);
        Assert.Equal(["begin"], library.Calls);
    }

    [Fact]
    public async Task AnInterruptedUploadGoesOnWhereItWas()
    {
        using var studio = new Studio();
        var job = await FinishedAsync(studio);
        var (library, broken) = (new FakeLibrary { Offline = true }, 0);
        library.Sending = (part, _) => Task.FromResult(part != 4 || broken++ > 0);
        await using (var uploads = Uploader(studio, library))
        {
            uploads.Upload(job.Id);
            await UntilAsync(() => uploads.Retrying);
            Assert.True(studio.Store.Get(job.Id)!.Uploading);
            Assert.Equal(0, studio.Store.Sweep(DateTimeOffset.UtcNow.AddDays(9))); // not while it's on its way
            library.Offline = false;
            await UntilAsync(() => studio.Store.Get(job.Id)!.Upload?.State == UploadState.Done);
        }
        Assert.Equal([1, 1, 1, 2, 1, 1], Enumerable.Range(1, 6).Select(p => library.Calls.Count(c => c == $"part {p}")));

        // The collector closed in the middle: the next one goes on
        var second = await FinishedAsync(studio, 3000);
        var stuck = new FakeLibrary();
        stuck.Sending = async (part, ct) => { if (part == 3) await Task.Delay(Timeout.Infinite, ct); return true; };
        await using (var uploads = Uploader(studio, stuck))
        {
            uploads.Upload(second.Id);
            await UntilAsync(() => stuck.Calls.Contains("part 3"));
        }
        Assert.DoesNotContain("cancel", stuck.Calls);
        stuck.Sending = null;
        stuck.Calls.Clear();
        var store = new VideoStore(studio.Store.Folder);
        await using (new VideoUploader(store, studio.Tools, () => stuck, () => false, (_, _) => { }, TimeSpan.FromMilliseconds(10)))
            await UntilAsync(() => store.Get(second.Id)!.Upload?.State == UploadState.Done);
        Assert.Equal(["begin", "part 3"], stuck.Calls);
    }

    [Fact]
    public async Task AnUploadStopsWhileDrivingAndWhenCancelled()
    {
        using var studio = new Studio();
        var job = await FinishedAsync(studio);
        var (library, driving) = (new FakeLibrary(), true);
        await using var uploads = Uploader(studio, library, () => driving);
        uploads.Upload(job.Id);
        await Task.Delay(100, None);
        Assert.Empty(library.Calls);
        var held = false;
        library.Sending = async (part, ct) =>
        {
            if (part == 2 && !held)
            {
                (held, driving) = (true, true); // gets in the car
                await Task.Delay(Timeout.Infinite, ct);
            }
            return true;
        };
        driving = false;
        await UntilAsync(() => held && uploads.Now is null);
        Assert.Equal(UploadState.Waiting, studio.Store.Get(job.Id)!.Upload!.State);
        Assert.Single(library.Parts);
        library.Sending = async (_, ct) => { await Task.Delay(Timeout.Infinite, ct); return true; };
        driving = false;
        await UntilAsync(() => library.Calls.Count(c => c == "part 2") == 2);
        uploads.Cancel(job.Id);
        await UntilAsync(() => library.Calls.Contains("cancel"));
        Assert.Null(studio.Store.Get(job.Id)!.Upload);
        Assert.True(File.Exists(job.Output));
    }

    [Fact]
    public async Task ARefusedUploadSaysWhyAndIsNotSentAgainByItself()
    {
        using var studio = new Studio();
        var job = await FinishedAsync(studio);
        var library = new FakeLibrary { Begin = (RaceApiOutcome.Refused, "libraryFull") };
        await using var uploads = Uploader(studio, library);
        foreach (var (begin, problem) in new[] { ((RaceApiOutcome.Refused, (string?)"libraryFull"), "libraryFull"), ((RaceApiOutcome.NotAllowed, null), "notAllowed"), ((RaceApiOutcome.Unauthorized, null), "key"), ((RaceApiOutcome.Refused, null), "failed") })
        {
            library.Begin = begin;
            library.Calls.Clear();
            uploads.Upload(job.Id);
            await UntilAsync(() => studio.Store.Get(job.Id)!.Upload?.State == UploadState.Failed);
            await Task.Delay(50, None);
            Assert.Equal(problem, studio.Store.Get(job.Id)!.Upload!.Problem);
            Assert.Equal(["begin"], library.Calls);
        }
        File.Delete(job.Output!);
        uploads.Upload(job.Id);
        await UntilAsync(() => studio.Store.Get(job.Id)!.Upload is { State: UploadState.Failed, Problem: "fileGone" });
    }
}
