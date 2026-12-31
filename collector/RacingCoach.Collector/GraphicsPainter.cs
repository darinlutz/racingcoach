using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Video;

namespace RacingCoach.Collector;

/// <summary>Draws AI Race Director's graphics as transparent PNGs. What's on them is GraphicsDirector's.</summary>
internal static class GraphicsPainter
{
    // Part of Windows 10 and later, so nothing is bundled; Segoe UI has what it doesn't
    private static readonly FontFamily Family = new("Bahnschrift, Segoe UI");
    private const string Wordmark = "RACINGCOACH.APP";
    /// <summary>How small a text may be made before it's cut short.</summary>
    private const double Smallest = 0.7;

    /// <summary>On a thread of its own, as WPF draws only on one with a dispatcher.</summary>
    public static Task PaintAsync(IReadOnlyList<CardPicture> cards, CancellationToken ct)
    {
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            try
            {
                var flags = new Dictionary<string, ImageSource?>();
                for (var i = 0; i < cards.Count; i++)
                {
                    ct.ThrowIfCancellationRequested();
                    Paint(cards[i], flags);
                    if (i % 100 == 99)
                        GC.Collect(); // the bitmaps' pixels are outside what .NET counts
                }
                done.SetResult();
            }
            catch (OperationCanceledException)
            {
                done.SetCanceled(ct);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or COMException or InvalidOperationException or NotSupportedException or ArgumentException or OutOfMemoryException)
            {
                done.SetException(new VideoException(e.Message, e));
            }
            finally
            {
                Dispatcher.CurrentDispatcher.InvokeShutdown();
            }
        }) { IsBackground = true, Name = "Race Director graphics", Priority = ThreadPriority.BelowNormal };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        return done.Task;
    }

    private static void Paint(CardPicture picture, Dictionary<string, ImageSource?> flags)
    {
        var visual = new DrawingVisual();
        using (var d = visual.RenderOpen())
        {
            d.PushTransform(new ScaleTransform(picture.Width / picture.Card.W, picture.Height / picture.Card.H));
            foreach (var mark in picture.Card.Marks)
                Draw(d, mark, flags);
            d.Pop();
        }
        var bitmap = new RenderTargetBitmap(picture.Width, picture.Height, 96, 96, PixelFormats.Pbgra32);
        bitmap.Render(visual);
        var encoder = new PngBitmapEncoder { Frames = { BitmapFrame.Create(bitmap) } };
        using var file = File.Create(picture.File);
        encoder.Save(file);
    }

    private static SolidColorBrush Brush(string color)
    {
        var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(color));
        brush.Freeze();
        return brush;
    }

    private static void Draw(DrawingContext d, Mark mark, Dictionary<string, ImageSource?> flags)
    {
        switch (mark)
        {
            case Box b when b.W > 0 && b.H > 0:
                d.DrawRoundedRectangle(Brush(b.Fill), null, new Rect(b.X, b.Y, b.W, b.H), b.Radius, b.Radius);
                break;
            case Dot dot:
                d.DrawEllipse(Brush(dot.Fill), dot.Ring is { } ring ? new Pen(Brush(ring), 3) : null, new Point(dot.X, dot.Y), dot.R, dot.R);
                break;
            case Line { Points.Count: > 1 } line:
                var path = new StreamGeometry();
                using (var g = path.Open())
                {
                    g.BeginFigure(new Point(line.Points[0].X, line.Points[0].Y), false, line.Closed);
                    g.PolyLineTo([.. line.Points.Skip(1).Select(p => new Point(p.X, p.Y))], true, true);
                }
                d.DrawGeometry(null, new Pen(Brush(line.Color), line.Width) { LineJoin = PenLineJoin.Round, StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round }, path);
                break;
            case Label label when label.Text.Length > 0 && label.Max > 0:
                Write(d, label);
                break;
            case RacingCoach.Collector.RaceDirector.Graphics.Flag flag:
                if (!flags.TryGetValue(flag.Code, out var image))
                    flags[flag.Code] = image = DriverBadgeViews.LoadFlag(flag.Code);
                if (image is not null)
                    d.DrawImage(image, new Rect(flag.X, flag.Y, flag.W, flag.H));
                break;
        }
    }

    private static void Write(DrawingContext d, Label label)
    {
        var text = Text(label, label.Size);
        if (text.WidthIncludingTrailingWhitespace > label.Max)
        {
            text = Text(label, Math.Max(label.Size * Smallest, label.Size * label.Max / text.WidthIncludingTrailingWhitespace * 0.99));
            if (text.WidthIncludingTrailingWhitespace > label.Max)
            {
                text.MaxTextWidth = label.Max;
                text.MaxLineCount = 1;
                text.Trimming = TextTrimming.CharacterEllipsis;
            }
        }
        var x = label.X - label.Side switch { Side.Middle => text.Width / 2, Side.Right => text.Width, _ => 0 };
        d.DrawText(text, new Point(x, label.Y - text.Height / 2));
    }

    private static FormattedText Text(Label label, double size)
    {
        var text = new FormattedText(label.Text, System.Globalization.CultureInfo.CurrentUICulture, FlowDirection.LeftToRight,
            new Typeface(Family, FontStyles.Normal, label.Bold ? FontWeights.Bold : FontWeights.Normal, FontStretches.Condensed), size, Brush(label.Color), 1);
        if (label.Text == Wordmark)
        {
            // As the site writes it
            text.SetFontWeight(FontWeights.Normal, 6, 9);
            text.SetForegroundBrush(Brush("#92959a"), 6, 5);
            text.SetForegroundBrush(Brush("#e4202f"), 11, 4);
        }
        return text;
    }
}
