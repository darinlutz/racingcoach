using System.Globalization;
using RacingCoach.Collector.RaceDirector;
using SVappsLAB.iRacingTelemetrySDK;

namespace RacingCoach.Collector;

/// <summary>
/// AI Race Director's race timelines (docs/ai-race-director.md): turns iRacing's telemetry and session info into what
/// RaceTimelineRecorder (Core) records, and starts and stops it. Only live iRacing races, or a played-back .ibt with
/// --upload, and only for accounts the site says may use AI Race Director. A replay being watched is never recorded.
/// </summary>
internal sealed class RaceDirectorTimelines : IAsyncDisposable
{
    private readonly Action<string, bool> _log;
    private bool _isReplay;
    private DateTime _weatherAt;
    private bool _failed;

    public RaceTimelineStore Store { get; }
    public RaceTimelineRecorder Recorder { get; }
    public RaceTimelineUploader Uploader { get; }
    /// <summary>The replay open in iRacing; none when a file is played back.</summary>
    public RaceDirectorReplay? Replay { get; }

    public RaceDirectorTimelines(string folder, Action<string, bool> log, Func<RaceDirectorTimelines, RaceDirectorReplay>? replay = null)
    {
        _log = log;
        Store = new RaceTimelineStore(folder);
        Uploader = new RaceTimelineUploader(Store, log);
        Recorder = new RaceTimelineRecorder(Store, log, _ => Uploader.Wake());
        Replay = replay?.Invoke(this);
        // Off the startup path: what an earlier run was cut off writing
        _ = Task.Run(() =>
        {
            try
            {
                if (Store.Recover() is > 0 and var recovered)
                    log($"AI Race Director: recovered {recovered} unfinished part{(recovered == 1 ? "" : "s")} of a race timeline.", false);
                Uploader.Wake();
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                log($"AI Race Director: could not check for unfinished race timelines: {e.Message}", true);
            }
        });
    }

    /// <summary>What the site's Admins allow.</summary>
    public DirectorLimits Limits { get; private set; } = new();

    /// <summary>Whether the account may (GET /api/collector/me), and whether the driver wants races recorded.</summary>
    public void SetEnabled(bool enabled, bool record, DirectorLimits limits, RacingCoachApi? api)
    {
        Limits = limits;
        SetRecording(enabled && record);
        Uploader.UseApi(enabled ? api : null);
    }

    /// <summary>Turned off mid-race, what's recorded stays.</summary>
    public void SetRecording(bool on) => Recorder.Enabled = on && Limits.Recording;

    public void OnSessionInfo(TelemetrySessionInfo session)
    {
        try
        {
            // Opened from a file rather than a session being raced
            _isReplay = string.Equals(session.WeekendInfo?.SimMode, "replay", StringComparison.OrdinalIgnoreCase);
            Recorder.SetRaces(_isReplay ? [] : Races(session));
            Replay?.OnSessionInfo(session, _isReplay);
        }
        catch (Exception e) when (e is InvalidOperationException or ArgumentException or NullReferenceException or FormatException)
        {
            Failed(e);
        }
    }

    /// <summary>Called with every telemetry sample; copies one in six.</summary>
    public void OnSample(in TelemetryData d)
    {
        Replay?.OnSample(d);
        if (_isReplay || d.IsReplayPlaying == true || d.SessionNum is not { } num || d.SessionTime is not { } time || !Recorder.Wants(num, time))
            return;
        try
        {
            Recorder.Offer(Frame(d, num, time));
            if (DateTime.UtcNow - _weatherAt > TimeSpan.FromMinutes(1))
            {
                _weatherAt = DateTime.UtcNow;
                Recorder.Mark("weather", Weather(d));
            }
        }
        catch (Exception e) when (e is InvalidOperationException or IndexOutOfRangeException or ArgumentException or OverflowException)
        {
            Failed(e);
        }
    }

    /// <summary>A jolt measured on the driver's own car (ImpactDamageEstimator).</summary>
    public void OnImpact(string zone, int severity, double peakG) =>
        Recorder.Mark("impact", new { zone, severity, peakG = Math.Round(peakG, 1) });

    public void OnDisconnected()
    {
        _ = Recorder.StopAsync();
        Replay?.OnDisconnected();
    }

    private void Failed(Exception e)
    {
        if (!_failed)
            _log($"AI Race Director: {e.GetType().Name} reading the race: {e.Message}", true);
        _failed = true;
    }

    internal static RaceFrame Frame(in TelemetryData d, int sessionNum, double sessionTime)
    {
        var cars = new CarSample[RaceTimelineEncoder.MaxCars];
        Array.Fill(cars, CarSample.Missing);
        var pcts = d.CarIdxLapDistPct;
        for (var i = 0; pcts is not null && i < Math.Min(cars.Length, pcts.Length); i++)
        {
            var surface = d.CarIdxTrackSurface is { } surfaces && i < surfaces.Length ? (int)surfaces[i] : -1;
            // -1 until the car is in the world. Without track surfaces at all, a car with a position is taken as on track
            if (pcts[i] is not (>= 0 and < 1.0001f) || surface < 0 && d.CarIdxTrackSurface is not null)
                continue;
            cars[i] = new CarSample
            {
                Pct = Math.Min(999_999, (int)Math.Round(pcts[i] * 1e6)),
                Lap = At(d.CarIdxLap, i, -1),
                LapsCompleted = At(d.CarIdxLapCompleted, i, -1),
                Position = Math.Max(0, At(d.CarIdxPosition, i, 0)),
                ClassPosition = Math.Max(0, At(d.CarIdxClassPosition, i, 0)),
                Surface = surface < 0 ? 3 : surface,
                OnPitRoad = d.CarIdxOnPitRoad is { } pit && i < pit.Length && pit[i],
                GapMs = Ms(d.CarIdxF2Time, i, zero: true),
                LastLapMs = Ms(d.CarIdxLastLapTime, i),
                BestLapMs = Ms(d.CarIdxBestLapTime, i),
            };
        }
        return new RaceFrame
        {
            SessionNum = sessionNum,
            TimeMs = (long)(sessionTime * 1000),
            Cars = cars,
            PlayerCarIdx = d.PlayerCarIdx ?? -1,
            Player = new PlayerSample(
                Scaled(d.Speed, 100),
                d.PlayerCarMyIncidentCount is >= 0 ? d.PlayerCarMyIncidentCount : null,
                null,
                Scaled(d.YawRate, 1000),
                Scaled(d.LatAccel, 100),
                Scaled(d.LongAccel, 100),
                d.IsOnTrack == true,
                d.PlayerCarInPitStall == true),
            Session = new SessionSample(
                d.SessionFlags is { } flags ? (uint)flags : null,
                d.SessionState is { } state ? (int)state : null,
                d.SessionTimeRemain is >= 0 and < 600_000 and var left ? (int)(left * 1000) : null,
                d.SessionLapsRemainEx is >= 0 and < 32_000 and var laps ? laps : null),
        };
    }

    private static int At(int[]? values, int i, int missing) => values is not null && i < values.Length ? values[i] : missing;

    private static int Ms(float[]? values, int i, bool zero = false) =>
        values is not null && i < values.Length && (values[i] > 0 || zero && values[i] == 0) && values[i] < 100_000 ? (int)Math.Round(values[i] * 1000) : -1;

    private static int? Scaled(float? value, int by) => value is { } v && float.IsFinite(v) && Math.Abs(v) < 10_000 ? (int)Math.Round(v * by) : null;

    private static RaceWeather Weather(in TelemetryData d) => new(
        Rounded(d.AirTemp), Rounded(d.TrackTempCrew), Rounded(d.RelativeHumidity, 3), Rounded(d.WindVel),
        d.Skies is { } skies ? (int)skies : null, Rounded(d.Precipitation, 3), d.TrackWetness is { } wetness ? (int)wetness : null, d.WeatherDeclaredWet);

    private static double? Rounded(float? value, int digits = 1) => value is { } v && float.IsFinite(v) ? Math.Round(v, digits) : null;

    /// <summary>The event's race sessions as session info has them now. Positions there count from 0 on the grid and in
    /// class, and from 1 for the overall race result.</summary>
    internal static List<RaceMeta> Races(TelemetrySessionInfo session)
    {
        var weekend = session.WeekendInfo;
        var info = session.DriverInfo;
        if (weekend is null || info?.Drivers is not { Count: > 0 } all)
            return [];
        var drivers = all.Where(d => d.CarIsPaceCar != 1 && d.IsSpectator != 1 && d.CarIdx is >= 0 and < RaceTimelineEncoder.MaxCars && !string.IsNullOrWhiteSpace(d.UserName))
            .Select(d => new RaceDriver(d.CarIdx, d.UserName!.Trim(), Text(d.CarNumber), d.UserID > 0 ? d.UserID : null,
                weekend.TeamRacing == 1 ? Text(d.TeamName) : null, Text(d.CarScreenName), Text(d.CarPath), d.CarClassID > 0 ? d.CarClassID : null,
                Text(d.CarClassShortName), d.CarClassColor > 0 ? $"#{d.CarClassColor & 0xFFFFFF:x6}" : null, d.IRating > 0 ? d.IRating : null,
                Text(d.LicString), d.CarIdx == info.DriverCarIdx))
            .ToList();
        var me = drivers.FirstOrDefault(d => d.IsPlayer);
        var config = Text(weekend.TrackConfigName);
        return [.. (session.SessionInfo?.Sessions ?? []).Where(s => string.Equals(s.SessionType, "Race", StringComparison.OrdinalIgnoreCase)).Select(race =>
            new RaceMeta
            {
                RaceKey = weekend.SubSessionID > 0 ? $"sub-{weekend.SubSessionID}-s{race.SessionNum}" : "local-new",
                SubSessionId = Math.Max(0, weekend.SubSessionID),
                SessionId = weekend.SessionID > 0 ? weekend.SessionID : null,
                SessionNum = race.SessionNum,
                SessionType = Text(race.SessionType),
                SessionName = Text(race.SessionName),
                Track = Text(weekend.TrackDisplayName) ?? "Unknown Track",
                TrackConfig = config,
                TrackKey = Text(weekend.TrackName),
                TrackId = weekend.TrackID > 0 ? weekend.TrackID : null,
                TrackLengthM = BrakeBeeps.IRacingLengthFeet(weekend.TrackLength) is > 0 and var feet ? Math.Round(feet * 0.3048, 1) : null,
                SeriesId = weekend.SeriesID > 0 ? weekend.SeriesID : null,
                Official = weekend.Official == 1,
                TeamRace = weekend.TeamRacing == 1,
                Car = me?.Car,
                CarPath = me?.CarPath,
                CarClass = me?.ClassName,
                DriverName = me?.Name,
                CustomerId = info.DriverUserID > 0 ? info.DriverUserID : null,
                CarNumber = me?.CarNumber,
                PlayerCarIdx = me?.CarIdx ?? -1,
                ScheduledLaps = int.TryParse(race.SessionLaps, NumberStyles.Integer, CultureInfo.InvariantCulture, out var laps) && laps > 0 ? laps : null,
                ScheduledSeconds = Seconds(race.SessionTime),
                FastestQualifyingSeconds = FastestQualifying(session),
                IncidentLimit = int.TryParse(weekend.WeekendOptions?.IncidentLimit, NumberStyles.Integer, CultureInfo.InvariantCulture, out var limit) && limit > 0 ? limit : null,
                NumClasses = weekend.NumCarClasses > 0 ? weekend.NumCarClasses : null,
                StandingStart = weekend.WeekendOptions is { } options ? options.StandingStart == 1 : null,
                Drivers = drivers,
                Grid = [.. Grid(session, race).Where(g => g.CarIdx is >= 0 and < RaceTimelineEncoder.MaxCars)],
                Results = [.. (race.ResultsPositions ?? []).Where(r => r.CarIdx is >= 0 and < RaceTimelineEncoder.MaxCars).Select(r => new RaceResultRow(r.CarIdx,
                    r.Position > 0 ? r.Position : null, r.ClassPosition >= 0 ? r.ClassPosition + 1 : null, Math.Max(0, r.LapsComplete),
                    Math.Max(0, r.LapsLed), Math.Max(0, r.Incidents), r.FastestTime > 0 ? Math.Round(r.FastestTime, 3) : null,
                    r.Time >= 0 ? Math.Round(r.Time, 3) : null, Text(r.ReasonOutStr)))],
                ResultsOfficial = race.ResultsOfficial == 1,
            })];
    }

    // The race's own grid when iRacing gives it one (heats), else the qualifying results
    private static IEnumerable<RaceGridSlot> Grid(TelemetrySessionInfo session, Session race) =>
        race.QualifyPositions is { Count: > 0 } own
            ? own.Select(g => new RaceGridSlot(g.CarIdx, g.Position >= 0 ? g.Position + 1 : null, g.ClassPosition >= 0 ? g.ClassPosition + 1 : null))
            : (session.QualifyResultsInfo?.Results ?? []).Select(g => new RaceGridSlot(g.CarIdx, g.Position >= 0 ? g.Position + 1 : null, g.ClassPosition >= 0 ? g.ClassPosition + 1 : null));

    // The qualifying results', else the qualifying session's own; null without a timed lap (iRacing says -1)
    private static double? FastestQualifying(TelemetrySessionInfo session)
    {
        var times = (session.QualifyResultsInfo?.Results ?? []).Select(r => (double)r.FastestTime).Where(t => t > 0).ToList();
        if (times.Count == 0)
            times = [.. (session.SessionInfo?.Sessions ?? []).Where(s => s.SessionType?.Contains("Qualify", StringComparison.OrdinalIgnoreCase) == true)
                .SelectMany(s => s.ResultsPositions ?? []).Select(r => (double)r.FastestTime).Where(t => t > 0)];
        return times.Count > 0 ? Math.Round(times.Min(), 3) : null;
    }

    // "3600.0000 sec"; "unlimited" is null
    private static double? Seconds(string? text) =>
        double.TryParse(text?.Split(' ')[0], NumberStyles.Float, CultureInfo.InvariantCulture, out var seconds) && seconds is > 0 and < 600_000 ? seconds : null;

    private static string? Text(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    /// <summary>Saves what's recorded, and gives the uploads a few seconds; the rest go next run.</summary>
    public async ValueTask DisposeAsync()
    {
        if (Replay is not null)
            await Replay.DisposeAsync();
        await Recorder.DisposeAsync();
        using var grace = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        try
        {
            await Uploader.SendAllAsync(grace.Token);
        }
        catch (OperationCanceledException)
        {
            // next run
        }
        await Uploader.DisposeAsync();
    }
}
