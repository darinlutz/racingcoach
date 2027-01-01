namespace RacingCoach.Collector.Simulators;

/// <summary>What asked for a telemetry adjustment. A hotkey doesn't say which device sent it, so RotaryEncoder is the
/// Increase and Decrease hotkeys, whatever pressed them, and DirectHotkey one of the five that pick a profile (a Stream
/// Deck key too). WebUI is for a control on RacingCoach.app, which has none yet: the site only shows the profile.</summary>
public enum AdjustmentSource
{
    RotaryEncoder,
    DirectHotkey,
    CollectorUI,
    WebUI,
    Reset,
    Startup,
}

public enum AdjustmentOutcome
{
    /// <summary>Another profile is on now.</summary>
    Changed,
    /// <summary>That profile was on already (at Cold or Push+, turning further does this): nothing was applied or sent.</summary>
    Unchanged,
    /// <summary>It couldn't be applied; the profile from before is still on.</summary>
    Failed,
}

/// <summary>A change of profile. Previous is null for the one the collector started with; Sequence goes up by one each
/// time, so a newer state is always told from an older one.</summary>
public sealed record AdjustmentChange(long Sequence, TargetLapAdjustment? Previous, TargetLapAdjustment Current, AdjustmentSource Source, DateTimeOffset At)
{
    public int Index => (int)Current;
    /// <summary>"increase", "decrease", or null at the start.</summary>
    public string? Direction => Previous is not { } previous ? null : Current > previous ? "increase" : "decrease";
}

/// <summary>
/// The one place the telemetry adjustment's profile is kept and changed. Every input comes here: the direct hotkeys
/// (keyboard or Stream Deck), a rotary encoder's Increase and Decrease, the collector's own buttons, Reset and the
/// profile to start with. So an encoder always steps from the profile that's really on, and none keeps a count of its
/// own. Changes happen one at a time in the order they arrive, from any thread; reading <see cref="Current"/> never
/// waits, as the telemetry thread and the overlays do it every sample and frame.
/// </summary>
/// <param name="apply">Puts a profile into effect (the brake beeps; the overlay reads Current). When it throws, the
/// profile from before is applied again and stays on.</param>
/// <param name="log">A message, and whether it's an error.</param>
public sealed class TelemetryAdjuster(Action<TargetLapAdjustment> apply, Action<string, bool> log, TimeProvider? time = null)
{
    public const TargetLapAdjustment Default = TargetLapAdjustment.Target;
    public const TargetLapAdjustment First = TargetLapAdjustment.Cold;
    public const TargetLapAdjustment Last = TargetLapAdjustment.PushPlus;
    public const int Count = (int)Last + 1;
    public const string LogTag = "[TelemetryAdjuster]";

    private readonly Lock _lock = new();
    private readonly TimeProvider _time = time ?? TimeProvider.System;
    private volatile AdjustmentChange _state = new(0, null, Default, AdjustmentSource.Startup, (time ?? TimeProvider.System).GetUtcNow());

    public TargetLapAdjustment Current => _state.Current;
    /// <summary>The latest change, whose Current is the profile that's on.</summary>
    public AdjustmentChange State => _state;

    /// <summary>Another profile is on. Raised on the thread that changed it, in order, so a handler must be quick and
    /// never wait for another thread.</summary>
    public event Action<AdjustmentChange>? Changed;

    public static bool IsProfile(TargetLapAdjustment profile) => profile is >= First and <= Last;

    /// <summary>The profile as the log and the site say it.</summary>
    public static string Name(TargetLapAdjustment profile) => profile == TargetLapAdjustment.PushPlus ? "Push Plus" : profile.ToString();

    /// <summary>One profile up, as far as Push+.</summary>
    public AdjustmentOutcome Increase(AdjustmentSource source) => Move(current => current < Last ? current + 1 : Last, source);

    /// <summary>One profile down, as far as Cold.</summary>
    public AdjustmentOutcome Decrease(AdjustmentSource source) => Move(current => current > First ? current - 1 : First, source);

    public AdjustmentOutcome Select(TargetLapAdjustment profile, AdjustmentSource source) => Move(_ => profile, source);

    public AdjustmentOutcome Reset() => Select(Default, AdjustmentSource.Reset);

    /// <summary>The profile a run begins with, before anything else has changed it.</summary>
    public void Start(TargetLapAdjustment profile)
    {
        if (profile != Current)
            Move(_ => profile, AdjustmentSource.Startup);
    }

    private AdjustmentOutcome Move(Func<TargetLapAdjustment, TargetLapAdjustment> next, AdjustmentSource source)
    {
        lock (_lock)
        {
            var before = _state;
            var profile = next(before.Current);
            if (profile == before.Current)
                return AdjustmentOutcome.Unchanged;
            if (!IsProfile(profile))
            {
                log($"{LogTag} There is no profile {(int)profile}; {Describe(before.Current)} stays on.", true);
                return AdjustmentOutcome.Failed;
            }
            try
            {
                apply(profile);
            }
            catch (Exception e)
            {
                log($"{LogTag} Couldn't apply {Describe(profile)}, so {Describe(before.Current)} stays on: {e.Message}", true);
                try
                {
                    apply(before.Current);
                }
                catch (Exception again)
                {
                    log($"{LogTag} Couldn't put {Describe(before.Current)} back: {again.Message}", true);
                }
                return AdjustmentOutcome.Failed;
            }

            var starting = source == AdjustmentSource.Startup;
            var change = new AdjustmentChange(before.Sequence + 1, starting ? null : before.Current, profile, source, _time.GetUtcNow());
            _state = change;
            log(starting
                ? $"{LogTag} Starting in {Describe(profile)}"
                : $"{LogTag} {Describe(before.Current)} -> {Describe(profile)}, {WireName(source)}", false);
            foreach (var handler in Changed?.GetInvocationList() ?? [])
            {
                try
                {
                    ((Action<AdjustmentChange>)handler)(change);
                }
                catch (Exception e)
                {
                    // The profile is on all the same
                    log($"{LogTag} {Describe(profile)} is on, but showing or sending it failed: {e.Message}", true);
                }
            }
            return AdjustmentOutcome.Changed;
        }
    }

    private static string Describe(TargetLapAdjustment profile) => $"{Name(profile)} ({(int)profile})";

    /// <summary>A source as the site gets it: rotaryEncoder, directHotkey, collectorUI, webUI, reset or startup.</summary>
    public static string WireName(AdjustmentSource source)
    {
        var name = source.ToString();
        return char.ToLowerInvariant(name[0]) + name[1..];
    }
}

/// <summary>The telemetry adjustment in collector.json. What's missing, in a file from before it, has the defaults: the
/// hotkeys as they always were, Target at every start and the rotary encoder's hotkeys off.</summary>
public sealed class TelemetryAdjusterSettings
{
    public const string StartTarget = "target", StartLast = "last", StartCold = "cold";

    /// <summary>The Increase, Decrease and Reset hotkeys are registered.</summary>
    public bool RotaryEnabled { get; set; }
    /// <summary>The hotkeys the driver changed, by action (selectCold ... reset), as "Ctrl+Alt+Shift+C" or "F13", or ""
    /// for none.</summary>
    public Dictionary<string, string?>? HotKeys { get; set; }
    /// <summary>The profile to start in: "target" (the default), "last" or "cold".</summary>
    public string? Startup { get; set; }
    /// <summary>The profile that was on last, by name.</summary>
    public string? LastProfile { get; set; }

    /// <summary>The profile this run starts in; Target, and a logged error, when the saved one makes no sense.</summary>
    public TargetLapAdjustment StartingProfile(Action<string, bool> log)
    {
        switch (Startup)
        {
            case null or "" or StartTarget:
                return TelemetryAdjuster.Default;
            case StartCold:
                return TargetLapAdjustment.Cold;
            case StartLast when string.IsNullOrEmpty(LastProfile):
                return TelemetryAdjuster.Default;
            case StartLast when Enum.TryParse<TargetLapAdjustment>(LastProfile, ignoreCase: true, out var last) && TelemetryAdjuster.IsProfile(last):
                return last;
            default:
                log($"{TelemetryAdjuster.LogTag} The saved startup profile isn't one the collector knows ({Startup}, {LastProfile}); starting in Target.", true);
                return TelemetryAdjuster.Default;
        }
    }
}
