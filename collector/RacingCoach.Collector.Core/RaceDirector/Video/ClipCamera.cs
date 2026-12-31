using RacingCoach.Collector.RaceDirector.Replay;

namespace RacingCoach.Collector.RaceDirector.Video;

/// <summary>What iRacing filmed. In and Out: where the scene begins and ends in it, in seconds of the film. Active: how
/// long iRacing said it was filming.</summary>
public sealed record FilmedClip(string File, double In, double Out, double Active, double StartDelay);

/// <summary>
/// One recording by iRacing's own video capture, which films iRacing's picture and sound and nothing else on the PC.
/// iRacing names the file and doesn't say what it called it, so it's the one that appears in its videos folder between
/// starting and stopping; with more than one, none is taken, as they may be the driver's own.
/// </summary>
public sealed class ClipCamera(ReplayHold hold, string folder)
{
    private static readonly string[] Kinds = [".mp4", ".wmv", ".avi"];
    private HashSet<string> _before = [];
    private bool _started;
    private FilmedClip? _clip;

    /// <summary>When iRacing said it was filming, on the replay clock; the film starts here.</summary>
    public double ActiveAt { get; private set; }
    /// <summary>captureOff, captureBusy, captureStart or captureFile.</summary>
    public string? Problem { get; private set; }

    private IEnumerable<string> Films() => Directory.Exists(folder)
        ? Directory.EnumerateFiles(folder).Where(f => Kinds.Contains(Path.GetExtension(f).ToLowerInvariant())) : [];

    public async Task<bool> StartAsync(CancellationToken ct)
    {
        (Problem, _clip) = (null, null);
        if (hold.State.CaptureEnabled == false)
            Problem = "captureOff";
        else if (hold.State.Capturing == true)
            Problem = "captureBusy"; // the driver is recording something: leave it alone
        if (Problem is not null)
            return false;
        _before = [.. Films()];
        var asked = hold.Clock.Seconds;
        _started = true;
        hold.Send(c => c.StartCapture());
        if (!await hold.UntilAsync(s => s.Capturing == true, 6, ct))
        {
            Problem = "captureStart";
            return false;
        }
        ActiveAt = hold.Clock.Seconds;
        _delay = ActiveAt - asked;
        return true;
    }
    private double _delay;

    /// <summary>Ends the recording this started, whatever has happened since, and waits for iRacing to finish the file.
    /// Null when there's no film; Problem says why. Safe to call again.</summary>
    public async Task<FilmedClip?> StopAsync()
    {
        if (!_started)
            return _clip;
        _started = false;
        hold.StopCapture();
        var active = hold.Clock.Seconds - ActiveAt;
        var until = hold.Clock.Seconds + (Problem is null ? 20 : 3); // one that never started has nothing to finish
        var (size, still) = (-1L, 0);
        while (hold.Clock.Seconds < until)
        {
            await hold.Clock.Delay(0.25, CancellationToken.None);
            if (hold.Latest?.Capturing == true)
                continue;
            var made = Films().Where(f => !_before.Contains(f)).ToList();
            if (made.Count > 1)
                break;
            if (made.Count == 0)
                continue;
            var now = new FileInfo(made[0]).Length;
            still = now == size && now > 0 ? still + 1 : 0;
            size = now;
            if (still >= 4 && Finished(made[0])) // long enough for a second one to turn up
                return _clip = new FilmedClip(made[0], 0, active, active, _delay);
        }
        Problem ??= "captureFile";
        return null;
    }

    /// <summary>Deletes the film if it wasn't used: iRacing made it for this and nobody else knows of it.</summary>
    public void Discard()
    {
        try
        {
            if (_clip is { } clip)
                File.Delete(clip.File);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            // stays in iRacing's videos folder
        }
    }

    // iRacing still has it open while it writes the end of it
    private static bool Finished(string file)
    {
        try
        {
            using var _ = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.None);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}

/// <summary>iRacing's own capture settings, from app.ini's [Video] section. Only ever read: changing them is the
/// driver's. Null: the file doesn't say.</summary>
public sealed record CaptureSettings(bool? Enabled, bool? Microphone, int? Fps, string? Size)
{
    public static CaptureSettings Parse(string ini)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var inside = false;
        foreach (var raw in ini.Split('\n'))
        {
            var line = raw.Split(';')[0].Trim();
            if (line.StartsWith('['))
                inside = line.Equals("[Video]", StringComparison.OrdinalIgnoreCase);
            else if (inside && line.IndexOf('=') is > 0 and var at)
                values[line[..at].Trim()] = line[(at + 1)..].Trim();
        }
        bool? On(params string[] names) => names.Select(n => values.GetValueOrDefault(n)).FirstOrDefault(v => v is not null) is { } v ? v != "0" : null;
        return new CaptureSettings(On("vidCaptureEnable", "videoCaptureEnable", "videoCaptureEnabled"), On("videoCaptureMic"),
            values.GetValueOrDefault("videoFramerate") switch { "0" => 60, "1" => 30, _ => null },
            values.GetValueOrDefault("videoImgSize") switch { "0" => "auto", "1" => "1920x1080", "2" => "1280x720", "3" => "854x480", _ => null });
    }

    public static CaptureSettings Read(string file)
    {
        try
        {
            using var reader = new StreamReader(new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete));
            return Parse(reader.ReadToEnd());
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return new CaptureSettings(null, null, null, null);
        }
    }
}
