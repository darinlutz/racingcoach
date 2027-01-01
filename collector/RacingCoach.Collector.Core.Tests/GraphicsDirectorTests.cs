using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Replay;
using RacingCoach.Collector.RaceDirector.Video;

namespace RacingCoach.Collector.Core.Tests;

/// <summary>AI Race Director's graphics, on the race the site's own tests make (scripts/fixtures/race-graphics.json).
/// GRAPHICS_PREVIEW=folder also draws moments of each style as SVG, to look at.</summary>
public sealed class GraphicsDirectorTests
{
    private static readonly CultureInfo En = CultureInfo.GetCultureInfo("en-US");
    private static readonly GraphicsStyle[] Styles = [GraphicsStyle.Minimal, GraphicsStyle.Professional, GraphicsStyle.Telemetry, GraphicsStyle.Cinematic, GraphicsStyle.Social];
    private static readonly (string Name, ClipInfo Film, VideoShape Shape)[] Videos =
    [
        ("1080p", new ClipInfo(60, 1920, 1080, 60), VideoShape.Film), ("720p", new ClipInfo(60, 1280, 720, 60), VideoShape.Landscape), ("vertical", new ClipInfo(60, 1920, 1080, 60), VideoShape.Vertical),
        ("wide", new ClipInfo(60, 1920, 336, 60), VideoShape.Film), ("wide-16x9", new ClipInfo(60, 1920, 336, 60), VideoShape.Landscape), ("wide-vertical", new ClipInfo(60, 1920, 336, 60), VideoShape.Vertical), ("4x3", new ClipInfo(60, 1024, 768, 30), VideoShape.Film),
    ];

    private static (RaceGraphics Data, List<GraphicsClip> Clips) Race([CallerFilePath] string here = "")
    {
        using var file = JsonDocument.Parse(File.ReadAllText(Path.Combine(Path.GetDirectoryName(here)!, "..", "..", "scripts", "fixtures", "race-graphics.json")));
        var (data, scenes) = Read(file.RootElement);
        // And the second scene again in slow motion
        scenes.Insert(2, scenes[1] with { Start = scenes[1].Start + 10, End = scenes[1].Start + 16, Speed = 0.5, Replay = true });
        return (data, Clips(scenes));
    }

    /// <summary>An incident from each viewpoint, the last in slow motion.</summary>
    private static (RaceGraphics Data, List<GraphicsClip> Clips) Incident([CallerFilePath] string here = "")
    {
        using var file = JsonDocument.Parse(File.ReadAllText(Path.Combine(Path.GetDirectoryName(here)!, "..", "..", "scripts", "fixtures", "race-graphics.json")));
        var (data, scenes) = Read(file.RootElement.GetProperty("review"));
        return (data, Clips(scenes));
    }

    private static (RaceGraphics Data, List<StoryScene> Scenes) Read(JsonElement from) =>
        (RaceGraphics.Read(from.GetProperty("graphics").GetRawText())!, JsonSerializer.Deserialize<List<StoryScene>>(from.GetProperty("scenes").GetRawText(), new JsonSerializerOptions(JsonSerializerDefaults.Web))!);

    private static List<GraphicsClip> Clips(List<StoryScene> scenes)
    {
        var clips = new List<GraphicsClip>();
        var at = 0.0;
        foreach (var s in scenes)
        {
            var length = (s.End - s.Start) / s.Speed;
            clips.Add(new GraphicsClip(new VideoScene(s, "a.mp4", 1, 1 + length, Silent: s.Speed < 1), at, length));
            at += length;
        }
        return clips;
    }

    [Fact]
    public void ThePlanFitsTheVideoAndNothingIsOnTopOfItself()
    {
        Fits(Race(), "");
        Fits(Incident(), "review-");
    }

    private static void Fits((RaceGraphics Data, List<GraphicsClip> Clips) race, string name)
    {
        var (data, clips) = race;
        var end = clips[^1].End;
        foreach (var video in Videos)
            foreach (var style in Styles)
            {
                var frame = VideoFrame.For(video.Film, video.Shape);
                var plan = GraphicsDirector.Plan(data, clips, frame, 60, style, En, branding: Branding.Always)!;
                Assert.Equal(end, Assert.Single(plan.Over, s => s.Layer == "mark").Seconds, 0.02); // as it is in every video when an Admin asks
                Assert.NotEmpty(plan.Over);
                Assert.True(plan.Over.Count < 4000, $"{plan.Over.Count}");
                foreach (var s in plan.Over)
                {
                    Assert.True(s.X >= 0 && s.Y >= 0 && s.X + s.W <= frame.Width + 1 && s.Y + s.H <= frame.Height + 1, $"{video.Name} {style} {s.Layer} {s.X},{s.Y} {s.W}x{s.H}");
                    Assert.True(s.At >= 0 && s.End <= end + 0.02 && s.Seconds > 0);
                    Assert.InRange(s.Opacity, 0, 1);
                }
                foreach (var layer in plan.Over.GroupBy(s => s.Layer))
                    Assert.All(layer.Zip(layer.Skip(1)), p => Assert.True(p.Second.At >= p.First.End - 0.001 || p.First.At >= p.Second.End - 0.001, $"{video.Name} {style} {layer.Key} at {p.First.At} and {p.Second.At}"));
                // No two kinds of graphic in the same place at the same time
                for (var t = 0.5; t < end; t += 1.7)
                {
                    var now = plan.Over.Where(s => s.At <= t && s.End > t && s.Layer != "map").ToList();
                    for (var i = 0; i < now.Count; i++)
                        for (var k = i + 1; k < now.Count; k++)
                            Assert.False(now[i].X < now[k].X + now[k].W - 1 && now[k].X < now[i].X + now[i].W - 1 && now[i].Y < now[k].Y + now[k].H - 1 && now[k].Y < now[i].Y + now[i].H - 1, $"{video.Name} {style}: {now[i].Layer} and {now[k].Layer} at {t}");
                }
                Preview($"{name}{video.Name}-{style}", plan, frame, clips);
            }
    }

    [Fact]
    public void EachStyleShowsWhatItShould()
    {
        var (data, clips) = Race();
        var frame = VideoFrame.For(Videos[0].Film, VideoShape.Film);
        HashSet<string> Layers(GraphicsStyle style) => [.. GraphicsDirector.Plan(data, clips, frame, 60, style, En)!.Over.Select(s => s.Layer)];
        Assert.Null(GraphicsDirector.Plan(data, clips, frame, 60, GraphicsStyle.None, En));
        Assert.Equal(["title", "bug", "story"], Layers(GraphicsStyle.Minimal).OrderBy(l => Array.IndexOf(["title", "bug", "story"], l)));
        var professional = Layers(GraphicsStyle.Professional);
        Assert.All(new[] { "title", "bug", "story", "tower", "map", "mapBase" }, l => Assert.Contains(l, professional));
        Assert.DoesNotContain("inputs", Layers(GraphicsStyle.Professional));
        Assert.Contains("inputs", Layers(GraphicsStyle.Telemetry));
        Assert.Equal(3, GraphicsDirector.Plan(data, clips, frame, 60, GraphicsStyle.Professional, En)!.Closing.Count);
        Assert.Single(GraphicsDirector.Plan(data, clips, frame, 60, GraphicsStyle.Cinematic, En)!.Closing);
    }

    [Fact]
    public void AnIncidentsReviewSaysTheSameInEveryStyle()
    {
        var (data, clips) = Incident();
        foreach (var video in Videos)
            foreach (var style in Styles)
            {
                var plan = GraphicsDirector.Plan(data, clips, VideoFrame.For(video.Film, video.Shape), 60, style, En)!;
                var panels = plan.Over.Where(s => s.Layer == "review").ToList();
                Assert.NotEmpty(panels);
                // That it isn't a ruling is on every one, and other cars' speed is said to be an estimate
                Assert.All(panels, s => Assert.Contains(s.Card.Marks.OfType<Label>(), l => l.Text == data.Review!.Note));
                Assert.All(panels, s => Assert.Contains(s.Card.Marks.OfType<Label>(), l => l.Text.StartsWith('≈')));
                Assert.DoesNotContain(plan.Over, s => s.Layer is "tower" or "story");
                Assert.Single(plan.Closing);
            }
        var landscape = GraphicsDirector.Plan(data, clips, VideoFrame.For(Videos[0].Film, VideoShape.Film), 60, GraphicsStyle.Minimal, En)!;
        Assert.All(new[] { "map", "mapBase", "inputs" }, l => Assert.Contains(landscape.Over, s => s.Layer == l));
        // The moment itself, in each viewpoint
        foreach (var clip in clips.Skip(1))
        {
            var t = clip.VideoAt(data.Review!.At);
            Assert.Contains(landscape.Over.Single(s => s.Layer == "review" && s.At <= t && s.End > t).Card.Marks.OfType<Label>(), l => l.Text is "T+0.0 s" or "T−0.1 s" or "T−0.2 s" or "T+0.1 s");
        }
        // Nobody else's cockpit has the driver's pedals
        var theirs = clips.Single(c => c.Filmed.Scene.Id == "other");
        Assert.DoesNotContain(landscape.Over, s => s.Layer == "inputs" && s.At >= theirs.At && s.End <= theirs.End);
        // Without a map or the other car it's still a review
        var bare = data with { Review = data.Review! with { Map = null, Cars = [data.Review.Cars[0]] } };
        Assert.DoesNotContain(GraphicsDirector.Plan(bare, clips, VideoFrame.For(Videos[0].Film, VideoShape.Film), 60, GraphicsStyle.Professional, En)!.Over, s => s.Layer is "map" or "mapBase");
    }

    [Fact]
    public void InputsAreOnlyThereWhereTheyWereRecorded()
    {
        var (data, clips) = Race();
        var frame = VideoFrame.For(Videos[0].Film, VideoShape.Film);
        var without = data with { Scenes = [.. data.Scenes.Select(s => s with { Inputs = null })] };
        Assert.DoesNotContain(GraphicsDirector.Plan(without, clips, frame, 60, GraphicsStyle.Telemetry, En)!.Over, s => s.Layer == "inputs");
        var scene = data.Scenes[1];
        var gap = data with { Scenes = [data.Scenes[0], scene with { Inputs = scene.Inputs! with { Rows = [.. scene.Inputs.Rows.Select((r, i) => i is >= 200 and < 250 ? null : r)] } }, .. data.Scenes.Skip(2)] };
        var from = clips[1].At + 20;
        Assert.DoesNotContain(GraphicsDirector.Plan(gap, clips, frame, 60, GraphicsStyle.Telemetry, En)!.Over, s => s.Layer == "inputs" && s.At < from + 4.8 && s.End > from + 0.1);
    }

    [Fact]
    public void WithoutTheRaceOnlyWhatTheVideoSaysIsShown()
    {
        var (_, clips) = Race();
        var plan = GraphicsDirector.Plan(null, clips, VideoFrame.For(Videos[0].Film, VideoShape.Film), 60, GraphicsStyle.Professional, En)!;
        Assert.All(plan.Over, s => Assert.Equal("bug", s.Layer));
        Assert.Empty(plan.Closing);
        Assert.Null(RaceGraphics.Read("{}"));
        Assert.Null(RaceGraphics.Read("nonsense"));
    }

    [Fact]
    public void AFilmOfAnotherShapeFillsWhatItCan()
    {
        Assert.True(VideoFrame.For(new ClipInfo(1, 1920, 1080, 60), VideoShape.Landscape).Whole);
        var vertical = VideoFrame.For(new ClipInfo(1, 1920, 1080, 60), VideoShape.Vertical);
        Assert.Equal((1080, 1920), (vertical.Width, vertical.Height));
        Assert.True(vertical.X < 0 && vertical.Y > 0 && vertical.W > 1080);
        var wide = VideoFrame.For(new ClipInfo(1, 1920, 336, 60), VideoShape.Landscape);
        Assert.Equal((1920, 1080), (wide.Width, wide.Height));
        Assert.Equal(1080, wide.Y * 2 + wide.H, 1.0);
        Assert.Equal((2560, 1440), (VideoFrame.For(new ClipInfo(1, 3440, 1440, 60), VideoShape.Landscape).Width, VideoFrame.For(new ClipInfo(1, 3440, 1440, 60), VideoShape.Landscape).Height));
        Assert.All(Videos, v => Assert.Equal((0, 0), (VideoFrame.For(v.Film, v.Shape).Width % 2, VideoFrame.For(v.Film, v.Shape).Height % 2)));
        Assert.Equal(new Card(1, 2, [new Box(0, 0, 1, 1, "#ffffff")]), new Card(1, 2, [new Box(0, 0, 1, 1, "#ffffff")]));
        Assert.NotEqual(new Card(1, 2, [new Line([(0, 0), (1, 1)], 1, "#ffffff")]), new Card(1, 2, [new Line([(0, 0), (1, 2)], 1, "#ffffff")]));
    }

    // ---- pictures of it

    private static void Preview(string name, GraphicsPlan plan, VideoFrame frame, List<GraphicsClip> clips)
    {
        if (Environment.GetEnvironmentVariable("GRAPHICS_PREVIEW") is not { Length: > 0 } folder)
            return;
        Directory.CreateDirectory(folder);
        foreach (var t in new[] { 2.5, 8, 14, clips[1].At + 12, clips[1].At + 30, clips[2].At + 4, clips[3].At + 45, clips[^1].At + 5 })
        {
            var svg = new StringBuilder($"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {frame.Width} {frame.Height}\" width=\"{frame.Width}\" height=\"{frame.Height}\">");
            Draw(svg, plan.Back, 0, 0, plan.Scale, 1);
            svg.Append(I($"<rect x=\"{frame.X}\" y=\"{frame.Y}\" width=\"{frame.W}\" height=\"{frame.H}\" fill=\"#5f7a52\"/><rect x=\"{frame.X}\" y=\"{frame.Y + frame.H * 0.45}\" width=\"{frame.W}\" height=\"{frame.H * 0.3}\" fill=\"#8b8f94\"/>"));
            foreach (var s in plan.Over.Where(s => s.At <= t && s.End > t).OrderBy(s => s.Layer == "map" ? 1 : 0))
                Draw(svg, s.Card, s.X, s.Y, s.W / s.Card.W, s.Opacity);
            File.WriteAllText(Path.Combine(folder, I($"{name}-{t:000.0}.svg")), svg.Append("</svg>").ToString());
        }
        for (var i = 0; i < plan.Closing.Count; i++)
        {
            var svg = new StringBuilder(I($"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {frame.Width} {frame.Height}\" width=\"{frame.Width}\" height=\"{frame.Height}\">"));
            Draw(svg, plan.Closing[i].Card, 0, 0, plan.Scale, 1);
            File.WriteAllText(Path.Combine(folder, $"{name}-closing{i}.svg"), svg.Append("</svg>").ToString());
        }
    }

    private static string I(FormattableString s) => FormattableString.Invariant(s);

    private static void Draw(StringBuilder svg, Card card, double x, double y, double scale, double opacity)
    {
        static string Fill(string c) => c.Length == 9 ? I($"#{c[3..]}\" fill-opacity=\"{Convert.ToInt32(c[1..3], 16) / 255.0:0.##}") : c;
        svg.Append(I($"<g transform=\"translate({x} {y}) scale({scale})\" opacity=\"{opacity}\">"));
        foreach (var mark in card.Marks)
            svg.Append(mark switch
            {
                Box b => I($"<rect x=\"{b.X}\" y=\"{b.Y}\" width=\"{b.W}\" height=\"{b.H}\" rx=\"{b.Radius}\" fill=\"{Fill(b.Fill)}\"/>"),
                Label l => Words(l),
                Line l => I($"<polyline points=\"{string.Join(' ', (l.Closed ? l.Points.Append(l.Points[0]) : l.Points).Select(p => I($"{p.X:0.#},{p.Y:0.#}")))}\" fill=\"none\" stroke=\"{l.Color}\" stroke-width=\"{l.Width}\" stroke-linejoin=\"round\"/>"),
                Dot d => I($"<circle cx=\"{d.X}\" cy=\"{d.Y}\" r=\"{d.R}\" fill=\"{d.Fill}\" stroke=\"{d.Ring ?? "none"}\" stroke-width=\"3\"/>"),
                Flag f => I($"<rect x=\"{f.X}\" y=\"{f.Y}\" width=\"{f.W}\" height=\"{f.H}\" fill=\"#2a5caa\"/>"),
                _ => "",
            });
        svg.Append("</g>");

        static string Words(Label l)
        {
            // About how wide Bahnschrift Condensed is
            var wide = l.Text.Length * l.Size * 0.45;
            var size = wide > l.Max ? Math.Max(l.Size * 0.7, l.Size * l.Max / wide) : l.Size;
            var most = (int)(l.Max / (size * 0.45));
            var text = l.Text.Length > most + 1 ? l.Text[..Math.Max(1, most)] + "…" : l.Text;
            return I($"<text x=\"{l.X}\" y=\"{l.Y + size * 0.35}\" font-size=\"{size}\" font-family=\"Barlow Condensed, DIN Condensed, Arial Narrow\" font-weight=\"{(l.Bold ? 700 : 400)}\" text-anchor=\"{l.Side switch { Side.Left => "start", Side.Middle => "middle", _ => "end" }}\" fill=\"{l.Color}\">{System.Security.SecurityElement.Escape(text)}</text>");
        }
    }
}
