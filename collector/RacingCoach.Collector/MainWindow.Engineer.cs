using System.Windows;
using System.Windows.Interop;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

// The Live Racing tab's Connect to Live Engineer button and Push To Talk / Open Mic switch (DriverRadio.Connected,
// DriverRadio.OpenMic), and the window's global shortcuts, which work from anywhere, iRacing in front included, so they can
// be put on Elgato Stream Deck keys (its Hotkey action): Ctrl+Alt+Shift+E presses that button, and the rest are the
// telemetry adjustment's (MainWindow.TelemetryAdjuster.cs).
public partial class MainWindow
{
    private const int EngineerHotKeyId = 0x5243; // "RC"
    private const int WmHotKey = 0x0312;
    private const uint VkE = 0x45;
    private HwndSource? _hotKeySource;
    private bool _engineerKeyLogged;

    private void RegisterHotKeys()
    {
        _hotKeySource = HwndSource.FromHwnd(new WindowInteropHelper(this).Handle);
        _hotKeySource?.AddHook(HotKeyHook);
        RegisterKeys();
        RefreshAdjuster();
    }

    private void UnregisterHotKeys()
    {
        _hotKeySource?.RemoveHook(HotKeyHook);
        UnregisterKeys();
    }

    private void RegisterKeys()
    {
        var registered = new WindowsHotKeys(this).Register(EngineerHotKeyId, EngineerGesture) == HotKeyStatus.Registered;
        if (!_engineerKeyLogged)
        {
            _engineerKeyLogged = true;
            if (registered)
                ActivityLog.Shared.Write($"Live Engineer: {EngineerGesture} connects and disconnects it from anywhere.");
            else
                ActivityLog.Shared.Write($"Live Engineer: the shortcut {EngineerGesture} couldn't be registered (another app has it).", true);
        }
        _adjusterKeys?.Register();
    }

    private void UnregisterKeys()
    {
        new WindowsHotKeys(this).Unregister(EngineerHotKeyId);
        _adjusterKeys?.Unregister();
    }

    private IntPtr HotKeyHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg != WmHotKey)
            return IntPtr.Zero;
        if (wParam.ToInt32() == EngineerHotKeyId)
            ToggleEngineer();
        else if (!OnAdjusterHotKey(wParam.ToInt32()))
            return IntPtr.Zero;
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
}
