using System.Diagnostics;

namespace RacingCoach.Collector.RaceDirector.Replay;

/// <summary>What iRacing's telemetry says about the replay showing now. Null: iRacing didn't say.</summary>
public sealed record ReplayState
{
    /// <summary>iRacing opened a replay file (session info's SimMode), rather than a session with its own replay.</summary>
    public bool FromFile { get; init; }
    public bool? Playing { get; init; }
    /// <summary>The driver is in the car, on the track or in the pit lane.</summary>
    public bool Driving { get; init; }
    public int? Frame { get; init; }
    /// <summary>Frames from here to the end of the tape.</summary>
    public int? FramesLeft { get; init; }
    public int? Speed { get; init; }
    public bool SlowMotion { get; init; }
    public int? SessionNum { get; init; }
    public double? SessionTime { get; init; }
    public int? CameraCar { get; init; }
    public int? CameraGroup { get; init; }
    public int? Camera { get; init; }

    public bool Showing => FromFile || Playing == true;
}

public enum ReplaySearch { PreviousLap, NextLap, PreviousIncident, NextIncident }

/// <summary>
/// The commands AI Race Director may send iRacing, each a documented SDK broadcast message (IRacingReplayControl in the
/// collector; a stand-in in the tests). iRacing never answers one: whether it worked is only seen in the telemetry
/// after it. The SDK's command that erases the replay tape is left out on purpose.
/// </summary>
public interface IReplayControl
{
    /// <summary>1 is normal speed, 0 pause, negative backwards. In slow motion, higher is slower.</summary>
    void SetSpeed(int speed, bool slowMotion);
    void SeekFrame(int frame);
    void SeekSessionTime(int sessionNum, int ms);
    void Search(ReplaySearch search);
    void SwitchCamera(string carNumber, int group, int camera);
}

/// <summary>Time, so the tests don't have to wait for it.</summary>
public interface IReplayClock
{
    double Seconds { get; }
    Task Delay(double seconds, CancellationToken ct);
}

public sealed class RealReplayClock : IReplayClock
{
    public double Seconds => Stopwatch.GetTimestamp() / (double)Stopwatch.Frequency;
    public Task Delay(double seconds, CancellationToken ct) => Task.Delay(TimeSpan.FromSeconds(seconds), ct);
}

public enum ReplayStop { NotConnected, NoReplay, Driving, Busy }

/// <summary>Control of the replay was refused, or given up partway.</summary>
public sealed class ReplayStoppedException(ReplayStop reason) : Exception($"Replay control stopped: {reason}")
{
    public ReplayStop Reason { get; } = reason;
}

/// <summary>
/// The only way AI Race Director controls the replay: taken with Take after the driver asked for something, one user at a
/// time, checked before every command. The moment the driver is in the car, or iRacing or the replay goes, it throws and
/// sends nothing more, not even to put things back.
/// </summary>
public sealed class ReplayController(IReplayControl control, Func<ReplayState?> latest, IReplayClock clock)
{
    public const double PollSeconds = 0.05;
    private int _taken;

    public ReplayState? Latest => latest();
    public IReplayClock Clock => clock;
    public bool Busy => Volatile.Read(ref _taken) != 0;

    /// <summary>Why control can't be taken now, or null.</summary>
    public ReplayStop? Refusal => Busy ? ReplayStop.Busy : Problem(latest());

    private static ReplayStop? Problem(ReplayState? s) => s switch
    {
        null => ReplayStop.NotConnected,
        { Driving: true } => ReplayStop.Driving,
        { Showing: false } => ReplayStop.NoReplay,
        _ => null,
    };

    public ReplayHold Take()
    {
        if (Interlocked.CompareExchange(ref _taken, 1, 0) != 0)
            throw new ReplayStoppedException(ReplayStop.Busy);
        if (Problem(latest()) is { } problem)
        {
            Volatile.Write(ref _taken, 0);
            throw new ReplayStoppedException(problem);
        }
        return new ReplayHold(this, latest()!);
    }

    internal void Release() => Volatile.Write(ref _taken, 0);

    /// <summary>The state, checked. Paused session replays may stop saying they're playing, so once control is taken
    /// (<paramref name="held"/>) a paused one still counts.</summary>
    internal ReplayState Check(bool held = true)
    {
        var state = latest();
        if (Problem(state) is { } problem && !(held && problem == ReplayStop.NoReplay && state!.Speed == 0))
            throw new ReplayStoppedException(problem);
        return state!;
    }

    internal void Send(Action<IReplayControl> command)
    {
        Check();
        command(control);
    }
}

public sealed record SeekResult(bool Ok, double Seconds, double? ErrorSeconds);

/// <summary>Control of the replay, from Take until disposed. Everything waits to see its effect in the telemetry.</summary>
public sealed class ReplayHold : IAsyncDisposable
{
    private readonly ReplayController _controller;
    private readonly ReplayState _before;
    private bool _released;

    internal ReplayHold(ReplayController controller, ReplayState before) => (_controller, _before) = (controller, before);

    /// <summary>The car number of a car index, to put the camera back on the car it was on; set by whoever knows.</summary>
    public Func<int, string?>? CarNumber { get; set; }
    /// <summary>What a slow motion setting really plays at: iRacing's own convention isn't documented, so the
    /// diagnostics measure it (ReplayDiagnosis.SlowMotionOffset). Speed n plays at 1 / (n + offset).</summary>
    public int SlowMotionOffset { get; set; }

    public ReplayState State => _controller.Check();
    public IReplayClock Clock => _controller.Clock;

    public void Send(Action<IReplayControl> command) => _controller.Send(command);

    /// <summary>Waits until the telemetry says so, or the time is up.</summary>
    public async Task<bool> UntilAsync(Func<ReplayState, bool> seen, double timeout, CancellationToken ct)
    {
        var until = Clock.Seconds + timeout;
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            if (seen(State))
                return true;
            if (Clock.Seconds >= until)
                return false;
            await Clock.Delay(ReplayController.PollSeconds, ct);
        }
    }

    public async Task DelayAsync(double seconds, CancellationToken ct)
    {
        var until = Clock.Seconds + seconds;
        while (Clock.Seconds < until)
        {
            _ = State; // gives up at once if the driver gets in the car
            await Clock.Delay(Math.Min(ReplayController.PollSeconds, until - Clock.Seconds), ct);
        }
    }

    public async Task<bool> SpeedAsync(int speed, bool slowMotion, CancellationToken ct, double timeout = 3)
    {
        Send(c => c.SetSpeed(speed, slowMotion));
        return await UntilAsync(s => s.Speed == speed && (speed == 0 || s.SlowMotion == slowMotion), timeout, ct);
    }

    public Task<bool> PauseAsync(CancellationToken ct) => SpeedAsync(0, false, ct);

    /// <summary>1, or a slow motion share such as 0.5 or 0.25.</summary>
    public Task<bool> PlayAsync(double rate, CancellationToken ct) =>
        rate >= 1 ? SpeedAsync((int)Math.Round(rate), false, ct) : SpeedAsync(Math.Max(1, (int)Math.Round(1 / rate) - SlowMotionOffset), true, ct);

    /// <summary>To a moment of a session, paused there: sent, then waited for until the replay stands still near it, as
    /// a long jump loads for a while. Tried twice, as iRacing can miss a message while loading.</summary>
    public async Task<SeekResult> SeekAsync(int sessionNum, double sessionTime, CancellationToken ct, double tolerance = 1.0, double timeout = 15)
    {
        var started = Clock.Seconds;
        await PauseAsync(ct);
        double? error = null;
        for (var attempt = 0; attempt < 2; attempt++)
        {
            Send(c => c.SeekSessionTime(sessionNum, (int)Math.Round(Math.Max(0, sessionTime) * 1000)));
            int? frame = null;
            var still = 0;
            var arrived = await UntilAsync(s =>
            {
                error = s.SessionTime - sessionTime;
                still = s.Frame == frame ? still + 1 : 0;
                frame = s.Frame;
                return s.SessionNum == sessionNum && error is { } e && Math.Abs(e) <= tolerance && still >= 4;
            }, timeout, ct);
            if (arrived)
                return new SeekResult(true, Clock.Seconds - started, error);
        }
        return new SeekResult(false, Clock.Seconds - started, State.SessionNum == sessionNum ? error : null);
    }

    public async Task<bool> CameraAsync(int carIdx, string carNumber, int group, CancellationToken ct, double timeout = 2.5)
    {
        // Camera 0 lets the group choose its own, as a TV group does by where the car is
        Send(c => c.SwitchCamera(carNumber, group, 0));
        return await UntilAsync(s => s.CameraCar == carIdx && s.CameraGroup == group, timeout, ct);
    }

    /// <summary>Puts the replay back where it was, at its speed and on its camera, as far as iRacing lets it. Nothing
    /// is sent once the driver is in the car.</summary>
    public async ValueTask DisposeAsync()
    {
        if (_released)
            return;
        _released = true;
        try
        {
            using var limit = new CancellationTokenSource();
            if (_before is { SessionNum: { } num, SessionTime: { } time })
                await SeekAsync(num, time, limit.Token, timeout: 6);
            if (_before is { CameraCar: { } car, CameraGroup: { } group } && CarNumber?.Invoke(car) is { } number)
                Send(c => c.SwitchCamera(number, group, _before.Camera ?? 0));
            if (_before.Speed is { } speed)
                Send(c => c.SetSpeed(speed, _before.SlowMotion));
        }
        catch (ReplayStoppedException)
        {
            // the driver is in the car, or iRacing has gone: leave it alone
        }
        finally
        {
            _controller.Release();
        }
    }
}
