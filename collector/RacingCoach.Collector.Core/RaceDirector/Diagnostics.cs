using System.Diagnostics;
using RacingCoach.Collector.RaceDirector.Replay;
using RacingCoach.Collector.RaceDirector.Video;

namespace RacingCoach.Collector.RaceDirector;

/// <summary>Every command sent to the replay, in the log while an Admin has diagnostics on.</summary>
public sealed class LoggedReplayControl(IReplayControl control, Func<bool> on, Action<string, bool> log) : IReplayControl
{
    private void Say(FormattableString what)
    {
        if (on())
            log($"AI Race Director: replay command: {FormattableString.Invariant(what)}", false);
    }
    public void SetSpeed(int speed, bool slowMotion) { Say($"speed {speed}{(slowMotion ? " slow motion" : "")}"); control.SetSpeed(speed, slowMotion); }
    public void SeekFrame(int frame) { Say($"frame {frame}"); control.SeekFrame(frame); }
    public void SeekSessionTime(int sessionNum, int ms) { Say($"session {sessionNum} at {ms} ms"); control.SeekSessionTime(sessionNum, ms); }
    public void Search(ReplaySearch search) { Say($"search {search}"); control.Search(search); }
    public void SwitchCamera(string carNumber, int group, int camera) { Say($"camera group {group} camera {camera} on #{carNumber}"); control.SwitchCamera(carNumber, group, camera); }
    public void SetCameraState(int state) { Say($"camera state 0x{state:x}"); control.SetCameraState(state); }
    public void StartCapture() { Say($"start filming"); control.StartCapture(); }
    public void StopCapture() { Say($"stop filming"); control.StopCapture(); }
}

/// <summary>Every step of reading and making videos, how long it took and how it ended, likewise.</summary>
public sealed class LoggedVideoTools(IVideoTools tools, Func<bool> on, Action<string, bool> log) : IVideoTools
{
    public Task<ClipInfo?> InspectAsync(string file, CancellationToken ct) => Timed($"read {Path.GetFileName(file)}", () => tools.InspectAsync(file, ct), i => i is null ? "can't be read" : FormattableString.Invariant($"{i.Seconds:0.00} s, {i.Width}x{i.Height} at {i.Fps:0.##}"));
    public Task<bool> DecodeAsync(string file, string wav, CancellationToken ct) => Timed($"decode the sound of {Path.GetFileName(file)}", () => tools.DecodeAsync(file, wav, ct), Worked);
    public Task<bool> SlowAsync(string file, string slowed, double speed, CancellationToken ct) => Timed(FormattableString.Invariant($"slow {Path.GetFileName(file)} to {speed:0.##}x"), () => tools.SlowAsync(file, slowed, speed, ct), Worked);
    public Task PaintAsync(IReadOnlyList<CardPicture> cards, CancellationToken ct) => Timed($"draw {cards.Count} pictures", () => Done(tools.PaintAsync(cards, ct)), Worked);
    public Task RenderAsync(EditPlan plan, string output, Action<double> progress, CancellationToken ct) => Timed(
        FormattableString.Invariant($"make {plan.Seconds:0.0} s of video, {plan.Encoding.Width}x{plan.Encoding.Height} at {plan.Encoding.Fps}, {plan.Encoding.Bitrate / 1e6:0.0} Mbit/s, {plan.Clips.Count} clips, {plan.Over.Count} pictures over them, {plan.Closing.Count} after, {plan.Black.Count} fade steps{(plan.Mix is null ? "" : ", mixed sound")}"),
        () => Done(tools.RenderAsync(plan, output, progress, ct)), Worked);

    private static string Worked(bool ok) => ok ? "done" : "didn't work";
    private static async Task<bool> Done(Task task)
    {
        await task;
        return true;
    }
    private async Task<T> Timed<T>(string what, Func<Task<T>> work, Func<T, string> result)
    {
        var started = Stopwatch.StartNew();
        void Say(string end)
        {
            if (on())
                log(FormattableString.Invariant($"AI Race Director: video step: {what}: {end} ({started.Elapsed.TotalSeconds:0.00} s)"), false);
        }
        try
        {
            var made = await work();
            Say(result(made));
            return made;
        }
        catch (Exception e)
        {
            Say(e is OperationCanceledException ? "stopped" : $"failed: {e.Message}");
            throw;
        }
    }
}
