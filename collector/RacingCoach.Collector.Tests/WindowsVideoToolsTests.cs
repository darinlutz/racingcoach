using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Replay;
using RacingCoach.Collector.RaceDirector.Video;
using Windows.Media.Editing;
using Windows.Media.MediaProperties;
using Windows.Media.Transcoding;
using Windows.Storage;
using Xunit.Abstractions;

namespace RacingCoach.Collector.Tests;

/// <summary>Windows' own video editing, for real (.github/workflows/collector-video.yml). VIDEO_TEST_OUT keeps the pictures.</summary>
public sealed class WindowsVideoToolsTests(ITestOutputHelper output)
{
    private static string Film([CallerFilePath] string path = "") => Path.Combine(Path.GetDirectoryName(path)!, "Fixtures", "film.mp4");
    private static readonly string Out = Directory.CreateDirectory(Environment.GetEnvironmentVariable("VIDEO_TEST_OUT") ?? Path.Combine(Path.GetTempPath(), $"rc-win-{Guid.NewGuid():n}")).FullName;
    private static Task<StorageFile> Open(string f) => StorageFile.GetFileFromPathAsync(f).AsTask();

    private static async Task Shot(string video, double at, string name)
    {
        var c = new MediaComposition();
        var clip = await MediaClip.CreateFromFileAsync(await Open(video));
        c.Clips.Add(clip);
        var v = clip.GetVideoEncodingProperties();
        using var s = await c.GetThumbnailAsync(TimeSpan.FromSeconds(at), (int)v.Width, (int)v.Height, VideoFramePrecision.NearestFrame);
        using var file = File.Create(Path.Combine(Out, name + ".png"));
        await s.AsStreamForRead().CopyToAsync(file);
    }

    private static void Png(string file, int w, int h, Action<DrawingContext> draw)
    {
        var t = new Thread(() =>
        {
            var v = new DrawingVisual();
            using (var d = v.RenderOpen()) draw(d);
            var b = new RenderTargetBitmap(w, h, 96, 96, PixelFormats.Pbgra32);
            b.Render(v);
            var e = new PngBitmapEncoder { Frames = { BitmapFrame.Create(b) } };
            using var f = File.Create(file);
            e.Save(f);
        });
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        t.Join();
    }

    [Fact]
    public async Task SlowMotionAndMixAreRead()
    {
        var tools = new WindowsVideoTools();
        var film = await tools.InspectAsync(Film(), default);
        output.WriteLine($"film {film}");
        var slow = Path.Combine(Out, "slow.mp4");
        Assert.True(await tools.SlowAsync(Film(), slow, 0.5, default));
        var info = await tools.InspectAsync(slow, default);
        output.WriteLine($"slow {info}");
        // And one Windows wrote in pieces, as iRacing's may be
        var (pieces, slower) = (Path.Combine(AppContext.BaseDirectory, "film-in-pieces.mp4"), Path.Combine(Out, "slow-pieces.mp4"));
        Assert.True(await tools.SlowAsync(pieces, slower, 0.5, default));
        var (whole, half) = (await tools.InspectAsync(pieces, default), await tools.InspectAsync(slower, default));
        output.WriteLine($"in pieces {whole}, slow {half}");
        Assert.InRange(half!.Seconds, whole!.Seconds * 2 - 0.3, whole.Seconds * 2 + 0.3);
        var wav = Path.Combine(Out, "sound.wav");
        Assert.True(await tools.DecodeAsync(Film(), wav, default));
        var mix = Path.Combine(Out, "mix.wav");
        SoundMix.Write(mix, 9, [new SoundFilm(wav, 0.5, 3.5, 0)], [new SoundLine(wav, 4)]);
        foreach (var (name, again, m) in new[] { ("plain", slow, (string?)null), ("mixed", slower, mix) })
        {
            var plan = new EditPlan([new EditClip(Film(), 0.5, 3.5), new EditClip(again, 1, 7, true)], [new BlackStep(0, 0.3, 0.8)], true, new VideoEncoding(1280, 720, 60, 8_000_000), m);
            var file = Path.Combine(Out, name + ".mp4");
            await tools.RenderAsync(plan, file, _ => { }, default);
            var made = await tools.InspectAsync(file, default);
            output.WriteLine($"{name} {made}");
            Assert.InRange(made!.Seconds, 8.8, 9.2);
            await Shot(file, 0.1, name + "-0.1");
            await Shot(file, 6, name + "-6"); // slow: 4 s into the slowed film, 2 s into the film, so the bar is at half
            Assert.True(await tools.DecodeAsync(file, Path.Combine(Out, name + ".wav"), default));
        }
    }

    /// <summary>Whole videos, as the collector makes them from filmed scenes, over the race the site's tests make.</summary>
    [Theory]
    [InlineData(GraphicsStyle.Professional, VideoShape.Film)]
    [InlineData(GraphicsStyle.Telemetry, VideoShape.Vertical)]
    [InlineData(GraphicsStyle.Social, VideoShape.Vertical)]
    [InlineData(GraphicsStyle.Telemetry, VideoShape.Landscape)]
    [InlineData(GraphicsStyle.Professional, VideoShape.Landscape, VideoTarget.Discord)]
    [InlineData(GraphicsStyle.Social, VideoShape.Vertical, VideoTarget.Shorts)]
    [InlineData(GraphicsStyle.None, VideoShape.Film, VideoTarget.None, "always")]
    [InlineData(GraphicsStyle.Professional, VideoShape.Film, VideoTarget.None, "always")]
    public async Task GraphicsOverAWholeVideo(GraphicsStyle style, VideoShape shape, VideoTarget target = VideoTarget.None, string? branding = null)
    {
        var name = $"{style}-{shape}{(target == VideoTarget.None ? "" : $"-{target}")}{(branding is null ? "" : "-mark")}".ToLowerInvariant();
        var store = new VideoStore(Path.Combine(Path.GetTempPath(), $"rc-jobs-{Guid.NewGuid():n}"));
        // The start, seven pieces of a battle, and one of them again in slow motion
        var scenes = new List<StoryScene> { new("s1", "raceStart", 15, 19, 0, "", 1, false) };
        for (var i = 0; i < 7; i++)
            scenes.Add(new StoryScene("s2", "battle", 101 + i * 4, 105 + i * 4, 0, "", 1, false));
        scenes.Add(new StoryScene("s2", "battle", 110, 112, 0, "", 0.5, true));
        var job = new VideoJob
        {
            Id = Guid.NewGuid().ToString(), Name = name, RaceId = "race", CreatedAt = DateTimeOffset.UtcNow, OutputFolder = Out, State = VideoState.Waiting, Options = new VideoOptions(Graphics: style, Shape: shape).For(target),
            Flags = new Dictionary<int, string> { [0] = "us", [1] = "de" }, Scenes = [.. scenes.Select(s => new VideoScene(s, "film.mp4", 0, 4, Silent: s.Speed < 1))],
        };
        Directory.CreateDirectory(store.FolderOf(job.Id));
        File.Copy(Film(), store.FilmOf(job.Id, "film.mp4"));
        using (var race = System.Text.Json.JsonDocument.Parse(File.ReadAllText(Path.Combine(Path.GetDirectoryName(Film())!, "..", "..", "..", "scripts", "fixtures", "race-graphics.json"))))
            File.WriteAllText(store.GraphicsOf(job.Id), race.RootElement.GetProperty("graphics").GetRawText());
        store.Save(job);
        var said = new System.Collections.Concurrent.ConcurrentQueue<string>();
        await using (new VideoEditing(store, new WindowsVideoTools(), () => false, (m, _) => said.Enqueue(m)) { Culture = () => System.Globalization.CultureInfo.GetCultureInfo("en-US"), Limits = () => new RacingCoach.Collector.RaceDirector.DirectorLimits(Branding: branding, MaxLines: branding is null ? 1080 : 720) })
            for (var i = 0; i < 3000 && store.Get(job.Id)!.State is VideoState.Waiting or VideoState.Editing; i++)
                await Task.Delay(100);
        output.WriteLine($"{name}: {string.Join(" | ", said)} {Environment.WorkingSet / 1e6:0} MB");
        job = store.Get(job.Id)!;
        Assert.Equal((VideoState.Done, style != GraphicsStyle.None, branding is null ? (bool?)null : true), (job.State, job.Drawn, job.Branded));
        Assert.True(branding is null || Math.Min(job.Width, job.Height) <= 720);
        if (target.Rules() is { } rules)
        {
            var made = (await new WindowsVideoTools().InspectAsync(job.Output!, default))!;
            output.WriteLine($"{name}: {made} {job.Bytes / 1e6:0.0} MB");
            Assert.True(Math.Min(made.Width, made.Height) <= (rules.Lines ?? int.MaxValue) && !job.TooBig);
        }
        // 36 s of film, then the closing cards: only the mark's 3 s when there are no graphics. The last picture is of the last card
        if (style == GraphicsStyle.None)
            Assert.InRange(job.Seconds, 38.8, 39.2);
        foreach (var at in new[] { 2.0, 6, 11, 33, 39, 45, 49 }.Where(t => t < job.Seconds - 1.5).Append(job.Seconds - 1))
            await Shot(job.Output!, at, $"{name}-{at:00}");
        store.Remove(job.Id);
    }

    [Fact]
    public async Task Overlays()
    {
        var png = Path.Combine(Out, "panel.png");
        Png(png, 400, 200, d =>
        {
            d.DrawRoundedRectangle(new SolidColorBrush(Color.FromArgb(128, 0, 0, 0)), null, new Rect(0, 0, 400, 200), 40, 40);
            d.DrawText(new FormattedText("P12 LUTZ", System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight, new Typeface("Segoe UI"), 48, Brushes.White, 1), new Point(60, 60));
        });
        async Task Try(string name, uint w, uint h, Func<MediaComposition, Task> change)
        {
            try
            {
                var c = new MediaComposition();
                c.Clips.Add(await MediaClip.CreateFromFileAsync(await Open(Film())));
                await change(c);
                var p = MediaEncodingProfile.CreateMp4(VideoEncodingQuality.HD720p);
                (p.Video.Width, p.Video.Height) = (w, h);
                var folder = await StorageFolder.GetFolderFromPathAsync(Out);
                var clock = System.Diagnostics.Stopwatch.StartNew();
                var why = await c.RenderToFileAsync(await folder.CreateFileAsync(name + ".mp4", CreationCollisionOption.ReplaceExisting), MediaTrimmingPreference.Precise, p);
                output.WriteLine($"{name}: {why} in {clock.Elapsed.TotalSeconds:0.0} s");
                if (why == TranscodeFailureReason.None) { await Shot(Path.Combine(Out, name + ".mp4"), 1, name + "-1"); await Shot(Path.Combine(Out, name + ".mp4"), 3, name + "-3"); }
            }
            catch (Exception e) { output.WriteLine($"{name}: FAILED {e}"); }
        }
        async Task<MediaClip> Clip(double from = 0, double to = 4)
        {
            var clip = await MediaClip.CreateFromFileAsync(await Open(Film()));
            (clip.TrimTimeFromStart, clip.TrimTimeFromEnd) = (TimeSpan.FromSeconds(from), clip.OriginalDuration - TimeSpan.FromSeconds(to));
            return clip;
        }
        async Task<MediaClip> Still(string file, double seconds) => await MediaClip.CreateFromImageFileAsync(await Open(file), TimeSpan.FromSeconds(seconds));
        var back = Path.Combine(Out, "back.png");
        Png(back, 1080, 1920, d => d.DrawRectangle(new LinearGradientBrush(Colors.DarkRed, Colors.Black, 90), null, new Rect(0, 0, 1080, 1920)));
        await Try("vertical", 1080, 1920, async c =>
        {
            c.Clips.Clear();
            c.Clips.Add(await Still(back, 6));
            var l = new MediaOverlayLayer();
            l.Overlays.Add(new MediaOverlay(await Clip(1, 4), new Windows.Foundation.Rect(-324, 474, 1728, 972), 1) { AudioEnabled = true });
            l.Overlays.Add(new MediaOverlay(await Clip(0, 3), new Windows.Foundation.Rect(-324, 474, 1728, 972), 1) { AudioEnabled = true, Delay = TimeSpan.FromSeconds(3) });
            c.OverlayLayers.Add(l);
            var over = new MediaOverlayLayer();
            over.Overlays.Add(new MediaOverlay(await Still(png, 5), new Windows.Foundation.Rect(50, 1300, 400, 200), 1) { Delay = TimeSpan.FromSeconds(0.5) });
            c.OverlayLayers.Add(over);
        });
        var wav = Path.Combine(Out, "vertical.wav");
        if (await new WindowsVideoTools().DecodeAsync(Path.Combine(Out, "vertical.mp4"), wav, default))
            using (var sound = WavFile.Open(wav))
                output.WriteLine($"vertical sound {sound!.Seconds:0.00} s, loudest {File.ReadAllBytes(wav).Skip(200000).Take(400000).Max()}");
        await Try("closing", 1280, 720, async c => c.Clips.Add(await Still(back, 3)));
        // As many as a long video needs, each a picture of its own
        var pngs = new List<string>();
        for (var i = 0; i < 300; i++)
        {
            var file = Path.Combine(Path.GetTempPath(), $"p{i}.png");
            var n = i;
            Png(file, 300, 300, d => d.DrawEllipse(Brushes.Yellow, null, new Point(20 + n % 260, 150), 20, 20));
            pngs.Add(file);
        }
        foreach (var many in new[] { 300, 2400 })
            await Try($"many{many}", 1280, 720, async c =>
            {
                for (var i = 1; i < 30; i++)
                    c.Clips.Add(await Clip());
                for (var k = 0; k < 3; k++)
                {
                    var l = new MediaOverlayLayer();
                    for (var i = 0; i < many / 3; i++)
                        l.Overlays.Add(new MediaOverlay(await Still(pngs[i % pngs.Count], 360.0 / many), new Windows.Foundation.Rect(50 + 320 * k, 50, 300, 300), 1) { Delay = TimeSpan.FromSeconds(i * 360.0 / many) });
                    c.OverlayLayers.Add(l);
                }
                output.WriteLine($"memory {Environment.WorkingSet / 1e6:0} MB");
            });
    }
}
