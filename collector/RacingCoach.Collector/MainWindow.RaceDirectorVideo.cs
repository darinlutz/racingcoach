using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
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
        DirectorMakeVideo.IsEnabled = director.Refusal is null && !running && director.View.Matched is not null && scenes.Count > 0;
        // What the video will be missing is said before it's filmed, not after
        var missing = DirectorCommentary.IsChecked == true && BoardPicked?.Commentary is { Missing: > 0 } said ? said.Missing : 0;
        DirectorCommentaryNote.Text = missing > 0 ? T("director.commentaryMissing", missing) : "";
        DirectorCommentaryNote.Visibility = missing > 0 ? Visibility.Visible : Visibility.Collapsed;
        DirectorTestVideo.IsEnabled = director.Refusal is null && !running;

        var jobs = director.Videos.Jobs;
        var now = director.Editing.Now;
        var shown = $"{language}|{running}|{director.Refusal}|{now?.Id} {now?.Share:0.00}|{director.FilmingId}|{string.Join(',', jobs.Select(j => $"{j.Id} {j.State} {j.Filmed} {j.Problem}"))}";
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
        foreach (var (combo, value) in new[] { (DirectorQuality, settings.VideoQuality), (DirectorGraphics, settings.VideoGraphics), (DirectorShape, settings.VideoShape) })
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
            VideoState.Done => T("director.stateDone") + (job.Lines > 0 ? $" · {T("director.spoken", job.Spoken, job.Lines)}" : "") + (job.Undrawn ? $" · {T("director.undrawn")}" : ""),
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
            Button("director.videoRemove", () => director.Videos.Remove(job.Id), director.Editing.Now?.Id != job.Id);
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
        if (_fillingVideo || DirectorQuality.SelectedItem is not ComboBoxItem { Tag: string quality } || DirectorGraphics.SelectedItem is not ComboBoxItem { Tag: string graphics } || DirectorShape.SelectedItem is not ComboBoxItem { Tag: string shape })
            return;
        var settings = CollectorSettings.Load();
        (settings.VideoSound, settings.VideoFades, settings.VideoCommentary, settings.VideoQuality) = (DirectorSound.IsChecked == true, DirectorFades.IsChecked == true, DirectorCommentary.IsChecked == true, quality);
        (settings.VideoGraphics, settings.VideoShape) = (graphics, shape);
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
