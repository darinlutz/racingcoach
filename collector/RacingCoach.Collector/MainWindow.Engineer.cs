using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

// The Live Racing tab's Connect to Live Engineer button and Push To Talk / Open Mic switch (DriverRadio.Connected,
// DriverRadio.OpenMic), and the global shortcuts, which work from anywhere, iRacing in front included, so they can be
// put on Elgato Stream Deck keys (its Hotkey action): Ctrl+Alt+Shift+E presses that button, and Ctrl+Alt+Shift+C,
// W, T, P and F are Target Telemetry's Cold, Warm, Target, Push and Push+.
public partial class MainWindow
{
    private const int EngineerHotKeyId = 0x5243; // "RC"
    private const int ColdHotKeyId = 0x5244, WarmHotKeyId = 0x5245, TargetHotKeyId = 0x5246, PushHotKeyId = 0x5247,
        PushPlusHotKeyId = 0x5248;
    private const int WmHotKey = 0x0312;
    private const uint ModAlt = 0x0001, ModControl = 0x0002, ModShift = 0x0004, ModNoRepeat = 0x4000;
    private const uint VkC = 0x43, VkE = 0x45, VkF = 0x46, VkP = 0x50, VkT = 0x54, VkW = 0x57;
    /// <summary>The shortcut as people read it, in the log and the button's tooltip.</summary>
    internal const string EngineerHotKeyText = "Ctrl+Alt+Shift+E";
    private HwndSource? _hotKeySource;

    private void RegisterHotKeys()
    {
        var handle = new WindowInteropHelper(this).Handle;
        _hotKeySource = HwndSource.FromHwnd(handle);
        _hotKeySource?.AddHook(HotKeyHook);
        Register(EngineerHotKeyId, VkE, EngineerHotKeyText, "Live Engineer", "connects and disconnects it from anywhere");
        Register(ColdHotKeyId, VkC, "Ctrl+Alt+Shift+C", "Cold Target Lap", "loads it from anywhere");
        Register(WarmHotKeyId, VkW, "Ctrl+Alt+Shift+W", "Warm Target Lap", "loads it from anywhere");
        Register(TargetHotKeyId, VkT, "Ctrl+Alt+Shift+T", "Target Lap as driven", "loads it from anywhere");
        Register(PushHotKeyId, VkP, "Ctrl+Alt+Shift+P", "Push Target Lap", "loads it from anywhere");
        Register(PushPlusHotKeyId, VkF, "Ctrl+Alt+Shift+F", "Push+ Target Lap", "loads it from anywhere");

        void Register(int id, uint key, string shortcut, string what, string does)
        {
            if (RegisterHotKey(handle, id, ModControl | ModAlt | ModShift | ModNoRepeat, key))
                ActivityLog.Shared.Write($"{what}: {shortcut} {does}.");
            else
                ActivityLog.Shared.Write($"{what}: the shortcut {shortcut} couldn't be registered (another app has it).", true);
        }
    }

    private void UnregisterHotKeys()
    {
        _hotKeySource?.RemoveHook(HotKeyHook);
        var handle = new WindowInteropHelper(this).Handle;
        foreach (var id in (int[])[EngineerHotKeyId, ColdHotKeyId, WarmHotKeyId, TargetHotKeyId, PushHotKeyId, PushPlusHotKeyId])
            UnregisterHotKey(handle, id);
    }

    private IntPtr HotKeyHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg != WmHotKey)
            return IntPtr.Zero;
        switch (wParam.ToInt32())
        {
            case EngineerHotKeyId: ToggleEngineer(); break;
            case ColdHotKeyId: _engine.AdjustTarget(TargetLapAdjustment.Cold); break;
            case WarmHotKeyId: _engine.AdjustTarget(TargetLapAdjustment.Warm); break;
            case TargetHotKeyId: _engine.AdjustTarget(TargetLapAdjustment.Target); break;
            case PushHotKeyId: _engine.AdjustTarget(TargetLapAdjustment.Push); break;
            case PushPlusHotKeyId: _engine.AdjustTarget(TargetLapAdjustment.PushPlus); break;
            default: return IntPtr.Zero;
        }
        handled = true;
        return IntPtr.Zero;
    }

    private void EngineerButton_Click(object sender, RoutedEventArgs e) => ToggleEngineer();

    private void ToggleEngineer()
    {
        _engine.Radio.Connected = !_engine.Radio.Connected;
        RefreshEngineer();
    }

    private void OpenMicSwitch_Changed(object sender, RoutedEventArgs e)
    {
        var open = OpenMicSwitch.IsChecked == true;
        _engine.Radio.OpenMic = open;
        PushToTalkText.Foreground = open ? Muted : Fg;
        OpenMicText.Foreground = open ? Fg : Muted;
    }

    // The button's words and color, and the switch, as the radio has them (Open Mic can turn itself off)
    private void RefreshEngineer()
    {
        var connected = _engine.Radio.Connected;
        EngineerButton.Content = T(connected ? "main.engineerDisconnect" : "main.engineerConnect");
        // Disconnected, the button asks to be pressed (the brand red); connected, it's a plain button beside a green border
        EngineerButton.Background = (System.Windows.Media.Brush)FindResource(connected ? "CardBrush" : "PrimaryBrush");
        EngineerButton.BorderBrush = (System.Windows.Media.Brush)FindResource(connected ? "GreenBrush" : "PrimaryBrush");
        EngineerButton.Foreground = connected ? Fg : System.Windows.Media.Brushes.White;
        if (OpenMicSwitch.IsChecked != _engine.Radio.OpenMic)
            OpenMicSwitch.IsChecked = _engine.Radio.OpenMic;
        OpenMicSwitch.IsEnabled = connected;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
}
