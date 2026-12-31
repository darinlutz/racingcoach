using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using RacingCoach.Collector.RaceDirector.Video;
using Windows.Media.Editing;
using Windows.Media.Effects;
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
        var wav = Path.Combine(Out, "sound.wav");
        Assert.True(await tools.DecodeAsync(Film(), wav, default));
        var mix = Path.Combine(Out, "mix.wav");
        SoundMix.Write(mix, 9, [new SoundFilm(wav, 0.5, 3.5, 0)], [new SoundLine(wav, 4)]);
        foreach (var (name, m) in new[] { ("plain", (string?)null), ("mixed", mix) })
        {
            var plan = new EditPlan([new EditClip(Film(), 0.5, 3.5), new EditClip(slow, 1, 7, true)], [new BlackStep(0, 0.3, 0.8)], true, new VideoEncoding(1280, 720, 60, 8_000_000), m);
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
        await Try("png", 1280, 720, async c =>
        {
            var l = new MediaOverlayLayer();
            l.Overlays.Add(new MediaOverlay(await MediaClip.CreateFromImageFileAsync(await Open(png), TimeSpan.FromSeconds(2)), new Windows.Foundation.Rect(50, 50, 400, 200), 1));
            c.OverlayLayers.Add(l);
        });
        await Try("many", 1280, 720, async c =>
        {
            for (var k = 0; k < 2; k++)
            {
                var l = new MediaOverlayLayer();
                for (var i = 0; i < 40; i++)
                    l.Overlays.Add(new MediaOverlay(await MediaClip.CreateFromImageFileAsync(await Open(png), TimeSpan.FromSeconds(0.1)), new Windows.Foundation.Rect(10 + i * 10, 50 + k * 300, 400, 200), 1) { Delay = TimeSpan.FromSeconds(i * 0.1) });
                c.OverlayLayers.Add(l);
            }
        });
        await Try("video", 1280, 720, async c =>
        {
            var l = new MediaOverlayLayer();
            l.Overlays.Add(new MediaOverlay(await MediaClip.CreateFromFileAsync(await Open(Film())), new Windows.Foundation.Rect(50, 50, 400, 200), 0.9) { AudioEnabled = false, Delay = TimeSpan.FromSeconds(1) });
            c.OverlayLayers.Add(l);
        });
        await Try("crop", 720, 1280, c =>
        {
            c.Clips[0].VideoEffectDefinitions.Add(new VideoTransformEffectDefinition { CropRectangle = new Windows.Foundation.Rect(280, 0, 720, 720), OutputSize = new Windows.Foundation.Size(720, 720) });
            return Task.CompletedTask;
        });
    }
}
