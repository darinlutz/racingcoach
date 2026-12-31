using System.Windows;
using SVappsLAB.iRacingTelemetrySDK;
using RacingCoach.Collector.Simulators;

namespace RacingCoach.Collector;

// The SDK's source generator builds the TelemetryData struct from this list.
[RequiredTelemetryVars([
    // shown live and saved to the lap CSVs
    TelemetryVar.Speed,
    TelemetryVar.Throttle,
    TelemetryVar.Brake,
    TelemetryVar.Gear,
    TelemetryVar.RPM,
    TelemetryVar.LapDistPct,
    TelemetryVar.Lap,
    TelemetryVar.SessionTime,
    TelemetryVar.SteeringWheelAngle,
    // saved to the lap CSVs
    TelemetryVar.Clutch,
    TelemetryVar.BrakeABSactive,
    TelemetryVar.LatAccel,
    TelemetryVar.LongAccel,
    TelemetryVar.VertAccel,
    TelemetryVar.Yaw,
    TelemetryVar.YawRate,
    TelemetryVar.LapDist,
    TelemetryVar.SessionTick,
    // Track position: only in .ibt files, so live laps get these afterwards from the session's .ibt (IbtEnricher)
    TelemetryVar.Lat,
    TelemetryVar.Lon,
    TelemetryVar.Alt,
    // used to turn on iRacing's .ibt recording and notice when a file is finished
    TelemetryVar.IsDiskLoggingEnabled,
    TelemetryVar.IsDiskLoggingActive,
    // used to decide whether a lap is complete and clean
    TelemetryVar.SessionNum,
    TelemetryVar.IsOnTrack,
    TelemetryVar.IsReplayPlaying,
    TelemetryVar.OnPitRoad,
    // the dash's warning lights; its irsdk_pitSpeedLimiter bit is the pit limiter (PitLimiter in Core), sent to
    // Live Racing and the lighting agent
    TelemetryVar.EngineWarnings,
    TelemetryVar.PlayerTrackSurface,
    // the repairs the car needs, in seconds (CarDamage in Core), for the Live Racing pages' damage diagrams
    TelemetryVar.PitRepairLeft,
    TelemetryVar.PitOptRepairLeft,
    TelemetryVar.PlayerCarMyIncidentCount,
    // only shown in the window
    TelemetryVar.FuelLevel,
    TelemetryVar.FuelLevelPct,
    // shown in the window, and with the next three the lap's weather, sent with its details (LapConditions)
    TelemetryVar.TrackTempCrew,
    TelemetryVar.AirTemp,
    TelemetryVar.RelativeHumidity,
    TelemetryVar.WindVel,
    TelemetryVar.WindDir,
    TelemetryVar.SessionTimeRemain,
    TelemetryVar.SessionLapsRemainEx,
    // with the two above, sent to Live Racing (the session's lap and time remaining)
    TelemetryVar.SessionLapsTotal,
    TelemetryVar.LapCurrentLapTime,
    TelemetryVar.LapLastLapTime,
    TelemetryVar.LapBestLapTime,
    TelemetryVar.LapDeltaToBestLap,
    TelemetryVar.PlayerCarPosition,
    // the Rotation Model (RotationMonitor), the Rotation window, and saved to the lap CSVs
    TelemetryVar.VelocityX,
    TelemetryVar.VelocityY,
    // saved to the lap CSVs for Lap Compare's Tire Temp charts
    TelemetryVar.LFtempCL,
    TelemetryVar.LFtempCM,
    TelemetryVar.LFtempCR,
    TelemetryVar.RFtempCL,
    TelemetryVar.RFtempCM,
    TelemetryVar.RFtempCR,
    TelemetryVar.LRtempCL,
    TelemetryVar.LRtempCM,
    TelemetryVar.LRtempCR,
    TelemetryVar.RRtempCL,
    TelemetryVar.RRtempCM,
    TelemetryVar.RRtempCR,
    // the tires when the car stops in its pit stall (PitStallTires): the tread remaining, which iRacing only updates
    // there, with the carcass temperatures above; sent with the run's last lap for Session Debrief's Fuel & Tires
    TelemetryVar.PlayerCarInPitStall,
    TelemetryVar.LFwearL,
    TelemetryVar.LFwearM,
    TelemetryVar.LFwearR,
    TelemetryVar.RFwearL,
    TelemetryVar.RFwearM,
    TelemetryVar.RFwearR,
    TelemetryVar.LRwearL,
    TelemetryVar.LRwearM,
    TelemetryVar.LRwearR,
    TelemetryVar.RRwearL,
    TelemetryVar.RRwearM,
    TelemetryVar.RRwearR,
    // saved to the lap CSVs for Lap Compare's Engine charts (with FuelLevel and RPM, above)
    TelemetryVar.FuelUsePerHour,
    TelemetryVar.WaterTemp,
    TelemetryVar.OilTemp,
    // saved to the lap CSVs for Lap Compare's Ride Heights charts
    TelemetryVar.LFrideHeight,
    TelemetryVar.RFrideHeight,
    TelemetryVar.LRrideHeight,
    TelemetryVar.RRrideHeight,
    // saved to the lap CSVs for Lap Compare's Tire Pressure charts
    TelemetryVar.LFpressure,
    TelemetryVar.RFpressure,
    TelemetryVar.LRpressure,
    TelemetryVar.RRpressure,
    // read by TelemetryEngine.js in the overlay (as SimHub's GameRawData.Telemetry.SessionUniqueID)
    TelemetryVar.SessionUniqueID,
    // every car in the session, for Live Racing's field (LiveRacing.cs)
    TelemetryVar.CarIdxLapDistPct,
    TelemetryVar.CarIdxLap,
    TelemetryVar.CarIdxLapCompleted,
    TelemetryVar.CarIdxPosition,
    TelemetryVar.CarIdxClassPosition,
    TelemetryVar.CarIdxOnPitRoad,
    TelemetryVar.CarIdxTrackSurface,
    TelemetryVar.CarIdxLastLapTime,
    TelemetryVar.CarIdxBestLapTime,
    TelemetryVar.CarIdxF2Time,
    TelemetryVar.CarIdxGear,
    // each car's estimated time from the start/finish line to where it is, for the Relative overlay's gaps (RelativeWindow)
    TelemetryVar.CarIdxEstTime,
    // the session's flag and the weather now, for Live Racing (with TrackTempCrew, AirTemp, RelativeHumidity and
    // WindVel/WindDir, above)
    TelemetryVar.SessionFlags,
    TelemetryVar.SessionState,
    TelemetryVar.Skies,
    TelemetryVar.Precipitation,
    TelemetryVar.TrackWetness,
    TelemetryVar.WeatherDeclaredWet,
    TelemetryVar.SolarAltitude,
    // Driver Radio (DriverRadio.cs): the car transmitting on iRacing's radio, the driver's own while they hold its button
    TelemetryVar.RadioTransmitCarIdx,
    TelemetryVar.PlayerCarIdx,
    // The spotter's cars beside the driver, for the Radar overlay
    TelemetryVar.CarLeftRight,
    // the in-car brake bias adjustment, for the Setup Engineer (LiveRacing.cs; null in cars without one)
    TelemetryVar.dcBrakeBias,
    // the fitted tire compound and the one picked for the next stop (indexes into session info's DriverTires), for
    // the website's wet-weather coaching (LiveRacing.cs, and each lap's conditions)
    TelemetryVar.PlayerTireCompound,
    TelemetryVar.PitSvTireCompound,
    // the replay showing and its camera, for AI Race Director (RaceDirectorReplay)
    TelemetryVar.ReplayFrameNum,
    TelemetryVar.ReplayFrameNumEnd,
    TelemetryVar.ReplayPlaySpeed,
    TelemetryVar.ReplayPlaySlowMotion,
    TelemetryVar.ReplaySessionNum,
    TelemetryVar.ReplaySessionTime,
    TelemetryVar.CamCarIdx,
    TelemetryVar.CamGroupNumber,
    TelemetryVar.CamCameraNumber,
    TelemetryVar.CamCameraState,
    // iRacing's own video capture, which films its highlight videos (ClipCamera)
    TelemetryVar.VidCapEnabled,
    TelemetryVar.VidCapActive,
])]
public static class Program
{
    private const string Usage = """
        Usage: RacingCoach.Collector.exe [options]
               RacingCoach.Collector.exe <file.ibt> [speed] [options]

          <file.ibt> [speed]  Play back a recorded iRacing telemetry file instead of reading live
                              iRacing (speed: 1 = real time, the default)
          --set-key           Enter a new upload key from your RacingCoach.app Account page
          --no-upload         Only save laps on this PC this time
          --upload            Also upload laps when playing back a file (off by default)
          --site <url>        Upload to another RacingCoach.app address this time (for testing)
          --no-positions      Don't turn on iRacing's .ibt recording or add track positions (Lat/Lon)
                              from .ibt files to live laps this time
          --simulator <id>    Which simulator to read: iracing or acc, remembered like the window's
                              Simulator picker; "auto" looks for one running. Without it, the picker's.
                              ac reads Assetto Corsa (the original) for this run only, while it's
                              being checked: the website doesn't accept its laps yet
          --record-raw        Also save the simulator's raw data to Documents\RacingCoach\Raw (ACC's
                              or AC's shared memory), for checking a new simulator's conversions
          --steering-range <degrees>  Your wheel's rotation lock to lock, e.g. 900, as set in ACC, for
                              ACC's steering angle; remembered, so give it once
        """;

    // One collector at a time: two would both record every lap and upload it twice
    private const string SingleInstanceName = @"Local\RacingCoach.Collector";

    [STAThread]
    public static int Main(string[] args)
    {
        // Started by Restart Now after an update: the old collector is still saving its last laps
        var afterUpdate = args.Contains(SelfUpdater.AfterUpdateArg);
        args = [.. args.Where(a => a != SelfUpdater.AfterUpdateArg)];
        if (!TryParseArgs(args, out var options))
        {
            MessageBox.Show(Usage, "RacingCoach.app Collector", MessageBoxButton.OK, MessageBoxImage.Information);
            return 1;
        }

        using var single = new Mutex(initiallyOwned: true, SingleInstanceName, out var firstInstance);
        if (!firstInstance && afterUpdate)
            firstInstance = WaitForOldCollector(single);
        SelfUpdater.CleanUp();
        if (!firstInstance && !options.Playback)
        {
            MessageBox.Show("RacingCoach.app Collector is already running. Look for it on the taskbar.",
                "RacingCoach.app Collector", MessageBoxButton.OK, MessageBoxImage.Information);
            return 0;
        }

        var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
        app.DispatcherUnhandledException += (_, e) =>
        {
            ActivityLog.Shared.Write($"Unexpected error: {e.Exception}", isError: true);
            MessageBox.Show($"Something went wrong: {e.Exception.Message}\n\nDetails are in {ActivityLog.Shared.FilePath}",
                "RacingCoach.app Collector", MessageBoxButton.OK, MessageBoxImage.Error);
            e.Handled = true;
        };
        return app.Run(new MainWindow(options));
    }

    // Waits for the collector being replaced to finish closing (it saves laps and gives uploads a few seconds)
    private static bool WaitForOldCollector(Mutex single)
    {
        try
        {
            return single.WaitOne(TimeSpan.FromSeconds(60));
        }
        catch (AbandonedMutexException)
        {
            return true; // it exited without letting go; the mutex is ours now
        }
    }

    private static bool TryParseArgs(string[] args, out CollectorOptions options)
    {
        options = new CollectorOptions(null, 1, false, false, false, null, false);
        var positional = new List<string>();
        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--set-key": options = options with { SetKey = true }; break;
                case "--no-upload": options = options with { NoUpload = true }; break;
                case "--upload": options = options with { Upload = true }; break;
                case "--no-positions": options = options with { NoPositions = true }; break;
                case "--record-raw": options = options with { RecordRaw = true }; break;
                case "--site" when i + 1 < args.Length && Uri.TryCreate(args[i + 1], UriKind.Absolute, out _):
                    options = options with { SiteUrl = args[++i] };
                    break;
                case "--steering-range" when i + 1 < args.Length && int.TryParse(args[i + 1], out var range)
                    && range >= AccFrameBuilder.MinSteeringRange && range <= AccFrameBuilder.MaxSteeringRange:
                    options = options with { SteeringRange = range };
                    i++;
                    break;
                case "--simulator" when i + 1 < args.Length:
                    options = options with { Simulator = args[++i].ToLowerInvariant() };
                    break;
                case var arg when arg.StartsWith("--", StringComparison.Ordinal): return false;
                default: positional.Add(args[i]); break;
            }
        }

        if (positional.Count > 2)
            return false;
        var speed = 1;
        if (positional.Count == 2 && (!int.TryParse(positional[1], out speed) || speed < 1))
            return false;
        options = options with { IbtFile = positional.ElementAtOrDefault(0), Speed = speed };
        // A played-back file is an iRacing one
        return options.IbtFile is null || options.Simulator is null;
    }
}
