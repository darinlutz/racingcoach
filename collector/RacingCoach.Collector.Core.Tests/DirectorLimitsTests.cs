using System.Text.Json;
using RacingCoach.Collector.RaceDirector;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Replay;
using RacingCoach.Collector.RaceDirector.Video;
using Xunit;

namespace RacingCoach.Collector.Core.Tests;

/// <summary>What an Admin allows, the mark, and what the site is told (docs/ai-race-director.md, Phase 10).</summary>
public sealed partial class ReplayDirectorTests
{
    [Fact]
    public void LimitsAreReadAsTheSiteSendsThem()
    {
        var web = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        var limits = JsonSerializer.Deserialize<DirectorLimits>("""{"recording":false,"maxSeconds":600,"maxLines":720,"branding":"always","diagnostics":true,"later":1}""", web)!;
        Assert.Equal((false, 600, 720, Branding.Always, true), (limits.Recording, limits.MaxSeconds, limits.MaxLines, limits.Mark, limits.Diagnostics));
        Assert.Equal((false, true), (limits.TooLong(659), limits.TooLong(661)));
        Assert.Equal(new DirectorLimits(), JsonSerializer.Deserialize<DirectorLimits>("{}", web));
        Assert.Equal(limits, JsonSerializer.Deserialize<DirectorLimits>(JsonSerializer.Serialize(limits, web), web)); // as the collector keeps it
        Assert.Equal(Branding.None, new DirectorLimits(Branding: "something new").Mark);
    }

    private static async Task<VideoJob> EditWithAsync(Studio studio, string id, DirectorLimits limits)
    {
        await using var editing = new VideoEditing(studio.Store, studio.Tools, () => false, (_, _) => { }, TimeSpan.FromMilliseconds(10)) { Limits = () => limits };
        await UntilAsync(() => studio.Store.Get(id) is { State: VideoState.Done or VideoState.Failed });
        return studio.Store.Get(id)!;
    }

    [Fact]
    public async Task AVideoHasTheMarkAndTheSizeAnAdminAsksFor()
    {
        using var studio = new Studio();
        var films = (await studio.FilmAsync(studio.Job(Pass, Later))).Id;
        Assert.True(studio.Store.Get(films)!.FilmMs > 20_000); // two scenes of ten seconds and more
        async Task<(VideoJob Job, EditPlan Plan)> Make(DirectorLimits limits, VideoOptions? options = null)
        {
            studio.Store.Save(studio.Store.Get(films)! with { State = VideoState.Waiting, Options = options ?? new VideoOptions() });
            var made = await EditWithAsync(studio, films, limits);
            Assert.Equal(VideoState.Done, made.State);
            return (made, studio.Tools.Rendered[^1]);
        }

        var (job, plan) = await Make(new DirectorLimits());
        Assert.Equal((null, 0, 0), (job.Branded, plan.Over.Count, plan.Closing.Count));
        (job, plan) = await Make(new DirectorLimits(Branding: "closing"));
        Assert.Equal((true, 0, 1, false), (job.Branded, plan.Over.Count, plan.Closing.Count, job.Drawn));
        Assert.Equal(GraphicsDirector.MarkSeconds, plan.Seconds - plan.FilmSeconds, 0.001);
        (job, plan) = await Make(new DirectorLimits(Branding: "always", MaxLines: 720));
        var mark = Assert.Single(plan.Over);
        Assert.Equal((0.0, Math.Round(plan.FilmSeconds, 3)), (mark.At, Math.Round(mark.Seconds, 3)));
        Assert.Equal((1280, 720), (plan.Encoding.Width, plan.Encoding.Height));
        // The smaller of what the target takes and what's allowed
        (_, plan) = await Make(new DirectorLimits(MaxLines: 720), new VideoOptions().For(VideoTarget.Shorts));
        Assert.Equal((720, 1280), (plan.Encoding.Width, plan.Encoding.Height));
        // It can't be drawn: there's still a video, and it says it has no mark
        studio.Tools.NoPaint = true;
        (job, plan) = await Make(new DirectorLimits(Branding: "always", MaxLines: 720));
        Assert.Equal((false, 0, 720), (job.Branded, plan.Closing.Count, plan.Encoding.Height));
    }

    private sealed class FakeProductions : IProductionApi
    {
        public readonly List<ProductionReport> Told = [];
        public VideoAnswer<object> Answer = new(RaceApiOutcome.Ok, new object());
        public bool Hangs;
        public async Task<VideoAnswer<object>> ReportProductionAsync(ProductionReport report, CancellationToken ct)
        {
            if (Hangs)
                await Task.Delay(Timeout.Infinite, ct);
            lock (Told)
                Told.Add(report);
            return Answer;
        }
        public string[] States { get { lock (Told) return [.. Told.Select(t => t.State)]; } }
    }

    [Fact]
    public async Task OnlyTheSiteSayingSoStopsAVideoBeingFilmed()
    {
        using var studio = new Studio();
        var site = new FakeProductions();
        var job = studio.Job(Pass) with { RaceId = "race", Options = new VideoOptions().For(VideoTarget.Discord) };
        await using var reporter = new ProductionReporter(studio.Store, () => site, () => null, "1.152.0", TimeSpan.FromSeconds(60)) { Patience = TimeSpan.FromMilliseconds(50) };
        Assert.True(await reporter.MayFilmAsync(job, None));
        Assert.Equal(("filming", 1, 0, "discord", "1.152.0", null), site.Told[0] is var t ? (t.State, t.Scenes, t.Filmed, t.Target, t.Version, t.Branded) : default);
        site.Answer = new(RaceApiOutcome.Refused, Code: "productionLimit");
        Assert.False(await reporter.MayFilmAsync(job, None));
        foreach (var outcome in new[] { RaceApiOutcome.RetryLater, RaceApiOutcome.Refused, RaceApiOutcome.Unauthorized })
        {
            site.Answer = new(outcome);
            Assert.True(await reporter.MayFilmAsync(job, None));
        }
        site.Hangs = true;
        Assert.True(await reporter.MayFilmAsync(job, None));
        var told = site.Told.Count;
        Assert.True(await reporter.MayFilmAsync(job with { RaceId = "" }, None)); // a test clip
        Assert.Equal(told, site.Told.Count);
        // Stopped while it waits: with patience to spare, or on a busy computer that could run out first
        await using var patient = new ProductionReporter(studio.Store, () => site, () => null, null, TimeSpan.FromSeconds(60)) { Patience = TimeSpan.FromMinutes(5) };
        using var stop = new CancellationTokenSource(20);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => patient.MayFilmAsync(job, stop.Token));
    }

    [Fact]
    public async Task TheSiteIsToldOnceHowEachVideoOfARaceTurnedOut()
    {
        using var studio = new Studio();
        var (site, filming) = (new FakeProductions { Answer = new(RaceApiOutcome.RetryLater) }, (string?)null);
        var job = studio.Store.Save(studio.Job(Pass) with { RaceId = "race" });
        studio.Job(Later); // a test clip, of no race
        filming = job.Id;
        await using (new ProductionReporter(studio.Store, () => site, () => filming, null, TimeSpan.FromMilliseconds(10)))
        {
            await Task.Delay(100, None);
            Assert.Empty(site.States); // not while it's being filmed
            job = await EditAsync(studio, (await studio.FilmAsync(job)).Id);
            filming = null;
            await UntilAsync(() => site.States.Length > 2); // not taken, so it's told again
            site.Answer = new(RaceApiOutcome.Ok, new object());
            await UntilAsync(() => studio.Store.Get(job.Id)!.Reported is not null);
            var told = site.States.Length;
            await Task.Delay(100, None);
            Assert.Equal(told, site.States.Length);
        }
        var last = site.Told[^1];
        Assert.Equal(("done", null, 1, job.Seconds, 1920, 1080, job.Bytes), (last.State, last.Problem, last.Filmed, last.Seconds!.Value, last.Width, last.Height, last.Bytes));
        Assert.True(last.FilmMs > 0 && last.EditMs >= 0);

        // Nothing again after a restart, and again once it's made again
        site.Told.Clear();
        var store = new VideoStore(studio.Store.Folder);
        await using (new ProductionReporter(store, () => site, () => null, null, TimeSpan.FromMilliseconds(10)))
        {
            await Task.Delay(100, None);
            Assert.Empty(site.States);
            store.Save(store.Get(job.Id)! with { State = VideoState.Failed, Problem = "edit" });
            await UntilAsync(() => site.States.Length == 1);
        }
        Assert.Equal(("failed", "edit", null), (site.Told[0].State, site.Told[0].Problem, site.Told[0].Bytes));
    }

    [Fact]
    public async Task DiagnosticsSayEachCommandAndStepOnlyWhileTheyAreOn()
    {
        var (on, lines, sim) = (false, new List<string>(), new FakeSim());
        var control = new LoggedReplayControl(sim, () => on, (line, _) => lines.Add(line));
        control.SetSpeed(0, false);
        Assert.Empty(lines);
        on = true;
        control.SetSpeed(4, true);
        control.SwitchCamera("12", 9, 0);
        Assert.Equal(["AI Race Director: replay command: speed 4 slow motion", "AI Race Director: replay command: camera group 9 camera 0 on #12"], lines);
        lines.Clear();
        var tools = new LoggedVideoTools(new FakeTools { NoPaint = true }, () => on, (line, _) => lines.Add(line));
        await Assert.ThrowsAsync<VideoException>(() => tools.PaintAsync([new CardPicture(GraphicsDirector.Behind(4, 4), 4, 4, "x.png")], None));
        Assert.StartsWith("AI Race Director: video step: draw 1 pictures: failed: ", Assert.Single(lines));
    }
}
