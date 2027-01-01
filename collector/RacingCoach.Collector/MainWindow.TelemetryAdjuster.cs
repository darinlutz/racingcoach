using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

// Manage Overlays' Telemetry Adjustment card: which of Cold, Warm, Target, Push and Push+ is on (the engine's
// TelemetryAdjuster, the same one the overlay's buttons and every hotkey change), its - and + buttons, the profile to
// start in, the five direct hotkeys, and Rotary Encoder Controls: the Increase, Decrease and Reset hotkeys a wheel's
// encoder sends through SimHub's Keyboard Emulator. The hotkeys are global (RegisterHotKey), so they arrive while the sim
// is in front, in the order they were pressed and once per press, held or not (MOD_NOREPEAT).
public partial class MainWindow
{
    private const int AdjusterHotKeyId = 0x5244; // and the seven after it
    private static readonly HotKeyGesture EngineerGesture = new(HotKeyModifiers.Ctrl | HotKeyModifiers.Alt | HotKeyModifiers.Shift, VkE);

    private AdjusterHotKeys? _adjusterKeys;
    private readonly DispatcherTimer _lastProfileSave = new() { Interval = TimeSpan.FromMilliseconds(500) };
    private readonly List<(TargetLapAdjustment Profile, Button Button, TextBlock Name, Border Bar)> _segments = [];
    private readonly List<(AdjusterAction Action, TextBlock Name, Button Keys, TextBlock Status)> _hotKeyRows = [];
    // The hotkey whose new keys the window is waiting for
    private AdjusterAction? _capturing;
    // What the last try at changing a hotkey came to, and for which action
    private (AdjusterAction Action, Func<string> Text, Brush Brush)? _assignNote;
    private (AdjusterAction Action, string Keys, DateTime At, AdjustmentOutcome Outcome)? _lastInput;
    private bool _testFailed;
    private bool _fillingAdjuster;

    private static readonly TargetLapAdjustment[] Profiles = Enum.GetValues<TargetLapAdjustment>();
    private static readonly string[] StartupChoices =
        [TelemetryAdjusterSettings.StartLast, TelemetryAdjusterSettings.StartTarget, TelemetryAdjusterSettings.StartCold];

    private static string ProfileKey(TargetLapAdjustment profile) => profile switch
    {
        TargetLapAdjustment.Cold => "target.cold",
        TargetLapAdjustment.Warm => "target.warm",
        TargetLapAdjustment.Push => "target.push",
        TargetLapAdjustment.PushPlus => "target.pushPlus",
        _ => "target.target",
    };

    private string ActionName(AdjusterAction action) => action switch
    {
        AdjusterAction.Increase => T("adjust.increase"),
        AdjusterAction.Decrease => T("adjust.decrease"),
        AdjusterAction.Reset => T("adjust.reset"),
        _ => T("adjust.select", T(ProfileKey((TargetLapAdjustment)(int)action))),
    };

    private string KeysText(AdjusterAction action) => _adjusterKeys?.GestureOf(action)?.ToString() ?? "—";

    private void BuildAdjuster()
    {
        var settings = CollectorSettings.Load().TelemetryAdjuster ?? new();
        _adjusterKeys = new AdjusterHotKeys(new WindowsHotKeys(this), (message, isError) => ActivityLog.Shared.Write(message, isError),
            AdjusterHotKeyId, settings, [EngineerGesture]);
        _engine.HotKeyText = KeysText;

        foreach (var profile in Profiles)
        {
            var name = new TextBlock { HorizontalAlignment = HorizontalAlignment.Center, FontSize = 12, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 6) };
            var bar = new Border { Height = 12, CornerRadius = new CornerRadius(3), VerticalAlignment = VerticalAlignment.Center };
            var content = new StackPanel();
            content.Children.Add(name);
            content.Children.Add(new Grid { Height = 14, Children = { bar } });
            var button = new Button { Style = (Style)FindResource("Segment"), Content = content, Margin = new Thickness(4, 0, 4, 0) };
            button.Click += (_, _) => _engine.AdjustTarget(profile);
            _segments.Add((profile, button, name, bar));
            AdjustSegments.Children.Add(button);
        }
        foreach (var action in AdjusterHotKeys.Actions)
            (AdjusterHotKeys.IsRotary(action) ? RotaryKeyRows : DirectKeyRows).Children.Add(MakeHotKeyRow(action));

        _fillingAdjuster = true;
        RotarySwitch.IsChecked = settings.RotaryEnabled;
        foreach (var choice in StartupChoices)
            StartupCombo.Items.Add(new ComboBoxItem { Tag = choice });
        StartupCombo.SelectedIndex = Math.Max(Array.IndexOf(StartupChoices, settings.Startup ?? TelemetryAdjusterSettings.StartTarget), 0);
        _fillingAdjuster = false;

        _lastProfileSave.Tick += (_, _) => SaveLastProfile();
        // From whichever thread changed it; drawn and saved on the window's
        _engine.Adjuster.Changed += _ => Dispatcher.BeginInvoke(DispatcherPriority.Send, () =>
        {
            ShowAdjustment();
            if (_closing)
                return; // saved as it closed
            _lastProfileSave.Stop();
            _lastProfileSave.Start();
        });
        Deactivated += (_, _) => StopCapture();
        RefreshAdjuster();
    }

    private UIElement MakeHotKeyRow(AdjusterAction action)
    {
        var name = new TextBlock { FontSize = 13, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
        var keys = new Button { Style = (Style)FindResource("Button"), Padding = new Thickness(10, 4, 10, 4), FontFamily = new FontFamily("Consolas") };
        keys.Click += (_, _) =>
        {
            if (_capturing == action)
                StopCapture();
            else
                StartCapture(action);
        };
        var status = new TextBlock { FontSize = 12, Margin = new Thickness(12, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap };
        var row = new Grid { Margin = new Thickness(0, 0, 0, 6) };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(250) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(190) });
        row.ColumnDefinitions.Add(new ColumnDefinition());
        Grid.SetColumn(keys, 1);
        Grid.SetColumn(status, 2);
        row.Children.Add(name);
        row.Children.Add(keys);
        row.Children.Add(status);
        _hotKeyRows.Add((action, name, keys, status));
        return row;
    }

    // The profile that's on: its name, segment and place, and - and + off at the ends
    private void ShowAdjustment()
    {
        var current = _engine.Adjuster.Current;
        var color = Brush(AdjustmentColors.Of(current));
        AdjustName.Text = T(current == TargetLapAdjustment.PushPlus ? "target.pushPlusNote" : ProfileKey(current)).ToUpper(Loc.Culture(_language ?? Loc.English));
        AdjustName.Foreground = color;
        AdjustPlace.Text = $"{(int)current + 1} / {TelemetryAdjuster.Count}";
        foreach (var (profile, button, name, bar) in _segments)
        {
            var on = profile == current;
            name.Text = T(ProfileKey(profile)).ToUpper(Loc.Culture(_language ?? Loc.English));
            name.Foreground = on ? color : Muted;
            bar.Background = on ? color : Brush(AdjustmentColors.Of(profile));
            bar.Opacity = on ? 1 : 0.28;
            bar.Height = on ? 14 : 5;
            AutomationProperties.SetName(button, name.Text);
            AutomationProperties.SetItemStatus(button, on ? AdjustPlace.Text : "");
        }
        AdjustDown.IsEnabled = current != TelemetryAdjuster.First;
        AdjustUp.IsEnabled = current != TelemetryAdjuster.Last;
        RotaryActive.Text = T("adjust.active", T(ProfileKey(current)));
        RotaryIndex.Text = T("adjust.index", (int)current);
    }

    private void ShowLastInput()
    {
        RotaryLastInput.Text = T("adjust.lastInput", _lastInput is not { } input
            ? "—"
            : $"{input.Keys} · {ActionName(input.Action)} · {input.At.ToString("HH:mm:ss", CultureInfo.InvariantCulture)} · {T(input.Outcome switch
            {
                AdjustmentOutcome.Changed => "adjust.changed",
                AdjustmentOutcome.Unchanged => "adjust.unchanged",
                _ => "adjust.notApplied",
            })}");
        RotaryTestNote.Visibility = _testFailed ? Visibility.Visible : Visibility.Collapsed;
    }

    // Everything on the card, in the window's language
    private void RefreshAdjuster()
    {
        if (_adjusterKeys is not { } hotKeys)
            return;
        ShowAdjustment();
        ShowLastInput();
        for (var i = 0; i < StartupCombo.Items.Count; i++)
            ((ComboBoxItem)StartupCombo.Items[i]).Content = T($"adjust.startup.{StartupChoices[i]}");
        foreach (var (action, name, keys, status) in _hotKeyRows)
        {
            name.Text = ActionName(action);
            var capturing = _capturing == action;
            keys.Content = capturing ? T("adjust.pressKey") : KeysText(action);
            AutomationProperties.SetName(keys, $"{name.Text}: {keys.Content}");
            (status.Text, status.Foreground) = capturing ? (T("adjust.captureHint"), Blue)
                : _assignNote is { } note && note.Action == action ? (note.Text(), note.Brush)
                : hotKeys.StatusOf(action) switch
                {
                    HotKeyStatus.Registered => (T("adjust.registered"), Green),
                    HotKeyStatus.Unassigned => (T("adjust.unassigned"), Muted),
                    HotKeyStatus.Duplicate => (T("adjust.duplicate", KeysText(action), ActionName(hotKeys.DuplicateOf(action) ?? action)), Amber),
                    HotKeyStatus.InUse => (T("adjust.inUse"), Amber),
                    HotKeyStatus.Failed => (T("adjust.failed"), Red),
                    _ => (T("adjust.off"), Muted),
                };
        }
        AutomationProperties.SetName(AdjustDown, T("adjust.decrease"));
        AutomationProperties.SetName(AdjustUp, T("adjust.increase"));
        AutomationProperties.SetName(StartupCombo, T("adjust.startup"));
        AutomationProperties.SetName(RotarySwitch, T("adjust.rotary"));
        TestClockwise.IsEnabled = hotKeys.StatusOf(AdjusterAction.Increase) == HotKeyStatus.Registered;
        TestCounterClockwise.IsEnabled = hotKeys.StatusOf(AdjusterAction.Decrease) == HotKeyStatus.Registered;
        GuideToggle.Content = $"{(GuideText.Visibility == Visibility.Visible ? "▾" : "▸")}  {T("adjust.guideTitle")}";
        GuideText.Text = T("adjust.guide", KeysText(AdjusterAction.Increase), KeysText(AdjusterAction.Decrease), KeysText(AdjusterAction.Reset));
    }

    private void AdjustDown_Click(object sender, RoutedEventArgs e) => _engine.Adjuster.Decrease(AdjustmentSource.CollectorUI);

    private void AdjustUp_Click(object sender, RoutedEventArgs e) => _engine.Adjuster.Increase(AdjustmentSource.CollectorUI);

    private void AdjustReset_Click(object sender, RoutedEventArgs e) => _engine.Adjuster.Reset();

    private void StartupCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!_fillingAdjuster && StartupCombo.SelectedItem is ComboBoxItem { Tag: string choice })
            SaveAdjuster(saved =>
            {
                saved.Startup = choice;
                saved.LastProfile = _engine.Adjuster.Current.ToString();
            });
    }

    private void RotarySwitch_Changed(object sender, RoutedEventArgs e)
    {
        if (_fillingAdjuster || _adjusterKeys is not { } hotKeys)
            return;
        StopCapture();
        _assignNote = null;
        _testFailed = false;
        hotKeys.SetRotaryEnabled(RotarySwitch.IsChecked == true);
        SaveAdjuster(hotKeys.Save);
        RefreshAdjuster();
    }

    private void GuideToggle_Click(object sender, RoutedEventArgs e)
    {
        GuideText.Visibility = GuideText.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible;
        RefreshAdjuster();
    }

    private static void SaveAdjuster(Action<TelemetryAdjusterSettings> change)
    {
        try
        {
            var settings = CollectorSettings.Load();
            change(settings.TelemetryAdjuster ??= new());
            settings.Save();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            ActivityLog.Shared.Write($"{TelemetryAdjuster.LogTag} The settings couldn't be saved: {e.Message}", isError: true);
        }
    }

    private void SaveLastProfile()
    {
        _lastProfileSave.Stop();
        SaveAdjuster(saved => saved.LastProfile = _engine.Adjuster.Current.ToString());
    }

    // ---- Hotkeys ----

    // An adjustment hotkey arrived
    private bool OnAdjusterHotKey(int id)
    {
        if (_adjusterKeys?.ActionFor(id) is not { } action)
            return false;
        var outcome = _engine.Adjust(action);
        _lastInput = (action, KeysText(action), DateTime.Now, outcome);
        _testFailed = false;
        ShowLastInput();
        return true;
    }

    // Waits for the new keys with every hotkey given back to Windows, as a registered one never reaches the window
    private void StartCapture(AdjusterAction action)
    {
        _assignNote = null;
        _capturing = action;
        UnregisterKeys();
        RefreshAdjuster();
    }

    private void StopCapture()
    {
        if (_capturing is null)
            return;
        _capturing = null;
        if (!_closing)
            RegisterKeys();
        RefreshAdjuster();
    }

    protected override void OnPreviewKeyDown(KeyEventArgs e)
    {
        if (_capturing is not { } action)
        {
            base.OnPreviewKeyDown(e);
            return;
        }
        e.Handled = true;
        var key = e.Key switch { Key.System => e.SystemKey, Key.ImeProcessed => e.ImeProcessedKey, _ => e.Key };
        if (e.IsRepeat || key is Key.LeftCtrl or Key.RightCtrl or Key.LeftAlt or Key.RightAlt or Key.LeftShift or Key.RightShift
                or Key.LWin or Key.RWin or Key.None or Key.DeadCharProcessed)
            return;
        var held = Keyboard.Modifiers;
        if (key == Key.Escape)
        {
            StopCapture();
            return;
        }
        HotKeyGesture? gesture = null; // Delete alone: no hotkey
        if (held != ModifierKeys.None || key is not (Key.Delete or Key.Back))
        {
            var modifiers = (held.HasFlag(ModifierKeys.Control) ? HotKeyModifiers.Ctrl : 0)
                | (held.HasFlag(ModifierKeys.Alt) ? HotKeyModifiers.Alt : 0)
                | (held.HasFlag(ModifierKeys.Shift) ? HotKeyModifiers.Shift : 0);
            gesture = new(modifiers, (uint)KeyInterop.VirtualKeyFromKey(key));
        }
        StopCapture();
        AssignHotKey(action, gesture);
    }

    private void AssignHotKey(AdjusterAction action, HotKeyGesture? gesture)
    {
        var hotKeys = _adjusterKeys!;
        var result = hotKeys.Assign(action, gesture);
        var (keys, kept) = (gesture?.ToString() ?? "—", KeysText(action));
        var owner = gesture is null ? null : AdjusterHotKeys.Actions.Cast<AdjusterAction?>().FirstOrDefault(a => a != action && hotKeys.GestureOf(a!.Value) == gesture);
        _assignNote = result switch
        {
            HotKeyAssignment.Assigned when gesture is { UsedBySimulators: true } => (action, () => T("adjust.simKey", keys), Amber),
            HotKeyAssignment.Assigned => null,
            HotKeyAssignment.NotSupported => (action, () => T("adjust.notSupported", kept), Amber),
            HotKeyAssignment.NeedsModifier => (action, () => T("adjust.needsModifier", keys), Amber),
            HotKeyAssignment.Reserved => (action, () => T("adjust.reserved", keys), Amber),
            HotKeyAssignment.Duplicate => (action, () => T("adjust.duplicate", keys, ActionName(owner ?? action)), Amber),
            _ => (action, () => T("adjust.conflict", keys, kept), Amber),
        };
        if (result == HotKeyAssignment.Assigned)
            SaveAdjuster(hotKeys.Save);
        RefreshAdjuster();
    }

    // Presses the hotkey's own keys, as SimHub does, so the whole way from Windows to the profile is tried
    private void TestClockwise_Click(object sender, RoutedEventArgs e) => TestHotKey(AdjusterAction.Increase);

    private void TestCounterClockwise_Click(object sender, RoutedEventArgs e) => TestHotKey(AdjusterAction.Decrease);

    private void TestHotKey(AdjusterAction action)
    {
        if (_adjusterKeys?.GestureOf(action) is not { } gesture)
            return;
        _testFailed = !WindowsHotKeys.Press(gesture);
        if (_testFailed)
            ActivityLog.Shared.Write($"{TelemetryAdjuster.LogTag} Windows didn't take the test press of {gesture}.");
        ShowLastInput();
    }
}

/// <summary>Windows' global hotkeys for a window (RegisterHotKey), and pressing keys as another program would.</summary>
internal sealed class WindowsHotKeys(Func<IntPtr> handle) : IHotKeyPlatform
{
    private const int AlreadyRegistered = 1409; // ERROR_HOTKEY_ALREADY_REGISTERED
    private const uint ModNoRepeat = 0x4000;
    private const ushort VkShift = 0x10, VkControl = 0x11, VkMenu = 0x12;
    private const uint InputKeyboard = 1, KeyUp = 2, ExtendedKey = 1;

    public WindowsHotKeys(Window window) : this(() => new WindowInteropHelper(window).Handle)
    {
    }

    public HotKeyStatus Register(int id, HotKeyGesture gesture) =>
        RegisterHotKey(handle(), id, (uint)gesture.Modifiers | ModNoRepeat, gesture.Key) ? HotKeyStatus.Registered
        : Marshal.GetLastPInvokeError() == AlreadyRegistered ? HotKeyStatus.InUse
        : HotKeyStatus.Failed;

    public void Unregister(int id) => UnregisterHotKey(handle(), id);

    /// <summary>Presses and lets go of the keys; false when Windows didn't take them all.</summary>
    public static bool Press(HotKeyGesture gesture)
    {
        var modifiers = new List<ushort>(3);
        if (gesture.Modifiers.HasFlag(HotKeyModifiers.Ctrl)) modifiers.Add(VkControl);
        if (gesture.Modifiers.HasFlag(HotKeyModifiers.Alt)) modifiers.Add(VkMenu);
        if (gesture.Modifiers.HasFlag(HotKeyModifiers.Shift)) modifiers.Add(VkShift);
        // The arrows, Insert, Delete and the keys round them, or they'd be the number pad's
        var extended = gesture.Key is >= 0x21 and <= 0x28 or 0x2D or 0x2E or 0x6F ? ExtendedKey : 0;
        Input[] inputs =
        [
            .. modifiers.Select(m => Input.Of(m, 0)),
            Input.Of((ushort)gesture.Key, extended),
            Input.Of((ushort)gesture.Key, extended | KeyUp),
            .. Enumerable.Reverse(modifiers).Select(m => Input.Of(m, KeyUp)),
        ];
        return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>()) == inputs.Length;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Input
    {
        public uint Type;
        public InputUnion Data;

        public static Input Of(ushort key, uint flags) => new() { Type = InputKeyboard, Data = new() { Keyboard = new() { Key = key, Flags = flags } } };
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public MouseInput Mouse; // never sent, but it gives INPUT its size
        [FieldOffset(0)] public KeyboardInput Keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput
    {
        public int X, Y;
        public uint MouseData, Flags, Time;
        public IntPtr ExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KeyboardInput
    {
        public ushort Key, Scan;
        public uint Flags, Time;
        public IntPtr ExtraInfo;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, Input[] inputs, int size);
}
