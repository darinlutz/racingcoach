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
    /// <summary>iRacing's camera state bits; <see cref="UiHidden"/> is the replay screen's own controls hidden.</summary>
    public int? CameraState { get; init; }
    /// <summary>iRacing's own video capture: turned on in its settings, and running now.</summary>
    public bool? CaptureEnabled { get; init; }
    public bool? Capturing { get; init; }

    public const int UiHidden = 0x8;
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
    void SetCameraState(int state);
    /// <summary>iRacing's own video capture, which films nothing but iRacing.</summary>
    void StartCapture();
    void StopCapture();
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

    /// <summary>The one command sent unchecked: a recording this started must end even when the driver has got in the car,
    /// and stopping one moves nothing in iRacing.</summary>
    internal void StopCapture() => control.StopCapture();
}

public sealed record SeekResult(bool Ok, double Seconds, double? ErrorSeconds);

/// <summary>Control of the replay, from Take until disposed. Everything waits to see its effect in the telemetry.</summary>
public sealed class ReplayHold : IAsyncDisposable
{
    private readonly ReplayController _controller;
    private readonly ReplayState _before;
    private bool _released, _uiChanged;

    internal ReplayHold(ReplayController controller, ReplayState before) => (_controller, _before) = (controller, before);

    /// <summary>The car number of a car index, to put the camera back on the car it was on; set by whoever knows.</summary>
    public Func<int, string?>? CarNumber { get; set; }
    /// <summary>What a slow motion setting really plays at: iRacing's own convention isn't documented; speed n
    /// plays at 1 / (n + offset), measured as 1 on a real replay, and the diagnostics measure it again (ReplayDiagnosis).</summary>
    public int SlowMotionOffset { get; set; } = 1;

    public ReplayState State => _controller.Check();
    public IReplayClock Clock => _controller.Clock;

    public void Send(Action<IReplayControl> command) => _controller.Send(command);
    /// <summary>The state unchecked, for what must be finished whatever has happened.</summary>
    internal ReplayState? Latest => _controller.Latest;
    internal void StopCapture() => _controller.StopCapture();

    /// <summary>Hides the replay screen's controls, which would be in the picture; put back when let go.</summary>
    public async Task<bool> HideUiAsync(CancellationToken ct)
    {
        if (State.CameraState is not { } now)
            return false;
        if ((now & ReplayState.UiHidden) != 0)
            return true;
        _uiChanged = true;
        Send(c => c.SetCameraState(now | ReplayState.UiHidden));
        return await UntilAsync(s => s.CameraState is { } state && (state & ReplayState.UiHidden) != 0, 2, ct);
    }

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

    /// <summary>To a moment of a session, paused there, and only once the replay stands still near it, as a long jump loads
    /// for a while. iRacing's jump to a session time first; when that doesn't arrive (a real replay ignored one of five
    /// minutes), the moment is looked for frame by frame, which did work on it.</summary>
    public async Task<SeekResult> SeekAsync(int sessionNum, double sessionTime, CancellationToken ct, double tolerance = 1.0, double timeout = 6)
    {
        var started = Clock.Seconds;
        var direct = await SeekTimeAsync(sessionNum, sessionTime, ct, tolerance, timeout);
        if (direct.Ok)
            return direct;
        var found = await FindAsync(sessionNum, sessionTime, ct);
        var error = found?.SessionNum == sessionNum ? found.SessionTime - sessionTime : null;
        return new SeekResult(error is { } e && Math.Abs(e) <= tolerance, Clock.Seconds - started, error);
    }

    /// <summary>iRacing's own jump to a session time, and nothing else.</summary>
    public async Task<SeekResult> SeekTimeAsync(int sessionNum, double sessionTime, CancellationToken ct, double tolerance = 1.0, double timeout = 6)
    {
        var started = Clock.Seconds;
        await PauseAsync(ct);
        Send(c => c.SeekSessionTime(sessionNum, (int)Math.Round(Math.Max(0, sessionTime) * 1000)));
        double? error = null;
        int? frame = null;
        var still = 0;
        var arrived = await UntilAsync(s =>
        {
            error = s.SessionTime - sessionTime;
            still = s.Frame == frame ? still + 1 : 0;
            frame = s.Frame;
            return s.SessionNum == sessionNum && error is { } e && Math.Abs(e) <= tolerance && still >= 4;
        }, timeout, ct);
        return new SeekResult(arrived, Clock.Seconds - started, arrived || State.SessionNum == sessionNum ? error : null);
    }

    /// <summary>To a frame, paused there. Null when the replay doesn't get to it.</summary>
    public async Task<ReplayState?> SeekFrameAsync(int target, CancellationToken ct, double timeout = 8)
    {
        for (var attempt = 0; attempt < 2; attempt++)
        {
            Send(c => c.SeekFrame(target));
            var still = 0;
            ReplayState? at = null;
            if (await UntilAsync(s =>
                {
                    still = s.Frame is { } f && Math.Abs(f - target) <= 2 && s.SessionTime == at?.SessionTime ? still + 1 : 0;
                    at = s;
                    return still >= 2;
                }, timeout, ct))
                return at;
        }
        return null;
    }

    /// <summary>Goes to the first frame at or after a moment of a session, by halving the tape: sessions follow one
    /// another on it and time only goes forward within one. Asked for time 0, that's the session's first frame, whatever
    /// its clock says there. Null when iRacing gives no frames or doesn't follow; else where it ended up, which is another
    /// session or time when the tape doesn't have the one asked for.</summary>
    public async Task<ReplayState?> FindAsync(int sessionNum, double sessionTime, CancellationToken ct)
    {
        await PauseAsync(ct);
        if (State is not { Frame: { } here, FramesLeft: { } left })
            return null;
        var (low, high) = (0, Math.Max(0, here + left - 1)); // the first such frame is in [low, high], if there is one
        ReplayState? at = null;
        for (var tries = 0; low < high && tries < 40; tries++)
        {
            // Within the session the frame can be worked out, at 60 a second; every third try halves whatever it says
            var middle = low + (high - low) / 2;
            var guess = tries % 3 != 2 && at is { Frame: { } f, SessionTime: { } t } && at.SessionNum == sessionNum && sessionTime > 0 ? (int)Math.Clamp(Math.Round(f + (sessionTime - t) * 60), low, high - 1) : middle;
            at = await SeekFrameAsync(guess, ct);
            if (at is not { SessionNum: { } num, SessionTime: { } time })
                return null;
            if (num == sessionNum && sessionTime > 0 && Math.Abs(time - sessionTime) < 1 / 60.0)
                return at;
            if (num > sessionNum || num == sessionNum && time >= sessionTime)
                high = guess;
            else
                low = guess + 1;
        }
        return await SeekFrameAsync(low, ct);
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
            if (_uiChanged && _before.CameraState is { } shown)
                Send(c => c.SetCameraState(shown));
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
