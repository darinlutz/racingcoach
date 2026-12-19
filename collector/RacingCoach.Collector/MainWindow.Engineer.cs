using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace RacingCoach.Collector;

// The Live Racing tab's Connect to Live Engineer button and Push To Talk / Open Mic switch (DriverRadio.Connected,
// DriverRadio.OpenMic), and the global shortcut that presses the button from anywhere, iRacing in front included, so
// it can be put on an Elgato Stream Deck key (its Hotkey action): Ctrl+Alt+Shift+E.
public partial class MainWindow
{
    private const int EngineerHotKeyId = 0x5243; // "RC"
    private const int WmHotKey = 0x0312;
    private const uint ModAlt = 0x0001, ModControl = 0x0002, ModShift = 0x0004, ModNoRepeat = 0x4000;
    private const uint VkE = 0x45;
    /// <summary>The shortcut as people read it, in the log and the button's tooltip.</summary>
    internal const string EngineerHotKeyText = "Ctrl+Alt+Shift+E";
    private HwndSource? _hotKeySource;

    private void RegisterEngineerHotKey()
    {
        var handle = new WindowInteropHelper(this).Handle;
        _hotKeySource = HwndSource.FromHwnd(handle);
        _hotKeySource?.AddHook(HotKeyHook);
        if (RegisterHotKey(handle, EngineerHotKeyId, ModControl | ModAlt | ModShift | ModNoRepeat, VkE))
            ActivityLog.Shared.Write($"Live Engineer: {EngineerHotKeyText} connects and disconnects it from anywhere.");
        else
            ActivityLog.Shared.Write($"Live Engineer: the shortcut {EngineerHotKeyText} couldn't be registered (another app has it).", true);
    }

    private void UnregisterEngineerHotKey()
    {
        _hotKeySource?.RemoveHook(HotKeyHook);
        UnregisterHotKey(new WindowInteropHelper(this).Handle, EngineerHotKeyId);
    }

    private IntPtr HotKeyHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == WmHotKey && wParam.ToInt32() == EngineerHotKeyId)
        {
            ToggleEngineer();
            handled = true;
        }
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
