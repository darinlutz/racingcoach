using System.IO;
using RacingCoach.Collector.RaceDirector.Video;
using Windows.Foundation;
using Windows.Media.Editing;
using Windows.Media.MediaProperties;
using Windows.Media.Transcoding;
using Windows.Storage;

namespace RacingCoach.Collector;

/// <summary>Windows' own video editing (Windows.Media.Editing, on Media Foundation): H.264 and AAC in MP4, with the graphics
/// card's encoder when Windows finds one it can use and its own when it doesn't. It's part of Windows, so nothing is
/// bundled; the N editions need Microsoft's Media Feature Pack.</summary>
internal sealed class WindowsVideoTools : IVideoTools
{
    public async Task<ClipInfo?> InspectAsync(string file, CancellationToken ct)
    {
        try
        {
            var clip = await MediaClip.CreateFromFileAsync(await StorageFile.GetFileFromPathAsync(file).AsTask(ct)).AsTask(ct);
            var video = clip.GetVideoEncodingProperties();
            return new ClipInfo(clip.OriginalDuration.TotalSeconds, (int)video.Width, (int)video.Height,
                video.FrameRate is { Denominator: > 0 } rate ? (double)rate.Numerator / rate.Denominator : 0);
        }
        catch (Exception e) when (e is not OperationCanceledException) // Windows gives COM errors of many kinds
        {
            ActivityLog.Shared.Write($"AI Race Director: Windows couldn't read {Path.GetFileName(file)}: {e.Message}", isError: true);
            return null;
        }
    }

    public async Task RenderAsync(EditPlan plan, string output, Action<double> progress, CancellationToken ct)
    {
        try
        {
            var composition = new MediaComposition();
            foreach (var part in plan.Clips)
            {
                var clip = await MediaClip.CreateFromFileAsync(await StorageFile.GetFileFromPathAsync(part.File).AsTask(ct)).AsTask(ct);
                clip.TrimTimeFromStart = TimeSpan.FromSeconds(part.In);
                clip.TrimTimeFromEnd = TimeSpan.FromSeconds(Math.Max(0, clip.OriginalDuration.TotalSeconds - part.Out));
                clip.Volume = plan.Sound ? 1 : 0;
                composition.Clips.Add(clip);
            }
            var size = plan.Encoding;
            if (plan.Black.Count > 0)
            {
                var layer = new MediaOverlayLayer();
                foreach (var step in plan.Black)
                    layer.Overlays.Add(new MediaOverlay(MediaClip.CreateFromColor(new Windows.UI.Color { A = 255 }, TimeSpan.FromSeconds(step.Seconds)),
                        new Rect(0, 0, size.Width, size.Height), step.Opacity) { Delay = TimeSpan.FromSeconds(step.At) });
                composition.OverlayLayers.Add(layer);
            }
            var profile = MediaEncodingProfile.CreateMp4(VideoEncodingQuality.HD1080p);
            (profile.Video.Width, profile.Video.Height, profile.Video.Bitrate) = ((uint)size.Width, (uint)size.Height, (uint)size.Bitrate);
            (profile.Video.FrameRate.Numerator, profile.Video.FrameRate.Denominator) = ((uint)size.Fps, 1);
            var folder = await StorageFolder.GetFolderFromPathAsync(Path.GetDirectoryName(output)!).AsTask(ct);
            var file = await folder.CreateFileAsync(Path.GetFileName(output), CreationCollisionOption.ReplaceExisting).AsTask(ct);
            var failed = await composition.RenderToFileAsync(file, MediaTrimmingPreference.Precise, profile).AsTask(ct, new Progress<double>(p => progress(Math.Clamp(p / 100, 0, 1))));
            if (failed != TranscodeFailureReason.None)
                throw new VideoException($"Windows' encoder: {failed}");
        }
        catch (Exception e) when (e is not (OperationCanceledException or VideoException))
        {
            throw new VideoException(e.Message, e);
        }
    }
}
