using System.Text.Json;
using RacingCoach.Collector.Simulators;
using SVappsLAB.iRacingTelemetrySDK;

namespace RacingCoach.Collector;

/// <summary>A focus area from Track Data: its name, and where it starts and ends as fractions of a lap (End &lt; Start
/// when it runs over the start/finish line).</summary>
internal sealed record TrackMapArea(string Name, double Start, double End);

/// <summary>A track's outline for the Live Racing tab, in meters east and north (point i at LapDistPct i / Count).
/// Exact when it's the site's (from a lap uploaded with track positions; north up), otherwise drawn from the car's
/// own speed and yaw rate over a clean lap (turned an arbitrary way). Areas are the track's focus areas. An exact one
/// has Mercator, where it sits in Web Mercator, for the satellite imagery under it.</summary>
internal sealed record TrackMap(IReadOnlyList<(double X, double Y)> Points, bool Exact, IReadOnlyList<TrackMapArea> Areas,
    MercatorOrigin? Mercator = null);

/// <summary>Where an exact outline's meters sit in Web Mercator: (X0, Y0) in zoom-0 pixels (the world 256 px across) at
/// its origin, and K meters per zoom-0 pixel there (LiveTrackMap.tsx's Mercator in the website).</summary>
internal sealed record MercatorOrigin(double X0, double Y0, double K);

/// <summary>A car in the session from session info, for Live Racing's field: iRacing's car index, the driver, car
/// number, car, class and class color (hex, e.g. "#ffda59"), the driver's iRating and license (e.g. "A 3.41"), and
/// the flair they picked in iRacing, normally their country (e.g. "Brazil"; the website shows its flag).</summary>
/// <summary>Another car in the session on the Live Racing tab's map: its car index, LapDistPct, color (hex), car number,
/// whether it's on pit road or off track (drawn faded), and whether it's another RacingCoach.app driver's (drawn in
/// their own color, a little larger, with a white ring, as on the website).</summary>
internal sealed record MapFieldCar(int CarIdx, double Pct, string Color, string Number, bool Dim, bool RacingCoach = false);

/// <summary>The Relative overlay's view of the field (LiveRacing.RelativeField): Version changes when the drivers do.</summary>
internal sealed record RelativeField(IReadOnlyList<FieldDriver> Drivers, int? MyCarIdx, IReadOnlyDictionary<int, string> Colors,
    IReadOnlySet<int> RacingCoachCars, double? EstimatedLap, int Version);

/// <summary>A car in the session from session info. CarPath is iRacing's folder for the car (e.g. ferrari296gt3), which the
/// website's Live Racing 3D map finds the car's 3D model by (from 1.116.0), as the car's name varies. CarId is iRacing's
/// numeric car ID, which the website matches expert laps from VRS by (from 1.125.0).</summary>
internal sealed record FieldDriver(int CarIdx, string Name, string? Number, string? Car, string? CarClass, string? ClassColor,
    int? IRating, string? License, string? Flair, string? CarPath = null, int? CarId = null);

/// <summary>
/// Live Racing (src/lib/liveRacing.ts in the website): sends the driver's live position and lap details to
/// RacingCoach.app twice a second while they're in the car (every few seconds otherwise), so they, their friends
/// and their coaches can watch them go round the track on the website's Live Racing page, and keeps the track's map
/// for the window's Live Racing tab.
///
/// Live telemetry has no track positions (iRacing only writes Lat/Lon to its .ibt files), so the car is placed on
/// the track's outline by its LapDistPct. The outline is the site's (GET /api/collector/track-outline), made from the
/// first clean lap of the track uploaded with track positions. Until the track has one, a clean lap's own path is
/// worked out from the car's speed and yaw rate (dead reckoning), its small drift spread round the lap so it closes,
/// and sent with the next live update, so the website can draw it too.
///
/// Each update also carries the field: every car in the session (iRacing's CarIdx telemetry covers all of them), so
/// the website shows the whole race, not just RacingCoach.app drivers. The drivers' names, cars and classes change
/// rarely, so they're sent only when they change or the site asks for them (needsField).
///
/// Watchers can message the driver from the website (Message Driver): the answer to an update carries the messages,
/// and typed ones are said in the driver's In-Car AI Coach voice, while ones spoken with Hold to Talk are played in
/// the watcher's own voice.
///
/// The driver's own Race Announcers on the page and the In-Car AI Coach take turns: each update says whether the
/// coach is speaking (coachSpeaking), and its answer how long an announcer line about to play lasts
/// (announcerSpeakingMs), for which the coach's speech is held.
/// </summary>
internal sealed class LiveRacing(Func<RacingCoachApi?> api, Action<string> log, Func<string>? simulator = null)
{
    private const int OutlinePoints = 500;
    // The share of the lap's steps a path must have samples in to become an outline
    private const double MinCoverage = 0.9;
    // A lap's path that ends further than this share of its length from where it started is too far off to use
    private const double MaxClosureError = 0.15;
    private static readonly TimeSpan OnTrackInterval = TimeSpan.FromMilliseconds(500);
    private static readonly TimeSpan IdleInterval = TimeSpan.FromSeconds(5);
    // How often to ask again for the site's outline while there isn't one
    private static readonly TimeSpan OutlineRetry = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(5);
    // iRacing's SessionTimeRemain and SessionLapsRemainEx/SessionLapsTotal for a session without a limit
    private const double UnlimitedSeconds = 86400 * 7 - 1;
    private const int UnlimitedLaps = 32767;

    private readonly object _lock = new();
    private TelemetryData _latest;
    private bool _hasLatest;
    private string? _track;
    private string? _trackKey;
    private int? _trackId;
    // The event's rules from session info (SetEvent)
    private object? _event;
    private string? _car;
    private IReadOnlyDictionary<int, string> _sessionTypes = new Dictionary<int, string>();
    // Each session's name (e.g. "QUALIFY", "HEAT 1") and the weekend's weather type (e.g. "Static", "Dynamic")
    private IReadOnlyDictionary<int, string> _sessionNames = new Dictionary<int, string>();
    private string? _weatherType;
    // The car's tire compounds from session info (SetTireTypes)
    private IReadOnlyDictionary<int, string>? _tireTypes;
    // The car's setup from session info (SetSetup)
    private string? _setupName;
    private string? _setupLoadType;
    private bool? _setupModified;
    // iRacing's inspection result (DriverSetupPassedTech) and whether the session is a fixed setup session
    // (WeekendOptions.IsFixedSetup), from 1.97.0
    private int? _setupPassedTech;
    private bool? _setupFixedSession;
    private TrackMap? _map;
    // The site wants this run's approximate outline (it has none saved, and hasn't been sent one)
    private bool _sendOutline = true;
    private DateTime _mapLoadedAt = DateTime.MinValue;
    private bool _mapLoading;
    private RacingCoachApi? _mapApi;
    // The site couldn't be reached or refused the update; shown until the next one works
    private RacingCoachApi? _clearedFor;

    // The field: the session's cars from session info, the driver's own car index, the subsession (0 offline), whether
    // to send the cars' details with the next update, and each car's LapDistPct and SessionTime at the last update
    // (for its rate round the lap)
    private IReadOnlyList<FieldDriver> _fieldDrivers = [];
    private int? _myCarIdx;
    private int _subSessionId;
    private bool _sendFieldDrivers = true;
    // Counts changes to the field's cars, so an answer to an update sent before a change doesn't mark it sent
    private int _fieldVersion;
    private readonly Dictionary<int, (double Pct, double Time)> _fieldPrevious = [];
    // The map's colors of the field's cars, made again when the field changes
    private Dictionary<int, string>? _mapColors;
    private int _mapColorsVersion = -1;
    // The other RacingCoach.app drivers' cars in the session, in their colors on the website (the live answer's)
    private Dictionary<int, string> _racingCoachColors = [];
    private double? _estimatedLap;
    private int? _incidentLimit;
    private double? _trackMeters;

    // Dead reckoning: the car's heading and position since the lap started, and each sample's (LapDistPct, x, y)
    private double? _prevPct;
    private double? _prevTime;
    private double _heading;
    private double _x;
    private double _y;
    private readonly List<(double Pct, double X, double Y)> _path = [];
    private bool _recordingPath;
    private bool _pathClean;

    /// <summary>The track's map, or null until there's one (the site's, or one drawn from a clean lap).</summary>
    public TrackMap? Map { get { lock (_lock) return _map; } }
    /// <summary>How many others are watching on the website right now.</summary>
    public int Watchers { get; private set; }

    /// <summary>The pit speed limiter as the simulator reports it (PitLimiter): true on, false off, null unknown.
    /// Every live update carries it, and a change sends one at once rather than at the next interval.</summary>
    public bool? PitLimiterActive { get; private set; }

    // ACC's damage areas (OnSimulatorDamage) and when they came; iRacing's repair times are read from its samples
    private CarDamageReading? _simulatorDamage;
    private DateTime _simulatorDamageAt;
    private static readonly TimeSpan SimulatorDamageStale = TimeSpan.FromSeconds(3);

    /// <summary>The car's damage as the simulator reports it (CarDamage in Core), or null when it doesn't say.</summary>
    public CarDamageReading? Damage { get { lock (_lock) return _hasLatest ? DamageOf(_latest) : null; } }

    // Released when something worth sending at once happens (the pit limiter changing), to cut the wait short
    private readonly SemaphoreSlim _sendNow = new(0, 1);
    /// <summary>The last live update reached the site.</summary>
    public bool Sharing { get; private set; }
    /// <summary>Why the last live update didn't reach the site, or null: a Loc key for the collector's own reasons
    /// (shown in the user's language), else the site's or the network's message.</summary>
    public string? Problem { get; private set; }

    /// <summary>Session info: the event's rules (WeekendInfo and its WeekendOptions), sent with each update so the
    /// website's Race Engineer can answer questions about the event. Values iRacing doesn't give are null. RaceWeek
    /// and the series and season IDs are left out: they're numbers a driver wouldn't recognize.</summary>
    public void SetEvent(WeekendInfo? weekend)
    {
        static string? Text(object? value) => value?.ToString()?.Trim() is { Length: > 0 } text ? text[..Math.Min(text.Length, 100)] : null;
        static bool? Flag(int? value) => value is { } number ? number != 0 : null;
        static int? Count(int? value) => value is > 0 and <= 1000 ? value : null;

        var options = weekend?.WeekendOptions;
        object? rules = weekend is null
            ? null
            : new
            {
                official = Flag(weekend.Official),
                league = Flag(weekend.LeagueID),
                eventType = Text(weekend.EventType),
                category = Text(weekend.Category),
                teamRacing = Flag(weekend.TeamRacing),
                heatRacing = Flag(weekend.HeatRacing),
                carClasses = Count(weekend.NumCarClasses),
                minDrivers = Count(weekend.MinDrivers),
                maxDrivers = Count(weekend.MaxDrivers),
                turns = Count(weekend.TrackNumTurns),
                trackType = Text(weekend.TrackType),
                pitSpeedLimit = Text(weekend.TrackPitSpeedLimit),
                standingStart = Flag(options?.StandingStart),
                startingGrid = Text(options?.StartingGrid),
                qualifyScoring = Text(options?.QualifyScoring),
                courseCautions = Text(options?.CourseCautions),
                restarts = Text(options?.Restarts),
                fixedSetup = Flag(options?.IsFixedSetup),
                // Numbers, or "unlimited"
                incidentLimit = Text(options?.IncidentLimit),
                incidentWarning = Text(options?.IncidentWarningInitialLimit),
                fastRepairs = Text(options?.FastRepairsLimit),
                greenWhiteCheckered = Text(options?.GreenWhiteCheckeredLimit),
                jokerLaps = Count(options?.NumJokerLaps),
                timeOfDay = Text(options?.TimeOfDay),
            };
        lock (_lock)
            _event = rules;
    }

    /// <summary>iRacing's numeric ID of the layout (WeekendInfo.TrackID), sent with each update beside its key, which the
    /// website matches expert laps from VRS by (from 1.125.0); null for other simulators.</summary>
    public void SetTrackId(int? trackId)
    {
        lock (_lock)
            _trackId = trackId;
    }

    /// <summary>Session info: the track being driven (as the laps name it), iRacing's key for it, the car, each
    /// session's type and name, and the weather type. A new track starts its map again.</summary>
    public void SetTrack(string track, string? trackKey, string car, IReadOnlyDictionary<int, string> sessionTypes,
        IReadOnlyDictionary<int, string> sessionNames, string? weatherType)
    {
        lock (_lock)
        {
            _car = car;
            _sessionTypes = sessionTypes;
            _sessionNames = sessionNames;
            _weatherType = weatherType;
            if (_track == track && _trackKey == trackKey)
                return;
            _track = track;
            _trackKey = trackKey;
            _map = null;
            _sendOutline = true;
            _mapLoadedAt = DateTime.MinValue;
            _pendingAreas = null;
            ResetPath();
            // The approximate map drawn on an earlier visit, until the site's exact one loads (TrackMapCache)
            if (TrackMapCache.Load(CacheSimulator, trackKey ?? track) is { } saved)
            {
                _map = new TrackMap(saved, Exact: false, []);
                log("Live Racing: using the approximate map of the track drawn on an earlier lap.");
            }
        }
    }

    private string CacheSimulator => simulator?.Invoke() ?? "iracing";

    /// <summary>Session info: the car's setup (DriverSetupName, DriverSetupLoadTypeName, e.g. "fixed", and whether it's
    /// been changed since it was loaded), sent with each update for the website's Setup Engineer.</summary>
    public void SetSetup(string? name, string? loadType, bool? modified, int? passedTech = null, bool? fixedSession = null)
    {
        lock (_lock)
        {
            _setupName = string.IsNullOrWhiteSpace(name) ? null : name.Trim();
            _setupLoadType = string.IsNullOrWhiteSpace(loadType) ? null : loadType.Trim();
            _setupModified = modified;
            _setupPassedTech = passedTech;
            _setupFixedSession = fixedSession;
        }
    }

    /// <summary>Session info: the car's tire compounds by TireIndex (DriverInfo.DriverTires), sent with each update
    /// with the fitted one (PlayerTireCompound) for the website's wet-weather coaching.</summary>
    public void SetTireTypes(IReadOnlyDictionary<int, string>? tireTypes)
    {
        lock (_lock)
            _tireTypes = tireTypes;
    }

    /// <summary>Session info: the subsession, the driver's own car index and every car in the session. Sent with the
    /// next update when they've changed.</summary>
    public void SetField(int subSessionId, int? myCarIdx, IReadOnlyList<FieldDriver> drivers)
    {
        lock (_lock)
        {
            if (_subSessionId == subSessionId && _myCarIdx == myCarIdx && _fieldDrivers.SequenceEqual(drivers))
                return;
            if (_subSessionId != subSessionId)
            {
                _fieldPrevious.Clear();
                _racingCoachColors = [];
            }
            _subSessionId = subSessionId;
            _myCarIdx = myCarIdx;
            _fieldDrivers = drivers;
            _sendFieldDrivers = true;
            _fieldVersion++;
        }
    }

    /// <summary>The other cars in the session for the Live Racing tab's map, each where it is on the lap and in its
    /// color (DriverColors, as the website gives it; another RacingCoach.app driver in their own color, the one the
    /// site's live answer gives); empty without session info.</summary>
    public IReadOnlyList<MapFieldCar> MapField(in TelemetryData d)
    {
        lock (_lock)
        {
            if (_fieldDrivers.Count == 0 || d.CarIdxLapDistPct is not { } pcts)
                return [];
            if (_mapColorsVersion != _fieldVersion || _mapColors is null)
            {
                _mapColors = DriverColors.SessionCarColors(_fieldDrivers.Select(f => f.CarIdx), _myCarIdx);
                _mapColorsVersion = _fieldVersion;
            }
            var cars = new List<MapFieldCar>(_fieldDrivers.Count);
            foreach (var driver in _fieldDrivers)
            {
                var i = driver.CarIdx;
                if (i == _myCarIdx || At(pcts, i) is not (>= 0 and <= 1 and var pct))
                    continue;
                var dim = At(d.CarIdxOnPitRoad, i) == true || At(d.CarIdxTrackSurface, i) == TrackLocation.OffTrack;
                var color = _racingCoachColors.GetValueOrDefault(i) ?? _mapColors.GetValueOrDefault(i, DriverColors.Palette[0]);
                cars.Add(new MapFieldCar(i, pct, color, driver.Number ?? "", dim, _racingCoachColors.ContainsKey(i)));
            }
            return cars;
        }
    }

    /// <summary>The field for the Relative overlay (RelativeWindow): every car's driver, the driver's own car index, each
    /// car's color as the map draws it, and the session's estimate of the driver's lap. Empty without session info.</summary>
    public RelativeField RelativeField()
    {
        lock (_lock)
        {
            if (_mapColorsVersion != _fieldVersion || _mapColors is null)
            {
                _mapColors = DriverColors.SessionCarColors(_fieldDrivers.Select(f => f.CarIdx), _myCarIdx);
                _mapColorsVersion = _fieldVersion;
            }
            var colors = new Dictionary<int, string>(_mapColors);
            foreach (var (idx, color) in _racingCoachColors)
                colors[idx] = color;
            return new RelativeField(_fieldDrivers, _myCarIdx, colors, _racingCoachColors.Keys.ToHashSet(), _estimatedLap, _fieldVersion);
        }
    }

    /// <summary>The session's details the Standings and Radar overlays need: the incident limit (WeekendOptions'
    /// IncidentLimit, null when unlimited) and the track's length in meters.</summary>
    public void SetOverlaySession(string? incidentLimit, double? trackMeters)
    {
        lock (_lock)
        {
            _incidentLimit = int.TryParse(incidentLimit?.Trim(), out var limit) && limit > 0 ? limit : null;
            _trackMeters = trackMeters is > 100 ? trackMeters : null;
        }
    }

    /// <summary>The overlays' session details: the incident limit, the track's length (m), and each session's type and
    /// name by number.</summary>
    public (int? IncidentLimit, double? TrackMeters, IReadOnlyDictionary<int, string> Types, IReadOnlyDictionary<int, string> Names) OverlaySession()
    {
        lock (_lock)
            return (_incidentLimit, _trackMeters, _sessionTypes, _sessionNames);
    }

    /// <summary>Session info's estimate of the driver's car's lap (DriverInfo.DriverCarEstLapTime), for the Relative
    /// overlay's gaps before the driver has a lap time.</summary>
    public void SetEstimatedLap(double? seconds)
    {
        lock (_lock)
            _estimatedLap = seconds is > 10 and < 3600 ? seconds : null;
    }

    /// <summary>The upload key changed: the map is asked for again with it.</summary>
    public void Refresh()
    {
        lock (_lock)
            _mapLoadedAt = DateTime.MinValue;
    }

    public void OnDisconnected()
    {
        lock (_lock)
        {
            _hasLatest = false;
            PitLimiterActive = null;
            _simulatorDamage = null;
            _impacts.Reset();
            _damageCheck.Reset();
            _impactsMeasured = false;
            ResetPath();
            _fieldPrevious.Clear();
            _racingCoachColors = [];
            _inputs.Clear();
        }
        _ = ClearAsync();
    }

    public void OnSample(in TelemetryData d)
    {
        lock (_lock)
        {
            _latest = d;
            _hasLatest = true;
            TrackPitLimiter(d);
            TrackImpacts(d);
            TrackPath(d);
            RecordInputs(d);
            TrackFuel(d);
        }
    }

    // ---------------------------------------------------------------- Damage

    /// <summary>A simulator's damage areas with its live sample (ACC's carDamage).</summary>
    public void OnSimulatorDamage(CarDamageReading damage)
    {
        lock (_lock)
        {
            _simulatorDamage = damage;
            _simulatorDamageAt = DateTime.UtcNow;
        }
    }

    /// <summary>Where iRacing's own damage variables say the car is damaged (<see cref="IRacingDamage"/>), or null.</summary>
    public Func<CarDamageAreas?>? IRacingDamageAreas { get; set; }

    // Impacts in the live accelerations, kept until the car is reset to the pits (ImpactDamageEstimator in Core); fed
    // every sample, under _lock
    private readonly ImpactDamageEstimator _impacts = new();
    private bool _impactsMeasured;
    // Which of them iRacing agrees did damage
    private readonly DamageCheck _damageCheck = new();

    private void TrackImpacts(in TelemetryData d)
    {
        var before = _impacts.Current;
        _impacts.Update(ImpactInputs.From(d));
        _impactsMeasured |= d.LatAccel is not null && d.LongAccel is not null;
        if (!ReferenceEquals(before, _impacts.Current) && _impacts.Current.LastHit is { } hit)
            ImpactDetected?.Invoke(hit);
        if (d.IsReplayPlaying != true)
            _damageCheck.Update(d.SessionTime, _impacts.Current, d.EngineWarnings is { } bits ? (int)bits : null,
                d.SessionFlags is { } flags ? (uint)flags : null, IRacingDamageAreas?.Invoke());
    }

    /// <summary>A hit the accelerations show (on the thread reading telemetry, under the lock: keep it short).</summary>
    public event Action<ImpactHit>? ImpactDetected;

    /// <summary>Whether iRacing says a hit damaged the car (DamageCheck), on the same thread.</summary>
    public event Action<ImpactHit, bool>? ImpactChecked
    {
        add => _damageCheck.Checked += value;
        remove => _damageCheck.Checked -= value;
    }

    // Called under _lock: the simulator's own damage, with the estimate from the accelerations as far as iRacing agrees
    private CarDamageReading? DamageOf(in TelemetryData d)
    {
        var simulator = _simulatorDamage is { } areas && DateTime.UtcNow - _simulatorDamageAt < SimulatorDamageStale
            ? areas
            : CarDamage.FromIRacing(d.PitRepairLeft, d.PitOptRepairLeft, d.IsReplayPlaying);
        if (d.IsReplayPlaying != true && _damageCheck.Result() is { Reported: { } reported } said)
            return (simulator ?? new CarDamageReading(null, null, null)) with
            {
                Areas = said.Areas, Impacts = _impactsMeasured || said.Impacts.Any ? said.Impacts : null, Reported = reported,
            };
        if (!_impactsMeasured)
            return simulator;
        return (simulator ?? new CarDamageReading(null, null, null)) with { Impacts = _impacts.Current };
    }

    private object? DamagePayload(in TelemetryData d) => DamageOf(d) is { } damage
        ? new
        {
            repairSeconds = damage.RepairSeconds,
            optionalRepairSeconds = damage.OptionalRepairSeconds,
            areas = damage.Areas is { } a ? new { front = a.Front, rear = a.Rear, left = a.Left, right = a.Right, centre = a.Centre } : null,
            // Whether iRacing says the car is damaged (from 1.153.0); null when it can't be asked
            reported = damage.Reported,
            // The estimate from the accelerations, as far as iRacing agrees: each zone hit with its severity (1-10), the worst, and the latest hit
            impacts = damage.Impacts is { } i
                ? new
                {
                    severity = i.Severity,
                    zones = i.Zones.ToDictionary(z => ImpactDamage.Name(z.Key), z => z.Value),
                    lastHit = i.LastHit is { } h ? new { zone = ImpactDamage.Name(h.Zone), severity = h.Severity, peakG = h.PeakG } : null,
                }
                : null,
        }
        : null;

    // ---------------------------------------------------------------- Pit limiter

    private void TrackPitLimiter(in TelemetryData d)
    {
        var active = PitLimiter.FromIRacingEngineWarnings(d.EngineWarnings is { } bits ? (int)bits : null, d.IsReplayPlaying);
        if (active == PitLimiterActive)
            return;
        PitLimiterActive = active;
        SendNow();
    }

    private void SendNow()
    {
        if (_sendNow.CurrentCount == 0)
        {
            try { _sendNow.Release(); }
            catch (SemaphoreFullException) { /* already due */ }
        }
    }

    // ---------------------------------------------------------------- Telemetry adjustment

    private volatile AdjustmentChange? _adjustment;
    // The change last logged as not having reached the site, so it's said once and not with every try
    private long? _adjustmentUnsent;

    /// <summary>The telemetry adjustment changed (TelemetryAdjuster): the next live update goes now. Every update carries
    /// the latest one, so the site is right again with the first that reaches it after being away, and several quick turns
    /// of an encoder go as one. The site only shows it; it never sends one back.</summary>
    public void OnAdjustment(AdjustmentChange change)
    {
        _adjustment = change;
        SendNow();
    }

    internal static object? AdjustmentPayload(AdjustmentChange? adjustment) => adjustment is not { } change ? null : new
    {
        @event = "telemetryAdjustmentChanged",
        previousProfile = change.Previous is { } previous ? TelemetryAdjuster.Name(previous) : null,
        currentProfile = TelemetryAdjuster.Name(change.Current),
        profileIndex = change.Index,
        source = TelemetryAdjuster.WireName(change.Source),
        direction = change.Direction,
        sequence = change.Sequence,
        timestamp = change.At.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture),
    };

    // ---------------------------------------------------------------- Fuel

    // The fuel used on each of the last few green laps (no pit road, no refuel), for the Race Engineer's fuel numbers
    private const int FuelLapsKept = 3;
    private readonly Queue<double> _fuelUses = [];
    private int? _fuelSession;
    private int? _fuelLap;
    private float? _fuelAtLapStart;
    private bool _fuelLapClean;

    private void TrackFuel(in TelemetryData d)
    {
        if (d.IsReplayPlaying == true || d.FuelLevel is not { } fuel || d.Lap is not { } lap)
            return;
        if (d.SessionNum != _fuelSession)
        {
            _fuelSession = d.SessionNum;
            _fuelUses.Clear();
            _fuelLap = null;
        }
        if (_fuelAtLapStart is { } before && fuel > before + 0.2f)
            _fuelLap = null; // refuelled: this lap doesn't count
        if (d.OnPitRoad == true || d.IsOnTrack != true)
            _fuelLapClean = false;
        if (lap == _fuelLap)
            return;
        if (_fuelLap is { } previous && lap == previous + 1 && _fuelLapClean && _fuelAtLapStart is { } start && start - fuel > 0)
        {
            _fuelUses.Enqueue(start - fuel);
            while (_fuelUses.Count > FuelLapsKept)
                _fuelUses.Dequeue();
        }
        _fuelLap = lap;
        _fuelAtLapStart = fuel;
        _fuelLapClean = d.OnPitRoad != true && d.IsOnTrack == true;
    }

    private double? FuelPerLap() => _fuelUses.Count > 0 ? Math.Round(_fuelUses.Average(), 3) : null;

    // ---------------------------------------------------------------- The driver's inputs

    // The driver's inputs 20 times a second since the last update, sent with the next one so the website can play
    // them back smoothly: [SessionTime, throttle, brake, steering (radians, + left), gear, speed (m/s), delta to best]
    private const double InputInterval = 0.05;
    // At most 5 s of them, should the site be slow to answer
    private const int MaxInputs = 100;
    private readonly List<double?[]> _inputs = [];
    private double _lastInputTime = double.NegativeInfinity;

    private void RecordInputs(in TelemetryData d)
    {
        if (d.IsOnTrack != true || d.IsReplayPlaying == true || d.SessionTime is not { } time)
        {
            _inputs.Clear();
            return;
        }
        // a new session starts SessionTime again
        if (time < _lastInputTime)
            _inputs.Clear();
        else if (time - _lastInputTime < InputInterval)
            return;
        _lastInputTime = time;
        if (_inputs.Count >= MaxInputs)
            _inputs.RemoveAt(0);
        _inputs.Add([
            Math.Round(time, 3),
            d.Throttle is { } throttle ? Math.Round(Math.Clamp(throttle, 0, 1), 3) : null,
            d.Brake is { } brake ? Math.Round(Math.Clamp(brake, 0, 1), 3) : null,
            d.SteeringWheelAngle is { } steering ? Math.Round(Math.Clamp(steering, -20, 20), 3) : null,
            d.Gear is >= -1 and <= 20 ? d.Gear : null,
            d.Speed is { } speed ? Math.Round(Math.Clamp(speed, 0, 200), 2) : null,
            d.LapDeltaToBestLap is { } delta && Math.Abs(delta) < 3600 ? Math.Round(delta, 3) : null,
        ]);
    }

    // ---------------------------------------------------------------- Drawing the track from a lap

    private void ResetPath()
    {
        _prevPct = _prevTime = null;
        _path.Clear();
        _recordingPath = false;
    }

    private void TrackPath(in TelemetryData d)
    {
        if (d.IsOnTrack != true || d.IsReplayPlaying == true || d.LapDistPct is not { } pctF || pctF < 0
            || d.SessionTime is not { } time || d.Speed is not { } speed || d.YawRate is not { } yawRate)
        {
            ResetPath();
            return;
        }
        double pct = pctF;
        if (_prevPct is not { } prevPct || _prevTime is not { } prevTime || time - prevTime is <= 0 or > 0.5)
        {
            ResetPath();
            _prevPct = pct;
            _prevTime = time;
            return;
        }
        var dt = time - prevTime;
        var crossed = prevPct > 0.9 && pct < 0.1;
        var step = pct - prevPct;
        if (!crossed && step is < -0.001 or > 0.02)
        {
            // backwards, or a jump (a reset or a tow)
            ResetPath();
            _prevPct = pct;
            _prevTime = time;
            return;
        }
        _prevPct = pct;
        _prevTime = time;

        // VelocityX/VelocityY are in the car's frame (forward, left); the heading turns left with a positive yaw rate
        _heading += yawRate * dt;
        double forward = d.VelocityX ?? speed;
        double left = d.VelocityY ?? 0;
        var (sin, cos) = Math.SinCos(_heading);
        _x += (forward * cos - left * sin) * dt;
        _y += (forward * sin + left * cos) * dt;
        if (d.OnPitRoad == true)
            _pathClean = false;

        if (crossed)
        {
            if (_recordingPath && _pathClean && _map is null)
            {
                _path.Add((pct + 1, _x, _y));
                if (OutlineFromPath(_path) is { } points)
                {
                    _map = new TrackMap(points, Exact: false, _pendingAreas ?? []);
                    if ((_trackKey ?? _track) is { } cacheTrack)
                        TrackMapCache.Save(CacheSimulator, cacheTrack, points);
                    log("Live Racing: drew an approximate map of the track from your last lap.");
                }
            }
            _path.Clear();
            _recordingPath = true;
            _pathClean = d.OnPitRoad != true;
        }
        if (_recordingPath)
            _path.Add((pct, _x, _y));
    }

    // The lap's path as an outline: its drift spread round the lap so it ends where it started, each step's average
    // position, gaps filled in a straight line. null if it doesn't cover enough of the lap or drifted too far.
    private static IReadOnlyList<(double X, double Y)>? OutlineFromPath(List<(double Pct, double X, double Y)> path)
    {
        if (path.Count < OutlinePoints)
            return null;
        var (start, end) = (path[0], path[^1]);
        var span = end.Pct - start.Pct;
        if (span is < 0.95 or > 1.05)
            return null;
        double length = 0;
        for (var i = 1; i < path.Count; i++)
            length += Math.Sqrt(Math.Pow(path[i].X - path[i - 1].X, 2) + Math.Pow(path[i].Y - path[i - 1].Y, 2));
        var (errorX, errorY) = (end.X - start.X, end.Y - start.Y);
        if (length <= 0 || Math.Sqrt(errorX * errorX + errorY * errorY) > length * MaxClosureError)
            return null;

        var sums = new (double X, double Y, int N)[OutlinePoints];
        foreach (var (pct, x, y) in path)
        {
            var share = (pct - start.Pct) / span;
            var step = (int)Math.Floor((pct % 1 + 1) % 1 * OutlinePoints) % OutlinePoints;
            sums[step] = (sums[step].X + x - errorX * share, sums[step].Y + y - errorY * share, sums[step].N + 1);
        }
        var filled = Enumerable.Range(0, OutlinePoints).Where(i => sums[i].N > 0).ToList();
        if (filled.Count < OutlinePoints * MinCoverage)
            return null;
        var points = new (double X, double Y)[OutlinePoints];
        foreach (var i in filled)
            points[i] = (sums[i].X / sums[i].N, sums[i].Y / sums[i].N);
        for (var k = 0; k < filled.Count; k++)
        {
            var from = filled[k];
            var to = filled[(k + 1) % filled.Count];
            var gap = (to - from + OutlinePoints) % OutlinePoints;
            for (var g = 1; g < gap; g++)
            {
                var t = (double)g / gap;
                points[(from + g) % OutlinePoints] = (points[from].X + (points[to].X - points[from].X) * t,
                    points[from].Y + (points[to].Y - points[from].Y) * t);
            }
        }
        // Centered, so the site gets small numbers
        var (cx, cy) = (points.Average(p => p.X), points.Average(p => p.Y));
        return points.Select(p => (Math.Round(p.X - cx, 2), Math.Round(p.Y - cy, 2))).ToArray();
    }

    // ---------------------------------------------------------------- Sending

    /// <summary>Sends live updates until cancelled, then tells the site the driver has gone.</summary>
    public async Task RunAsync(CancellationToken cancel)
    {
        try
        {
            while (!cancel.IsCancellationRequested)
            {
                var onTrack = await SendAsync(cancel);
                // The interval, or sooner when the pit limiter or the telemetry adjustment changes
                await _sendNow.WaitAsync(onTrack ? OnTrackInterval : IdleInterval, cancel);
            }
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested)
        {
            // closing
        }
        await ClearAsync();
    }

    // One live update; true while the driver is in the car (so the next goes soon)
    private async Task<bool> SendAsync(CancellationToken cancel)
    {
        var client = api();
        object payload;
        bool onTrack;
        string? trackKey;
        int fieldVersion;
        var adjustment = _adjustment;
        lock (_lock)
        {
            if (client is null || !_hasLatest || _track is null || _car is null)
            {
                Sharing = false;
                Watchers = 0;
                Problem = client is null ? "main.liveNeedsKey" : null;
                return false;
            }
            var d = _latest;
            onTrack = d.IsOnTrack == true && d.IsReplayPlaying != true;
            trackKey = _trackKey;
            fieldVersion = _fieldVersion;
            payload = new
            {
                track = _track,
                trackKey,
                trackId = _trackId,
                // The event's rules (from 1.143.0)
                @event = _event,
                // The simulator read (CollectorEngine.Simulator: iracing, acc or ac), for the lighting agent's events
                simulator = simulator?.Invoke(),
                car = _car,
                sessionType = d.SessionNum is { } num ? _sessionTypes.GetValueOrDefault(num) : null,
                sessionName = d.SessionNum is { } nameNum ? _sessionNames.GetValueOrDefault(nameNum) : null,
                // iRacing's bits: the session's flag (green, yellow, checkered, ...) and the driver's own (blue, black,
                // ...); unsigned, as StartGo is the top bit
                sessionFlags = d.SessionFlags is { } flags ? (long)(uint)flags : (long?)null,
                sessionState = d.SessionState is { } state ? (int)state : (int?)null,
                weather = Weather(d),
                tires = Tires(d),
                onTrack,
                onPitRoad = d.OnPitRoad,
                // The pit speed limiter (from 1.104.0): true, false, or null when the simulator doesn't say
                pitLimiterActive = PitLimiterActive,
                // Which telemetry adjustment profile is on, and its last change (from 1.154.0; ten profiles from 1.155.0)
                telemetryAdjustment = AdjustmentPayload(adjustment),
                // The car's damage (from 1.114.0): iRacing's repair times, or ACC's damaged areas; null when not reported
                damage = DamagePayload(d),
                lap = d.Lap,
                pct = d.LapDistPct is { } pct ? Math.Clamp(Math.Round(pct, 5), 0, 1) : (double?)null,
                speed = d.Speed is { } speed ? Math.Clamp(Math.Round(speed, 2), 0, 200) : (double?)null,
                gear = d.Gear,
                rpm = d.RPM is { } rpm ? Math.Max(0, Math.Round(rpm)) : (double?)null,
                throttle = d.Throttle is { } throttle ? Math.Clamp(Math.Round(throttle, 3), 0, 1) : (double?)null,
                brake = d.Brake is { } brake ? Math.Clamp(Math.Round(brake, 3), 0, 1) : (double?)null,
                currentLapTime = LapSeconds(d.LapCurrentLapTime),
                lastLapTime = LapSeconds(d.LapLastLapTime),
                bestLapTime = LapSeconds(d.LapBestLapTime),
                deltaToBest = d.LapDeltaToBestLap is { } delta && Math.Abs(delta) < 3600 ? Math.Round(delta, 3) : (double?)null,
                position = d.PlayerCarPosition is >= 0 and <= 1000 ? d.PlayerCarPosition : null,
                incidents = d.PlayerCarMyIncidentCount is >= 0 ? d.PlayerCarMyIncidentCount : null,
                steering = d.SteeringWheelAngle is { } steer ? Math.Round(Math.Clamp(steer, -20, 20), 3) : (double?)null,
                sessionTimeRemain = d.SessionTimeRemain is >= 0 and < UnlimitedSeconds and var remain ? Math.Round(remain, 1) : (double?)null,
                sessionLapsRemain = d.SessionLapsRemainEx is >= 0 and < UnlimitedLaps and var lapsLeft ? lapsLeft : (int?)null,
                sessionLapsTotal = d.SessionLapsTotal is > 0 and < UnlimitedLaps and var lapsTotal ? lapsTotal : (int?)null,
                acceptsMessages = true,
                acceptsVoiceMessages = true,
                coachSpeaking = Voice.Busy,
                fuelLevel = d.FuelLevel is { } fuelLevel && fuelLevel >= 0 ? Math.Round(fuelLevel, 2) : (double?)null,
                fuelPerLap = FuelPerLap(),
                // The share of the tank left (from 1.95.0), for the fuel gauges on the Live Racing page and the TV
                fuelLevelPct = d.FuelLevelPct is { } fuelPct && double.IsFinite(fuelPct) ? Math.Round(Math.Clamp(fuelPct, 0, 1), 4) : (double?)null,
                setup = new
                {
                    name = _setupName,
                    loadType = _setupLoadType,
                    modified = _setupModified,
                    passedTech = _setupPassedTech,
                    fixedSession = _setupFixedSession,
                    brakeBias = d.dcBrakeBias is { } bias && double.IsFinite(bias) && Math.Abs(bias) <= 100
                        ? Math.Round(bias, 2)
                        : (double?)null,
                },
                inputs = TakeInputs(),
                outline = _sendOutline && _map is { Exact: false } map
                    ? new { kind = "meters", points = map.Points.Select(p => new[] { p.X, p.Y }).ToArray() }
                    : null,
                field = Field(d),
            };
        }

        _ = LoadMapIfDueAsync(client, trackKey);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(RequestTimeout);
        try
        {
            var answer = await client.SendLiveAsync(payload, timeout.Token);
            if (!Sharing)
                log("Live Racing: sharing your driving live on RacingCoach.app.");
            Sharing = true;
            Problem = null;
            if (_adjustmentUnsent is not null && adjustment is not null)
            {
                _adjustmentUnsent = null;
                log($"{TelemetryAdjuster.LogTag} RacingCoach.app has {TelemetryAdjuster.Name(adjustment.Current)} ({adjustment.Index}) now");
            }
            Watchers = answer.Watchers;
            _clearedFor = null;
            Voice.SetLiveRadio(answer.LiveRadio);
            if (answer.AnnouncerSpeakingMs > 0)
                Voice.HoldFor(TimeSpan.FromMilliseconds(answer.AnnouncerSpeakingMs));
            foreach (var message in answer.Messages ?? [])
            {
                if (message.AudioId is { } audioId)
                {
                    // Not the watcher's name or words: the activity log is uploaded (LogUploader); Voice says them
                    log("Live Racing: a voice message from a watcher");
                    Voice.PlayRecording(() => client.GetVoiceMessageAsync(audioId, CancellationToken.None), message.Text);
                }
                else
                {
                    // the In-Car AI Coach's weather alerts come from RacingCoach (WEATHER_ALERT_SENDER on the site)
                    log(message.From == "RacingCoach" ? $"In-Car AI Coach: {message.Text}" : "Live Racing: a message from a watcher");
                    Voice.Say(message.Text);
                }
            }
            lock (_lock)
            {
                _sendOutline = answer.NeedsOutline;
                _racingCoachColors = (answer.RacingCoachCars ?? []).GroupBy(c => c.Idx).ToDictionary(g => g.Key, g => g.First().Color);
                if (_fieldVersion == fieldVersion)
                    _sendFieldDrivers = answer.NeedsField;
                // The site has had an outline made since the map was loaded (a lap with track positions uploaded)
                if (answer.SavedOutline && _map is not { Exact: true })
                    _mapLoadedAt = DateTime.MinValue;
            }
        }
        catch (Exception e) when (e is HttpRequestException or UnauthorizedAccessException or JsonException
            || (e is TaskCanceledException && !cancel.IsCancellationRequested))
        {
            Sharing = false;
            Watchers = 0;
            Problem = e is TaskCanceledException ? "main.siteTimeout" : e.Message;
            if (adjustment is { Previous: not null } && _adjustmentUnsent != adjustment.Sequence)
            {
                _adjustmentUnsent = adjustment.Sequence;
                log($"{TelemetryAdjuster.LogTag} {TelemetryAdjuster.Name(adjustment.Current)} ({adjustment.Index}) is on here but failed to reach RacingCoach.app; it goes again with the next update: {e.Message}");
            }
        }
        return onTrack;
    }

    // Every car in the session as it is now, with the cars' details when they're due; null without session info.
    // Called under the lock.
    private object? Field(in TelemetryData d)
    {
        if (_fieldDrivers.Count == 0 || d.CarIdxLapDistPct is not { } pcts)
            return null;
        double? time = d.SessionTime;
        var cars = new List<object>(_fieldDrivers.Count);
        foreach (var driver in _fieldDrivers)
        {
            var i = driver.CarIdx;
            double? pct = At(pcts, i) is >= 0 and <= 1 and var p ? Math.Round(p, 5) : null;
            double? rate = null;
            if (pct is { } now && time is { } t)
            {
                if (_fieldPrevious.TryGetValue(i, out var previous) && t - previous.Time is > 0.1 and < 10)
                {
                    // the short way round the lap, so crossing the line isn't a lap backwards
                    var step = ((now - previous.Pct) % 1 + 1.5) % 1 - 0.5;
                    rate = step > 0 ? Math.Round(Math.Min(step / (t - previous.Time), 0.1), 6) : 0;
                }
                _fieldPrevious[i] = (now, t);
            }
            else
                _fieldPrevious.Remove(i);
            cars.Add(new
            {
                idx = i,
                pct,
                rate,
                lap = At(d.CarIdxLap, i) is >= 0 and var lap ? lap : (int?)null,
                lapsDone = At(d.CarIdxLapCompleted, i) is >= 0 and var done ? done : (int?)null,
                position = At(d.CarIdxPosition, i) is > 0 and <= 1000 and var pos ? pos : (int?)null,
                classPosition = At(d.CarIdxClassPosition, i) is > 0 and <= 1000 and var cpos ? cpos : (int?)null,
                onPitRoad = At(d.CarIdxOnPitRoad, i),
                offTrack = At(d.CarIdxTrackSurface, i) == TrackLocation.OffTrack,
                lastLapTime = LapSeconds(At(d.CarIdxLastLapTime, i)),
                bestLapTime = LapSeconds(At(d.CarIdxBestLapTime, i)),
                f2Time = At(d.CarIdxF2Time, i) is >= 0 and < 86400 and var f2 ? Math.Round(f2, 3) : (double?)null,
                gear = At(d.CarIdxGear, i) is >= -1 and <= 20 and var gear ? gear : (int?)null,
            });
        }
        var drivers = _sendFieldDrivers
            ? _fieldDrivers.Select(f => new
            {
                idx = f.CarIdx,
                name = f.Name,
                number = f.Number,
                car = f.Car,
                carClass = f.CarClass,
                classColor = f.ClassColor,
                iRating = f.IRating,
                license = f.License,
                flair = f.Flair,
                carPath = f.CarPath,
                carId = f.CarId,
            }).ToArray()
            : null;
        return new { subSessionId = _subSessionId, myCarIdx = _myCarIdx, cars, drivers };
    }

    // The weather now: temperatures in °C, humidity and rain 0-1, wind in m/s and radians, skies 0 clear to 3
    // overcast, wetness iRacing's 0 unknown, 1 dry to 7 extremely wet, the sun's height in radians (below 0 at night).
    // Called under the lock.
    private object Weather(in TelemetryData d) => new
    {
        type = _weatherType,
        airTemp = Rounded(d.AirTemp, 1),
        trackTemp = Rounded(d.TrackTempCrew, 1),
        humidity = d.RelativeHumidity is >= 0 and <= 1 and var humidity ? Math.Round(humidity, 3) : (double?)null,
        windSpeed = d.WindVel is >= 0 and < 200 and var wind ? Math.Round(wind, 2) : (double?)null,
        windDir = Rounded(d.WindDir, 3),
        skies = d.Skies is >= 0 and <= 3 ? d.Skies : null,
        precipitation = d.Precipitation is >= 0 and <= 1 and var rain ? Math.Round(rain, 3) : (double?)null,
        wetness = d.TrackWetness is { } wetness ? (int)wetness : (int?)null,
        declaredWet = d.WeatherDeclaredWet,
        solarAltitude = Rounded(d.SolarAltitude, 3),
    };

    // The fitted tires (PlayerTireCompound), the compound picked for the next stop (PitSvTireCompound) and the car's
    // compounds; null when iRacing reports none of them. Called under the lock.
    private object? Tires(in TelemetryData d)
    {
        int? compound = d.PlayerTireCompound is >= 0 and <= 50 and var c ? c : null;
        int? pit = d.PitSvTireCompound is >= 0 and <= 50 and var p ? p : null;
        var available = _tireTypes?.Where(t => t.Key is >= 0 and <= 50).Take(20).Select(t => new { index = t.Key, type = t.Value }).ToArray();
        if (compound is null && pit is null && available is not { Length: > 0 })
            return null;
        return new { compound, pitCompound = pit, available = available is { Length: > 0 } ? available : null };
    }

    private static double? Rounded(float? value, int digits) =>
        value is { } v && float.IsFinite(v) && Math.Abs(v) < 1000 ? Math.Round(v, digits) : null;

    // The inputs recorded since the last update, or null when there are none. Called under the lock.
    private double?[][]? TakeInputs()
    {
        if (_inputs.Count == 0)
            return null;
        var inputs = _inputs.ToArray();
        _inputs.Clear();
        return inputs;
    }

    private static T? At<T>(T[]? values, int i) where T : struct => values is not null && i >= 0 && i < values.Length ? values[i] : null;

    // iRacing gives 0 or -1 when there's no time
    private static double? LapSeconds(float? seconds) => seconds is > 0 and < 86400 ? Math.Round(seconds.Value, 3) : null;

    // The site's outline of the track, when it hasn't been asked for since the track (or key) changed, or for a while
    // without one
    private async Task LoadMapIfDueAsync(RacingCoachApi client, string? trackKey)
    {
        lock (_lock)
        {
            var due = _mapApi != client || (_map is not { Exact: true } && DateTime.UtcNow - _mapLoadedAt >= OutlineRetry);
            if (trackKey is null || _mapLoading || !due)
                return;
            _mapLoading = true;
            _mapLoadedAt = DateTime.UtcNow;
            _mapApi = client;
        }
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            var track = await client.GetTrackOutlineAsync(trackKey, timeout.Token);
            var areas = track?.Areas?.Select(a => new TrackMapArea(a.Name, a.Start, a.End)).ToList() ?? [];
            lock (_lock)
            {
                if (_trackKey != trackKey)
                    return; // moved on to another track meanwhile
                if (track?.Outline is { Kind: "latlon", Points.Length: > 0 } outline)
                {
                    var wasExact = _map is { Exact: true };
                    var (points, mercator) = FromLatLon(outline.Points);
                    _map = new TrackMap(points, Exact: true, areas, mercator);
                    _sendOutline = false;
                    TrackMapCache.Delete(CacheSimulator, trackKey);
                    if (!wasExact)
                        log($"Live Racing: loaded the map of {track.Name}.");
                }
                else if (_map is { Exact: false } approximate)
                    _map = approximate with { Areas = areas };
                else
                    _pendingAreas = areas;
            }
        }
        catch (Exception e) when (e is HttpRequestException or UnauthorizedAccessException or JsonException or TaskCanceledException)
        {
            // asked again later
        }
        finally
        {
            lock (_lock)
                _mapLoading = false;
        }
    }

    // The focus areas of a track without a map yet, for the approximate one once it's drawn
    private List<TrackMapArea>? _pendingAreas;

    // [lat, lon] in degrees as meters east and north of their middle: Web Mercator scaled to meters at the track's
    // latitude (true to within a fraction of a percent across a circuit), as the website does, so the satellite
    // tiles line up with it exactly
    private static (IReadOnlyList<(double X, double Y)> Points, MercatorOrigin Mercator) FromLatLon(double[][] points)
    {
        var valid = points.Where(p => p.Length >= 2).ToArray();
        var lat0 = valid.Average(p => p[0]);
        var projected = valid.Select(p => SatelliteTiles.Project(p[0], p[1])).ToArray();
        var x0 = projected.Average(p => p.X);
        var y0 = projected.Average(p => p.Y);
        var k = SatelliteTiles.MetersPerPixelZ0 * Math.Cos(lat0 * Math.PI / 180);
        return (projected.Select(p => ((p.X - x0) * k, -(p.Y - y0) * k)).ToArray(), new MercatorOrigin(x0, y0, k));
    }

    // Tells the site the driver has gone (closing, or iRacing closed), so they leave Live Racing at once
    private async Task ClearAsync()
    {
        var client = api();
        if (client is null || _clearedFor == client)
            return;
        _clearedFor = client;
        Sharing = false;
        Watchers = 0;
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            await client.ClearLiveAsync(timeout.Token);
        }
        catch (Exception e) when (e is HttpRequestException or UnauthorizedAccessException or TaskCanceledException)
        {
            // the site drops it after a few seconds anyway
        }
    }
}
