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
            LiveRacing.AdjustmentPayload(new(4, TargetLapAdjustment.PushPlus, TargetLapAdjustment.PushPlus2, AdjustmentSource.RotaryEncoder, at))))!;
        Assert.Equal("telemetryAdjustmentChanged", (string?)json["event"]);
        Assert.Equal(("Push +", "Push + 2", 9), ((string?)json["previousProfile"], (string?)json["currentProfile"], (int)json["profileIndex"]!));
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
        Until(() => window.AdjustPlace.Text == "6 / 10", "it starts in Target");
        Picture(window, pictures, "target");

        // Off until the switch: F13 does nothing
        Assert.False(window.TestClockwise.IsEnabled);
        Press("F13");
        Wait(300);
        Assert.Equal("6 / 10", window.AdjustPlace.Text);

        window.RotarySwitch.IsChecked = true;
        Assert.True(window.TestClockwise.IsEnabled, "F13 isn't registered");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Press("F13");
        Until(() => window.AdjustPlace.Text == "7 / 10", "clockwise");
        output.WriteLine($"F13 to the profile on the window: {clock.ElapsedMilliseconds} ms");
        for (var i = 0; i < 20; i++)
            Press("F13");
        Until(() => window.AdjustPlace.Text == "10 / 10", "it stops at Push + 2");
        Wait(300);
        Assert.Equal("10 / 10", window.AdjustPlace.Text);
        Assert.False(window.AdjustUp.IsEnabled);
        window.GuideToggle.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Wait(200);
        Picture(window, pictures, "push-plus");

        // Every detent counts: three back is Push 1, and quick turns both ways end where they began
        Press("F14"); Press("F14"); Press("F14");
        Until(() => window.AdjustPlace.Text == "7 / 10", "three counter-clockwise");
        for (var i = 0; i < 25; i++) { Press("F13"); Press("F14"); }
        Wait(1000);
        Assert.Equal("7 / 10", window.AdjustPlace.Text);
        for (var i = 0; i < 20; i++)
            Press("F14");
        Until(() => window.AdjustPlace.Text == "1 / 10", "it stops at Wet");
        Assert.False(window.AdjustDown.IsEnabled);

        // The window's segments and buttons, then the encoder from there; the push button
        window.AdjustSegments.Children[7].RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Until(() => window.AdjustPlace.Text == "8 / 10", "Push 2 picked on the card");
        window.TestClockwise.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Until(() => window.AdjustPlace.Text == "9 / 10", "Test Clockwise");
        window.AdjustDown.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent));
        Until(() => window.AdjustPlace.Text == "8 / 10", "the window's -");
        Press("F15");
        Until(() => window.AdjustPlace.Text == "6 / 10", "reset");

        Overlay(window, pictures);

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

    // Target Telemetry's note of each profile, the coach's words giving way to a new one for half a second, and the incident
    // flash against the darkest shade of braking too hard
    private void Overlay(MainWindow window, string pictures)
    {
        var overlay = new TargetTelemetryWindow(window.Engine, null);
        overlay.Show();
        foreach (var note in new[] { "Wet (-25)", "Cold 1 (-20)", "Cold 2 (-15)", "Warm 1 (-10)", "Warm 2 (-5)", "Target", "Push 1 (+5)", "Push 2 (+10)", "Push + (+15)", "Push + 2 (+20)" })
        {
            window.Engine.Adjuster.Select((TargetLapAdjustment)_note++, AdjustmentSource.CollectorUI);
            Until(() => overlay.CoachText.Text == note, note);
            Picture(overlay, pictures, $"overlay-{_note}");
        }

        Wait(700);
        window.Engine.Coach.Show("Brake 10 ft later");
        Until(() => overlay.CoachText.Text == "Brake 10 ft later", "the coach's words");
        Press("F14");
        Until(() => overlay.CoachText.Text == "Push + (+15)", "the new profile over them");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Until(() => overlay.CoachText.Text == "Brake 10 ft later", "the coach's words again");
        output.WriteLine($"The new profile showed for {clock.ElapsedMilliseconds} ms");
        Assert.InRange(clock.ElapsedMilliseconds, 350, 900);

        overlay.FlashIncident();
        Until(() => overlay.IncidentFlashLayer.Opacity > 0, "the incident flash");
        Assert.Equal(0.65, overlay.IncidentFlashLayer.Opacity, 3);
        Picture(overlay, pictures, "overlay-incident");
        Until(() => overlay.IncidentFlashLayer.Opacity == 0, "the flash goes off");
        overlay.Close();
        window.Engine.Adjuster.Reset();
        Until(() => window.AdjustPlace.Text == "6 / 10", "Target again");
    }

    private int _note;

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
        var timer = new DispatcherTimer(DispatcherPriority.Send) { Interval = TimeSpan.FromMilliseconds(milliseconds) };
        timer.Tick += (_, _) => { timer.Stop(); frame.Continue = false; };
        timer.Start();
        Dispatcher.PushFrame(frame);
    }

    private static void Picture(MainWindow window, string folder, string name)
    {
        window.UpdateLayout();
        // The card whole, scrolled off the window or not
        Picture(window.AdjustCard, window.Background, folder, name);
    }

    private static void Picture(TargetTelemetryWindow overlay, string folder, string name)
    {
        overlay.UpdateLayout();
        Picture((FrameworkElement)overlay.Content, Brushes.DimGray, folder, name);
    }

    private static void Picture(FrameworkElement card, Brush background, string folder, string name)
    {
        var bitmap = new RenderTargetBitmap((int)card.ActualWidth * 3 / 2, (int)card.ActualHeight * 3 / 2, 144, 144, PixelFormats.Pbgra32);
        var visual = new DrawingVisual();
        using (var draw = visual.RenderOpen())
        {
            var area = new Rect(0, 0, card.ActualWidth, card.ActualHeight);
            draw.DrawRectangle(background, null, area);
            draw.DrawRectangle(new VisualBrush(card) { Stretch = Stretch.None }, null, area);
        }
        bitmap.Render(visual);
        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var file = File.Create(Path.Combine(folder, name + ".png"));
        encoder.Save(file);
    }
}
