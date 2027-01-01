using RacingCoach.Collector.Setups;
using RacingCoach.Collector.Simulators;
using SVappsLAB.iRacingTelemetrySDK;
using DirectorLimits = RacingCoach.Collector.RaceDirector.DirectorLimits;

namespace RacingCoach.Collector;

/// <summary>Command line options. A played-back .ibt file (with a speed multiplier) replaces live iRacing.
/// Simulator is --simulator: null is the window's Simulator picker (iRacing unless ACC was picked); "auto" looks for a
/// running simulator, and otherwise it's a simulator's id, which the picker then remembers.</summary>
internal sealed record CollectorOptions(string? IbtFile, int Speed, bool SetKey, bool NoUpload, bool Upload, string? SiteUrl, bool NoPositions, string? Simulator = null, bool RecordRaw = false, int? SteeringRange = null)
{
    public const string AutoSimulator = "auto";
    public bool Playback => IbtFile is not null;
}

/// <summary>The simulators this build can read. Adding one is adding its adapter here.</summary>
internal static class SimulatorRegistry
{
    /// <summary>iRacing, which --simulator auto chooses from, plus ACC and Assetto Corsa unless it's auto: both are
    /// supported (simulators/capabilities.json, so the website takes their laps), but detecting them beside iRacing
    /// isn't proven, and they share their shared memory's names, so each is only read when picked (the window's
    /// Simulator picker, or --simulator acc / ac).</summary>
    /// <param name="picked">False for --simulator auto, which reads iRacing only.</param>
    /// <param name="rawRecordingFolder">--record-raw: where adapters that can write their simulator's raw data (ACC's
    /// and AC's shared memory pages) do, else null.</param>
    /// <param name="steeringRange">The driver's wheel rotation, lock to lock in degrees, for ACC's and AC's steering angle.</param>
    public static IReadOnlyList<ISimulatorAdapter> Create(IRacingAdapter iRacing, bool picked = true, string? rawRecordingFolder = null, Action<string>? log = null, int? steeringRange = null) =>
        picked
            ? [iRacing, new AccAdapter(rawRecordingFolder, log, steeringRange), new AcAdapter(rawRecordingFolder, log, steeringRange)]
            : [iRacing];
}

/// <summary>Track, car, driver and session details from iRacing's session info, for the window.</summary>
internal sealed record SessionDetails(
    string Track,
    string? TrackConfig,
    string? TrackLength,
    string? TrackLocation,
    string Car,
    string? CarNumber,
    string? CarClass,
    string Driver,
    string? Skies,
    IReadOnlyDictionary<int, string> SessionTypes,
    int SessionId,
    int SubSessionId,
    TrackDetails? TrackInfo = null);

/// <summary>
/// The track as iRacing's session info describes it (WeekendInfo), for the Rotation window: everything Track Data
/// needs to add a layout iRacing has released since (its key, name, layout, corners, length and type). Values are
/// iRacing's own text (e.g. Length "5.8420 km", PitSpeedLimit "60.00 kph", Type "road course"), null when not given.
/// </summary>
internal sealed record TrackDetails(
    string? Key,
    string Name,
    string? Layout,
    string? IRacingTrackId,
    string? Corners,
    string? Length,
    string? Type,
    string? PitSpeedLimit,
    string? Location);

/// <summary>Connected to iRacing (or playing a file back), and whether iRacing is recording an .ibt file.</summary>
internal enum SimState
{
    Waiting,
    Connected,
    PlayingBack,
    PlaybackFinished,
}

/// <summary>
/// Everything the collector does, without any UI: reads telemetry (live, or from a played-back .ibt file),
/// splits it into laps (LapRecorder), saves them (LapWriter), uploads them (LapUploader), adds track
/// positions from iRacing's .ibt files (IbtEnricher) and saves and uploads race results (RaceResultTracker). The window shows its state: it reads Latest, Session
/// and the other properties on a timer, and gets messages and lap changes through callbacks, which are
/// called on background threads.
/// </summary>
internal sealed class CollectorEngine
{
    private readonly CollectorOptions _options;
    private readonly Action<string, bool> _log;
    private readonly LapWriter _writer;
    // The tires when the car stops in its pit stall, saved with the run's last lap
    private readonly PitStallTires _pitStallTires;
    private readonly LapRecorder _recorder;
    private readonly IbtEnricher? _enricher;
    // The .ibt files the collector recorded itself, the only ones it deletes (OwnedIbtFiles)
    private readonly OwnedIbtFiles _ownedIbt = new(OwnedIbtFiles.DefaultStorePath);
    private readonly SessionDebrief _debrief;
    private readonly InCarCoach _coach;
    private readonly FirstPitExit _practiceExit = new();
    private readonly BrakeBeeps _brakeBeeps;
    private readonly RaceResultTracker? _races;
    /// <summary>AI Race Director's race timelines; null for a played-back file without --upload.</summary>
    public RaceDirectorTimelines? RaceDirector { get; }
    // The car's setup for the Setups page (SetupCapture.cs); null for a played-back file, like race results
    private readonly SetupCaptureTracker? _setups;
    private readonly LogUploader _logs;
    private readonly CarSetupSync? _carSetups; // Admins: iRacing setups to the iRacing Setups library, automatically
    private readonly string _documents;
    private readonly object _sampleLock = new();
    private TelemetryData _latest;
    private bool _hasLatest;
    private LapUploader? _uploader;
    private readonly IRacingAdapter _iRacing;
    private readonly IReadOnlyList<ISimulatorAdapter> _adapters;

    // The Simulator picker: which simulator is read, and the run that reads it, cancelled to switch
    private string _simulator = IRacingAdapter.Id;
    private CancellationTokenSource? _simulatorRun;
    private static readonly TimeSpan SimulatorRetry = TimeSpan.FromSeconds(2);
    // Another simulator's session (ACC's), its Track Data mapping and the key it was looked up with, and the tracks
    // already logged as not mapped
    private SimulatorSession? _canonicalSession;
    private (string Track, RacingCoachApi? Api)? _mappedFor;
    private readonly HashSet<string> _unmappedLogged = new(StringComparer.OrdinalIgnoreCase);
    private string _canonicalStatus = "waiting for the start/finish line";
    // The track and Track Data key the coach and brake beeps were last given (ApplyCanonicalTrack)
    private string? _appliedTrack;
    private string? _appliedKey;

    // .ibt recording: asked for once per connection (so turning it off with Alt+L sticks), and
    // a finished recording is the cue to add track positions to the stint's laps
    private bool _askedForIbt;
    // iRacing has shown the recording the collector turned on as on (so its going off is the driver's doing)
    private bool _ibtOnSinceAsked;
    private bool _wasRecordingIbt;
    // Getting back in the car in the same iRacing session can leave recording turned on but not recording (no
    // .ibt file, so the stint's laps never get positions): then it's started again, once per time in the car
    private static readonly TimeSpan IbtStartGrace = TimeSpan.FromSeconds(5);
    // How often the Preferred Units and Language are loaded again while telemetry is coming in
    private static readonly TimeSpan UnitsReloadEvery = TimeSpan.FromMinutes(1);
    private DateTime _unitsLoadedAt;
    private DateTime? _inCarSince;
    private bool _restartedIbt;

    // Samples per second, measured over the last second
    private int _samplesInWindow;
    private DateTime _windowStart = DateTime.UtcNow;

    /// <param name="log">Called with each activity message, and whether it's an error.</param>
    /// <param name="lapsChanged">Called when a session folder's laps change (saved, uploaded, positions added).</param>
    /// <param name="documents">The Documents folder (the user's own, unless a test gives it another).</param>
    /// <param name="adapters">The simulators to choose from with --simulator (the registry's, unless a test gives others).</param>
    public CollectorEngine(CollectorOptions options, Action<string, bool> log, Action<SessionLaps> lapsChanged, string? documents = null, IReadOnlyList<ISimulatorAdapter>? adapters = null)
    {
        _options = options;
        _log = log;
        _iRacing = new IRacingAdapter(options.IbtFile, options.Speed);
        documents ??= Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        var settings = CollectorSettings.Load();
        // --steering-range is remembered, so it's given once
        if (options.SteeringRange is { } range && range != settings.SteeringRange)
        {
            settings.SteeringRange = range;
            settings.Save();
        }
        _adapters = adapters ?? SimulatorRegistry.Create(_iRacing, options.Simulator != CollectorOptions.AutoSimulator, options.RecordRaw ? Path.Combine(documents, "RacingCoach", "Raw") : null, message => Log(message), settings.UsableSteeringRange);
        SteeringRange = settings.UsableSteeringRange;
        // The live features read ACC's samples as TelemetryData, like iRacing's
        foreach (var acc in _adapters.OfType<AccAdapter>())
        {
            acc.Live = OnLiveSample;
            acc.LiveDamage = damage => Live?.OnSimulatorDamage(damage);
        }
        // The picker's simulator; --simulator <id> picks it for this run and is remembered (not with a test's own
        // adapters, which mustn't change the PC's settings), and a played-back file is iRacing's
        if (adapters is null && options.Simulator is { } named && IsPickable(named) && named != settings.Simulator)
        {
            settings.Simulator = named;
            settings.Save();
        }
        _simulator = options.Playback || (options.Simulator is { } given && !IsPickable(given))
            ? IRacingAdapter.Id
            : options.Simulator ?? (IsPickable(settings.Simulator) ? settings.Simulator : IRacingAdapter.Id);
        if (adapters is null)
            DefaultSteeringRange(); // a first ACC run gets a steering angle (not a test's, which mustn't change the PC's settings)
        _documents = documents;
        LapsFolder = Path.Combine(documents, "RacingCoach", "Laps");

        // Live telemetry has no track positions; iRacing only writes them to its .ibt files, so live laps get
        // them from there after each stint. Played-back laps have them already.
        _enricher = options.Playback || options.NoPositions
            ? null
            : new IbtEnricher(Path.Combine(documents, "iRacing", "telemetry"), _ownedIbt, message => Log(message));
        _writer = new LapWriter(LapsFolder, _enricher, message => Log(message))
        {
            LapsChanged = lapsChanged,
            PlaybackStartedAt = options.IbtFile is null ? null : PlaybackStart(options.IbtFile),
        };
        _recorder = new LapRecorder(_writer.Enqueue, message => Log(message), message => Log(message));
        _pitStallTires = new PitStallTires((sessionNum, reading) => _writer.RecordTires(Session?.SubSessionId ?? 0, sessionNum, reading));
        _debrief = new SessionDebrief(() => Api, message => Log(message));
        _coach = new InCarCoach(() => Api, message => Log(message));
        _brakeBeeps = new BrakeBeeps(() => Api, message => Log(message));
        // Played-back races are past ones, maybe not the user's, so only with --upload
        _races = options.Playback && !options.Upload
            ? null
            : new RaceResultTracker(Path.Combine(documents, "RacingCoach", "Races"), message => Log(message));
        if (!options.Playback || options.Upload)
        {
            void Say(string message, bool isError) => Log(message, isError);
            var folder = Path.Combine(documents, "RacingCoach", "RaceDirector");
            RaceDirector = new RaceDirectorTimelines(folder, Say, options.Playback ? null : t => new RaceDirectorReplay(t, _iRacing.ReplayControl, () => _raceDirectorApi, () => t.Limits, Say) { Language = () => Language });
        }
        _setups = options.Playback && !options.Upload ? null : new SetupCaptureTracker(message => Log(message));
        if (settings.RaceDirector && settings.EncryptedUploadKey is not null && RaceDirector is not null)
        {
            RaceDirectorEnabled = true; // as the account was last run; the site says again in a moment
            RaceDirector.SetEnabled(true, settings.RecordRaceTimelines, settings.RaceDirectorLimits, null);
        }
        Rotation = new RotationMonitor(message => Log(message));
        Live = new LiveRacing(() => Api, message => Log(message), () => Simulator);
        Live.ImpactDetected += hit => Log($"Impact: {ImpactDamage.Name(hit.Zone)}, severity {hit.Severity}/10 ({hit.PeakG:0.0} g)");
        Live.ImpactChecked += (hit, damaged) => Log(damaged
            ? $"iRacing reports damage after the {ImpactDamage.Name(hit.Zone)} impact; shown as damage"
            : $"iRacing reports no damage after the {ImpactDamage.Name(hit.Zone)} impact; not shown as damage");
        Live.ImpactDetected += hit => RaceDirector?.OnImpact(ImpactDamage.Name(hit.Zone), hit.Severity, hit.PeakG);
        Live.IRacingDamageAreas = new IRacingDamage(_iRacing, message => Log(message)).Areas;
        Adjuster = new TelemetryAdjuster(profile => _brakeBeeps.SoonerFeet = TargetLapShift.SoonerFeet(profile), Log);
        Adjuster.Changed += Live.OnAdjustment;
        Adjuster.Start((settings.TelemetryAdjuster ?? new()).StartingProfile(Log));
        Live.OnAdjustment(Adjuster.State);
        MicRecorder.DeviceName = settings.Microphone;
        Radio = new DriverRadio(() => Api, _coach.RadioContext, Log, settings.RadioButton);
        Voice.UseSite(() => Api, () => Language, message => Log(message)); // speech in the user's coach voice
        _logs = new LogUploader(() => Api); // the activity log, to the user's account
        _carSetups = options.Playback && !options.Upload ? null : new CarSetupSync(() => Api, () => IsAdmin);
    }

    public string LapsFolder { get; }
    /// <summary>Where iRacing's .ibt files are read from, or null when track positions are off.</summary>
    public string? IbtFolder => _enricher?.IbtFolder;
    public bool Playback => _options.Playback;

    // When the played-back file's session started, for its laps' times; null if the file doesn't say (they get now)
    private static DateTimeOffset? PlaybackStart(string ibtFile)
    {
        try
        {
            return new IbtFile(ibtFile).StartedAt;
        }
        catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException)
        {
            return null;
        }
    }
    public string? PlaybackFile => _options.IbtFile;

    public SimState State { get; private set; } = SimState.Waiting;
    public SessionDetails? Session { get; private set; }
    /// <summary>iRacing is writing an .ibt file right now.</summary>
    public bool RecordingIbt { get; private set; }
    public string RecorderStatus => _simulator == IRacingAdapter.Id ? _recorder.Status : _canonicalStatus;

    /// <summary>The simulators the window's Simulator picker offers, by id, with their names.</summary>
    public static readonly IReadOnlyList<(string Id, string Name)> PickableSimulators =
        [(IRacingAdapter.Id, "iRacing"), (AccFrameBuilder.SimulatorId, "Assetto Corsa Competizione"), (AcFrameBuilder.SimulatorId, "Assetto Corsa")];

    private static bool IsPickable(string id) => PickableSimulators.Any(s => s.Id == id);

    // Everything in the Raw folder; a file another program has open is left for the next run
    private static void DeleteRawRecordings(string folder)
    {
        if (!Directory.Exists(folder))
            return;
        foreach (var path in Directory.EnumerateFileSystemEntries(folder))
        {
            try
            {
                if (Directory.Exists(path))
                    Directory.Delete(path, recursive: true);
                else
                    File.Delete(path);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
            }
        }
    }

    /// <summary>The simulator being read: the picker's ("iracing", "acc" or "ac").</summary>
    public string Simulator => _simulator;
    public string ActiveSimulator => _canonicalSession?.SimulatorId ?? _simulator;
    /// <summary>The picker can change the simulator: not while playing an .ibt file back, or with --simulator auto.</summary>
    public bool CanPickSimulator => !Playback && (_options.Simulator is null || IsPickable(_options.Simulator));
    /// <summary>The upload key's account is a Coach or an Admin (the Rotation Overlay button is theirs only). Loaded
    /// with the units; false without a key.</summary>
    public bool CanCoach { get; private set; }
    /// <summary>The upload key's account is an Admin (the Get Car Setups button is theirs only; the site checks the
    /// role again on every request). Loaded with the units; false without a key.</summary>
    public bool IsAdmin { get; private set; }

    /// <summary>The window's Simulator picker: saves it and reads that simulator from now on. A lap in progress isn't
    /// saved; laps already completed are.</summary>
    public void SelectSimulator(string id)
    {
        if (!CanPickSimulator || !IsPickable(id) || id == _simulator)
            return;
        var settings = CollectorSettings.Load();
        settings.Simulator = id;
        settings.Save();
        _simulator = id;
        Log($"Simulator: {PickableSimulators.First(s => s.Id == id).Name}.");
        DefaultSteeringRange();
        _simulatorRun?.Cancel(); // RunAsync starts reading the new one
    }

    /// <summary>ACC's steering angle is its input times half the driver's wheel rotation, which ACC doesn't share: the
    /// window's Wheel rotation, lock to lock in degrees (saved as steeringRange; --steering-range sets it too), or null
    /// for no steering angle.</summary>
    public int? SteeringRange { get; private set; }

    /// <summary>The rotation a first ACC session gets until the driver sets their own: most direct-drive wheels'.</summary>
    public const int DefaultSteeringRangeDegrees = 900;

    /// <summary>The window's Wheel rotation: saved, and ACC's steering angle uses it from the next sample. Null (an
    /// empty box) leaves the angle out, and says so.</summary>
    public void SetSteeringRange(int? degrees)
    {
        if (degrees is { } d && (d < AccFrameBuilder.MinSteeringRange || d > AccFrameBuilder.MaxSteeringRange))
            return;
        if (degrees == SteeringRange)
            return;
        var settings = CollectorSettings.Load();
        settings.SteeringRange = degrees ?? CollectorSettings.SteeringRangeCleared;
        settings.Save();
        UseSteeringRange(degrees);
        Log(degrees is { } set
            ? $"Wheel rotation: {set}°, for ACC's and Assetto Corsa's steering angle."
            : "Wheel rotation cleared: ACC and Assetto Corsa laps have no steering angle until it's set.", isError: degrees is null);
    }

    private void UseSteeringRange(int? degrees)
    {
        SteeringRange = degrees;
        foreach (var acc in _adapters.OfType<AccAdapter>())
            acc.SteeringRange = degrees;
        foreach (var ac in _adapters.OfType<AcAdapter>())
            ac.SteeringRange = degrees;
    }

    // ACC's and AC's steering input is a share of the wheel rotation set in the game, which neither shares
    private bool ReadsKunosSteering => _simulator is AccFrameBuilder.SimulatorId or AcFrameBuilder.SimulatorId;

    // Reading ACC (or AC) with no wheel rotation ever saved gives it the default, so a new driver gets a steering angle without
    // knowing about it; the window shows it to change. One the driver cleared stays cleared.
    private void DefaultSteeringRange()
    {
        var settings = CollectorSettings.Load();
        if (!ReadsKunosSteering || settings.SteeringRange is not null)
            return;
        settings.SteeringRange = DefaultSteeringRangeDegrees;
        settings.Save();
        UseSteeringRange(DefaultSteeringRangeDegrees);
        Log($"Wheel rotation set to {DefaultSteeringRangeDegrees}° for ACC's steering angle. If your wheel is set to another rotation in ACC, change it under the Simulator picker.");
    }
    public double SamplesPerSecond { get; private set; }
    public LapUploader? Uploader => _uploader;
    /// <summary>The site connection for the upload key in use, or null without one (the overlay loads Track Data with it).</summary>
    public RacingCoachApi? Api { get; private set; }
    /// <summary>The In-Car AI Coach: the user's instructions as rules on live telemetry, and lap feedback.</summary>
    public InCarCoach Coach => _coach;
    /// <summary>The Rotation Model on live telemetry: understeer and oversteer for the overlay and Rotation window.</summary>
    public RotationMonitor Rotation { get; }
    /// <summary>Live Racing: the driver's live position, sent to the website, and the track's map for the Live Racing tab.</summary>
    public LiveRacing Live { get; }
    /// <summary>Driver Radio: hold the radio button and speak, and it's shown as text in the sim and on Live Racing.</summary>
    public DriverRadio Radio { get; }
    /// <summary>The user's Preferred Units on the Account page are Metric (meters, kph, °C, liters) rather than
    /// Standard (feet, mph, °F, gallons). Loaded with the upload key, again at each new track or car, and every
    /// minute while telemetry comes in, so a change on the Account page shows within a minute; Standard without a
    /// key.</summary>
    public bool Metric { get; private set; }
    /// <summary>The user's Preferred Language on the Account page ("en", "pt", "es", "de", "fr" or "it"), which the overlays are in.
    /// Loaded with the units; Windows' display language (when it's one of those, else English) without a key.</summary>
    public string Language { get; private set; } = Loc.SystemLanguage;
    /// <summary>"Beeps before braking" and its volume (10-100%), shown and changed under the Preferred Language and
    /// Units in the window and saved to the account (SetBrakeBeeps). Loaded with the units.</summary>
    public bool BrakeBeepsOn { get; private set; } = true;
    public int BrakeBeepsVolume { get; private set; } = BrakeBeeps.DefaultVolume;
    /// <summary>Goes up each time the beeps setting is loaded from the account, so the window puts its controls back
    /// to it.</summary>
    public int BrakeBeepsLoaded { get; private set; }
    /// <summary>False when the upload key's account hasn't accepted the current Terms of Service and Privacy Policy
    /// (the window then asks the user to review them on the website); null until known, or without a key. Loaded with
    /// the units, after reporting the installer's acceptance (<see cref="LegalAcceptance"/>).</summary>
    public bool? PoliciesAccepted { get; private set; }
    // The upload key whose account the installer's acceptance was reported to (once per key and run)
    private RacingCoachApi? _legalReportedTo;
    private RacingCoachApi? _setupFoldersReportedTo;
    /// <summary>TelemetryEngine.js while the Target Telemetry window is open; it gets every telemetry sample.</summary>
    public OverlayEngine? Overlay { get; set; }

    /// <summary>The latest telemetry sample, if there's been one since connecting.</summary>
    public bool TryGetLatest(out TelemetryData data)
    {
        lock (_sampleLock)
        {
            data = _latest;
            return _hasLatest;
        }
    }

    /// <summary>Uploads laps with this key from now on (null: stop uploading). Laps that haven't uploaded
    /// yet, including earlier runs', are queued again.</summary>
    public void UseApi(RacingCoachApi? api)
    {
        var old = _uploader;
        Api = api;
        _uploader = api is null ? null : new LapUploader(api, (item, error) =>
        {
            _writer.RecordUploadResult(item, error);
            if (item.TiresOnly)
                return; // not a lap
            _debrief.OnUploaded(item, error);
            _coach.OnUploaded(item, error);
        }, message => Log(message));
        _writer.SetUploader(_uploader);
        _races?.UseApi(api);
        _setups?.UseApi(api);
        _coach.Refresh(); // the plan comes from the account the key belongs to
        _brakeBeeps.Refresh(); // and so do the brakepoints and the beeps setting
        Live.Refresh(); // and the track's map
        RefreshUnits(); // and the units and language
        if (_canonicalSession is { } session)
            MapCanonicalTrack(session); // and which Track Data track ACC's is
        if (old is not null)
            _ = old.DisposeAsync().AsTask(); // its queued laps are queued again on the new one
    }

    // Loads the user's Preferred Units and Language in the background; until then (or if the site can't be reached)
    // the last ones stay
    private void RefreshUnits()
    {
        _unitsLoadedAt = DateTime.UtcNow;
        if (Api is not { } api)
        {
            Metric = false;
            Language = Loc.SystemLanguage;
            BrakeBeepsOn = true;
            BrakeBeepsVolume = BrakeBeeps.DefaultVolume;
            BrakeBeepsLoaded++;
            PoliciesAccepted = null;
            CanCoach = false;
            IsAdmin = false;
            SetRaceDirector(false, null, null);
            return;
        }
        _ = Task.Run(async () =>
        {
            try
            {
                await ReportLegalAcceptanceAsync(api);
                await ReportSetupFoldersAsync(api);
                var preferences = await api.GetPreferencesAsync(CancellationToken.None);
                if (Api == api)
                {
                    Metric = preferences.Metric;
                    Language = preferences.Language;
                    var beepsOn = preferences.BrakeBeeps ?? true;
                    var beepsVolume = Math.Clamp(preferences.BrakeBeepsVolume ?? BrakeBeeps.DefaultVolume, 10, 100);
                    // Only when they've changed, so the reload every minute doesn't move the controls under the user
                    if (beepsOn != BrakeBeepsOn || beepsVolume != BrakeBeepsVolume || BrakeBeepsLoaded == 0)
                    {
                        BrakeBeepsOn = beepsOn;
                        BrakeBeepsVolume = beepsVolume;
                        BrakeBeepsLoaded++;
                    }
                    PoliciesAccepted = preferences.PoliciesAccepted;
                    CanCoach = preferences.CanCoach;
                    IsAdmin = preferences.IsAdmin;
                    SetRaceDirector(preferences.RaceDirector == true, preferences.RaceDirectorLimits, api);
                }
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UnauthorizedAccessException or System.Text.Json.JsonException)
            {
                // the window asks for a new key when it's refused; otherwise the next track tries again
            }
        });
    }

    // Whether the account may use AI Race Director. Kept in the settings, so a race driven before the site can be reached
    // (or while it's down) is recorded all the same
    private RacingCoachApi? _raceDirectorApi;
    private void SetRaceDirector(bool enabled, DirectorLimits? allowed, RacingCoachApi? api)
    {
        if (RaceDirector is null)
            return;
        var limits = allowed ?? (enabled ? new DirectorLimits() : RaceDirector.Limits); // a site from before it said has none
        if (enabled == RaceDirectorEnabled && api == _raceDirectorApi && limits == RaceDirector.Limits)
            return;
        (RaceDirectorEnabled, _raceDirectorApi) = (enabled, api);
        var settings = CollectorSettings.Load();
        RaceDirector.SetEnabled(enabled, settings.RecordRaceTimelines, limits, api);
        if (settings.RaceDirector == enabled && settings.RaceDirectorLimits == limits)
            return;
        (settings.RaceDirector, settings.RaceDirectorLimits) = (enabled, limits);
        settings.Save();
    }

    /// <summary>The driver's switch in the AI Race Director tab. Turned off mid-race, what's recorded stays.</summary>
    public void SetRecordRaceTimelines(bool on)
    {
        var settings = CollectorSettings.Load();
        settings.RecordRaceTimelines = on;
        settings.Save();
        RaceDirector?.SetRecording(on && RaceDirectorEnabled);
    }

    /// <summary>The account may use AI Race Director: its tab shows and races are recorded.</summary>
    public bool RaceDirectorEnabled { get; private set; }

    // Tells the key's account which Terms of Service and Privacy Policy versions this PC's installer accepted, once
    // per key; tried again at the next track if the site can't be reached
    private async Task ReportLegalAcceptanceAsync(RacingCoachApi api)
    {
        if (_legalReportedTo == api || LegalAcceptance.Read() is not { } acceptance)
            return;
        try
        {
            if (await api.ReportLegalAcceptanceAsync(acceptance, CancellationToken.None))
                Log($"Recorded on your account: the Terms of Service ({acceptance.TermsVersion}) and Privacy Policy ({acceptance.PrivacyVersion}) accepted when the collector was installed.");
            _legalReportedTo = api;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            // the preferences still load; reported at the next track
        }
    }

    // Sends the names of the folders in iRacing's setups folder (Documents\iRacing\setups, its car paths) to the site
    // once per run and key, as the collector starts, for the website's 3D Car Models to offer as car paths. Tried again
    // with the next refresh if the site can't be reached; nothing to send when the folder isn't there
    private async Task ReportSetupFoldersAsync(RacingCoachApi api)
    {
        if (_setupFoldersReportedTo == api)
            return;
        if (CarSetupImporter.FindSetupsRoot() is not { } root)
        {
            _setupFoldersReportedTo = api;
            return;
        }
        var folders = SetupFolderScanner.CarFolderNames(root);
        try
        {
            if (folders.Count > 0)
            {
                var recorded = await api.ReportSetupFoldersAsync(folders, CancellationToken.None);
                Log($"Setup folders: sent the {folders.Count} car folders in iRacing's setups folder to RacingCoach.app ({recorded} recorded).");
            }
            _setupFoldersReportedTo = api;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            // tried again at the next refresh
        }
    }

    /// <summary>The telemetry adjustment: which of Cold, Warm, Target, Push and Push+ is on, and the only way to change it.
    /// The overlay and the brake beeps have the Target Lap's braking and throttle that much sooner or later
    /// (TargetLapShift).</summary>
    public TelemetryAdjuster Adjuster { get; }
    public TargetLapAdjustment TargetAdjustment => Adjuster.Current;

    /// <summary>The keys of an adjustment hotkey, as people read them, for the overlay's tooltips; set by the window, which
    /// registers them.</summary>
    public Func<AdjusterAction, string> HotKeyText { get; set; } = action => AdjusterHotKeys.DefaultFor(action).ToString();

    /// <summary>Raised when Target is picked, for the overlay to load the Target Lap again. On the caller's (the UI's)
    /// thread.</summary>
    public event Action? TargetReloadRequested;

    /// <summary>Picks a profile: the overlay's and the window's buttons, and the five direct hotkeys. They work with the
    /// overlay closed too. Picking Target, on already or not, also loads the Target Lap again from the site, in case it was
    /// changed there; turning the encoder through it, or Reset, doesn't.</summary>
    public AdjustmentOutcome AdjustTarget(TargetLapAdjustment adjustment, AdjustmentSource source = AdjustmentSource.CollectorUI)
    {
        var outcome = Adjuster.Select(adjustment, source);
        if (adjustment == TargetLapAdjustment.Target && outcome != AdjustmentOutcome.Failed)
        {
            _brakeBeeps.Reload();
            TargetReloadRequested?.Invoke();
        }
        return outcome;
    }

    /// <summary>What an adjustment hotkey does.</summary>
    public AdjustmentOutcome Adjust(AdjusterAction action) => action switch
    {
        AdjusterAction.Increase => Adjuster.Increase(AdjustmentSource.RotaryEncoder),
        AdjusterAction.Decrease => Adjuster.Decrease(AdjustmentSource.RotaryEncoder),
        AdjusterAction.Reset => Adjuster.Reset(),
        _ => AdjustTarget((TargetLapAdjustment)(int)action, AdjustmentSource.DirectHotkey),
    };

    /// <summary>The window's "Beeps before braking" checkbox (on) or volume slider (volume, 10-100): saved to the
    /// account in the background, and the beeps take it up as soon as it's saved. If it can't be saved, the account's
    /// setting is loaded back into the window.</summary>
    public void SetBrakeBeeps(bool? on = null, int? volume = null)
    {
        if (Api is not { } api)
            return;
        if (on is { } o)
            BrakeBeepsOn = o;
        if (volume is { } v)
            BrakeBeepsVolume = v;
        _ = Task.Run(async () =>
        {
            try
            {
                await api.SaveBrakeBeepsAsync(on, volume, CancellationToken.None);
                _brakeBeeps.Reload();
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UnauthorizedAccessException)
            {
                Log($"Couldn't save the beeps setting ({e.Message}).", isError: true);
                RefreshUnits();
            }
        });
    }

    /// <summary>Runs until cancelled (or a played-back file ends), then finishes saving laps and gives queued
    /// uploads a few seconds.</summary>
    public async Task RunAsync(CancellationToken cancel)
    {
        _writer.Start();
        var playback = _options.IbtFile is not null;

        Log(_options.Simulator == CollectorOptions.AutoSimulator ? "Looking for a simulator…" : playback ? $"Playing back {Path.GetFileName(_options.IbtFile)}…" : WaitingMessage());
        if (playback)
            State = SimState.PlayingBack;
        if (_enricher is not null)
            Log($"Track positions are added after each stint from iRacing's .ibt files in {_enricher.IbtFolder}");
        // Not while playing a file back, which may be an old .ibt from that folder
        if (!playback)
        {
            var ibtFolder = Path.Combine(_documents, "iRacing", "telemetry");
            _ = Task.Run(() => IbtEnricher.DeleteOldIbtFiles(ibtFolder, _ownedIbt));
        }
        // Raw recordings (--record-raw, for checking an adapter against its simulator) are never uploaded; a run
        // without the option clears what an earlier one left, so the folder stays empty. Not logged
        if (!_options.RecordRaw)
            _ = Task.Run(() => DeleteRawRecordings(Path.Combine(_documents, "RacingCoach", "Raw")));

        var live = Live.RunAsync(cancel);
        try
        {
            if (playback)
                await _iRacing.RunNativeAsync(Handlers(), cancel);
            else if (_options.Simulator is { } named && !IsPickable(named))
                await RunSelectedAsync(named, cancel); // auto, or an id with no adapter, which is an error, never iRacing instead
            else
                await RunPickedAsync(cancel);
            if (playback)
            {
                State = SimState.PlaybackFinished;
                Log("Playback finished.");
            }
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested)
        {
            // closing
        }
        finally
        {
            await _writer.FlushAsync(); // finish saving laps already completed (which queues their uploads)
            if (_races is not null)
            {
                _races.SaveUnfinished(); // a race still going, as it stands
                await _races.FinishUploadsAsync(TimeSpan.FromSeconds(5));
            }
            if (RaceDirector is not null)
                await RaceDirector.DisposeAsync(); // the race timeline, as far as it got
            if (_uploader is not null)
                await _uploader.DisposeAsync(); // give queued uploads a few seconds; the rest go next run
            await _writer.DisposeAsync(); // record the last upload results in session.json
            await Task.WhenAny(live, Task.Delay(TimeSpan.FromSeconds(5))); // Live Racing: the driver has gone
            Radio.Dispose();
            _carSetups?.Dispose();
            await _logs.DisposeAsync(); // the last activity log lines
        }
    }

    private string WaitingMessage() => $"Waiting for {PickableSimulators.FirstOrDefault(s => s.Id == _simulator).Name ?? "iRacing"}…";

    // The picker's simulator, until closing; picking another (SelectSimulator) cancels this run and starts its own.
    // iRacing keeps its own path, with .ibt track positions and race results; ACC's laps go through the shared
    // pipeline, and its samples to the same live features (OnLiveSample).
    private async Task RunPickedAsync(CancellationToken cancel)
    {
        while (!cancel.IsCancellationRequested)
        {
            using var run = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            _simulatorRun = run;
            var simulator = _simulator;
            try
            {
                if (simulator == IRacingAdapter.Id)
                    await _iRacing.RunNativeAsync(Handlers(), run.Token);
                else
                    await new SimulatorSupervisor(_adapters, simulator, Log).RunAsync(RunCanonicalAsync, run.Token);
            }
            catch (OperationCanceledException) when (run.IsCancellationRequested && !cancel.IsCancellationRequested)
            {
                // switched to another simulator
            }
            finally
            {
                _simulatorRun = null;
            }
            if (cancel.IsCancellationRequested)
                break;
            Stopped(simulator);
            if (simulator == _simulator)
                await Task.Delay(SimulatorRetry, cancel); // it ended on its own; try again
            else
                Log(WaitingMessage());
        }
    }

    // A simulator's reading ended because another was picked: what its disconnecting would have done
    private void Stopped(string simulator)
    {
        lock (_sampleLock)
            _hasLatest = false;
        Rotation.Clear();
        State = SimState.Waiting;
        Session = null;
        _canonicalSession = null;
        _canonicalStatus = "waiting for the start/finish line";
        _practiceExit.Disconnect();
        Live.OnDisconnected();
        if (simulator == IRacingAdapter.Id)
        {
            RecordingIbt = _wasRecordingIbt = false;
            if (_enricher is not null)
                _ownedIbt.EndOwnership(_enricher.IbtFolder);
            _writer.AddPositionsFromIbt();
            _races?.SaveUnfinished();
            RaceDirector?.OnDisconnected();
        }
    }

    // --simulator auto: runs whichever simulator is found, one at a time
    private Task RunSelectedAsync(string simulator, CancellationToken cancel)
    {
        var manual = simulator == CollectorOptions.AutoSimulator ? null : simulator;
        var supervisor = new SimulatorSupervisor(_adapters, manual, Log);
        return supervisor.RunAsync(async (adapter, ct) =>
        {
            if (adapter is IRacingAdapter iRacing)
            {
                await iRacing.RunNativeAsync(Handlers(), ct);
                return;
            }
            await RunCanonicalAsync(adapter, ct);
        }, cancel);
    }

    // A simulator other than iRacing: laps through the shared pipeline; its adapter gives the live features its samples
    private async Task RunCanonicalAsync(ISimulatorAdapter adapter, CancellationToken cancel)
    {
        State = SimState.Connected;
        try
        {
            await new CanonicalLapPipeline(adapter, _writer.Enqueue, Log) { SessionChanged = OnCanonicalSession }.RunAsync(cancel);
        }
        finally
        {
            State = SimState.Waiting;
            Session = null;
            _canonicalSession = null;
            lock (_sampleLock)
                _hasLatest = false;
            Rotation.Clear();
            _practiceExit.Disconnect();
            Live.OnDisconnected();
        }
    }

    // ACC's session: the window's details, and the track for the live features once its Track Data mapping is known
    private void OnCanonicalSession(SimulatorSession s)
    {
        var previous = Session;
        var lengthText = LengthText(TrackKeys.LengthFeet(s.Track));
        // ACC and AC don't give corners, type or pit speed limit; the key is Track Data's once the track is mapped
        Session = new SessionDetails(s.Track, s.TrackLayout, lengthText, null, s.Car, null, null,
            s.Driver, null, s.SessionTypes, s.SessionId, s.SubSessionId,
            new TrackDetails(null, s.Track, s.TrackLayout, null, null, lengthText, null, null, null));
        _canonicalSession = s;
        TrackKeys.SetCar(s.Track, s.Car, null, s.SimulatorId);
        Rotation.SetCar(s.NativeCarId, s.Car); // no Rotation Model calibration for ACC's cars yet, so it stays UNKNOWN
        Live.SetField(0, null, []);
        Live.SetSetup(null, null, null);
        if (previous is null || previous.Track != s.Track || previous.Car != s.Car)
        {
            Log($"Session: {s.Track} / {s.Car}");
            RefreshUnits();
            if (s.SimulatorId is AccFrameBuilder.SimulatorId or AcFrameBuilder.SimulatorId && SteeringRange is null)
                Log($"No wheel rotation is set, so this session's {(s.SimulatorId == AcFrameBuilder.SimulatorId ? "Assetto Corsa" : "ACC")} laps have no steering angle. Set your wheel's rotation (as in the game's controls, e.g. 900) under the Simulator picker.", isError: true);
        }
        MapCanonicalTrack(s);
    }

    // Finds the Track Data track ACC's is mapped to (the Coach page's Simulator Mapping), so the coach, brake beeps,
    // overlays and Live Racing get its focus areas, Target Lap and map as iRacing's do; then gives them the track.
    // Looked up again with a new upload key.
    private void MapCanonicalTrack(SimulatorSession s)
    {
        var api = Api;
        if (_mappedFor is { } done && done.Track == s.Track && done.Api == api)
        {
            ApplyCanonicalTrack(s, TrackKeys.For(s.Track) is null ? null : LiveTrackName(s.Track));
            return;
        }
        _mappedFor = (s.Track, api);
        if (api is null || s.NativeTrackId is not { } nativeKey)
        {
            TrackKeys.SetMapped(s.Track, null, null);
            ApplyCanonicalTrack(s, null);
            return;
        }
        _ = Task.Run(async () =>
        {
            SimulatorTrackInfo? site = null;
            try
            {
                site = await api.GetSimulatorTrackAsync(s.SimulatorId, nativeKey, s.Track, CancellationToken.None);
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UnauthorizedAccessException or System.Text.Json.JsonException)
            {
                Log($"Couldn't find which Track Data track {s.Track} is ({e.Message}); trying again with the next session.", isError: true);
                _mappedFor = null;
            }
            if (_canonicalSession?.Track != s.Track || Api != api)
                return; // moved on meanwhile
            TrackKeys.SetMapped(s.Track, site?.TrackKey, site?.LengthFeet);
            _siteTrackNames[s.Track] = site?.TrackName ?? s.Track;
            if (site is null && _mappedFor is not null && _unmappedLogged.Add(s.Track))
                Log($"{s.Track} isn't mapped to a Track Data track yet, so the In-Car AI Coach, brake beeps and overlays have no focus areas or Target Lap for it. A Coach can map it in the Coach page's Simulator Mapping.");
            else if (site is not null)
                Log($"{s.Track} is Track Data's {site.TrackName ?? site.TrackKey}.");
            ApplyCanonicalTrack(s, site is null ? null : LiveTrackName(s.Track));
        });
    }

    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> _siteTrackNames = new(StringComparer.OrdinalIgnoreCase);
    private string LiveTrackName(string track) => _siteTrackNames.TryGetValue(track, out var name) ? name : track;

    private void ApplyCanonicalTrack(SimulatorSession s, string? siteName)
    {
        var length = LengthText(TrackKeys.LengthFeet(s.Track));
        if (Session is { } details && details.Track == s.Track)
            Session = details with
            {
                TrackLength = length,
                // the mapped Track Data track's key, which TrackKeys now answers for it
                TrackInfo = details.TrackInfo is { } info ? info with { Length = length, Key = TrackKeys.For(s.Track) } : null,
            };
        // The coach and brake beeps ask the site by the laps' name, with Track Data's key (TrackKeys); a key found
        // after they loaded (the same name) loads them again
        var key = TrackKeys.For(s.Track);
        var keyChanged = _appliedTrack == s.Track && _appliedKey != key;
        (_appliedTrack, _appliedKey) = (s.Track, key);
        _coach.SetTrack(s.Track);
        _brakeBeeps.SetTrack(s.Track, length);
        if (keyChanged)
        {
            _coach.Reload();
            _brakeBeeps.Reload();
        }
        Live.SetTrack(siteName ?? s.Track, TrackKeys.For(s.Track), s.Car, s.SessionTypes, new Dictionary<int, string>(), null);
        Live.SetTrackId(null);
        Live.SetEvent(null);
    }

    // A length in feet as iRacing's session info writes it ("7.00 km"), which the beeps and overlays read
    // A session info value as text, or null when missing or blank (numbers in the invariant culture)
    private static string? Text(object? value) =>
        Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture) is { } s && !string.IsNullOrWhiteSpace(s) ? s.Trim() : null;

    private static string? LengthText(double? feet) =>
        feet is > 0 and var f ? (f / 3.28084 / 1000).ToString("0.000", System.Globalization.CultureInfo.InvariantCulture) + " km" : null;

    private TelemetryHandlers<TelemetryData> Handlers() => new()
    {
        OnConnectStateChanged = state =>
        {
            _askedForIbt = false;
            _inCarSince = null;
            _restartedIbt = false;
            lock (_sampleLock)
                _hasLatest = false;
            Rotation.Clear();
            if (state == ConnectState.Connected)
            {
                if (!Playback)
                    State = SimState.Connected;
                Log(Playback ? "Reading the file." : "Connected to iRacing.");
            }
            else if (!Playback)
            {
                State = SimState.Waiting;
                Session = null;
                RecordingIbt = _wasRecordingIbt = false;
                Log("Disconnected from iRacing. Waiting for iRacing…");
                if (_enricher is not null)
                    _ownedIbt.EndOwnership(_enricher.IbtFolder); // the recording the collector turned on ends with it
                _writer.AddPositionsFromIbt(); // iRacing closed its .ibt file
                _races?.SaveUnfinished(); // left a race before its result was official
                RaceDirector?.OnDisconnected();
                _setups?.OnDisconnected();
                _practiceExit.Disconnect();
                Live.OnDisconnected();
            }
            return Task.CompletedTask;
        },
        // The whole session info YAML, for the car's setup (CarSetup), which the parsed session info doesn't keep as
        // iRacing wrote it. SetupCaptureTracker takes the two in either order
        OnRawSessionInfoUpdate = yaml =>
        {
            _setups?.OnRawSessionInfo(yaml);
            return Task.CompletedTask;
        },
        OnSessionInfoUpdate = session =>
        {
            var weekend = session.WeekendInfo;
            var track = weekend?.TrackDisplayName ?? "Unknown Track";
            var config = string.IsNullOrWhiteSpace(weekend?.TrackConfigName) ? null : weekend.TrackConfigName;
            var driverIdx = session.DriverInfo?.DriverCarIdx;
            var driver = session.DriverInfo?.Drivers?.FirstOrDefault(d => d.CarIdx == driverIdx);
            var sessionTypes = session.SessionInfo?.Sessions?.ToDictionary(s => s.SessionNum, s => s.SessionType) ?? [];
            var location = string.Join(", ", new[] { weekend?.TrackCity, weekend?.TrackCountry }.Where(s => !string.IsNullOrWhiteSpace(s)));

            // The car's tire compounds (DriverInfo.DriverTires), which name the fitted one in laps and live updates
            var tireTypes = TireTypes(session.DriverInfo?.DriverTires);

            var previous = Session;
            Session = new SessionDetails(
                track,
                config,
                weekend?.TrackLength,
                location.Length > 0 ? location : null,
                driver?.CarScreenName ?? "Unknown Car",
                driver?.CarNumber,
                string.IsNullOrWhiteSpace(driver?.CarClassShortName) ? null : driver.CarClassShortName,
                driver?.UserName ?? "Unknown Driver",
                weekend?.TrackSkies,
                sessionTypes,
                weekend?.SessionID ?? 0,
                weekend?.SubSessionID ?? 0,
                new TrackDetails(
                    Text(weekend?.TrackName),
                    track,
                    config,
                    Text(weekend?.TrackID),
                    Text(weekend?.TrackNumTurns),
                    Text(weekend?.TrackLength),
                    Text(weekend?.TrackType),
                    Text(weekend?.TrackPitSpeedLimit),
                    location.Length > 0 ? location : null));

            _recorder.Session = new SessionContext(
                config is null ? track : $"{track} ({config})",
                Session.Car,
                Session.Driver,
                Session.SessionId,
                Session.SubSessionId,
                sessionTypes,
                session.DriverInfo?.DriverCarFuelKgPerLtr,
                session.SessionInfo?.Sessions?
                    .Where(s => !string.IsNullOrWhiteSpace(s.SessionTrackRubberState))
                    .ToDictionary(s => s.SessionNum, s => s.SessionTrackRubberState!.Trim()),
                // iRacing's folder for the car (e.g. mercedesw13), which the site finds its picture by, as CarScreenName varies
                CarKey: string.IsNullOrWhiteSpace(driver?.CarPath) ? null : driver.CarPath.Trim(),
                TireTypes: tireTypes,
                // The track's timing sectors, for each lap's sector times
                SectorStarts: SectorTimes.Starts(session.SplitTimeInfo?.Sectors?.OrderBy(s => s.SectorNum).Select(s => (double)s.SectorStartPct)),
                // The setup the car has, for Session Debrief's stints
                SetupName: string.IsNullOrWhiteSpace(session.DriverInfo?.DriverSetupName) ? null : session.DriverInfo.DriverSetupName.Trim(),
                SetupFixed: weekend?.WeekendOptions?.IsFixedSetup is { } isFixed && isFixed != 0
                    || string.Equals(session.DriverInfo?.DriverSetupLoadTypeName?.Trim(), "fixed", StringComparison.OrdinalIgnoreCase)
                    ? true
                    : weekend?.WeekendOptions?.IsFixedSetup is not null ? false : null);

            TrackKeys.Set(_recorder.Session.Track, weekend?.TrackName, weekend?.TrackLength, weekend?.TrackLatitude, weekend?.TrackLongitude); // before anything asks the site about the track
            TrackKeys.SetCar(_recorder.Session.Track, Session.Car, driver?.CarPath); // the live target's car (an Admin's expert reference)
            _coach.SetTrack(_recorder.Session.Track);
            _brakeBeeps.SetTrack(_recorder.Session.Track, Session.TrackLength);
            _races?.OnSessionInfo(session, _recorder.Session.Track, Session.Car);
            RaceDirector?.OnSessionInfo(session);
            Rotation.SetCar(string.IsNullOrWhiteSpace(driver?.CarPath) ? null : driver.CarPath, Session.Car);
            var sessionNames = session.SessionInfo?.Sessions?
                .Where(s => !string.IsNullOrWhiteSpace(s.SessionName))
                .ToDictionary(s => s.SessionNum, s => s.SessionName!.Trim()) ?? [];
            Live.SetTrack(_recorder.Session.Track, TrackKeys.For(_recorder.Session.Track), Session.Car, sessionTypes, sessionNames,
                string.IsNullOrWhiteSpace(weekend?.TrackWeatherType) ? null : weekend.TrackWeatherType.Trim());
            Live.SetTrackId(PositiveId(weekend?.TrackID));
            Live.SetEvent(weekend);
            Live.SetField(weekend?.SubSessionID ?? 0, driverIdx, FieldDrivers(session));
            Live.SetEstimatedLap(session.DriverInfo?.DriverCarEstLapTime);
            Live.SetOverlaySession(weekend?.WeekendOptions?.IncidentLimit?.ToString(),
                BrakeBeeps.IRacingLengthFeet(weekend?.TrackLength) is > 0 and var lengthFeet ? lengthFeet * 0.3048 : null);
            Live.SetSetup(session.DriverInfo?.DriverSetupName, session.DriverInfo?.DriverSetupLoadTypeName,
                session.DriverInfo?.DriverSetupIsModified is { } modified ? modified != 0 : null,
                session.DriverInfo?.DriverSetupPassedTech,
                weekend?.WeekendOptions?.IsFixedSetup is { } fixedSetup ? fixedSetup != 0 : null);
            _setups?.OnSessionInfo(session, _recorder.Session.Track, Session.Car);
            Live.SetTireTypes(tireTypes);

            // iRacing re-sends session info every few seconds (flags, driver list, ...); only log changes
            if (previous is null || previous.Track != Session.Track || previous.TrackConfig != Session.TrackConfig || previous.Car != Session.Car)
            {
                Log($"Session: {_recorder.Session.Track} / {Session.Car}");
                RefreshUnits(); // a change on the Account page shows from the next session
            }
            return Task.CompletedTask;
        },
        OnTelemetryUpdate = data =>
        {
            _recorder.OnSample(data);
            _pitStallTires.OnSample(data);
            _races?.OnSample(data.SessionNum, data.SessionTime);
            RaceDirector?.OnSample(data);
            OnLiveSample(data);
            var now = DateTime.UtcNow;

            if (_enricher is not null)
            {
                // iRacing only records while the driver is in the car
                if (!_askedForIbt && data.IsOnTrack == true && data.IsDiskLoggingEnabled == false)
                {
                    _askedForIbt = true;
                    _ownedIbt.BeginOwnership(now); // only recordings the collector turned on are ever deleted
                    _ibtOnSinceAsked = false;
                    _iRacing.StartDiskRecording();
                    Log("Turned on iRacing's telemetry recording (.ibt) for track positions.");
                }
                else if (_ownedIbt.Owning)
                {
                    // The driver turned recording off (Alt+L) after iRacing had it on: what's recorded from now on is
                    // theirs. Not before it's on, as iRacing takes a few samples to show the start command
                    if (data.IsDiskLoggingEnabled == true)
                        _ibtOnSinceAsked = true;
                    else if (data.IsDiskLoggingEnabled == false && _ibtOnSinceAsked)
                        _ownedIbt.EndOwnership(_enricher.IbtFolder);
                }
                var recordingIbt = data.IsDiskLoggingActive == true;
                if (data.IsOnTrack == true)
                {
                    _inCarSince ??= now;
                    if (!_restartedIbt && !recordingIbt && data.IsDiskLoggingEnabled == true && now - _inCarSince >= IbtStartGrace)
                    {
                        _restartedIbt = true;
                        _iRacing.StartDiskRecording();
                        Log("iRacing's telemetry recording (.ibt) was on but not recording; started it again for track positions.");
                    }
                }
                else
                {
                    _inCarSince = null;
                    _restartedIbt = false;
                }
                if (_wasRecordingIbt && !recordingIbt)
                {
                    _ownedIbt.Claim(_enricher.IbtFolder); // before the clean-up looks at it
                    _writer.AddPositionsFromIbt(); // left the car: the stint's .ibt file is done
                }
                RecordingIbt = _wasRecordingIbt = recordingIbt;
            }
            return Task.CompletedTask;
        },
        OnError = error =>
        {
            Log($"SDK error: {error.Message}", isError: true);
            return Task.CompletedTask;
        },
    };

    private async Task RecallPracticeAsync(RacingCoachApi site, string track, string car, int generation, TelemetryData data)
    {
        bool Current() => site == Api && generation == _practiceExit.Generation;
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var lines = await site.GetPracticeAsync(track, car, ActiveSimulator, data.AirTemp, data.RelativeHumidity, timeout.Token).ConfigureAwait(false);
            _coach.RememberPractice(lines, Current);
            foreach (var line in lines)
                Voice.SayPractice(line, Current);
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or
            System.Text.Json.JsonException or ObjectDisposedException)
        {
            if (Current()) Log($"Could not load debrief practice ({e.GetType().Name}).");
        }
    }

    // Every live sample, iRacing's or ACC's (AccLiveTelemetry): the overlays, coach, brake beeps, Rotation Model, Live
    // Racing, Driver Radio and the window. On the thread reading telemetry.
    private void OnLiveSample(TelemetryData data)
    {
        Overlay?.OnSample(data, Session);
        if (!Playback && data.IsReplayPlaying != true && data.IsOnTrack == true &&
            data.SessionNum is { } number && Session is { } session)
        {
            var exiting = _practiceExit.Observe(session.SessionId, session.SubSessionId, number, session.Track, session.Car, data.OnPitRoad);
            _coach.ObserveSession(session.SessionId, session.SubSessionId, number, session.Track, session.Car);
            if (exiting && Api is { } site)
            {
                var track = _simulator == IRacingAdapter.Id ? _recorder.Session?.Track ?? session.Track : session.Track;
                _ = RecallPracticeAsync(site, track, session.Car, _practiceExit.Generation, data);
            }
        }
        _coach.OnSample(data);
        if (!Playback)
            _brakeBeeps.OnSample(data); // a played-back file can run far faster than real time
        Rotation.OnSample(data);
        Live.OnSample(data);
        Radio.OnSample(data);
        lock (_sampleLock)
        {
            _latest = data;
            _hasLatest = true;
        }
        if (_simulator != IRacingAdapter.Id)
            _canonicalStatus = data.IsOnTrack == true && data.OnPitRoad != true && data.Lap is { } lap
                ? $"lap {lap}"
                : "waiting for the start/finish line";

        _samplesInWindow++;
        var now = DateTime.UtcNow;
        if (now - _windowStart >= TimeSpan.FromSeconds(1))
        {
            SamplesPerSecond = _samplesInWindow / (now - _windowStart).TotalSeconds;
            _samplesInWindow = 0;
            _windowStart = now;
        }
        // A change of units or language on the Account page shows within a minute, not only at the next session
        if (Api is not null && now - _unitsLoadedAt >= UnitsReloadEvery)
            RefreshUnits();
    }

    private void Log(string message, bool isError = false) => _log(message, isError);

    // Every car in the session for Live Racing's field, leaving out the pace car and spectators
    // The car's tire compounds by TireIndex (e.g. 0 "Hard", 1 "Wet"); null when session info lists none
    private static IReadOnlyDictionary<int, string>? TireTypes(IEnumerable<DriverTire>? tires)
    {
        var types = new Dictionary<int, string>();
        foreach (var tire in tires ?? [])
            if (tire.TireIndex is { } index && !string.IsNullOrWhiteSpace(tire.TireCompoundType))
                types.TryAdd(index, tire.TireCompoundType.Trim());
        return types.Count > 0 ? types : null;
    }

    // iRacing's numeric car and track IDs from session info, whatever type the SDK reads them as; null unless positive
    private static int? PositiveId(object? value) => value switch
    {
        int i when i > 0 => i,
        long l when l > 0 && l <= int.MaxValue => (int)l,
        string s when int.TryParse(s, out var n) && n > 0 => n,
        _ => null,
    };

    private static List<FieldDriver> FieldDrivers(TelemetrySessionInfo session) =>
        session.DriverInfo?.Drivers?
            .Where(d => d.CarIsPaceCar != 1 && d.IsSpectator != 1 && !string.IsNullOrWhiteSpace(d.UserName))
            .Select(d => new FieldDriver(
                d.CarIdx,
                d.UserName!.Trim(),
                string.IsNullOrWhiteSpace(d.CarNumber) ? null : d.CarNumber.Trim(),
                string.IsNullOrWhiteSpace(d.CarScreenNameShort) ? d.CarScreenName : d.CarScreenNameShort,
                string.IsNullOrWhiteSpace(d.CarClassShortName) ? null : d.CarClassShortName.Trim(),
                d.CarClassColor > 0 ? $"#{d.CarClassColor & 0xFFFFFF:x6}" : null,
                d.IRating > 0 ? d.IRating : null,
                string.IsNullOrWhiteSpace(d.LicString) ? null : d.LicString.Trim(),
                string.IsNullOrWhiteSpace(d.FlairName) ? null : d.FlairName.Trim(),
                string.IsNullOrWhiteSpace(d.CarPath) ? null : d.CarPath.Trim(),
                PositiveId(d.CarID)))
            .ToList() ?? [];
}
