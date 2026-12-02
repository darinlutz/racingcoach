using SVappsLAB.iRacingTelemetrySDK;

namespace RacingCoach.Collector;

/// <summary>
/// Reads the tires when the car drives into its pit stall: the end of a run. iRacing updates the tread remaining
/// (LFwearL...) and the carcass temperatures (LFtempCL...) only in the pit stall, so this is the one moment they say how
/// the run left the tires. The reading is taken once per stop, a second after the car stops in the stall (by session
/// time, so a played-back file reads the same), and only when the car drove in: a car put in the stall by getting in
/// it, or by a reset, hasn't just finished a run. No I/O; onReading gets the reading and the session number.
/// </summary>
internal sealed class PitStallTires(Action<int, TireReading> onReading)
{
    // How long after stopping in the stall the reading is taken, so iRacing has updated it
    private const double ReadAfterSeconds = 1.0;
    // The car must have been moving this recently before the stall, i.e. it drove in
    private const double DroveInWithinSeconds = 15.0;
    private const float MovingSpeed = 2.0f; // m/s

    private double? _inStallSince;
    private double? _lastMoving;
    private bool _taken;

    public void OnSample(in TelemetryData d)
    {
        if (d.SessionTime is not { } time || d.SessionNum is not { } sessionNum)
            return;
        if (d.PlayerCarInPitStall != true)
        {
            _inStallSince = null;
            _taken = false;
            if (d.Speed is > MovingSpeed && d.IsOnTrack == true)
                _lastMoving = time;
            return;
        }
        if (_inStallSince is null)
        {
            _inStallSince = time;
            // Drove in: moving moments ago. Otherwise (getting in the car, a reset) nothing is read this stop
            _taken = _lastMoving is not { } moving || time - moving > DroveInWithinSeconds || time < moving;
        }
        if (_taken || time - _inStallSince < ReadAfterSeconds)
            return;
        _taken = true;
        if (Read(d) is { } reading)
            onReading(sessionNum, reading);
    }

    /// <summary>The four tires' readings, or null when telemetry has none of them.</summary>
    public static TireReading? Read(in TelemetryData d)
    {
        var lf = Corner(d.LFtempCL, d.LFtempCM, d.LFtempCR, d.LFwearL, d.LFwearM, d.LFwearR);
        var rf = Corner(d.RFtempCL, d.RFtempCM, d.RFtempCR, d.RFwearL, d.RFwearM, d.RFwearR);
        var lr = Corner(d.LRtempCL, d.LRtempCM, d.LRtempCR, d.LRwearL, d.LRwearM, d.LRwearR);
        var rr = Corner(d.RRtempCL, d.RRtempCM, d.RRtempCR, d.RRwearL, d.RRwearM, d.RRwearR);
        return lf is null || rf is null || lr is null || rr is null ? null : new TireReading(lf, rf, lr, rr);
    }

    private static TireCorner? Corner(float? tl, float? tm, float? tr, float? wl, float? wm, float? wr)
    {
        static double? Temp(float? v) => v is { } t && float.IsFinite(t) && t is > -60 and < 400 ? Math.Round(t, 1) : null;
        static double? Wear(float? v) => v is { } w && float.IsFinite(w) && w is >= 0 and <= 1 ? Math.Round(w, 4) : null;
        if (Temp(tl) is not { } a || Temp(tm) is not { } b || Temp(tr) is not { } c)
            return null;
        if (Wear(wl) is not { } x || Wear(wm) is not { } y || Wear(wr) is not { } z)
            return null;
        return new TireCorner([a, b, c], [x, y, z]);
    }
}
