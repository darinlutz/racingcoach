using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using RacingCoach.Collector.Simulators;
using Xunit.Abstractions;

namespace RacingCoach.Collector.Tests;

public sealed class TelemetryAdjusterWindowTests(ITestOutputHelper output)
{
    /// <summary>The live update's part, as the site's liveUpdateSchema reads it.</summary>
    [Fact]
    public void The_live_update_carries_the_change()
    {
        var at = new DateTimeOffset(2027, 1, 1, 7, 30, 0, 250, TimeSpan.FromHours(-5));
        var json = JsonNode.Parse(System.Text.Json.JsonSerializer.Serialize(
            LiveRacing.AdjustmentPayload(new(4, TargetLapAdjustment.Push, TargetLapAdjustment.PushPlus, AdjustmentSource.RotaryEncoder, at))))!;
        Assert.Equal("telemetryAdjustmentChanged", (string?)json["event"]);
        Assert.Equal(("Push", "Push Plus", 4), ((string?)json["previousProfile"], (string?)json["currentProfile"], (int)json["profileIndex"]!));
        Assert.Equal(("rotaryEncoder", "increase", 4L), ((string?)json["source"], (string?)json["direction"], (long)json["sequence"]!));
        Assert.Equal("2027-01-01T12:30:00.250Z", (string?)json["timestamp"]);
        Assert.Null(LiveRacing.AdjustmentPayload(null));
    }

    /// <summary>
    /// The collector's real window on real Windows: its hotkeys registered, F13 and F14 pressed as SimHub's Keyboard
    /// Emulator presses them, and the card following. It writes collector.json and presses keys, so only where
    /// COLLECTOR_WINDOW_TEST says it may (.github/workflows/collector-window.yml), which also keeps its pictures.
    /// </summary>
    [Fact]
    public void Turning_the_encoder_changes_the_profile()
    {
        if (Environment.GetEnvironmentVariable("COLLECTOR_WINDOW_TEST") is not { Length: > 0 } pictures)
            return;
        Directory.CreateDirectory(pictures);
        Exception? failed = null;
        var thread = new Thread(() =>
        {
            try { Run(pictures); }
            catch (Exception e) { failed = e; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        Assert.True(thread.Join(TimeSpan.FromMinutes(3)), "the window hung");
        if (failed is not null)
            throw new Xunit.Sdk.XunitException(failed.ToString());
    }

    private void Run(string pictures)
    {
        _ = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        // ams2 has no adapter, so nothing waits for a simulator
        var options = new CollectorOptions(null, 1, false, true, false, null, true, "ams2");
        var window = new MainWindow(options) { Width = 1200, Height = 1500 };
        window.Show();
        window.OverlaysTab.IsChecked = true;
        Until(() => window.AdjustPlace.Text == "3 / 5", "it starts in Target");
        Picture(window, pictures, "target");

        // Off until the switch: F13 does nothing
        Assert.False(window.TestClockwise.IsEnabled);
        Press("F13");
        Wait(300);
        Assert.Equal("3 / 5", window.AdjustPlace.Text);

        window.RotarySwitch.IsChecked = true;
        Assert.True(window.TestClockwise.IsEnabled, "F13 isn't registered");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Press("F13");
        Until(() => window.AdjustPlace.Text == "4 / 5", "clockwise");
        output.WriteLine($"F13 to the profile on the window: {clock.ElapsedMilliseconds} ms");
        for (var i = 0; i < 20; i++)
            Press("F13");
        Until(() => window.AdjustPlace.Text == "5 / 5", "it stops at Push+");
        Wait(300);
        Assert.Equal("5 / 5", window.AdjustPlace.Text);
        Assert.False(window.AdjustUp.IsEnabled);
        window.GuideToggle.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Wait(200);
        Picture(window, pictures, "push-plus");

        // Every detent counts: three back is Warm, and quick turns both ways end where they began
        Press("F14"); Press("F14"); Press("F14");
        Until(() => window.AdjustPlace.Text == "2 / 5", "three counter-clockwise");
        for (var i = 0; i < 25; i++) { Press("F13"); Press("F14"); }
        Wait(1000);
        Assert.Equal("2 / 5", window.AdjustPlace.Text);
        for (var i = 0; i < 20; i++)
            Press("F14");
        Until(() => window.AdjustPlace.Text == "1 / 5", "it stops at Cold");
        Assert.False(window.AdjustDown.IsEnabled);

        // A direct hotkey, then the encoder from there; the window's button; the push button
        Press("Ctrl+Alt+Shift+P");
        Until(() => window.AdjustPlace.Text == "4 / 5", "Push picked directly");
        window.TestClockwise.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Until(() => window.AdjustPlace.Text == "5 / 5", "Test Clockwise");
        window.AdjustDown.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Until(() => window.AdjustPlace.Text == "4 / 5", "the window's -");
        Press("F15");
        Until(() => window.AdjustPlace.Text == "3 / 5", "reset");

        Wait(800); // the last profile is saved
        var saved = CollectorSettings.Load().TelemetryAdjuster!;
        Assert.True(saved.RotaryEnabled);
        Assert.Equal("Target", saved.LastProfile);

        // Taken by the collector while it's open, and given back when it closes
        var other = new WindowsHotKeys(() => IntPtr.Zero);
        Assert.Equal(HotKeyStatus.InUse, other.Register(1, Keys("F13")));
        window.Close();
        Until(() => other.Register(1, Keys("F13")) == HotKeyStatus.Registered, "F13 is free after closing");
        other.Unregister(1);
    }

    private static HotKeyGesture Keys(string text) => HotKeyGesture.TryParse(text, out var gesture) ? gesture : throw new ArgumentException(text);

    private static void Press(string keys) => Assert.True(WindowsHotKeys.Press(Keys(keys)), $"Windows didn't take {keys} ({Marshal.GetLastPInvokeError()})");

    private static void Until(Func<bool> done, string what)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (!done())
        {
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10), $"never happened: {what}");
            Wait(5);
        }
    }

    // Lets the window work for a while
    private static void Wait(int milliseconds)
    {
        var frame = new DispatcherFrame();
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(milliseconds) };
        timer.Tick += (_, _) => { timer.Stop(); frame.Continue = false; };
        timer.Start();
        Dispatcher.PushFrame(frame);
    }

    private static void Picture(MainWindow window, string folder, string name)
    {
        window.UpdateLayout();
        // The card whole, scrolled off the window or not
        var card = window.AdjustCard;
        var bitmap = new RenderTargetBitmap((int)card.ActualWidth * 3 / 2, (int)card.ActualHeight * 3 / 2, 144, 144, PixelFormats.Pbgra32);
        var visual = new DrawingVisual();
        using (var draw = visual.RenderOpen())
        {
            var area = new Rect(0, 0, card.ActualWidth, card.ActualHeight);
            draw.DrawRectangle(window.Background, null, area);
            draw.DrawRectangle(new VisualBrush(card) { Stretch = Stretch.None }, null, area);
        }
        bitmap.Render(visual);
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var file = File.Create(Path.Combine(folder, name + ".png"));
        encoder.Save(file);
    }
}
