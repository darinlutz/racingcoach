using System.Windows;
using System.Windows.Threading;

namespace RacingCoach.Collector;

/// <summary>
/// The overlays the Manage Overlays tab lists (Target Telemetry, Rotation, Steering, Relative, Standings and Radar): which are open,
/// each one's Enabled switch, and where each was left. Launch Overlays (the main window's top right) opens every
/// enabled overlay the account may have (Rotation is for Coaches and Admins). Each overlay window is placed where it
/// was last left, as long as that's still on a screen, and its position, size and opacity are saved in collector.json
/// (<see cref="CollectorSettings.Overlays"/>) whenever it's moved, resized or changed in the tab.
/// </summary>
internal sealed class OverlayManager
{
    /// <summary>One overlay: its id in collector.json, its name and description keys (Loc), whether it's enabled until
    /// the driver says otherwise, its opacity until changed, whether the account may open it, and how to make one.</summary>
    public sealed record Kind(string Id, string NameKey, string DescriptionKey, bool EnabledByDefault, double DefaultOpacity,
        Func<bool> Allowed, Func<Window> Create);

    public const double MinOpacity = 0.3;

    private readonly Dictionary<string, Window> _open = [];
    private readonly Dictionary<string, DispatcherTimer> _saveTimers = [];

    public OverlayManager(IReadOnlyList<Kind> kinds) => Kinds = kinds;

    public IReadOnlyList<Kind> Kinds { get; }

    /// <summary>An overlay opened or closed, or its settings changed.</summary>
    public event Action? Changed;

    public bool IsOpen(string id) => _open.ContainsKey(id);

    /// <summary>The overlay's window while it's open.</summary>
    public Window? Get(string id) => _open.GetValueOrDefault(id);

    public bool AnyOpen => _open.Count > 0;

    private Kind KindOf(string id) => Kinds.First(k => k.Id == id);

    /// <summary>The overlay's saved settings, with its defaults where nothing is saved.</summary>
    public OverlayPlacement Placement(string id)
    {
        var kind = KindOf(id);
        var settings = CollectorSettings.Load();
        if (settings.Overlays.TryGetValue(id, out var saved))
            return saved;
        return new OverlayPlacement { Enabled = kind.EnabledByDefault, Opacity = kind.DefaultOpacity };
    }

    private void Save(string id, Action<OverlayPlacement> change)
    {
        var settings = CollectorSettings.Load();
        if (!settings.Overlays.TryGetValue(id, out var placement))
        {
            var kind = KindOf(id);
            placement = new OverlayPlacement { Enabled = kind.EnabledByDefault, Opacity = kind.DefaultOpacity };
            settings.Overlays[id] = placement;
        }
        change(placement);
        settings.Save();
    }

    /// <summary>Opens the overlay where it was left, or brings it to the front if it's open. False when the account
    /// may not have it.</summary>
    public bool Open(string id)
    {
        var kind = KindOf(id);
        if (!kind.Allowed())
            return false;
        if (_open.TryGetValue(id, out var existing))
        {
            existing.Activate();
            return true;
        }
        var window = kind.Create();
        var placement = Placement(id);
        window.WindowStartupLocation = WindowStartupLocation.Manual;
        if (placement.Width is > 50 and var width)
            window.Width = width;
        if (placement.Height is > 50 and var height)
            window.Height = height;
        if (placement.Left is { } left && placement.Top is { } top && OnScreen(left, top, window.Width, window.Height))
        {
            window.Left = left;
            window.Top = top;
        }
        window.Opacity = Math.Clamp(placement.Opacity ?? kind.DefaultOpacity, MinOpacity, 1);
        _open[id] = window;
        window.LocationChanged += (_, _) => SaveSoon(id, window);
        window.SizeChanged += (_, _) => SaveSoon(id, window);
        window.Closed += (_, _) =>
        {
            if (_saveTimers.Remove(id, out var timer))
            {
                timer.Stop();
                SavePosition(id, window);
            }
            _open.Remove(id);
            Changed?.Invoke();
        };
        window.Show();
        Changed?.Invoke();
        return true;
    }

    public void Close(string id)
    {
        if (_open.TryGetValue(id, out var window))
            window.Close();
    }

    public void CloseAll()
    {
        foreach (var window in _open.Values.ToList())
            window.Close();
    }

    /// <summary>Opens every enabled overlay the account may have; how many are open after.</summary>
    public int LaunchEnabled()
    {
        var opened = 0;
        foreach (var kind in Kinds)
            if (Placement(kind.Id).Enabled && Open(kind.Id))
                opened++;
        return opened;
    }

    public void SetEnabled(string id, bool enabled)
    {
        Save(id, p => p.Enabled = enabled);
        Changed?.Invoke();
    }

    public void SetOpacity(string id, double opacity)
    {
        opacity = Math.Clamp(opacity, MinOpacity, 1);
        Save(id, p => p.Opacity = opacity);
        if (_open.TryGetValue(id, out var window))
            window.Opacity = opacity;
    }

    /// <summary>Moves the overlay to a place typed in the tab (and the open window with it), if it's on a screen.</summary>
    public bool SetPosition(string id, double left, double top)
    {
        var placement = Placement(id);
        var open = _open.GetValueOrDefault(id);
        var width = open?.ActualWidth ?? placement.Width ?? 300;
        var height = open?.ActualHeight ?? placement.Height ?? 200;
        if (!OnScreen(left, top, width, height))
            return false;
        Save(id, p =>
        {
            p.Left = left;
            p.Top = top;
        });
        if (open is not null)
        {
            open.Left = left;
            open.Top = top;
        }
        return true;
    }

    /// <summary>Forgets where the overlay was left; an open one is opened again in its first place.</summary>
    public void ResetPosition(string id)
    {
        var wasOpen = _open.ContainsKey(id);
        if (wasOpen)
        {
            if (_saveTimers.Remove(id, out var timer))
                timer.Stop();
            var window = _open[id];
            _open.Remove(id);
            window.Close();
        }
        Save(id, p =>
        {
            p.Left = p.Top = p.Width = p.Height = null;
        });
        if (wasOpen)
            Open(id);
        Changed?.Invoke();
    }

    // Moving or resizing fires many events: the place is saved once it's held still for half a second
    private void SaveSoon(string id, Window window)
    {
        if (!_open.ContainsKey(id))
            return;
        if (!_saveTimers.TryGetValue(id, out var timer))
        {
            timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
            timer.Tick += (_, _) =>
            {
                timer.Stop();
                SavePosition(id, window);
                Changed?.Invoke();
            };
            _saveTimers[id] = timer;
        }
        timer.Stop();
        timer.Start();
    }

    private void SavePosition(string id, Window window)
    {
        if (window.WindowState != WindowState.Normal || double.IsNaN(window.Left) || double.IsNaN(window.Top))
            return;
        Save(id, p =>
        {
            p.Left = Math.Round(window.Left);
            p.Top = Math.Round(window.Top);
            p.Width = Math.Round(window.ActualWidth);
            p.Height = Math.Round(window.ActualHeight);
        });
    }

    /// <summary>Whether at least a 60×40 piece of the window would be on the screens (all of them together), so an
    /// overlay left on a screen that's since been unplugged opens in its first place instead.</summary>
    public static bool OnScreen(double left, double top, double width, double height)
    {
        var screen = new Rect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop,
            SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight);
        var window = new Rect(left, top, Math.Max(width, 1), Math.Max(height, 1));
        window.Intersect(screen);
        return !window.IsEmpty && window.Width >= 60 && window.Height >= 40;
    }
}
