using System.Text.Json;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector.Core.Tests;

public class AdjusterHotKeysTests
{
    private const int FirstId = 100;

    // Windows' rules: one owner per set of keys, whichever app it is
    private sealed class FakeWindows : IHotKeyPlatform
    {
        public readonly HashSet<string> OtherApps = [];
        public readonly Dictionary<int, HotKeyGesture> Held = [];
        public int Registrations;

        public HotKeyStatus Register(int id, HotKeyGesture gesture)
        {
            Registrations++;
            if (OtherApps.Contains(gesture.ToString()) || Held.ContainsValue(gesture))
                return HotKeyStatus.InUse;
            if (gesture.IsReserved)
                return HotKeyStatus.Failed;
            Assert.DoesNotContain(id, Held.Keys);
            Held[id] = gesture;
            return HotKeyStatus.Registered;
        }

        public void Unregister(int id) => Assert.True(Held.Remove(id));

        /// <summary>The hotkey ID Windows would report for the keys, or null when no one has them.</summary>
        public int? Press(string keys) => Held.Where(h => h.Value == Keys(keys)).Select(h => (int?)h.Key).FirstOrDefault();
    }

    private readonly FakeWindows _windows = new();
    private readonly List<(string Text, bool Error)> _log = [];

    private static HotKeyGesture Keys(string text) => HotKeyGesture.TryParse(text, out var gesture) ? gesture : throw new ArgumentException(text);

    private AdjusterHotKeys Make(TelemetryAdjusterSettings? settings = null) =>
        new(_windows, (text, error) => _log.Add((text, error)), FirstId, settings ?? new(), [Keys("Ctrl+Alt+Shift+E")]);

    private AdjusterAction? Pressed(AdjusterHotKeys hotKeys, string keys) => _windows.Press(keys) is { } id ? hotKeys.ActionFor(id) : null;

    [Theory]
    [InlineData("F13")]
    [InlineData("Ctrl+Alt+Shift+C")]
    [InlineData("Ctrl+Num7")]
    [InlineData("Alt+PageUp")]
    [InlineData("Shift+F24")]
    [InlineData("Ctrl+NumPlus")]
    public void Keys_read_back_as_written(string text) => Assert.Equal(text, Keys(text).ToString());

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("F25")]
    [InlineData("Ctrl+")]
    [InlineData("Win+C")]
    [InlineData("Ctrl")]
    [InlineData("7+C")]
    public void What_isnt_keys_isnt_read(string? text) => Assert.False(HotKeyGesture.TryParse(text, out _));

    [Fact]
    public void The_encoders_hotkeys_wait_for_the_switch_and_there_are_no_others()
    {
        var hotKeys = Make();
        hotKeys.Register();
        Assert.Empty(_windows.Held);
        Assert.Null(Pressed(hotKeys, "F13"));
        Assert.Equal(HotKeyStatus.Off, hotKeys.StatusOf(AdjusterAction.Increase));

        hotKeys.SetRotaryEnabled(true);
        Assert.Equal(AdjusterAction.Increase, Pressed(hotKeys, "F13"));
        Assert.Equal(AdjusterAction.Decrease, Pressed(hotKeys, "F14"));
        Assert.Equal(AdjusterAction.Reset, Pressed(hotKeys, "F15"));
        Assert.Contains(_log, l => l.Text == "[TelemetryAdjuster] Increase hotkey registered: F13");
        Assert.Contains(_log, l => l.Text == "[TelemetryAdjuster] Rotary controls enabled");
        Assert.Equal(3, _windows.Held.Count);

        hotKeys.SetRotaryEnabled(false);
        Assert.Empty(_windows.Held);
        // One pressed just before the switch went off still arrives, and does nothing
        Assert.Null(hotKeys.ActionFor(FirstId + (int)AdjusterAction.Increase));
        Assert.Null(hotKeys.ActionFor(FirstId - 1));
        Assert.Null(hotKeys.ActionFor(FirstId + 3));
    }

    [Fact]
    public void New_keys_replace_the_old_ones()
    {
        var hotKeys = Make(new() { RotaryEnabled = true });
        hotKeys.Register();
        Assert.Equal(HotKeyAssignment.Assigned, hotKeys.Assign(AdjusterAction.Increase, Keys("F16")));
        Assert.Null(Pressed(hotKeys, "F13"));
        Assert.Equal(AdjusterAction.Increase, Pressed(hotKeys, "F16"));
        Assert.Equal(3, _windows.Held.Count);

        Assert.Equal(HotKeyAssignment.Assigned, hotKeys.Assign(AdjusterAction.Increase, null));
        Assert.Equal(HotKeyStatus.Unassigned, hotKeys.StatusOf(AdjusterAction.Increase));
        Assert.Equal(2, _windows.Held.Count);
        // And F16 is free for another
        Assert.Equal(HotKeyAssignment.Assigned, hotKeys.Assign(AdjusterAction.Reset, Keys("F16")));
    }

    [Fact]
    public void Keys_another_action_has_are_refused_with_its_name()
    {
        var hotKeys = Make(new() { RotaryEnabled = true });
        hotKeys.Register();
        Assert.Equal(HotKeyAssignment.Duplicate, hotKeys.Assign(AdjusterAction.Decrease, Keys("F13")));
        Assert.Equal("F14", hotKeys.GestureOf(AdjusterAction.Decrease).ToString());
        Assert.Equal(AdjusterAction.Decrease, Pressed(hotKeys, "F14"));
    }

    [Theory]
    [InlineData("F12", HotKeyAssignment.Reserved)]
    [InlineData("Ctrl+Alt+Shift+E", HotKeyAssignment.Reserved)]
    [InlineData("C", HotKeyAssignment.NeedsModifier)]
    [InlineData("Shift+C", HotKeyAssignment.NeedsModifier)]
    [InlineData("F14", HotKeyAssignment.Duplicate)]
    [InlineData("F20", HotKeyAssignment.InUse)]
    public void Keys_that_cant_be_had_leave_the_ones_before(string keys, HotKeyAssignment expected)
    {
        _windows.OtherApps.Add("F20");
        var hotKeys = Make(new() { RotaryEnabled = true });
        hotKeys.Register();
        Assert.Equal(expected, hotKeys.Assign(AdjusterAction.Increase, Keys(keys)));
        Assert.Equal(AdjusterAction.Increase, Pressed(hotKeys, "F13"));
        Assert.Equal(HotKeyAssignment.NotSupported, hotKeys.Assign(AdjusterAction.Increase, new(HotKeyModifiers.Ctrl, 0x5B)));
    }

    [Fact]
    public void A_hotkey_another_app_has_says_so_and_the_rest_still_work()
    {
        _windows.OtherApps.Add("F13");
        var hotKeys = Make(new() { RotaryEnabled = true });
        hotKeys.Register();
        Assert.Equal(HotKeyStatus.InUse, hotKeys.StatusOf(AdjusterAction.Increase));
        Assert.Equal(HotKeyStatus.Registered, hotKeys.StatusOf(AdjusterAction.Decrease));
        Assert.Contains(_log, l => l.Error && l.Text.Contains("Increase hotkey not registered: F13"));

        // Free again: the next registration has it
        _windows.OtherApps.Clear();
        hotKeys.Unregister();
        Assert.Empty(_windows.Held);
        hotKeys.Register();
        Assert.Equal(AdjusterAction.Increase, Pressed(hotKeys, "F13"));
    }

    [Fact]
    public void A_conflict_shows_while_the_encoder_is_still_off_and_nothing_stays_registered()
    {
        _windows.OtherApps.Add("F20");
        var hotKeys = Make();
        hotKeys.Register();
        Assert.Equal(HotKeyAssignment.InUse, hotKeys.Assign(AdjusterAction.Increase, Keys("F20")));
        Assert.Equal(HotKeyAssignment.Assigned, hotKeys.Assign(AdjusterAction.Increase, Keys("F21")));
        Assert.Empty(_windows.Held);
        Assert.Equal(HotKeyStatus.Off, hotKeys.StatusOf(AdjusterAction.Increase));
    }

    [Fact]
    public void Only_what_the_driver_changed_is_saved_and_a_restart_has_it_again()
    {
        var hotKeys = Make();
        hotKeys.Register();
        hotKeys.SetRotaryEnabled(true);
        hotKeys.Assign(AdjusterAction.Increase, Keys("Ctrl+Alt+Shift+Up"));
        hotKeys.Assign(AdjusterAction.Reset, null);
        var settings = new TelemetryAdjusterSettings { Startup = "last", LastProfile = "Push" };
        hotKeys.Save(settings);
        var json = JsonSerializer.Serialize(settings);
        Assert.Equal(2, settings.HotKeys!.Count);
        hotKeys.Unregister();

        var again = Make(JsonSerializer.Deserialize<TelemetryAdjusterSettings>(json)!);
        again.Register();
        Assert.True(again.RotaryEnabled);
        Assert.Equal(AdjusterAction.Increase, Pressed(again, "Ctrl+Alt+Shift+Up"));
        Assert.Equal(HotKeyStatus.Unassigned, again.StatusOf(AdjusterAction.Reset));
        Assert.Equal(AdjusterAction.Decrease, Pressed(again, "F14"));
        Assert.Equal(("last", "Push"), (settings.Startup, settings.LastProfile));
    }

    [Fact]
    public void Saved_keys_that_make_no_sense_fall_back_and_say_so()
    {
        var hotKeys = Make(new() { RotaryEnabled = true, HotKeys = new() { ["increase"] = "Banana", ["decrease"] = "F12", ["reset"] = null, ["unknown"] = "F1" } });
        hotKeys.Register();
        Assert.Equal(AdjusterAction.Increase, Pressed(hotKeys, "F13"));
        Assert.Equal(AdjusterAction.Decrease, Pressed(hotKeys, "F14"));
        Assert.Equal(AdjusterAction.Reset, Pressed(hotKeys, "F15"));
        Assert.Equal(2, _log.Count(l => l.Error));
    }

    /// <summary>1.154.0's direct hotkeys, in a file of the driver's: no longer read, and gone with the next save.</summary>
    [Fact]
    public void The_hotkeys_there_used_to_be_are_ignored()
    {
        var settings = new TelemetryAdjusterSettings { RotaryEnabled = true, HotKeys = new() { ["selectCold"] = "F13", ["increase"] = "F16" } };
        var hotKeys = Make(settings);
        hotKeys.Register();
        Assert.Equal(AdjusterAction.Increase, Pressed(hotKeys, "F16"));
        Assert.Null(_windows.Press("F13"));
        Assert.DoesNotContain(_log, l => l.Error);
        hotKeys.Save(settings);
        Assert.Equal(["increase"], settings.HotKeys!.Keys);
    }

    [Fact]
    public void Two_saved_with_the_same_keys_register_once()
    {
        var hotKeys = Make(new() { RotaryEnabled = true, HotKeys = new() { ["decrease"] = "F13" } });
        hotKeys.Register();
        Assert.Equal(AdjusterAction.Increase, Pressed(hotKeys, "F13"));
        Assert.Equal(HotKeyStatus.Duplicate, hotKeys.StatusOf(AdjusterAction.Decrease));
        Assert.Equal(AdjusterAction.Increase, hotKeys.DuplicateOf(AdjusterAction.Decrease));
    }

    [Fact]
    public void Registering_again_changes_nothing()
    {
        var hotKeys = Make();
        hotKeys.Register();
        var (registrations, lines) = (_windows.Registrations, _log.Count);
        hotKeys.Register();
        Assert.Equal((registrations, lines), (_windows.Registrations, _log.Count));
    }
}
