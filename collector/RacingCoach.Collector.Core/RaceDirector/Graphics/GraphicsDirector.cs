using System.Globalization;
using RacingCoach.Collector.RaceDirector.Video;

namespace RacingCoach.Collector.RaceDirector.Graphics;

public enum GraphicsStyle { None, Minimal, Professional, Telemetry, Cinematic, Social }
/// <summary>RacingCoach.app's mark, when an Admin requires it, whatever the style: a card after the last scene, and with Always a
/// small one in the picture throughout.</summary>
public enum Branding { None, Closing, Always }

/// <summary>A filmed scene in the finished video: from At for Seconds, showing the race from its scene's start to its end.</summary>
public sealed record GraphicsClip(VideoScene Filmed, double At, double Seconds)
{
    private double Rate => Filmed.Silent ? Filmed.Scene.Speed : 1; // one that couldn't be slowed is at normal speed
    public double RaceAt(double video) => Filmed.Scene.Start + (video - At) * Rate;
    public double VideoAt(double race) => At + (race - Filmed.Scene.Start) / Rate;
    public double End => At + Seconds;
}

/// <summary>Decides which graphics are on the video when, where and with what on them. Fixed rules, no AI, and nothing
/// that isn't in the race's data: a scene without any has only what the video itself says (a replay, slow motion). Pure;
/// what draws the cards is the collector's GraphicsPainter.</summary>
public static class GraphicsDirector
{
    /// <summary>The closing pictures' length when a style has all of them: results, summary and the mark.</summary>
    public const double LongestClosing = 14, MarkSeconds = 3;
    private const string Panel = "#e60d0f13", Darker = "#f2090a0d", Row = "#26ffffff", White = "#f4f5f7", Muted = "#a9adb4", Red = "#e4202f", Green = "#2eb872", Amber = "#f2a93b", Blue = "#3b8bff";
    private const double RowHeight = 38, Rail = 6;
    private const double IntroSeconds = 5, TitleSeconds = 5, StoryLeast = 2.5, BattleSeconds = 12;
    private const double LeastMapStep = 0.2, LeastInputStep = 0.1;
    // Pictures a video has at most of each: a long one's move less often
    private const int MostMaps = 1500, MostInputs = 2500;

    private sealed record Style(bool Tower, bool Map, bool Inputs, bool Intro, bool Events, bool Results, double Size, int Rows);
    private static Style Of(GraphicsStyle style) => style switch
    {
        GraphicsStyle.None => new(false, false, false, false, false, false, 1, 0),
        GraphicsStyle.Minimal => new(false, false, false, true, true, false, 1, 0),
        GraphicsStyle.Professional => new(true, true, false, true, true, true, 1, 12),
        GraphicsStyle.Telemetry => new(true, true, true, true, true, true, 1, 6),
        GraphicsStyle.Cinematic => new(false, false, false, true, false, false, 1.1, 0),
        _ => new(true, false, false, true, true, true, 1.25, 5),
    };

    /// <summary>Where each kind of graphic goes, in units: clear of the edges, of where captions go, and in a vertical video
    /// of what phone apps put over its top, its bottom and its right.</summary>
    private sealed record Places(double W, double H, bool Tall, double Left, double Top, double Right, double Bottom, double StoryY);

    /// <param name="flags">Each car's country, by the race's car index.</param>
    public static GraphicsPlan? Plan(RaceGraphics? data, IReadOnlyList<GraphicsClip> clips, VideoFrame frame, int fps, GraphicsStyle style, CultureInfo culture, IReadOnlyDictionary<int, string>? flags = null, Branding branding = Branding.None)
    {
        if (style == GraphicsStyle.None && branding == Branding.None || clips.Count == 0)
            return null;
        var look = Of(style);
        // Never so small that it can't be read: a very wide film then has less room for them, not smaller ones
        var scale = Math.Max(Math.Min(Math.Min(frame.Width, frame.Height) / 1080.0, Math.Max(frame.Width, frame.Height) / 1920.0), 0.5) * look.Size;
        var (w, h) = (frame.Width / scale, frame.Height / scale);
        var tall = h > w;
        var at = tall ? new Places(w, h, true, w * 0.055, h * 0.12, w * 0.875, h * 0.835, h * 0.12 + 96) : new Places(w, h, false, 56, 44, w - 56, h - 72, h - 72 - 112);
        return new Drawing(data, clips, frame, fps, look, scale, at, culture, flags ?? new Dictionary<int, string>(), branding).Make(style != GraphicsStyle.None);
    }

    /// <summary>What's behind a film that doesn't fill the video, and behind the closing pictures.</summary>
    public static Card Behind(double width, double height) => new(width, height, [new Box(0, 0, width, height, "#0c0d0f"), new Box(0, 0, width, 8, Red)]);

    private sealed class Drawing(RaceGraphics? data, IReadOnlyList<GraphicsClip> clips, VideoFrame frame, int fps, Style look, double scale, Places at, CultureInfo culture, IReadOnlyDictionary<int, string> flags, Branding branding)
    {
        private readonly List<Shown> _shown = [];
        private readonly double MapStep = Math.Max(LeastMapStep, clips[^1].End / MostMaps), InputStep = Math.Max(LeastInputStep, clips[^1].End / MostInputs);
        private readonly Dictionary<int, GraphicsCar> _cars = data?.Cars.GroupBy(c => c.Car).ToDictionary(g => g.Key, g => g.First()) ?? [];
        // Under the film in a vertical video, where there's nothing to hide
        private double Under => at.Tall ? Math.Clamp((frame.Y + frame.H) / scale + 24, at.H * 0.5, at.Bottom - 200) : at.Top;

        public GraphicsPlan Make(bool graphics)
        {
            if (branding == Branding.Always)
                Corner();
            if (!graphics)
                return new GraphicsPlan(_shown, Closing(), Back(), scale);
            var titled = Title();
            var introduced = new HashSet<int>();
            for (var i = 0; i < clips.Count; i++)
            {
                var clip = clips[i];
                Bug(clip);
                if (data?.Review is { } review)
                {
                    Review(clip, review, i == 0 ? Math.Max(clip.At, titled) : clip.At);
                    continue;
                }
                if (data?.Scenes.FirstOrDefault(s => s.Id == clip.Filmed.Scene.Id) is not { } scene)
                    continue;
                var from = i == 0 ? Math.Max(clip.At, titled) : clip.At;
                var tower = look.Tower ? Tower(clip, scene) : 0;
                if (from < clip.End - 1)
                {
                    Story(clip, scene, from, introduced);
                    if (look.Inputs)
                        Inputs(clip, scene, from, at.Tall ? 0 : at.Left + StoryWidth + 20, at.Tall ? Under : at.StoryY - 8);
                    if (look.Map)
                        Map(clip, scene, from, tower);
                }
            }
            return new GraphicsPlan(_shown, Closing(), Back(), scale);
        }

        // ---- showing a card

        private double Frame(double t) => Math.Round(t * fps) / fps;

        private void Show(string layer, double from, double to, double x, double y, Card card, double opacity = 1)
        {
            (from, to) = (Frame(from), Frame(to));
            // On top of another it wouldn't be read, and off the video it wouldn't be seen
            if (to - from < 0.5 / fps || x < 0 || y < 0 || x + card.W > at.W + 0.5 || y + card.H > at.H + 0.5)
                return;
            if (_shown.FindLastIndex(s => s.Layer == layer) is var k && k >= 0 && _shown[k] is var last && Math.Abs(last.End - from) < 0.5 / fps && last.Card.Equals(card) && last.Opacity == opacity && last.X == Math.Round(x * scale) && last.Y == Math.Round(y * scale))
                _shown[k] = last with { Seconds = to - last.At };
            else
                _shown.Add(new Shown(layer, from, to - from, Math.Round(x * scale), Math.Round(y * scale), Math.Round(card.W * scale), Math.Round(card.H * scale), card, opacity));
        }

        /// <summary>In from the left and out again.</summary>
        private void Slide(string layer, double from, double to, double x, double y, Card card, bool move = true)
        {
            const int Steps = 6;
            var step = Math.Max(2.0 / fps, 0.04);
            var moving = Math.Min(Steps * step, (to - from) / 3);
            step = moving / Steps;
            for (var k = 0; k < Steps; k++)
            {
                var part = (k + 0.5) / Steps;
                var eased = 1 - Math.Pow(1 - part, 3);
                Show(layer, from + k * step, from + (k + 1) * step, x - (move ? Math.Min(x, 36) * (1 - eased) : 0), y, card, Math.Round(eased, 2));
                Show(layer, to - moving + k * step, to - moving + (k + 1) * step, x, y, card, Math.Round(1 - part, 2));
            }
            Show(layer, from + moving, to - moving, x, y, card);
        }

        private GraphicsCar? Car(int? car) => car is { } c ? _cars.GetValueOrDefault(c) : null;

        // ---- the parts

        /// <summary>The opening title, over the first scene so the commentary stays where it was placed. When it's gone.</summary>
        private double Title()
        {
            var clip = clips[0];
            if (data is null || clip.Seconds < 4)
                return clip.At;
            var t = data.Title;
            var left = at.Tall ? at.Left : look.Tower && at.W > 1500 ? at.Left + 372 : at.Left;
            var width = Math.Min(1080, at.Right - left);
            if (at.Tall)
                width = at.W - 2 * at.Left;
            if (width < 420)
                return clip.At;
            var lines = new List<(string Text, double Size, string Color, bool Bold)>
            {
                (t.Track.ToUpper(culture), at.Tall ? 72 : 78, White, true),
                (string.Join("  ·  ", new[] { t.Config, t.StartedAt.LocalDateTime.ToString("D", culture) }.Where(s => !string.IsNullOrEmpty(s))), 32, White, false),
                (string.Join("  ·  ", new[] { t.Driver, t.CarNumber is null ? null : $"#{t.CarNumber}", t.Car, t.ClassName }.Where(s => !string.IsNullOrEmpty(s))), 30, Muted, false),
                (t.Field, 26, Muted, false),
            };
            var marks = new List<Mark>();
            var y = 34.0;
            Wordmark(marks, 40, y + 14, 30);
            y += 52;
            foreach (var (text, size, color, bold) in lines.Where(l => l.Text.Length > 0))
            {
                marks.Add(new Label(40, y + size * 0.62, size, text, color, width - 80, Bold: bold));
                y += size * 1.24;
            }
            y += 24;
            marks.InsertRange(0, [new Box(0, 0, width, y, Panel), new Box(0, 0, Rail + 2, y, Red)]);
            var end = Math.Min(clip.At + 0.3 + (data.Review is null ? TitleSeconds : 3), clip.End - 0.5);
            var film = (Top: Math.Max(0, frame.Y / scale), Bottom: Math.Min(at.H, (frame.Y + frame.H) / scale));
            Slide("title", clip.At + 0.3, end, left, Math.Clamp((film.Top + film.Bottom - y) / 2, at.Top, Math.Max(at.Top, (at.Tall ? Under - 16 : at.Bottom) - y)), new Card(width, y, marks));
            return end;
        }

        private static void Wordmark(List<Mark> marks, double x, double y, double size)
        {
            // RACINGCOACH.APP, as the site writes it: one label a color, spaced by the font's own widths
            marks.Add(new Box(x, y - size * 0.42, size * 0.16, size * 0.84, Red));
            marks.Add(new Label(x + size * 0.42, y, size, "RACINGCOACH.APP", White, size * 9, Bold: true));
        }

        /// <summary>RacingCoach.app's small mark: under everything else, or over it in a vertical video.</summary>
        private void Corner()
        {
            const double Width = 192, Height = 34;
            var marks = new List<Mark> { new Box(0, 0, Width, Height, "#990d0f13") };
            Wordmark(marks, 12, Height / 2, 22);
            Show("mark", 0, clips[^1].End, at.Tall ? at.Left : at.Right - Width, at.Tall ? at.Top - Height - 10 : at.H - Height - 18, new Card(Width, Height, marks), 0.85);
        }

        /// <summary>REPLAY and SLOW MOTION, so a second look isn't taken for the race going on.</summary>
        private void Bug(GraphicsClip clip)
        {
            var words = data?.Words;
            // Slowed: at normal speed when it couldn't be
            var slow = clip.Filmed.Scene.Speed < 1 && clip.Filmed.Silent;
            var text = clip.Filmed.Scene.Replay ? words?.Replay ?? "REPLAY" : slow ? words?.SlowMotion ?? "SLOW MOTION" : null;
            if (text is null)
                return;
            var below = clip.Filmed.Scene.Replay && slow ? words?.SlowMotion ?? "SLOW MOTION" : null;
            var width = 60 + Math.Max(text.Length * 19, (below?.Length ?? 0) * 12.5);
            var height = below is null ? 54 : 84;
            var marks = new List<Mark> { new Box(0, 0, width, height, Red), new Label(width / 2, 28, 34, text, White, width - 24, Side.Middle, true) };
            if (below is not null)
                marks.Add(new Label(width / 2, 62, 22, below, White, width - 24, Side.Middle));
            Slide("bug", clip.At + 0.1, clip.End - 0.1, at.Right - width, at.Top, new Card(width, height, marks), move: false);
        }

        /// <summary>The running order beside the picture. Where it ends, or 0.</summary>
        private double Tower(GraphicsClip clip, SceneGraphics scene)
        {
            var top = Under;
            var room = at.Tall ? at.Bottom - top : at.StoryY - 24 - top;
            var rows = Math.Min(look.Rows, (int)((room - 64) / RowHeight));
            if (rows < 3 || scene.Order.Count == 0)
                return 0;
            var width = at.Tall ? 430.0 : 340;
            for (var i = 0; i < scene.Order.Count; i++)
            {
                var order = scene.Order[i];
                var from = Math.Max(clip.At, clip.VideoAt(order.T));
                var to = i + 1 < scene.Order.Count ? clip.VideoAt(scene.Order[i + 1].T) : clip.End;
                Show("tower", from, Math.Min(to, clip.End), at.Left, top, TowerCard(order, scene, clip.Filmed.Scene.Car, rows, width));
            }
            return at.Left + width;
        }

        private Card TowerCard(GraphicsOrder order, SceneGraphics scene, int? car, int rows, double width)
        {
            var cars = order.Cars;
            var mine = car is { } c ? cars.ToList().IndexOf(c) : -1;
            // The leaders, and the scene's car with the ones round it
            IEnumerable<int> picked = Enumerable.Range(0, Math.Min(rows, cars.Count));
            if (mine >= rows)
            {
                var leaders = rows >= 5 ? 3 : 1;
                var around = rows - leaders;
                var first = Math.Min(mine - around / 2, cars.Count - around);
                picked = Enumerable.Range(0, leaders).Concat(Enumerable.Range(first, around));
            }
            var marks = new List<Mark>();
            var y = 58.0;
            var before = -1;
            foreach (var i in picked)
            {
                if (Car(cars[i]) is not { } who)
                    continue;
                if (i != before + 1)
                {
                    marks.Add(new Box(0, y, width, 3, Red));
                    y += 3;
                }
                before = i;
                var middle = y + RowHeight / 2;
                var own = i == mine;
                if (own)
                    marks.Add(new Box(0, y, width, RowHeight, White));
                else if (i % 2 == 1)
                    marks.Add(new Box(0, y, width, RowHeight, "#14ffffff"));
                marks.Add(new Label(32, middle, 27, (i + 1).ToString(CultureInfo.InvariantCulture), own ? "#111317" : White, 40, Side.Middle, true));
                marks.Add(new Box(56, y + 6, Rail, RowHeight - 12, who.ClassColor ?? who.Color));
                marks.Add(new Label(74, middle, 27, who.Short, own ? "#111317" : White, width - 74 - 106, Bold: true));
                marks.Add(new Label(width - 14, middle, 24, order.Gaps.ElementAtOrDefault(i) ?? "", own ? "#111317" : Muted, 92, Side.Right));
                y += RowHeight;
            }
            y += 6;
            marks.InsertRange(0, [
                new Box(0, 0, width, y, Panel), new Box(0, 0, width, 52, Darker), new Box(0, 0, Rail, 52, Red),
                new Label(22, 27, 28, order.Head, White, order.Left is null && scene.OrderName is null ? width - 40 : width - 150, Bold: true),
                new Label(width - 14, 27, 24, order.Left ?? scene.OrderName ?? "", Muted, 118, Side.Right),
            ]);
            return new Card(width, y, marks);
        }

        // ---- who and what: one place, one at a time

        private sealed record Telling(double From, double To, Func<double, Card> Card, IReadOnlyList<double> Changes);

        private void Story(GraphicsClip clip, SceneGraphics scene, double from, HashSet<int> introduced)
        {
            var (first, last) = (from + 0.3, clip.End - 0.3);
            var taken = new List<Telling>();
            // The part of a stretch nothing is said in yet
            (double From, double To)? Free(double a, double b, double most)
            {
                (a, b) = (Math.Max(a, first), Math.Min(b, last));
                foreach (var t in taken.OrderBy(t => t.From))
                {
                    if (t.From - a >= StoryLeast)
                        break;
                    if (t.To > a && t.From < b)
                        a = t.To + 0.2;
                }
                foreach (var t in taken.Where(t => t.From >= a))
                    b = Math.Min(b, t.From - 0.2);
                return b - a >= StoryLeast ? (a, Math.Min(b, a + most)) : null;
            }
            var about = clip.Filmed.Scene.Car;
            if (look.Events)
                foreach (var m in scene.Moments.OrderBy(m => m.Kind == "battle").ThenByDescending(m => about is not null && m.Car == about).ThenBy(m => m.At))
                {
                    var start = clip.VideoAt(m.At);
                    if (Free(start, m.Kind == "battle" ? clip.VideoAt(m.Until) : start + Math.Max(5, m.Until - m.At), m.Kind == "battle" ? BattleSeconds : 6) is not { } free || free.From - start > 4 && m.Kind != "battle")
                        continue;
                    taken.Add(new Telling(free.From, free.To, t => MomentCard(m, clip.RaceAt(t)), [.. m.Gaps.Select(g => clip.VideoAt(g.T))]));
                }
            if (look.Intro && !clip.Filmed.Scene.Replay && Car(about) is { } who && introduced.Add(who.Car) && Free(first, last, IntroSeconds) is { } intro)
                taken.Add(new Telling(intro.From, intro.To, _ => DriverCard(who, PlaceOf(scene, who.Car, clip.RaceAt(intro.From))), []));
            foreach (var t in taken)
            {
                var times = t.Changes.Where(c => c > t.From + 0.5 && c < t.To - 0.5).Prepend(t.From).Append(t.To).ToList();
                if (times.Count == 2)
                {
                    Slide("story", t.From, t.To, at.Left, at.StoryY, t.Card(t.From));
                    continue;
                }
                for (var i = 0; i + 1 < times.Count; i++)
                    Show("story", times[i], times[i + 1], at.Left, at.StoryY, t.Card(times[i]));
            }
        }

        private static int? PlaceOf(SceneGraphics scene, int car, double race) =>
            (scene.Order.LastOrDefault(o => o.T <= race) ?? scene.Order.FirstOrDefault())?.Cars.ToList().IndexOf(car) is >= 0 and var i ? i + 1 : null;

        private double StoryWidth => Math.Min(at.Tall ? at.W - 2 * at.Left : 760, at.Right - at.Left);

        private Card DriverCard(GraphicsCar who, int? place)
        {
            var width = StoryWidth;
            var x = 30.0;
            var marks = new List<Mark> { new Box(0, 0, width, 104, Panel), new Box(0, 0, Rail + 2, 104, who.Color) };
            if (place is { } p)
            {
                marks.Add(new Box(8, 0, 104, 104, Darker));
                marks.Add(new Label(60, 53, 52, $"P{p}", White, 92, Side.Middle, true));
                x = 134;
            }
            if (flags.GetValueOrDefault(who.Car) is { } flag)
            {
                marks.Add(new Flag(x, 24, 40, 30, flag));
                x += 56;
            }
            marks.Add(new Label(x, 40, 42, who.Name, White, width - x - 110, Bold: true));
            marks.Add(new Label(place is null ? 30 : 134, 79, 26, who.Model ?? "", Muted, width - 160));
            if (who.Number is { } number)
                marks.Add(new Label(width - 24, 40, 38, $"#{number}", who.Color, 90, Side.Right, true));
            return new Card(width, 104, marks);
        }

        private Card MomentCard(GraphicsMoment m, double race)
        {
            var width = StoryWidth;
            var color = m.Kind switch { "incident" or "caution" => Amber, "overtake" or "places" => Green, "battle" => Red, "lap" => "#a855f7", _ => Blue };
            var (one, two) = (Car(m.Car), Car(m.Other));
            var marks = new List<Mark> { new Box(0, 0, width, 104, Panel), new Box(0, 0, width, 34, color), new Label(18, 18, 24, m.Title.ToUpper(culture), White, width - 36, Bold: true) };
            var gap = m.Gaps.LastOrDefault(g => g.T <= race + 0.01) ?? m.Gaps.FirstOrDefault();
            var right = gap?.Gap ?? m.Note ?? (m is { From: { } a, To: { } b } && a != b ? $"P{a} → P{b}" : m.To is { } to ? $"P{to}" : null);
            var room = width - 36 - (right is null ? 0 : 200);
            if (one is not null)
            {
                Name(18, one, two is null ? room : room / 2 - 26);
                if (two is not null)
                {
                    marks.Add(new Label(18 + room / 2, 70, 30, m.Kind is "overtake" ? "›" : "·", Muted, 30, Side.Middle, true));
                    Name(18 + room / 2 + 26, two, room / 2 - 26);
                }
            }
            if (right is not null)
                marks.Add(new Label(width - 20, 70, 38, right, White, 190, Side.Right, true));
            return new Card(width, 104, marks);

            void Name(double x, GraphicsCar who, double most)
            {
                marks.Add(new Box(x, 52, Rail, 36, who.Color));
                marks.Add(new Label(x + 18, 70, 38, who.Short, White, most - 18, Bold: true));
            }
        }

        // ---- the map

        private const double MapSide = 300;

        private void Map(GraphicsClip clip, SceneGraphics scene, double from, double tower)
        {
            if (data?.Map is not { Points.Count: > 20 } map || scene.Places is not { } places)
                return;
            var (w, h) = (map.Points.Max(p => p[0]), map.Points.Max(p => p[1]));
            var room = at.Tall ? at.Bottom - Under - (look.Inputs ? InputHeight + 16 : 0) : 420;
            var side = Math.Min(MapSide, (room - 78) / Math.Max(h, 0.2));
            var width = side * w + 56;
            var (cardW, cardH) = (Math.Max(width, 220), side * h + 78);
            var x = at.Right - cardW;
            var y = at.Bottom - cardH;
            if (side < 130 || x < tower + 12 || !at.Tall && look.Inputs && scene.Inputs is not null && x < at.Left + StoryWidth + InputWidth + 40)
                return;
            if (at.Tall)
                y = Under + (look.Inputs && scene.Inputs is not null ? InputHeight + 16 : 0);
            var left = (cardW - side * w) / 2;
            (double X, double Y) On(double pct)
            {
                var i = pct * map.Points.Count;
                var (a, b, part) = (map.Points[(int)i % map.Points.Count], map.Points[((int)i + 1) % map.Points.Count], i % 1);
                return (left + (a[0] + (b[0] - a[0]) * part) * side, 26 + (a[1] + (b[1] - a[1]) * part) * side);
            }
            var line = map.Points.Select((_, i) => On((double)i / map.Points.Count)).ToList();
            var (s0, s1) = (On(0), On(0.004));
            var turn = Math.Atan2(s1.Y - s0.Y, s1.X - s0.X) + Math.PI / 2;
            Show("mapBase", from, clip.End, x, y, new Card(cardW, cardH, [
                new Box(0, 0, cardW, cardH, Panel), new Line(line, 11, "#50555e", true), new Line(line, 5, "#c9ccd2", true),
                new Line([(s0.X - 11 * Math.Cos(turn), s0.Y - 11 * Math.Sin(turn)), (s0.X + 11 * Math.Cos(turn), s0.Y + 11 * Math.Sin(turn))], 5, Red),
            ]));
            var about = clip.Filmed.Scene.Car;
            var lit = scene.Moments.SelectMany(m => new[] { m.Car, m.Other }).OfType<int>().ToHashSet();
            for (var t = from; t < clip.End - 0.01; t += MapStep)
            {
                var k = (int)Math.Round((clip.RaceAt(t) - places.From) / places.Step);
                var marks = new List<Mark>();
                double? own = null;
                foreach (var car in places.Cars.OrderBy(c => c.Car == about ? 2 : lit.Contains(c.Car) ? 1 : 0))
                {
                    if (car.Pcts.ElementAtOrDefault(Math.Clamp(k, 0, car.Pcts.Count - 1)) is not (>= 0 and var pct) || Car(car.Car) is not { } who)
                        continue;
                    var (px, py) = On(pct);
                    if (car.Car == about)
                        own = pct;
                    marks.Add(new Dot(Math.Round(px, 1), Math.Round(py, 1), car.Car == about ? 12 : lit.Contains(car.Car) ? 9 : 6, who.Color, car.Car == about ? White : null));
                }
                // The corner the scene's car is in, as Track Data names it
                if (own is { } here && map.Corners.FirstOrDefault(c => c.Start <= c.End ? here >= c.Start && here <= c.End : here >= c.Start || here <= c.End) is { } corner)
                    marks.Add(new Label(cardW / 2, cardH - 24, 27, corner.Name, White, cardW - 24, Side.Middle, true));
                Show("map", t, Math.Min(t + MapStep, clip.End), x, y, new Card(cardW, cardH, marks));
            }
        }

        // ---- the driver's own inputs

        private const double InputWidth = 560, InputHeight = 112;

        /// <param name="left">Where they start; in a vertical video they end at the right.</param>
        private void Inputs(GraphicsClip clip, SceneGraphics scene, double from, double left, double y)
        {
            if (scene.Inputs is not { } inputs || data is null)
                return;
            var width = at.Tall ? at.Right - at.Left - 446 : InputWidth;
            var x = at.Tall ? at.Right - width : left;
            if (width < 380 || x + width > at.Right)
                return;
            for (var t = from; t < clip.End - 0.01; t += InputStep)
                if (inputs.Rows.ElementAtOrDefault((int)Math.Round((clip.RaceAt(t) - inputs.From) / inputs.Step)) is { Length: 6 } row)
                    Show("inputs", t, Math.Min(t + InputStep, clip.End), x, y, InputCard(row, width));
        }

        private Card InputCard(int[] row, double width)
        {
            var words = data!.Words;
            var bars = width < 540 ? 176.0 : 236;
            var room = width - bars - 16;
            var marks = new List<Mark>
            {
                new Box(0, 0, width, InputHeight, Panel), new Box(0, 0, Rail, InputHeight, Red),
                new Label(130, 46, 56, row[0].ToString(CultureInfo.InvariantCulture), White, 104, Side.Right, true), new Label(130, 89, 22, data.SpeedUnit, Muted, 90, Side.Right),
                new Label(182, 46, 56, row[1] switch { 0 => "N", < 0 => "R", var g => g.ToString(CultureInfo.InvariantCulture) }, White, 60, Side.Middle, true), new Label(182, 89, 20, words.Gear, Muted, 84, Side.Middle),
            };
            // Beside the bars only when there's room
            if (width >= 540)
            {
                marks.Add(new Label(270, 46, 36, row[2].ToString(CultureInfo.InvariantCulture), White, 90, Side.Middle, true));
                marks.Add(new Label(270, 89, 20, "RPM", Muted, 90, Side.Middle));
            }
            foreach (var (y, name, value, color) in new[] { (12.0, words.Throttle, row[3], Green), (45, words.Brake, row[4], Red) })
            {
                marks.Add(new Box(room, y, bars, 24, Row));
                marks.Add(new Box(room, y, Math.Round(bars * Math.Clamp(value, 0, 100) / 100.0, 1), 24, color));
                marks.Add(new Label(room + 8, y + 12.5, 19, name, White, bars - 70, Bold: true));
                marks.Add(new Label(room + bars - 8, y + 12.5, 19, $"{Math.Clamp(value, 0, 100)}%", White, 56, Side.Right, true));
            }
            // From the middle, the way the wheel is turned; full at half a turn
            var turn = Math.Clamp(row[5] / 180.0, -1, 1) * bars / 2;
            marks.Add(new Box(room, 78, bars, 24, Row));
            marks.Add(new Box(Math.Round(room + bars / 2 + Math.Min(0, turn), 1), 78, Math.Max(2, Math.Round(Math.Abs(turn), 1)), 24, Blue));
            marks.Add(new Label(room + 8, 90.5, 19, words.Steering, White, bars - 70, Bold: true));
            marks.Add(new Label(room + bars - 8, 90.5, 19, $"{Math.Abs(row[5])}°", White, 56, Side.Right, true));
            return new Card(width, InputHeight, marks);
        }

        // ---- an incident's review: what the page shows of it, over each viewpoint, whatever the style

        private const double ReviewWidth = 430;

        private void Review(GraphicsClip clip, GraphicsReview review, double from)
        {
            if (from >= clip.End - 0.5)
                return;
            var angle = review.Angles.FirstOrDefault(a => a.Id == clip.Filmed.Scene.Id)?.Text;
            var bottom = 0.0;
            for (var t = from; t < clip.End - 0.01; t += MapStep)
            {
                var card = ReviewCard(review, angle, clip.RaceAt(t));
                bottom = Under + card.H;
                Show("review", t, Math.Min(t + MapStep, clip.End), at.Left, Under, card);
            }
            var scene = data!.Scenes.FirstOrDefault(s => s.Id == clip.Filmed.Scene.Id);
            var inputs = at.Tall ? Under : at.Bottom - InputHeight;
            var pedals = scene?.Inputs is not null && (at.Tall || inputs > bottom + 12);
            if (pedals)
                Inputs(clip, scene!, from, at.Left, inputs);
            if (review.Map is { Points.Count: > 10 } map && scene?.Places is { } places)
                Stretch(clip, map, places, review, from, at.Tall ? Under + (pedals ? InputHeight + 16 : 0) : null);
        }

        private Card ReviewCard(GraphicsReview review, string? angle, double race)
        {
            const double width = ReviewWidth;
            var k = (int)Math.Round((race - review.From) / review.Step);
            // Tenths, as the positions are no closer than that
            var away = Math.Round(race - review.At, 1);
            var marks = new List<Mark> { new Label(22, 27, 28, review.Title, White, width - 40, Bold: true) };
            var y = 60.0;
            if (angle is not null)
            {
                marks.Add(new Label(22, y + 14, 25, angle, White, width - 40));
                y += 36;
            }
            marks.Add(new Label(22, y + 26, 44, $"T{(away < 0 ? "−" : "+")}{Math.Abs(away).ToString("0.0", culture)} s", Math.Abs(away) < 0.35 ? Amber : White, width - 40, Bold: true));
            y += 58;
            foreach (var car in review.Cars)
            {
                if (Car(car.Car) is not { } who)
                    continue;
                marks.Add(new Box(22, y + 6, Rail, RowHeight - 12, who.Color));
                marks.Add(new Label(40, y + RowHeight / 2, 28, who.Short, White, width - 40 - 170, Bold: true));
                marks.Add(new Label(width - 18, y + RowHeight / 2, 28, car.Speeds.ElementAtOrDefault(k) is { } speed ? $"{(car.Estimated ? "≈ " : "")}{speed.ToString(CultureInfo.InvariantCulture)} {data!.SpeedUnit}" : "–", White, 150, Side.Right, true));
                y += RowHeight;
            }
            if (review.Cars.Count > 1)
            {
                marks.Add(new Label(22, y + RowHeight / 2, 24, data!.Words.Gap, Muted, 200));
                marks.Add(new Label(width - 18, y + RowHeight / 2, 28, review.Gaps.ElementAtOrDefault(k) ?? "–", White, 150, Side.Right, true));
                y += RowHeight;
            }
            y += 6;
            marks.Add(new Box(0, y, width, 34, Darker));
            marks.Add(new Label(22, y + 17, 20, review.Note, Muted, width - 36));
            y += 34;
            marks.InsertRange(0, [new Box(0, 0, width, y, Panel), new Box(0, 0, width, 52, Darker), new Box(0, 0, Rail, 52, Red)]);
            return new Card(width, y, marks);
        }

        /// <summary>The cars on the part of the track it happened on. On the middle of the road, as nothing says where across it they were.</summary>
        private void Stretch(GraphicsClip clip, GraphicsStretch map, GraphicsPlaces places, GraphicsReview review, double from, double? top)
        {
            var (w, h) = (map.Points.Max(p => p[0]), map.Points.Max(p => p[1]));
            var room = top is { } t0 ? at.Bottom - t0 : Math.Min(420, at.Bottom - at.Top - 100); // under REPLAY
            var side = Math.Min(at.Tall ? 340 : 380, (room - 60) / Math.Max(h, 0.2));
            var (cardW, cardH) = (Math.Max(side * w + 60, 160), side * h + 60);
            var x = at.Right - cardW;
            var y = top ?? at.Bottom - cardH;
            if (side < 130 || x < at.Left + Math.Max(ReviewWidth, at.Tall ? 0 : InputWidth) + 12)
                return;
            var left = (cardW - side * w) / 2;
            (double X, double Y) On(double part)
            {
                var i = Math.Clamp(part, 0, 1) * (map.Points.Count - 1);
                var (a, b) = (map.Points[(int)i], map.Points[Math.Min((int)i + 1, map.Points.Count - 1)]);
                return (left + (a[0] + (b[0] - a[0]) * (i % 1)) * side, 30 + (a[1] + (b[1] - a[1]) * (i % 1)) * side);
            }
            var line = map.Points.Select((_, i) => On((double)i / (map.Points.Count - 1))).ToList();
            Show("mapBase", from, clip.End, x, y, new Card(cardW, cardH, [new Box(0, 0, cardW, cardH, Panel), new Line(line, 26, "#50555e"), new Line(line, 2, "#8b9099")]));
            var main = review.Cars.Select(c => c.Car).ToHashSet();
            for (var t = from; t < clip.End - 0.01; t += MapStep)
            {
                var k = Math.Max(0, (int)Math.Round((clip.RaceAt(t) - places.From) / places.Step));
                var marks = new List<Mark>();
                foreach (var car in places.Cars.OrderBy(c => c.Car == clip.Filmed.Scene.Car ? 2 : main.Contains(c.Car) ? 1 : 0))
                {
                    if (car.Pcts.Count == 0 || car.Pcts[Math.Min(k, car.Pcts.Count - 1)] is not (>= 0 and var pct) || Car(car.Car) is not { } who)
                        continue;
                    var part = (pct < map.From ? pct + 1 - map.From : pct - map.From) / (map.To - map.From);
                    if (part is < 0 or > 1)
                        continue;
                    var (px, py) = On(part);
                    marks.Add(new Dot(Math.Round(px, 1), Math.Round(py, 1), main.Contains(car.Car) ? 13 : 8, who.Color, car.Car == clip.Filmed.Scene.Car ? White : null));
                }
                Show("map", t, Math.Min(t + MapStep, clip.End), x, y, new Card(cardW, cardH, marks));
            }
        }

        // ---- after the last scene

        private Card Back() => Behind(at.W, at.H);

        private List<Still> Closing()
        {
            var stills = new List<Still>();
            if (data is null && branding == Branding.None)
                return stills;
            var words = data?.Words;
            var ending = look.Results && data is { Review: null }; // a review is about one moment, not how the race ended
            if (ending && data!.Results.Count >= 2 && ResultsCard(data.Results, words!) is { } results)
                stills.Add(new Still(results, 6));
            if (ending && data!.Summary.Count >= 2)
                stills.Add(new Still(SummaryCard(words!), 5));
            var size = Math.Min(92, at.W / 10);
            var marks = Back().Marks.ToList();
            Wordmark(marks, at.W / 2 - size * 3.45, at.H / 2 - 20, size);
            if (words is not null)
                marks.Add(new Label(at.W / 2, at.H / 2 + size * 0.8, 30, words.MadeWith, Muted, at.W - 120, Side.Middle));
            stills.Add(new Still(new Card(at.W, at.H, marks), MarkSeconds));
            return stills;
        }

        private (List<Mark> Marks, double X, double Y, double W) Page(string title, string? right, double most, double down = 0.08)
        {
            var width = Math.Min(most, at.Tall ? at.W - 2 * at.Left : at.W - 240);
            var x = (at.W - width) / 2;
            var y = at.Tall ? at.H * 0.17 : Math.Max(30, at.H * down);
            var marks = Back().Marks.ToList();
            marks.Add(new Box(x, y, 8, 74, Red));
            marks.Add(new Label(x + 28, y + 22, 46, title, White, width - 260, Bold: true));
            marks.Add(new Label(x + 28, y + 61, 26, string.Join("  ·  ", new[] { data!.Title.Track, data.Title.Config }.Where(s => !string.IsNullOrEmpty(s))), Muted, width - 60));
            if (right is not null)
                marks.Add(new Label(x + width, y + 22, 26, right, Amber, 230, Side.Right, true));
            return (marks, x, y + 100, width);
        }

        private Card? ResultsCard(IReadOnlyList<GraphicsResult> results, GraphicsWords words)
        {
            var (marks, x, y, width) = Page(words.Classification, data!.ResultsFinal ? null : words.Provisional, 1120);
            const double High = 56;
            var rows = Math.Min(12, (int)((at.Bottom - y) / High));
            if (rows < 3)
                return null;
            var mine = results.ToList().FindIndex(r => r.Car == data.Driver);
            var picked = results.Take(rows).ToList();
            if (mine >= rows)
                picked[^1] = results[mine]; // the driver's own, whatever it was
            foreach (var r in picked)
            {
                if (Car(r.Car) is not { } who)
                    continue;
                var own = r.Car == data.Driver;
                var middle = y + High / 2 - 2;
                marks.Add(new Box(x, y, width, High - 5, own ? Red : "#17191d"));
                marks.Add(new Label(x + 44, middle, 34, r.Place.ToString(CultureInfo.InvariantCulture), White, 60, Side.Middle, true));
                marks.Add(new Box(x + 84, y + 9, Rail, High - 23, who.ClassColor ?? who.Color));
                var name = x + 108;
                if (flags.GetValueOrDefault(who.Car) is { } flag)
                {
                    marks.Add(new Flag(name, y + 14, 32, 24, flag));
                    name += 46;
                }
                var wide = width > 1000;
                marks.Add(new Label(name, middle, 32, who.Name, White, (wide ? x + 520 : x + width - 170) - name, Bold: true));
                if (wide)
                {
                    marks.Add(new Label(x + 540, middle, 24, who.Model ?? "", own ? White : Muted, 260));
                    marks.Add(new Label(x + width - 190, middle, 26, r.Best ?? "", own ? White : Muted, 130, Side.Right));
                }
                marks.Add(new Label(x + width - 20, middle, 30, r.Gap, White, 150, Side.Right, true));
                y += High;
            }
            return new Card(at.W, at.H, marks);
        }

        private Card SummaryCard(GraphicsWords words)
        {
            var (marks, x, y, width) = Page(words.Summary, null, 1120, at.H > 900 ? 0.17 : 0.08);
            if (data!.Title.Driver is { } driver)
            {
                marks.Add(new Label(x, y + 34, 58, driver, White, width, Bold: true));
                marks.Add(new Label(x, y + 84, 30, data.Title.Car ?? "", Muted, width));
                y += 124;
            }
            var across = width > 900 ? 3 : 2;
            var each = (width - 20 * (across - 1)) / across;
            for (var i = 0; i < data.Summary.Count; i++)
            {
                var (left, top) = (x + i % across * (each + 20), y + i / across * 180);
                if (top + 160 > at.H - 20)
                    break;
                marks.Add(new Box(left, top, each, 160, "#17191d"));
                marks.Add(new Box(left, top, each, 5, Red));
                marks.Add(new Label(left + each / 2, top + 72, 66, data.Summary[i].Value, White, each - 30, Side.Middle, true));
                marks.Add(new Label(left + each / 2, top + 126, 27, data.Summary[i].Label, Muted, each - 30, Side.Middle));
            }
            return new Card(at.W, at.H, marks);
        }
    }
}
