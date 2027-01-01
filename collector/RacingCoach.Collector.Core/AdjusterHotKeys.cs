using System.Globalization;

namespace RacingCoach.Collector.Simulators;

/// <summary>What a telemetry adjustment hotkey does. The first five are in the profiles' order.</summary>
public enum AdjusterAction
{
    SelectCold,
    SelectWarm,
    SelectTarget,
    SelectPush,
    SelectPushPlus,
    Increase,
    Decrease,
    Reset,
}

[Flags]
public enum HotKeyModifiers : uint
{
    // RegisterHotKey's values
    None = 0,
    Alt = 1,
    Ctrl = 2,
    Shift = 4,
}

/// <summary>A key (its Windows virtual key code) with the modifiers held, written as "Ctrl+Alt+Shift+C" or "F13".</summary>
public readonly record struct HotKeyGesture(HotKeyModifiers Modifiers, uint Key)
{
    private const uint F1 = 0x70, F12 = 0x7B, F24 = 0x87;

    private static readonly Dictionary<uint, string> Names = new()
    {
        [0x13] = "Pause", [0x20] = "Space", [0x21] = "PageUp", [0x22] = "PageDown", [0x23] = "End", [0x24] = "Home",
        [0x25] = "Left", [0x26] = "Up", [0x27] = "Right", [0x28] = "Down", [0x2D] = "Insert", [0x2E] = "Delete",
        [0x6A] = "NumMultiply", [0x6B] = "NumPlus", [0x6D] = "NumMinus", [0x6E] = "NumDecimal", [0x6F] = "NumDivide",
    };

    private bool IsFunctionKey => Key is >= F1 and <= F24;

    /// <summary>Windows keeps F12 for debuggers, with any modifiers.</summary>
    public bool IsReserved => Key == F12;

    /// <summary>A hotkey takes its key from every other app, so one people type with needs Ctrl or Alt; function keys
    /// don't.</summary>
    public bool NeedsModifier => !IsFunctionKey && (Modifiers & (HotKeyModifiers.Ctrl | HotKeyModifiers.Alt)) == 0;

    /// <summary>A key simulators use themselves (iRacing's black boxes are on F1 up), which they wouldn't get any more.</summary>
    public bool UsedBySimulators => Modifiers == HotKeyModifiers.None && Key is >= F1 and < F12;

    /// <summary>The key's name, or null for one that can't be a hotkey here.</summary>
    private static string? KeyName(uint key) => key switch
    {
        >= F1 and <= F24 => $"F{key - F1 + 1}",
        >= 0x30 and <= 0x39 or >= 0x41 and <= 0x5A => ((char)key).ToString(),
        >= 0x60 and <= 0x69 => $"Num{key - 0x60}",
        _ => Names.GetValueOrDefault(key),
    };

    public bool IsSupported => KeyName(Key) is not null;

    public override string ToString()
    {
        var parts = new List<string>(4);
        if (Modifiers.HasFlag(HotKeyModifiers.Ctrl)) parts.Add("Ctrl");
        if (Modifiers.HasFlag(HotKeyModifiers.Alt)) parts.Add("Alt");
        if (Modifiers.HasFlag(HotKeyModifiers.Shift)) parts.Add("Shift");
        parts.Add(KeyName(Key) ?? string.Create(CultureInfo.InvariantCulture, $"0x{Key:X2}"));
        return string.Join('+', parts);
    }

    public static bool TryParse(string? text, out HotKeyGesture gesture)
    {
        gesture = default;
        var modifiers = HotKeyModifiers.None;
        var parts = (text ?? "").Split('+', StringSplitOptions.TrimEntries);
        foreach (var part in parts[..^1])
        {
            if (!Enum.TryParse<HotKeyModifiers>(part, ignoreCase: true, out var modifier) || modifier is not (HotKeyModifiers.Ctrl or HotKeyModifiers.Alt or HotKeyModifiers.Shift))
                return false;
            modifiers |= modifier;
        }
        for (uint key = 1; key < 0xFF; key++)
        {
            if (!string.Equals(KeyName(key), parts[^1], StringComparison.OrdinalIgnoreCase))
                continue;
            gesture = new(modifiers, key);
            return true;
        }
        return false;
    }
}

public enum HotKeyStatus
{
    /// <summary>The rotary encoder's hotkeys are turned off.</summary>
    Off,
    Unassigned,
    Registered,
    /// <summary>Another of the collector's hotkeys has the same keys.</summary>
    Duplicate,
    /// <summary>Another app has registered it.</summary>
    InUse,
    /// <summary>Windows refused it for another reason.</summary>
    Failed,
}

public enum HotKeyAssignment
{
    Assigned,
    NotSupported,
    NeedsModifier,
    /// <summary>F12, or the Live Engineer's.</summary>
    Reserved,
    Duplicate,
    InUse,
    Failed,
}

/// <summary>Windows' global hotkeys, or a test's.</summary>
public interface IHotKeyPlatform
{
    /// <summary>Registered, InUse or Failed.</summary>
    HotKeyStatus Register(int id, HotKeyGesture gesture);
    void Unregister(int id);
}

/// <summary>
/// The telemetry adjustment's eight hotkeys: which keys each has, and whether Windows has registered them. Hotkeys the
/// driver didn't change keep their defaults; one that can't be registered says why and the others still work. Only used
/// on the window's thread, as Windows ties a hotkey to it.
/// </summary>
public sealed class AdjusterHotKeys
{
    public static readonly IReadOnlyList<AdjusterAction> Actions = Enum.GetValues<AdjusterAction>();
    private const HotKeyModifiers All = HotKeyModifiers.Ctrl | HotKeyModifiers.Alt | HotKeyModifiers.Shift;

    private readonly IHotKeyPlatform _platform;
    private readonly Action<string, bool> _log;
    private readonly int _firstId;
    private readonly IReadOnlyList<HotKeyGesture> _reserved;
    private readonly Dictionary<AdjusterAction, HotKeyGesture?> _gestures = [];
    private readonly Dictionary<AdjusterAction, HotKeyStatus> _status = [];
    // What was last logged for each, so suspending and resuming doesn't say it all again
    private readonly Dictionary<AdjusterAction, (HotKeyStatus, HotKeyGesture?)> _logged = [];
    private bool _active;

    /// <param name="firstId">The actions' hotkey IDs are this and the seven after it.</param>
    /// <param name="reserved">The collector's other hotkeys.</param>
    public AdjusterHotKeys(IHotKeyPlatform platform, Action<string, bool> log, int firstId, TelemetryAdjusterSettings settings, IReadOnlyList<HotKeyGesture> reserved)
    {
        (_platform, _log, _firstId, _reserved) = (platform, log, firstId, reserved);
        RotaryEnabled = settings.RotaryEnabled;
        foreach (var action in Actions)
        {
            _gestures[action] = Saved(settings, action);
            _status[action] = HotKeyStatus.Off;
        }
    }

    public bool RotaryEnabled { get; private set; }

    public static HotKeyGesture DefaultFor(AdjusterAction action) => action switch
    {
        AdjusterAction.SelectCold => new(All, 'C'),
        AdjusterAction.SelectWarm => new(All, 'W'),
        AdjusterAction.SelectTarget => new(All, 'T'),
        AdjusterAction.SelectPush => new(All, 'P'),
        AdjusterAction.SelectPushPlus => new(All, 'F'),
        AdjusterAction.Increase => new(HotKeyModifiers.None, 0x7C), // F13
        AdjusterAction.Decrease => new(HotKeyModifiers.None, 0x7D), // F14
        _ => new(HotKeyModifiers.None, 0x7E), // F15
    };

    public static bool IsRotary(AdjusterAction action) => action >= AdjusterAction.Increase;

    /// <summary>The action in collector.json: selectCold ... reset.</summary>
    public static string KeyOf(AdjusterAction action)
    {
        var name = action.ToString();
        return char.ToLowerInvariant(name[0]) + name[1..];
    }

    private static string LogName(AdjusterAction action) =>
        IsRotary(action) ? action.ToString() : TelemetryAdjuster.Name((TargetLapAdjustment)(int)action);

    private HotKeyGesture? Saved(TelemetryAdjusterSettings settings, AdjusterAction action)
    {
        if (settings.HotKeys?.TryGetValue(KeyOf(action), out var text) != true || text is null)
            return DefaultFor(action);
        if (text.Length == 0)
            return null;
        if (HotKeyGesture.TryParse(text, out var gesture) && Check(gesture) == HotKeyAssignment.Assigned)
            return gesture;
        _log($"{TelemetryAdjuster.LogTag} The saved {LogName(action)} hotkey ({text}) can't be used; using {DefaultFor(action)}.", true);
        return DefaultFor(action);
    }

    public HotKeyGesture? GestureOf(AdjusterAction action) => _gestures[action];
    public HotKeyStatus StatusOf(AdjusterAction action) => _status[action];

    /// <summary>The other action with this one's keys, which is the one that has them, or null.</summary>
    public AdjusterAction? DuplicateOf(AdjusterAction action) => _gestures[action] is { } gesture ? OwnerOf(gesture, action) : null;

    private AdjusterAction? OwnerOf(HotKeyGesture gesture, AdjusterAction except)
    {
        foreach (var other in Actions)
            if (other != except && _gestures[other] == gesture)
                return other;
        return null;
    }

    /// <summary>The action of a hotkey Windows reports, or null when it isn't one of these or is off now (one pressed just
    /// before it was turned off still arrives).</summary>
    public AdjusterAction? ActionFor(int id)
    {
        var action = (AdjusterAction)(id - _firstId);
        return Enum.IsDefined(action) && _status[action] == HotKeyStatus.Registered ? action : null;
    }

    /// <summary>Registers every hotkey that's on and isn't registered.</summary>
    public void Register()
    {
        _active = true;
        foreach (var action in Actions)
        {
            if (_status[action] == HotKeyStatus.Registered)
                continue;
            _status[action] = IsRotary(action) && !RotaryEnabled ? HotKeyStatus.Off
                : _gestures[action] is not { } gesture ? HotKeyStatus.Unassigned
                : HeldBy(gesture, action) ? HotKeyStatus.Duplicate
                : _platform.Register(_firstId + (int)action, gesture);
            Log(action);
        }
    }

    private bool HeldBy(HotKeyGesture gesture, AdjusterAction except) =>
        Actions.Any(a => a != except && _status[a] == HotKeyStatus.Registered && _gestures[a] == gesture);

    /// <summary>Gives every hotkey back to Windows: closing, or while the driver presses new keys, which a registered
    /// hotkey would swallow. <see cref="Register"/> takes them again.</summary>
    public void Unregister()
    {
        _active = false;
        foreach (var action in Actions)
            Release(action);
    }

    private void Release(AdjusterAction action)
    {
        if (_status[action] == HotKeyStatus.Registered)
            _platform.Unregister(_firstId + (int)action);
        _status[action] = HotKeyStatus.Off;
    }

    /// <summary>The Rotary Encoder Controls switch.</summary>
    public void SetRotaryEnabled(bool on)
    {
        if (on == RotaryEnabled)
            return;
        RotaryEnabled = on;
        _log($"{TelemetryAdjuster.LogTag} Rotary controls {(on ? "enabled" : "disabled")}", false);
        if (!on)
            foreach (var action in Actions.Where(IsRotary))
            {
                Release(action);
                _logged.Remove(action);
            }
        if (_active)
            Register(); // a direct hotkey with the same keys as an encoder's can have them now
    }

    private HotKeyAssignment Check(HotKeyGesture gesture) =>
        !gesture.IsSupported ? HotKeyAssignment.NotSupported
        : gesture.IsReserved || _reserved.Contains(gesture) ? HotKeyAssignment.Reserved
        : gesture.NeedsModifier ? HotKeyAssignment.NeedsModifier
        : HotKeyAssignment.Assigned;

    /// <summary>Gives an action other keys, or none (null). Anything but Assigned leaves it with the ones it had.</summary>
    public HotKeyAssignment Assign(AdjusterAction action, HotKeyGesture? gesture)
    {
        var before = _gestures[action];
        if (gesture is { } wanted)
        {
            if (Check(wanted) is not HotKeyAssignment.Assigned and var problem)
                return problem;
            if (OwnerOf(wanted, action) is not null)
                return HotKeyAssignment.Duplicate;
            if (wanted != before || _status[action] != HotKeyStatus.Registered)
            {
                // Tried even while the encoder's hotkeys are off, so a conflict shows now rather than in the car
                Release(action);
                var result = _platform.Register(_firstId + (int)action, wanted);
                if (result != HotKeyStatus.Registered)
                {
                    if (_active)
                        Register();
                    _log($"{TelemetryAdjuster.LogTag} {LogName(action)} hotkey not changed to {wanted}: {Reason(result)}", false);
                    return result == HotKeyStatus.InUse ? HotKeyAssignment.InUse : HotKeyAssignment.Failed;
                }
                _status[action] = HotKeyStatus.Registered;
                if (!_active || (IsRotary(action) && !RotaryEnabled))
                    Release(action);
            }
        }
        else
        {
            Release(action);
        }
        _gestures[action] = gesture;
        Log(action);
        if (_active)
            Register(); // and any other that was waiting for the old keys
        return HotKeyAssignment.Assigned;
    }

    /// <summary>Puts the hotkeys that aren't the defaults, and the switch, into the settings.</summary>
    public void Save(TelemetryAdjusterSettings settings)
    {
        settings.RotaryEnabled = RotaryEnabled;
        settings.HotKeys = Actions.Where(a => _gestures[a] != DefaultFor(a)).ToDictionary(KeyOf, a => _gestures[a]?.ToString());
        foreach (var action in Actions.Where(a => _gestures[a] is null))
            settings.HotKeys[KeyOf(action)] = "";
    }

    private static string Reason(HotKeyStatus status) => status == HotKeyStatus.InUse ? "another app has it" : "Windows refused it";

    private void Log(AdjusterAction action)
    {
        var now = (_status[action], _gestures[action]);
        if (_status[action] == HotKeyStatus.Off || (_logged.TryGetValue(action, out var before) && before == now))
            return;
        _logged[action] = now;
        var (name, keys) = (LogName(action), _gestures[action]);
        switch (_status[action])
        {
            case HotKeyStatus.Registered:
                _log($"{TelemetryAdjuster.LogTag} {name} hotkey registered: {keys}", false);
                break;
            case HotKeyStatus.Unassigned:
                _log($"{TelemetryAdjuster.LogTag} {name} has no hotkey", false);
                break;
            case HotKeyStatus.Duplicate:
                _log($"{TelemetryAdjuster.LogTag} {name} hotkey not registered: {keys} is {LogName(DuplicateOf(action) ?? action)}'s too", true);
                break;
            default:
                _log($"{TelemetryAdjuster.LogTag} {name} hotkey not registered: {keys}, {Reason(_status[action])}", true);
                break;
        }
    }
}
