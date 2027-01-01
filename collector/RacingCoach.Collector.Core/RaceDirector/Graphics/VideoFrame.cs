using RacingCoach.Collector.RaceDirector.Video;

namespace RacingCoach.Collector.RaceDirector.Graphics;

/// <summary>As filmed, 16:9 or 9:16.</summary>
public enum VideoShape { Film, Landscape, Vertical }

/// <summary>The video's size and where the film goes in it, in pixels: past the edges when some of it is cut off.</summary>
public sealed record VideoFrame(int Width, int Height, double X, double Y, double W, double H)
{
    /// <summary>How much bigger than whole a film of another shape is shown, so it isn't a thin strip.</summary>
    private const double Wide = 1.6, Tall = 1.35;
    public bool Whole => X == 0 && Y == 0 && W == Width && H == Height;

    /// <summary>Most: the shorter side at most, for a site that takes no bigger.</summary>
    public static VideoFrame For(ClipInfo film, VideoShape shape, int? most = null)
    {
        var (fw, fh) = (Math.Max(2, film.Width / 2 * 2), Math.Max(2, film.Height / 2 * 2));
        var (across, down) = shape == VideoShape.Vertical ? (9, 16) : (16, 9);
        if (shape == VideoShape.Film || Math.Abs((double)fw * down / (fh * across) - 1) < 0.02)
        {
            if (most < Math.Min(fw, fh))
            {
                var smaller = (double)most.Value / Math.Min(fw, fh);
                (fw, fh) = ((int)Math.Round(fw * smaller / 2) * 2, (int)Math.Round(fh * smaller / 2) * 2);
            }
            return new VideoFrame(fw, fh, 0, 0, fw, fh);
        }
        // About as many pixels as were filmed, in a size every player and site takes
        var lines = Math.Max(fh, fw * 9 / 16) switch { >= 2000 => 2160, >= 1300 => 1440, >= 900 => 1080, _ => 720 };
        lines = Math.Min(lines, most ?? lines);
        var (w, h) = (lines * Math.Max(across, down) / 9, lines);
        if (shape == VideoShape.Vertical)
            (w, h) = (h, w);
        var whole = Math.Min((double)w / fw, (double)h / fh);
        var cover = Math.Max((double)w / fw, (double)h / fh);
        var scale = Math.Min(cover, whole * (shape == VideoShape.Vertical ? Tall : Wide));
        // A vertical film sits a little high: under it is the room the graphics have, above what an app puts at the bottom
        var top = shape == VideoShape.Vertical && fh * scale < h * 0.9 ? h * 0.422 - fh * scale / 2 : (h - fh * scale) / 2;
        return new VideoFrame(w, h, Math.Round((w - fw * scale) / 2), Math.Round(top), Math.Round(fw * scale), Math.Round(fh * scale));
    }
}
