using System.Windows;
using System.Windows.Controls;
using RacingCoach.Collector.RaceDirector;
using RacingCoach.Collector.RaceDirector.Replay;

namespace RacingCoach.Collector;

// The AI Race Director tab, shown to accounts that may use it (docs/ai-race-director.md): whether races are recorded,
// the replay open in iRacing and which race it is, previews of scenes and the replay diagnostics. RaceDirectorReplay
// does the work; this shows its View and starts things from the buttons. The videos' card is in
// MainWindow.RaceDirectorVideo.cs.
public partial class MainWindow
{
    private ReplayView? _directorShown;
    private string _directorLanguage = "";
    private bool _fillingDirector;
    private DateTime _directorStatusAt;

    private RaceDirectorReplay? Director => _engine.RaceDirector?.Replay;

    private void RefreshDirector()
    {
        var allowed = _engine.RaceDirectorEnabled && _engine.RaceDirector is not null;
        DirectorTab.Visibility = allowed ? Visibility.Visible : Visibility.Collapsed;
        if (!allowed && DirectorTab.IsChecked == true)
            DashboardTab.IsChecked = true;
        // What's running can be stopped from any tab
        var view = Director?.View;
        var running = view is { Job: not ReplayJob.None };
        var show = DirectorPanel.Visibility == Visibility.Visible;
        DirectorBar.Visibility = running || show && view?.Notice is not null ? Visibility.Visible : Visibility.Collapsed;
        DirectorPanel.Padding = new Thickness(0, 0, 0, DirectorBar.Visibility == Visibility.Visible ? 84 : 0);
        if (view is not null)
            ShowDirectorBar(view, running);
        if (!show || _engine.RaceDirector is not { } timelines)
            return;
        ShowRecorder(timelines);
        ShowReplay(view, running);
        ShowVideos(running);
    }

    private void ShowDirectorBar(ReplayView view, bool running)
    {
        DirectorStop.Visibility = DirectorProgress.Visibility = running ? Visibility.Visible : Visibility.Collapsed;
        DirectorProgress.Value = view.Share;
        DirectorProgress.IsIndeterminate = view.Job is ReplayJob.Matching or ReplayJob.Diagnosing;
        DirectorBarText.Text = view.Job switch
        {
            ReplayJob.Matching => T("director.jobMatching"),
            ReplayJob.Analyzing => T("director.jobAnalyzing", view.Now ?? "", Clock(view.SecondsLeft ?? 0)),
            ReplayJob.Previewing => T("director.jobPreviewing", view.Now ?? ""),
            ReplayJob.Diagnosing => T("director.jobDiagnosing", view.Now ?? ""),
            ReplayJob.Filming => T("director.jobFilming", view.Now ?? ""),
            _ => view.Notice is { } notice ? T(notice.Key, notice.Args) : "",
        };
    }

    private static string Clock(double seconds) => TimeSpan.FromSeconds(Math.Max(0, seconds)).ToString(seconds >= 3600 ? @"h\:mm\:ss" : @"m\:ss");

    private void ShowRecorder(RaceDirectorTimelines timelines)
    {
        // The race's name is read from its record on disk, so only now and then
        if (DateTime.UtcNow - _directorStatusAt < TimeSpan.FromSeconds(1) && _directorLanguage == _language)
            return;
        _directorStatusAt = DateTime.UtcNow;
        var status = timelines.Recorder.Status;
        var allowed = timelines.Limits.Recording;
        DirectorRecord.IsEnabled = allowed;
        DirectorRecord.IsChecked = status.State != RaceRecorderState.Off;
        DirectorStatus.Text = status.State switch
        {
            RaceRecorderState.Off => T(allowed ? "director.off" : "director.offBySite"),
            RaceRecorderState.Waiting => T("director.waiting"),
            _ => $"{T("director.on")}, {T("director.samples", status.Frames)}",
        };
        DirectorRace.Text = status.Race is not null && _engine.Session is { } session ? session.Track : "—";
        DirectorCounts.Text = timelines.Uploader.LastCounts is { } counts ? T("director.counts", counts.Events, counts.Overtakes, counts.Incidents) : "—";
        DirectorUploads.Text = timelines.Uploader.Waiting.ToString(Loc.Culture(_language));
    }

    private void ShowReplay(ReplayView? view, bool running)
    {
        var state = Director?.State;
        var refusal = Director?.Refusal;
        DirectorReplay.Text = state is null || view?.Track is null ? T("director.noReplay")
            : state.Driving ? T("director.driving")
            : !state.Showing ? T("director.noReplay")
            : T(view.FromFile ? "director.fileOpen" : "director.sessionReplay", view.Track);
        var showing = state is { Showing: true, Driving: false };
        DirectorPosition.Text = showing && state!.SessionTime is { } time
            ? $"{Clock(time)}, {(state.Speed == 0 ? "❚❚" : state.SlowMotion ? $"1/{state.Speed}x" : $"{state.Speed}x")}\n{state.Frame} / {state.Frame + state.FramesLeft}"
            : "—";
        DirectorCamera.Text = showing ? Director!.Cameras.FirstOrDefault(c => c.Number == state!.CameraGroup)?.Name ?? "—" : "—";

        if (view != _directorShown || _directorLanguage != _language)
        {
            var before = _directorShown;
            (_directorShown, _directorLanguage) = (view, _language);
            DirectorAnalyze.ToolTip = T("director.analyzeTip");
            DirectorMatched.Text = view?.Matched is { } matched && view.Sync is { } sync
                ? T("director.offset", RaceName(matched.Race), sync.OffsetSeconds.ToString("+0.0;-0.0;0.0", Loc.Culture(_language))) : T("director.notMatched");
            _fillingDirector = true;
            if (!ReferenceEquals(before?.Candidates, view?.Candidates) || DirectorRaceCombo.Items.Count == 0)
                Fill(DirectorRaceCombo, (view?.Candidates ?? []).Select(c => (T("director.candidate", RaceName(c.Race), c.Race.StartedAt.ToLocalTime().ToString("g", Loc.Culture(_language)),
                    T(c.Certain ? "director.certain" : "director.possible")), (object)c)));
            if (!ReferenceEquals(before?.Scenes, view?.Scenes))
            {
                Fill(DirectorStoryCombo, view?.Scenes is { } scenes
                    ? [(T("director.moments"), (object)scenes.Moments), .. scenes.Storyboards.Select(s => (s.Name, (object)s))] : []);
                ShowScenes();
            }
            _fillingDirector = false;
            DirectorPreviewCard.Visibility = view?.Scenes is null ? Visibility.Collapsed : Visibility.Visible;
            DirectorReport.Visibility = view is { Checks.Count: > 0 } ? Visibility.Visible : Visibility.Collapsed;
            if (view is { Checks: { Count: > 0 } checks } && !ReferenceEquals(before?.Checks, checks))
                DirectorReport.Text = new ReplayDiagnosis(checks, null, null).Report();
        }
        var ready = refusal is null && !running;
        DirectorMatch.IsEnabled = ready && DirectorRaceCombo.SelectedItem is not null;
        DirectorAnalyze.IsEnabled = ready && Director?.Analyzable is not null;
        DirectorRefresh.IsEnabled = !running && view?.Track is not null;
        DirectorPreview.IsEnabled = ready && DirectorScenes.SelectedItem is not null;
        DirectorPreviewAll.IsEnabled = ready && DirectorScenes.Items.Count > 0;
        DirectorDiagnose.IsEnabled = ready;
        DirectorCopy.IsEnabled = view is { Checks.Count: > 0 };
    }

    private static string RaceName(SiteRace race) => race.TrackConfig is { } config ? $"{race.Track} ({config})" : race.Track;

    private static void Fill(ComboBox combo, IEnumerable<(string Text, object Value)> items)
    {
        combo.Items.Clear();
        foreach (var (text, value) in items)
            combo.Items.Add(new ComboBoxItem { Content = text, Tag = value });
        if (combo.Items.Count > 0)
            combo.SelectedIndex = 0;
    }

    private void ShowScenes()
    {
        DirectorScenes.Items.Clear();
        foreach (var scene in ScenesPicked)
            DirectorScenes.Items.Add(new ListBoxItem
            {
                Content = $"{Clock(scene.Start)}  {scene.Label}  ({((scene.End - scene.Start) / scene.Speed).ToString("0", Loc.Culture(_language))} s{(scene.Speed < 1 ? $", {scene.Speed.ToString("0.##", Loc.Culture(_language))}x" : "")})",
                Tag = scene,
            });
        if (DirectorScenes.Items.Count > 0)
            DirectorScenes.SelectedIndex = 0;
    }

    private void DirectorRecord_Click(object sender, RoutedEventArgs e)
    {
        _engine.SetRecordRaceTimelines(DirectorRecord.IsChecked == true);
        _directorStatusAt = default;
    }

    private void DirectorOpenSite_Click(object sender, RoutedEventArgs e) => Open($"{_siteUrl}/race-director");
    private void DirectorStoryCombo_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!_fillingDirector)
            ShowScenes();
    }

    private void DirectorMatch_Click(object sender, RoutedEventArgs e)
    {
        if (DirectorRaceCombo.SelectedItem is ComboBoxItem { Tag: ReplayCandidate candidate })
            Director?.Match(candidate);
    }

    private void DirectorAnalyze_Click(object sender, RoutedEventArgs e)
    {
        if (Director?.Analyzable is { } race)
            Director.Analyze(race, 16);
    }

    private void DirectorRefresh_Click(object sender, RoutedEventArgs e)
    {
        if (Director is not { } director)
            return;
        _ = Task.Run(director.LoadRacesAsync);
        director.ReloadScenes();
    }

    private void DirectorPreview_Click(object sender, RoutedEventArgs e)
    {
        if (DirectorScenes.SelectedItem is ListBoxItem { Tag: StoryScene scene })
            Director?.Preview([scene]);
    }

    private void DirectorPreviewAll_Click(object sender, RoutedEventArgs e) =>
        Director?.Preview([.. DirectorScenes.Items.Cast<ListBoxItem>().Select(i => (StoryScene)i.Tag)]);

    private void DirectorDiagnose_Click(object sender, RoutedEventArgs e) => Director?.Diagnose();
    private void DirectorCopy_Click(object sender, RoutedEventArgs e)
    {
        try
        {
            Clipboard.SetText(DirectorReport.Text);
        }
        catch (System.Runtime.InteropServices.COMException)
        {
            // another program has the clipboard open; the report can be selected and copied too
        }
    }
    private void DirectorStop_Click(object sender, RoutedEventArgs e) => Director?.Cancel();
}
