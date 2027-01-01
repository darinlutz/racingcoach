using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using RacingCoach.Collector.RaceDirector.Graphics;
using RacingCoach.Collector.RaceDirector.Replay;
using RacingCoach.Collector.RaceDirector.Video;

namespace RacingCoach.Collector;

// The AI Race Director tab's Make the video card (docs/ai-race-director.md, Phase 5): its choices, the button that films
// the list picked under Scene preview, the test clip, and the videos being made or made.
public partial class MainWindow
{
    private string _videosShown = "";
    private DateTime _captureReadAt;
    private bool _fillingVideo;

    private IReadOnlyList<StoryScene> ScenesPicked => BoardPicked?.Scenes ?? (DirectorStoryCombo.SelectedItem as ComboBoxItem)?.Tag as IReadOnlyList<StoryScene> ?? [];
    private VideoTarget TargetPicked => (DirectorTarget.SelectedItem as ComboBoxItem)?.Tag is string tag && Enum.TryParse<VideoTarget>(tag, ignoreCase: true, out var target) ? target : VideoTarget.None;
    private Storyboard? BoardPicked => (DirectorStoryCombo.SelectedItem as ComboBoxItem)?.Tag as Storyboard;

    private void ShowVideos(bool running)
    {
        if (Director is not { } director)
            return;
        var language = _language ?? "en";
        if (DirectorQuality.Items.Count == 0 || !_videosShown.StartsWith(language, StringComparison.Ordinal))
            FillVideoOptions();
        if (DateTime.UtcNow - _captureReadAt > TimeSpan.FromSeconds(3))
        {
            _captureReadAt = DateTime.UtcNow;
            var capture = RaceDirectorReplay.Capture;
            var on = director.State?.CaptureEnabled ?? capture.Enabled;
            DirectorCapture.Text = on == false ? T("director.film.captureOff")
                : capture.Microphone == true ? T("director.film.mic")
                : T("director.capture", capture.Size ?? "?", capture.Fps?.ToString(Loc.Culture(language)) ?? "?");
        }
        var scenes = ScenesPicked;
        DirectorMakeVideo.Content = T("director.videoMake", scenes.Count, Math.Max(1, (int)Math.Ceiling(scenes.Sum(s => (s.End - s.Start) / s.Speed + 8) / 60)));
        var limits = director.Limits;
        var overLimit = limits.TooLong(scenes.Sum(s => (s.End - s.Start) / s.Speed));
        DirectorMakeVideo.IsEnabled = director.Refusal is null && !running && director.View.Matched is not null && scenes.Count > 0 && !overLimit;
        // What the video will be missing is said before it's filmed, not after
        DirectorCommentaryNote.Text = DirectorCommentary.IsChecked != true || scenes.Count == 0 ? ""
            : BoardPicked?.Commentary is not { } said ? T("director.commentaryNone")
            : said.Missing > 0 ? T("director.commentaryMissing", said.Missing) : "";
        DirectorCommentaryNote.Visibility = DirectorCommentaryNote.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        var target = TargetPicked;
        var closing = (DirectorGraphics.SelectedItem as ComboBoxItem)?.Tag is "none" ? limits.Mark == Branding.None ? 0 : GraphicsDirector.MarkSeconds : GraphicsDirector.LongestClosing;
        var length = scenes.Sum(s => (s.End - s.Start) / s.Speed) + closing;
        var tooLong = target.Rules()?.Seconds is { } most && length > most;
        var notes = new List<string>();
        if (overLimit)
            notes.Add(T("director.tooLong", limits.MaxSeconds / 60));
        if (limits.Mark != Branding.None)
            notes.Add(T(limits.Mark == Branding.Always ? "director.markAlways" : "director.markClosing"));
        if (limits.MaxLines < 1080)
            notes.Add(T("director.mostLines", limits.MaxLines));
        if (target.Rules() is { } rules)
            notes.Add(tooLong ? T("director.targetTooLong", rules.Label, TimeSpan.FromSeconds(rules.Seconds!.Value).ToString(@"m\:ss"), TimeSpan.FromSeconds(length).ToString(@"h\:mm\:ss")) : T("director.targetNote", rules.Label));
        DirectorTargetNote.Text = string.Join("\n", notes);
        DirectorTargetNote.Visibility = notes.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
        (DirectorQuality.IsEnabled, DirectorShape.IsEnabled) = (target == VideoTarget.None, target == VideoTarget.None);
        DirectorTestVideo.IsEnabled = director.Refusal is null && !running;

        var jobs = director.Videos.Jobs;
        var now = director.Editing.Now;
        var sending = director.Uploads.Now;
        var shown = $"{language}|{running}|{director.Refusal}|{now?.Id} {now?.Share:0.00}|{director.FilmingId}|{string.Join(',', jobs.Select(j => $"{j.Id} {j.State} {j.Filmed} {j.Problem} {j.Upload?.State} {j.Upload?.Problem}"))}|{sending?.Id} {sending?.Share:0.00} {director.Uploads.Retrying} {director.State?.Driving}";
        if (shown == _videosShown)
            return;
        _videosShown = shown;
        DirectorVideos.Children.Clear();
        foreach (var job in jobs)
            DirectorVideos.Children.Add(VideoRow(director, job, now?.Id == job.Id ? now.Value.Share : 0, running));
    }

    private void FillVideoOptions()
    {
        _fillingVideo = true;
        var settings = CollectorSettings.Load();
        DirectorSound.IsChecked = settings.VideoSound;
        DirectorFades.IsChecked = settings.VideoFades;
        DirectorCommentary.IsChecked = settings.VideoCommentary;
        DirectorFolder.Text = settings.VideoFolder ?? RaceDirectorReplay.DefaultVideoFolder;
        Fill(DirectorQuality, [(T("director.qualityHigh"), "high"), (T("director.qualityStandard"), "standard"), (T("director.qualitySmall"), "small")]);
        Fill(DirectorGraphics, [.. new[] { "professional", "minimal", "telemetry", "cinematic", "social", "none" }.Select(s => (T($"director.graphics.{s}"), s))]);
        Fill(DirectorShape, [.. new[] { "film", "landscape", "vertical" }.Select(s => (T($"director.shape.{s}"), s))]);
        Fill(DirectorTarget, [.. Enum.GetValues<VideoTarget>().Select(v => (v.Rules()?.Label ?? T("director.target.none"), v.ToString().ToLowerInvariant()))]);
        foreach (var (combo, value) in new[] { (DirectorTarget, settings.VideoTarget), (DirectorQuality, settings.VideoQuality), (DirectorGraphics, settings.VideoGraphics), (DirectorShape, settings.VideoShape) })
            combo.SelectedItem = combo.Items.Cast<ComboBoxItem>().FirstOrDefault(i => (string)i.Tag == value) ?? combo.Items[0];
        _fillingVideo = false;
    }

    private Border VideoRow(RaceDirectorReplay director, VideoJob job, double share, bool running)
    {
        var filming = director.FilmingId == job.Id;
        var status = filming ? T("director.stateFilming", job.Filmed, job.Scenes.Count) : job.State switch
        {
            VideoState.Unfilmed => $"{T("director.stateUnfilmed", job.Filmed, job.Scenes.Count)} {(job.Problem is { } p ? T($"director.film.{p}") : "")}",
            VideoState.Waiting => T(director.State?.Driving == true ? "director.stateDriving" : "director.stateWaiting"),
            VideoState.Editing => T("director.stateEditing", (int)(share * 100)),
            VideoState.Done => T("director.stateDone") + (job.Lines > 0 ? $" · {T("director.spoken", job.Spoken, job.Lines)}" : "") + (job.Undrawn ? $" · {T("director.undrawn")}" : "") + (job.TooBig ? $" · {T("director.tooBig", job.Options.Target.Rules()!.Label)}" : "") + UploadStatus(director, job),
            _ => T(job.Problem == "cancelled" ? "director.stateCancelled" : "director.film.edit"),
        };
        var buttons = new WrapPanel { Margin = new Thickness(0, 6, 0, 0) };
        void Button(string key, Action act, bool enabled = true)
        {
            var button = new Button { Style = (Style)FindResource("Button"), Content = T(key), Margin = new Thickness(0, 0, 8, 0), IsEnabled = enabled };
            button.Click += (_, _) => Try(act);
            buttons.Children.Add(button);
        }
        if (job is { State: VideoState.Done, Output: { } output })
        {
            Button("director.videoOpen", () => Process.Start(new ProcessStartInfo(output) { UseShellExecute = true })?.Dispose());
            Button("director.videoShow", () => Process.Start("explorer.exe", $"/select,\"{output}\"").Dispose());
            if (job.Uploading)
                Button("director.uploadCancel", () => director.Uploads.Cancel(job.Id));
            else if (job.Upload?.State != UploadState.Done)
                Button(job.Upload is null ? "director.upload" : "director.uploadAgain", () => director.Uploads.Upload(job.Id));
            else
                Button("director.uploadOpen", () => Open($"{_siteUrl}/race-director/videos"));
        }
        if (job is { State: VideoState.Unfilmed, RaceId.Length: > 0 } && !filming)
            Button("director.videoFilmMissing", () => director.FilmMissing(job.Id), !running && director.Refusal is null);
        if (job.State == VideoState.Failed)
            Button("director.videoAgain", () => director.Editing.Retry(job.Id));
        if (job.State == VideoState.Done && job.CanRedo)
            Button("director.videoRedo", () => director.Redo(job.Id));
        if (job.State is VideoState.Waiting or VideoState.Editing)
            Button("director.videoCancel", () => director.Editing.Cancel(job.Id));
        else if (!filming)
            Button("director.videoRemove", () => { director.Uploads.Cancel(job.Id); director.Videos.Remove(job.Id); }, director.Editing.Now?.Id != job.Id);
        return new Border
        {
            BorderBrush = (System.Windows.Media.Brush)FindResource("BorderBrush"), BorderThickness = new Thickness(0, 1, 0, 0), Padding = new Thickness(0, 10, 0, 6), Margin = new Thickness(0, 6, 0, 0),
            Child = new StackPanel
            {
                Children =
                {
                    new TextBlock { Text = job.Name, Foreground = (System.Windows.Media.Brush)FindResource("FgBrush"), FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap },
                    new TextBlock { Text = status, Style = (Style)FindResource("Muted"), TextWrapping = TextWrapping.Wrap },
                    buttons,
                },
            },
        };
    }

    // Where the video is on its way to the driver's library
    private string UploadStatus(RaceDirectorReplay director, VideoJob job) => job.Upload switch
    {
        null => "",
        { State: UploadState.Done } => $" · {T("director.uploaded")}",
        { State: UploadState.Failed, Problem: var problem } => $" · {T(problem is "videoTooLarge" or "videoTooLong" or "videoTooSharp" or "libraryFull" or "unavailable" or "notAllowed" or "key" or "fileGone" ? $"director.upload.{problem}" : "director.upload.failed")}",
        _ when director.State?.Driving == true => $" · {T("director.uploadDriving")}",
        _ when director.Uploads.Retrying => $" · {T("director.uploadRetrying")}",
        _ => director.Uploads.Now is { } now && now.Id == job.Id ? $" · {T("director.uploading", (int)(now.Share * 100))}" : $" · {T("director.uploadWaiting")}",
    };

    // A file that has been moved, or one another program has open, is no reason to stop the collector
    private static void Try(Action act)
    {
        try
        {
            act();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.ComponentModel.Win32Exception)
        {
            ActivityLog.Shared.Write($"AI Race Director: {e.Message}", isError: true);
        }
    }

    private void DirectorVideoOption_Changed(object sender, RoutedEventArgs e)
    {
        if (_fillingVideo || DirectorQuality.SelectedItem is not ComboBoxItem { Tag: string quality } || DirectorGraphics.SelectedItem is not ComboBoxItem { Tag: string graphics } || DirectorShape.SelectedItem is not ComboBoxItem { Tag: string shape } || DirectorTarget.SelectedItem is not ComboBoxItem { Tag: string target })
            return;
        var settings = CollectorSettings.Load();
        (settings.VideoSound, settings.VideoFades, settings.VideoCommentary, settings.VideoQuality) = (DirectorSound.IsChecked == true, DirectorFades.IsChecked == true, DirectorCommentary.IsChecked == true, quality);
        (settings.VideoGraphics, settings.VideoShape, settings.VideoTarget) = (graphics, shape, target);
        settings.Save();
    }

    private void DirectorFolder_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new OpenFolderDialog { Title = T("director.videoFolder"), InitialDirectory = Directory.Exists(DirectorFolder.Text) ? DirectorFolder.Text : "" };
        if (dialog.ShowDialog(this) != true)
            return;
        var settings = CollectorSettings.Load();
        settings.VideoFolder = dialog.FolderName;
        settings.Save();
        DirectorFolder.Text = dialog.FolderName;
    }

    private void DirectorMakeVideo_Click(object sender, RoutedEventArgs e)
    {
        if (Director?.View.Matched is { } matched && ScenesPicked is { Count: > 0 } scenes && DirectorStoryCombo.SelectedItem is ComboBoxItem { Content: string list })
            Director.MakeVideo($"{RaceName(matched.Race)} - {matched.Race.StartedAt.ToLocalTime():yyyy-MM-dd} - {list}", scenes, BoardPicked);
    }

    private void DirectorTestVideo_Click(object sender, RoutedEventArgs e) => Director?.TestVideo($"{T("director.videoTestName")} {DateTime.Now:yyyy-MM-dd HH.mm}");
}
