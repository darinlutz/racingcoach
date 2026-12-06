namespace RacingCoach.Collector;

/// <summary>A button on a game controller (a wheel, button box or pedals), picked for Driver Radio's push to talk: the
/// controller by its USB vendor and product IDs (its place in Windows' list can change), and the button's number from 1.</summary>
internal sealed record WheelButton(int VendorId, int ProductId, int Button, string Controller)
{
    public override string ToString() => $"{Controller}, button {Button}";
}

/// <summary>
/// Reads game controller buttons straight from Windows' HID driver, the way Brake Practice reads the pedals
/// (<see cref="PedalDevice"/>), shared, so iRacing keeps them too: every button of every joystick, gamepad or button
/// box (wheels and button plates that call themselves simulation or game controls devices too). While picking, every
/// controller is open; otherwise only the push to talk button's, opened again (at most every
/// 2 s) when it isn't connected. No polling of its own; callers ask as often as they need.
/// </summary>
internal static class WheelButtons
{
    private static readonly TimeSpan RescanEvery = TimeSpan.FromSeconds(2);
    private static readonly object Lock = new();
    private static List<PedalDevice> _devices = [];
    private static DateTime _scannedAt = DateTime.MinValue;
    // While picking: each controller's buttons seen up since picking began (only a button seen up and then down counts
    // as pressed, so one held all along, or a switch that's always on, never is)
    private static Dictionary<PedalDevice, HashSet<int>>? _seenUp;

    /// <summary>Whether the button is held down; false when its controller isn't connected.</summary>
    public static bool IsDown(WheelButton button)
    {
        bool Matches(PedalDevice d) => d.VendorId == button.VendorId && d.ProductId == button.ProductId;
        lock (Lock)
        {
            if (_seenUp is not null)
                return _devices.Any(d => Matches(d) && d.IsButtonDown(button.Button));
            Close(d => !d.Connected || !Matches(d));
            if (!_devices.Any(Matches) && DateTime.UtcNow - _scannedAt >= RescanEvery)
            {
                Open();
                Close(d => !Matches(d));
            }
            return _devices.Any(d => Matches(d) && d.IsButtonDown(button.Button));
        }
    }

    /// <summary>Starts picking: opens every connected controller and answers them (name and button count), for the
    /// activity log.</summary>
    public static IReadOnlyList<(string Name, int Buttons)> StartPicking()
    {
        lock (Lock)
        {
            Close(_ => true);
            Open();
            _seenUp = _devices.ToDictionary(d => d, _ => new HashSet<int>());
            return _devices.Select(d => (d.Name, d.ButtonCount)).ToList();
        }
    }

    /// <summary>While picking, the first button pressed since picking began, or null. Call it often (every 20 ms or
    /// so): a button counts once it has been seen up and then down.</summary>
    public static WheelButton? NewlyPressed()
    {
        lock (Lock)
        {
            if (_seenUp is null)
                return null;
            foreach (var device in _devices)
            {
                if (!device.HasReport || !_seenUp.TryGetValue(device, out var up))
                    continue;
                var held = device.ButtonsDown().ToHashSet();
                foreach (var button in held)
                {
                    if (up.Contains(button))
                        return new WheelButton(device.VendorId, device.ProductId, button, device.Name);
                }
                for (var b = 1; b <= device.MaxButtonNumber; b++)
                {
                    if (!held.Contains(b))
                        up.Add(b);
                }
            }
            return null;
        }
    }

    /// <summary>Done picking: closes every controller but the button's (all of them without one).</summary>
    public static void Keep(WheelButton? button)
    {
        lock (Lock)
        {
            _seenUp = null;
            Close(d => button is null || d.VendorId != button.VendorId || d.ProductId != button.ProductId);
        }
    }

    private static void Open()
    {
        _devices = PedalDevice.FindAll(buttons: true);
        foreach (var device in _devices)
            device.Start();
        _scannedAt = DateTime.UtcNow;
    }

    private static void Close(Func<PedalDevice, bool> which)
    {
        foreach (var device in _devices.Where(which).ToList())
        {
            device.Dispose();
            _devices.Remove(device);
        }
    }
}
