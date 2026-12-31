using System.Globalization;
using RacingCoach.Collector.RaceDirector.Replay;
using RacingCoach.Collector.RaceDirector.Video;
using Xunit;

namespace RacingCoach.Collector.Core.Tests;

/// <summary>Filming and editing (docs/ai-race-director.md, Phase 5) against the stand-in for iRacing, whose films are text
/// files with their length, and a stand-in for Windows' editing. What the real ones do is what the test clip is for.</summary>
public sealed partial class ReplayDirectorTests
{
    private sealed class FakeTools : IVideoTools
    {
        public List<EditPlan> Rendered = [];
        public bool NoFades, NoMix, Wrong, Mute;
        public List<(double Quiet, double Loud)> Mixed = [];
        public Func<CancellationToken, Task>? During;
        public Task<ClipInfo?> InspectAsync(string file, CancellationToken ct) => Task.FromResult(
            File.Exists(file) && double.TryParse(File.ReadAllText(file), CultureInfo.InvariantCulture, out var s) ? new ClipInfo(s, 1920, 1080, 60) : null);
        // Films are a steady 0.5, voices a much quieter 0.05
        public Task<bool> DecodeAsync(string file, string wav, CancellationToken ct)
        {
            if (Mute && file.EndsWith(".mp4", StringComparison.Ordinal) || !double.TryParse(File.ReadAllText(file), CultureInfo.InvariantCulture, out var s))
                return Task.FromResult(false);
            Tone(wav, s, file.EndsWith(".mp4", StringComparison.Ordinal) ? 0.5 : 0.05);
            return Task.FromResult(true);
        }
        public async Task RenderAsync(EditPlan plan, string output, Action<double> progress, CancellationToken ct)
        {
            File.WriteAllText(output, "part");
            if (During is not null)
                await During(ct);
            if (NoFades && plan.Black.Count > 0)
                throw new VideoException("no");
            if (NoMix && plan.Mix is not null)
                throw new VideoException("no");
            Rendered.Add(plan);
            if (plan.Mix is not null)
                Mixed.Add((Level(plan.Mix, 0.5), Level(plan.Mix, 5)));
            File.WriteAllText(output, (Wrong ? 1 : plan.Seconds).ToString(CultureInfo.InvariantCulture));
        }
    }

    private sealed class Studio : IDisposable
    {
        public readonly string Root = Path.Combine(Path.GetTempPath(), $"rc-video-{Guid.NewGuid():n}");
        public readonly FakeSim Sim;
        public readonly FakeTools Tools = new();
        public readonly VideoStore Store;
        public long? Free = 500_000_000_000;
        public string FilmFolder => Path.Combine(Root, "iRacing");
        public string OutFolder => Path.Combine(Root, "Videos");
        public Studio(FakeSim? sim = null)
        {
            Sim = sim ?? new FakeSim();
            Sim.FilmFolder = FilmFolder;
            Directory.CreateDirectory(FilmFolder);
            File.WriteAllText(Path.Combine(FilmFolder, "the driver's own.mp4"), "9");
            Store = new VideoStore(Path.Combine(Root, "work"));
        }
        public VideoJob Job(params StoryScene[] scenes) => Store.Save(new VideoJob { Id = Guid.NewGuid().ToString(), Name = "Spa: my race?", CreatedAt = DateTimeOffset.UtcNow, OutputFolder = OutFolder, Scenes = [.. scenes.Select(s => new VideoScene(s))] });
        public async Task<VideoJob> FilmAsync(VideoJob job, double offset = 0, CancellationToken ct = default)
        {
            await using var hold = Control(Sim).Take();
            return await new VideoFilming(Store, Tools, hold, FilmFolder, _ => Free, (_, _) => { }).RunAsync(job, new ShotPlayer(hold, Groups, i => Cars[i], new CameraRules()), 2, offset, null, ct);
        }
        public string[] Left => [.. Directory.GetFiles(FilmFolder).Select(f => Path.GetFileName(f)!)];
        public void Dispose() => Directory.Delete(Root, recursive: true);
    }

    private static readonly StoryScene Pass = new("a", "overtake", 900, 912, 3, "tv", 1, false), Again = new("b", "overtake", 905, 909, 3, "onboard", 0.5, true), Later = new("c", "incident", 1200, 1210, 5, "tv", 1, false);

    [Fact]
    public async Task EachSceneIsFilmedAndCutWhereItBeginsAndEnds()
    {
        using var studio = new Studio(new FakeSim { Shift = 4 });
        var job = await studio.FilmAsync(studio.Job(Pass, Again, Later), offset: 4);
        Assert.Equal((VideoState.Waiting, null), (job.State, job.Problem));
        Assert.Equal(["the driver's own.mp4"], studio.Left); // the films are moved out, the driver's file isn't
        var films = studio.Sim.Films.Values.ToList();
        for (var i = 0; i < 3; i++)
        {
            var (scene, made) = (job.Scenes[i].Scene, job.Scenes[i]);
            double At(double second) => films[i].MinBy(f => Math.Abs(f.Second - second)).Time;
            Assert.InRange(At(made.In) - (scene.Start + 4), -0.15, 0.15);
            Assert.InRange(At(made.Out) - (scene.End + 4), -0.15, 0.15);
            Assert.InRange(made.Out - made.In, (scene.End - scene.Start) / scene.Speed - 0.15, (scene.End - scene.Start) / scene.Speed + 0.15);
        }
        Assert.Equal(1, studio.Sim.CamState & ReplayState.UiHidden | 1);
        await studio.Sim.Delay(0.2, None);
        Assert.Equal(1, studio.Sim.CamState); // the replay's controls are back
        Assert.Contains("state 9", studio.Sim.Sent);
    }

    [Fact]
    public async Task AFailedSceneIsFilmedAgainAloneAndSurvivesARestart()
    {
        using var studio = new Studio();
        studio.Sim.Tick = s => s.LoseSeconds = s.Films.Count is 1 or 2 ? 5 : 0; // the second scene's films come out short, twice
        var job = await studio.FilmAsync(studio.Job(Pass, Later, Again));
        Assert.Equal((VideoState.Unfilmed, "captureShort", 2), (job.State, job.Problem, job.Filmed));
        Assert.Equal(["the driver's own.mp4"], studio.Left);
        var again = new VideoStore(studio.Store.Folder).Get(job.Id)!;
        Assert.Equal(job.Scenes[0], again.Scenes[0] with { Cameras = job.Scenes[0].Cameras });
        var tries = studio.Sim.Films.Count;
        job = await studio.FilmAsync(again);
        Assert.Equal((VideoState.Waiting, tries + 1), (job.State, studio.Sim.Films.Count));
    }

    [Fact]
    public async Task NothingIsLeftFilmingWhenTheDriverGetsInTheCarOrStopsIt()
    {
        foreach (var driving in new[] { true, false })
        {
            using var studio = new Studio();
            using var cancel = new CancellationTokenSource();
            studio.Sim.Tick = s =>
            {
                if (s.State!.Capturing == true && s.Time > 905)
                {
                    if (driving) s.Driving = true;
                    else cancel.Cancel();
                }
            };
            var job = studio.Job(Pass);
            if (driving)
                await Assert.ThrowsAsync<ReplayStoppedException>(() => studio.FilmAsync(job));
            else
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => studio.FilmAsync(job, ct: cancel.Token));
            Assert.False(studio.Sim.State!.Capturing);
            Assert.Single(studio.Sim.Sent, "cut");
            Assert.Equal(["the driver's own.mp4"], studio.Left);
            Assert.Equal(VideoState.Unfilmed, studio.Store.Get(job.Id)!.State);
        }
    }

    [Fact]
    public async Task FilmingSaysWhyItCannotAndDoesNotGoOnWithTheRest()
    {
        using (var off = new Studio(new FakeSim { CaptureOn = false }))
        {
            Assert.Equal("captureOff", (await off.FilmAsync(off.Job(Pass, Later))).Problem);
            Assert.DoesNotContain("film", off.Sim.Sent);
        }
        using (var dead = new Studio(new FakeSim { IgnoreCapture = true }))
        {
            Assert.Equal("captureStart", (await dead.FilmAsync(dead.Job(Pass, Later))).Problem);
            Assert.Single(dead.Sim.Sent, "film");
        }
        using (var full = new Studio { Free = 2_050_000_000 })
        {
            Assert.Equal("space", (await full.FilmAsync(full.Job(Pass))).Problem);
            Assert.DoesNotContain("film", full.Sim.Sent);
        }
        using (var two = new Studio())
        {
            // Another recording turns up in the folder meanwhile: neither is taken or deleted, and the scene is filmed again
            two.Sim.Tick = s => { if (s.State!.Capturing == true) File.WriteAllText(Path.Combine(two.FilmFolder, "other.mp4"), "20"); };
            var job = await two.FilmAsync(two.Job(Pass));
            Assert.Equal((VideoState.Waiting, 2), (job.State, two.Sim.Films.Count));
            Assert.Equal(3, two.Left.Length);
            Assert.Contains("other.mp4", two.Left);
        }
    }

    [Fact]
    public async Task ATestClipGoesTheWholeWay()
    {
        using var studio = new Studio();
        VideoJob job;
        await using (var hold = Control(studio.Sim).Take())
        {
            (job, var checks) = await new VideoFilming(studio.Store, studio.Tools, hold, studio.FilmFolder, _ => null, (_, _) => { }).TestAsync(studio.Job(), None);
            Assert.All(checks, c => Assert.Equal(ReplayVerdict.Works, c.Verdict));
            Assert.Equal(5, checks.Count);
        }
        Assert.Equal(VideoState.Waiting, job.State);
        job = await EditAsync(studio, job.Id);
        Assert.Equal(VideoState.Done, job.State);
        Assert.Equal(5, studio.Tools.Rendered[0].Seconds, 3);
    }

    [Fact]
    public void FadesOpenAndCloseTheVideoAndSetOffASecondLook()
    {
        VideoScene Film(StoryScene s, double length) => new(s, "x.mp4", 1, 1 + length);
        var job = new VideoJob { Id = "", Name = "", Scenes = [Film(Pass, 12), Film(Later, 10), Film(Again, 8), Film(Later, 10)] };
        var plan = EditPlan.Build(job, f => $"/films/{f}", new ClipInfo(14, 1921, 1080, 59.94));
        Assert.Equal(40, plan.Seconds, 6);
        Assert.All(plan.Black, b => Assert.InRange(b.Opacity, 0.01, 0.99));
        var fades = plan.Black.Chunk(8).Select(f => (At: Math.Round(f[0].At, 1), In: f[0].Opacity > f[^1].Opacity)).ToList();
        Assert.Equal([(0, true), (21.6, false), (22, true), (29.6, false), (30, true), (39.6, false)], fades);
        Assert.Equal(new VideoEncoding(1920, 1080, 60, 24_000_000), plan.Encoding);
        Assert.Empty(EditPlan.Build(job with { Options = new(Fades: false) }, f => f, new ClipInfo(14, 1280, 720, 30)).Black);
        Assert.True(EditPlan.Encode(new ClipInfo(1, 1280, 720, 29.97), VideoQuality.Small) is { Fps: 30, Bitrate: >= 1_500_000 and < 4_000_000 });
    }

    private static async Task<VideoJob> EditAsync(Studio studio, string id, Func<bool>? driving = null)
    {
        await using var editing = new VideoEditing(studio.Store, studio.Tools, driving ?? (() => false), (_, _) => { }, TimeSpan.FromMilliseconds(10));
        editing.Wake();
        for (var i = 0; i < 500 && studio.Store.Get(id)!.State is VideoState.Waiting or VideoState.Editing; i++)
            await Task.Delay(10);
        return studio.Store.Get(id)!;
    }

    [Fact]
    public async Task AVideoIsCheckedAndNeverReplacesAnother()
    {
        using var studio = new Studio();
        var first = await EditAsync(studio, (await studio.FilmAsync(studio.Job(Pass))).Id);
        var second = await EditAsync(studio, (await studio.FilmAsync(studio.Job(Pass))).Id);
        Assert.Equal(["Spa  my race.mp4", "Spa  my race (2).mp4"], new[] { first, second }.Select(j => Path.GetFileName(j.Output)));
        studio.Store.Remove(first.Id);
        Assert.True(File.Exists(first.Output));
        Assert.False(Directory.Exists(studio.Store.FolderOf(first.Id)));
        Assert.Equal(0, studio.Store.Sweep(DateTimeOffset.UtcNow.AddDays(2)));
        Assert.Equal(1, studio.Store.Sweep(DateTimeOffset.UtcNow.AddDays(4)));
        Assert.True(File.Exists(second.Output));

        studio.Tools.NoFades = true;
        Assert.Equal(VideoState.Done, (await EditAsync(studio, (await studio.FilmAsync(studio.Job(Pass))).Id)).State);
        Assert.Empty(studio.Tools.Rendered[^1].Black);
        studio.Tools.Wrong = true;
        var wrong = await EditAsync(studio, (await studio.FilmAsync(studio.Job(Pass))).Id);
        Assert.Equal((VideoState.Failed, "edit", null), (wrong.State, wrong.Problem, wrong.Output));
        Assert.Equal(1, wrong.Filmed); // to edit again from
        Assert.Equal(3, Directory.GetFiles(studio.OutFolder).Length);
    }

    private static void Tone(string wav, double seconds, double level)
    {
        var frames = (long)(seconds * SoundMix.Rate);
        using var file = File.Create(wav);
        file.Write(SoundMix.Header(frames));
        var bytes = new byte[frames * 4];
        for (var i = 0; i < frames * 2; i++)
            BitConverter.TryWriteBytes(bytes.AsSpan(i * 2), (short)(level * 32767 * (i / 2 / 24 % 2 == 0 ? 1 : -1))); // a 1 kHz square wave
        file.Write(bytes);
    }

    // The loudness of the 50 ms after a moment
    private static double Level(string path, double at)
    {
        using var wav = WavFile.Open(path)!;
        var samples = new short[4800];
        wav.Read((long)(at * SoundMix.Rate), samples, 2400);
        return Math.Sqrt(samples.Average(s => (double)s * s)) / 32768;
    }

    private static readonly byte[] Voice = "3"u8.ToArray(); // the stand-in's three seconds of speech

    private static Storyboard Board(int missing, params (string Scene, double At)[] lines) =>
        new("board", "Mine", [Pass, Again, Later], new VideoCommentary([.. lines.Select((l, i) => new VideoSpeech($"00000000-0000-0000-0000-00000000000{i}", l.Scene, l.At, 3))], missing));

    [Fact]
    public async Task CommentaryIsMixedOverTheEnginesAndCanChangeWithoutFilmingAgain()
    {
        using var studio = new Studio();
        var fetched = 0;
        Task<byte[]?> Download(string id, CancellationToken ct) => Task.FromResult<byte[]?>(++fetched == 3 ? null : Voice);
        var job = studio.Store.Save(studio.Job(Pass, Again, Later) with { StoryboardId = "board" });
        // The third can't be fetched
        job = await SpeechLines.FetchAsync(studio.Store, job, [Board(1, ("a", 4), ("b", 1), ("c", 2))], Download, None);
        Assert.Equal((2, 2, 4), (job.Speech.Count, job.SpeechMissing, job.Lines));
        job = await EditAsync(studio, (await studio.FilmAsync(job)).Id);
        Assert.Equal((VideoState.Done, 2), (job.State, job.Spoken));
        Assert.NotNull(studio.Tools.Rendered[^1].Mix);
        Assert.InRange(studio.Tools.Mixed[^1].Quiet, 0.49, 0.51); // nobody speaks: the engines as filmed
        Assert.InRange(studio.Tools.Mixed[^1].Loud, 0.02, 0.3); // under a voice
        Assert.Empty(Directory.GetFiles(studio.Store.FolderOf(job.Id), "*.wav"));

        // Other lines, from the same films; the first video stays
        Assert.True(job.CanRedo);
        var films = studio.Sim.Films.Count;
        job = await SpeechLines.FetchAsync(studio.Store, job, [Board(0, ("a", 1))], Download, None);
        await using (var editing = new VideoEditing(studio.Store, studio.Tools, () => true, (_, _) => { }, TimeSpan.FromMilliseconds(10)))
            editing.Redo(job.Id);
        var again = await EditAsync(studio, job.Id);
        Assert.Equal((VideoState.Done, 1, films), (again.State, again.Spoken, studio.Sim.Films.Count));
        Assert.NotEqual(job.Output, again.Output);
        Assert.True(File.Exists(job.Output));
        Assert.Equal(3, fetched); // a line it has already isn't fetched again
    }

    [Fact]
    public async Task CommentaryNeverStopsAVideoOrGoesOverFootageItIsNotOf()
    {
        using var studio = new Studio();
        Task<byte[]?> Download(string id, CancellationToken ct) => Task.FromResult<byte[]?>(Voice);
        async Task<VideoJob> Make(Func<VideoJob, VideoJob>? change = null)
        {
            var job = await SpeechLines.FetchAsync(studio.Store, studio.Job(Pass) with { StoryboardId = "board" }, [Board(0, ("a", 4))], Download, None);
            return await EditAsync(studio, (await studio.FilmAsync(studio.Store.Save(change?.Invoke(job) ?? job))).Id);
        }
        studio.Tools.NoMix = true;
        Assert.Equal((VideoState.Done, 0, 1), await Make() is var a ? (a.State, a.Spoken, a.Lines) : default);
        (studio.Tools.NoMix, studio.Tools.Mute) = (false, true); // the engines can't be read: better they're heard than the voices
        Assert.Equal((VideoState.Done, 0), await Make() is var b ? (b.State, b.Spoken) : default);
        Assert.Null(studio.Tools.Rendered[^1].Mix);
        Assert.Equal((VideoState.Done, 1), await Make(j => j with { Options = j.Options with { Sound = false } }) is var c ? (c.State, c.Spoken) : default);
        Assert.InRange(studio.Tools.Mixed[^1].Quiet, 0, 0.001);
        Assert.Equal((VideoState.Done, 0, 0), await Make(j => j with { Options = j.Options with { Commentary = false } }) is var d ? (d.State, d.Spoken, d.Lines) : default);

        // A scene changed on the site since, a name that isn't an ID, and another storyboard
        var other = studio.Job(Pass with { End = 915 }) with { StoryboardId = "board" };
        Assert.Equal((0, 1), await SpeechLines.FetchAsync(studio.Store, other, [Board(0, ("a", 4))], Download, None) is var e ? (e.Speech.Count, e.SpeechMissing) : default);
        var bad = new Storyboard("board", "", [Pass], new VideoCommentary([new VideoSpeech("../../x", "a", 1, 3)], 0));
        Assert.Empty((await SpeechLines.FetchAsync(studio.Store, studio.Job(Pass) with { StoryboardId = "board" }, [bad], Download, None)).Speech);
        Assert.Equal(0, (await SpeechLines.FetchAsync(studio.Store, studio.Job(Pass) with { StoryboardId = "gone" }, [bad], Download, None)).Lines);
    }

    [Fact]
    public void LinesKeepToTheirScenesAndNeverOverlapOrOutliveTheVideo()
    {
        VideoScene Film(StoryScene s, double length) => new(s, "x.mp4", 1, 1 + length);
        VideoSpeech Line(string scene, double at) => new($"{scene}{at}", scene, at, 3, "x.mp3");
        var job = new VideoJob { Id = "", Name = "", Scenes = [Film(Pass, 12), new(Again), Film(Later, 10)], Speech = [Line("c", 9), Line("a", 1), Line("a", 2.5), Line("b", 1), Line("c", 1) with { File = null }] };
        Assert.Equal([1, 4.2, 19], SoundMix.Place(job, _ => 3).Select(p => Math.Round(p.At, 3)));
        Assert.Empty(SoundMix.Place(job, _ => 30));
        Assert.Equal(1, SoundMix.Engines(0, [(5, 8)]));
        Assert.Equal(SoundMix.Under, SoundMix.Engines(6, [(5, 8)]));
        Assert.InRange(SoundMix.Engines(8.3, [(5, 8)]), 0.5, 0.7);
    }

    [Fact]
    public async Task EditingWaitsWhileTheDriverIsInTheCar()
    {
        using var studio = new Studio();
        var job = await studio.FilmAsync(studio.Job(Pass));
        var (driving, starts) = (true, 0);
        studio.Tools.During = async ct =>
        {
            if (++starts > 1)
                return;
            driving = true; // gets in while it's under way
            _ = Task.Delay(100, None).ContinueWith(_ => driving = false, None);
            await Task.Delay(Timeout.Infinite, ct);
        };
        _ = Task.Delay(60).ContinueWith(_ => { Assert.Equal(0, starts); driving = false; });
        Assert.Equal(VideoState.Done, (await EditAsync(studio, job.Id, () => driving)).State);
        Assert.Equal(2, starts);
    }

    [Fact]
    public void CaptureSettingsAreReadFromIRacingsOwnFile()
    {
        var read = CaptureSettings.Parse("[Drive Screen]\nvideoCaptureMic=1\n[Video]\r\nvidCaptureEnable=1   ; Set to 0 to disable\r\nvideoCaptureMic=0\t; Set to 1 to capture audio from your microphone\r\nvideoFramerate=0\nvideoImgSize=1\n[Other]\nvideoFramerate=1\n");
        Assert.Equal(new CaptureSettings(true, false, 60, "1920x1080"), read);
        Assert.Equal(new CaptureSettings(null, null, null, null), CaptureSettings.Parse("[Audio]\nx=1"));
    }
}
