using RacingCoach.Collector.RaceDirector.Graphics;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>Where the driver means to post a video. RacingCoach never posts it: it only makes a file that fits there. The same
/// names as VIDEO_TARGETS in src/lib/raceDirector/videoRules.ts.</summary>
public enum VideoTarget { None, YouTube, Shorts, Reels, TikTok, Discord }

/// <summary>What a file for a target has to be. Lines: the shorter side, at most. Seconds: longer ones aren't taken, or not as
/// what they were made for. Bytes: what a free account there can send. Each service's own help pages, looked up in December
/// 2026 (docs/ai-race-director.md, Export presets).</summary>
public sealed record TargetRules(string Label, VideoShape Shape, VideoQuality Quality, int? Lines = null, double? Seconds = null, long? Bytes = null);

public static class VideoTargets
{
    private const int SoundBits = 192_000, LeastBits = 300_000;

    public static TargetRules? Rules(this VideoTarget target) => target switch
    {
        VideoTarget.YouTube => new("YouTube", VideoShape.Landscape, VideoQuality.High),
        VideoTarget.Shorts => new("YouTube Shorts", VideoShape.Vertical, VideoQuality.High, 1080, 180),
        VideoTarget.Reels => new("Instagram Reels", VideoShape.Vertical, VideoQuality.High, 1080, 180),
        VideoTarget.TikTok => new("TikTok", VideoShape.Vertical, VideoQuality.High, 1080, 600),
        // Past two minutes there's too little picture in 20 MB to be worth watching
        VideoTarget.Discord => new("Discord", VideoShape.Landscape, VideoQuality.Standard, 720, 120, 20_000_000),
        _ => null,
    };

    /// <summary>The choices with the target's shape and quality in place of the driver's.</summary>
    public static VideoOptions For(this VideoOptions options, VideoTarget target) =>
        target.Rules() is { } rules ? options with { Target = target, Shape = rules.Shape, Quality = rules.Quality } : options with { Target = VideoTarget.None };

    /// <summary>How a video of this size and length is encoded: with a limit on the file's size, as many bits as fit in it,
    /// and half the pictures when there are few.</summary>
    public static VideoEncoding Encode(ClipInfo film, VideoOptions options, double seconds)
    {
        var encoding = EditPlan.Encode(film, options.Quality);
        if (options.Target.Rules()?.Bytes is not { } most || seconds <= 0)
            return encoding;
        var bits = (int)Math.Clamp(most * 0.92 * 8 / seconds - SoundBits, LeastBits, encoding.Bitrate);
        return encoding with { Bitrate = bits, Fps = bits < 3_000_000 ? 30 : encoding.Fps };
    }

    /// <summary>Encoded again with fewer bits, for a file that came out over its limit.</summary>
    public static VideoEncoding Smaller(this VideoEncoding encoding, long bytes, long most) =>
        encoding with { Bitrate = Math.Max(LeastBits, (int)(encoding.Bitrate * (double)most / bytes * 0.88)) };
}
