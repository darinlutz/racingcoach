namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>What a video file holds, as Windows reads it.</summary>
public sealed record ClipInfo(double Seconds, int Width, int Height, double Fps);
public sealed record EditClip(string File, double In, double Out, bool Silent = false);
/// <summary>Black over the picture, for a stretch of the finished video. Opacity 1 hides it.</summary>
public sealed record BlackStep(double At, double Seconds, double Opacity);
public sealed record VideoEncoding(int Width, int Height, int Fps, int Bitrate);

/// <summary>The cut: which part of each film, in order, and where it fades. Mix is a WAV with the whole sound, in place of the
/// films' own. Pure; what makes it is IVideoTools.</summary>
public sealed record EditPlan(IReadOnlyList<EditClip> Clips, IReadOnlyList<BlackStep> Black, bool Sound, VideoEncoding Encoding, string? Mix = null)
{
    public const double FadeSeconds = 0.4;
    private const int FadeSteps = 8;
    public double Seconds => Clips.Sum(c => c.Out - c.In);

    /// <summary>From the filmed scenes. Fades: in at the start, out at the end, and through black round a second look at a
    /// moment, so it isn't taken for the race going on.</summary>
    public static EditPlan Build(VideoJob job, Func<string, string> film, ClipInfo first)
    {
        var filmed = job.Scenes.Where(s => s.File is not null && s.Out > s.In).ToList();
        var clips = filmed.Select(s => new EditClip(film(s.File!), s.In, s.Out, s.Silent)).ToList();
        var black = new List<BlackStep>();
        if (job.Options.Fades && clips.Count > 0)
        {
            var at = 0.0;
            for (var i = 0; i < filmed.Count; i++)
            {
                var length = clips[i].Out - clips[i].In;
                var fade = Math.Min(FadeSeconds, length / 4);
                if (i == 0 || filmed[i].Scene.Replay || filmed[i - 1].Scene.Replay)
                    Fade(at, fade, k => 1 - (k + 0.5) / FadeSteps);
                if (i == filmed.Count - 1 || filmed[i].Scene.Replay || filmed[i + 1].Scene.Replay)
                    Fade(at + length - fade, fade, k => (k + 0.5) / FadeSteps);
                at += length;
            }
        }
        return new EditPlan(clips, black, job.Options.Sound, Encode(first, job.Options.Quality));

        void Fade(double from, double seconds, Func<int, double> opacity)
        {
            for (var k = 0; k < FadeSteps; k++)
                black.Add(new BlackStep(from + seconds * k / FadeSteps, seconds / FadeSteps, opacity(k)));
        }
    }

    /// <summary>The films' own size and rate, never made bigger. Bits by how much picture there is a second: 1080p at 60
    /// is 24 Mbit/s at High, 14 at Standard, 8 at Small.</summary>
    public static VideoEncoding Encode(ClipInfo film, VideoQuality quality)
    {
        var fps = film.Fps is > 0 and < 45 ? 30 : 60;
        var (width, height) = (Math.Max(2, film.Width / 2 * 2), Math.Max(2, film.Height / 2 * 2));
        var full = quality switch { VideoQuality.High => 24.0, VideoQuality.Standard => 14, _ => 8 };
        var share = width * height / (1920.0 * 1080) * (fps == 60 ? 1 : 0.65);
        return new VideoEncoding(width, height, fps, (int)(Math.Clamp(full * share, 1.5, 80) * 1_000_000));
    }
}
