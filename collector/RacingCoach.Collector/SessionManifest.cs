using System.Text.Json;
using System.Text.Json.Serialization;

namespace RacingCoach.Collector;

/// <summary>
/// The session.json manifest in each session folder: the session's track, car, driver and iRacing IDs,
/// and one entry per saved lap CSV. Only the LapWriter's task reads or writes it.
/// </summary>
internal sealed class SessionManifest
{
    public int Version { get; set; } = 3;
    public string Track { get; set; } = "";
    public string Car { get; set; } = "";
    public string Driver { get; set; } = "";
    public int SessionId { get; set; }
    public int SubSessionId { get; set; }
    /// <summary>The simulator the laps are from; iRacing's in manifests written before there were others.</summary>
    public string Simulator { get; set; } = IRacingAdapter.Id;
    /// <summary>The adapter's version, for a simulator other than iRacing.</summary>
    public string? AdapterVersion { get; set; }
    /// <summary>That simulator's own ids for the car and track; not used for iRacing, whose cars are matched by name
    /// and track keys are in TrackKeys.</summary>
    public string? CarKey { get; set; }
    public string? TrackKey { get; set; }
    public List<ManifestLap> Laps { get; set; } = [];

    private const string FileName = "session.json";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static SessionManifest? Load(string folder)
    {
        var path = Path.Combine(folder, FileName);
        return File.Exists(path) ? JsonSerializer.Deserialize<SessionManifest>(File.ReadAllText(path), JsonOptions) : null;
    }

    /// <summary>Writes to a temp file first so a crash never leaves a half-written manifest.</summary>
    public void Save(string folder)
    {
        var path = Path.Combine(folder, FileName);
        File.WriteAllText(path + ".tmp", JsonSerializer.Serialize(this, JsonOptions));
        File.Move(path + ".tmp", path, overwrite: true);
    }
}

internal sealed class ManifestLap
{
    public string File { get; set; } = "";
    /// <summary>Our ID for the lap, sent with its upload so RacingCoach.app recognises a retried upload.
    /// Missing in manifests written before uploads existed; given one when the lap is first uploaded.</summary>
    public Guid? ClientLapId { get; set; }
    public int LapNumber { get; set; }
    public int SessionNum { get; set; }
    public string SessionType { get; set; } = "Unknown";
    public double LapTimeSeconds { get; set; }
    public int Samples { get; set; }
    public int MissingSamples { get; set; }
    public int Incidents { get; set; }
    public bool PitRoad { get; set; }
    public bool OffTrack { get; set; }
    /// <summary>The lap left pit road: the out lap from the pit stall, or a lap with a pit stop. From 1.107.0.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool PitOut { get; set; }
    /// <summary>Lap share where OnPitRoad became true, then false. From 1.138.0.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? PitLaneEntryPct { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? PitLaneExitPct { get; set; }
    /// <summary>The flags iRacing showed during the lap (green, white, checkered, black; blue from 1.110.0). From 1.107.0.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? Flags { get; set; }
    /// <summary>Each timing sector's time in seconds, null for one the lap didn't drive all of. From 1.110.0.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<double?>? SectorTimes { get; set; }
    /// <summary>The setup the car had (session info's DriverSetupName), and whether the session's setup is fixed
    /// (WeekendOptions.IsFixedSetup, or the load type "fixed"). From 1.111.0.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SetupName { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? SetupFixed { get; set; }
    /// <summary>The tires as iRacing read them when the car next stopped in its pit stall after this lap: the end of
    /// the run (PitStallTires). Only the stint's last lap has it. From 1.111.0.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public TireReading? Tires { get; set; }
    /// <summary>True once RacingCoach.app has Tires, with the lap's upload or on its own (POST /api/collector/laps/tires).</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public bool TiresUploaded { get; set; }
    public DateTimeOffset RecordedAt { get; set; }
    /// <summary>True once the CSV's Lat/Lon/Alt columns are filled in. Live laps get them after the session,
    /// from iRacing's .ibt file (IbtEnricher), and are then uploaded again.</summary>
    public bool HasPosition { get; set; }
    /// <summary>The session's .ibt file didn't cover the whole lap (e.g. its recording started mid-lap),
    /// so the lap stays without track positions.</summary>
    public bool PositionMissing { get; set; }
    /// <summary>True once RacingCoach.app has the lap.</summary>
    public bool Uploaded { get; set; }
    /// <summary>Why RacingCoach.app refused the lap (or why it isn't uploaded). Refused laps are tried
    /// again the next time the collector starts.</summary>
    public string? UploadError { get; set; }
    /// <summary>True once the lap's CSV has been deleted from this PC, which happens once RacingCoach.app has it
    /// and it won't get track positions any more (LapWriter.DeleteUploadedCsvs). The entry stays for the lap list.</summary>
    public bool CsvDeleted { get; set; }
    /// <summary>The weather at the end of the lap and the session's track usage, sent with its upload for the
    /// Debrief Coach's recorded laps. Missing in laps saved by collectors before 1.40.0.</summary>
    public LapConditions? Conditions { get; set; }

    /// <summary>A copy for another thread (every property is a value, a string or an immutable record).</summary>
    public ManifestLap Copy() => (ManifestLap)MemberwiseClone();
}

/// <summary>One tire's reading across its tread, left to right as iRacing names them (L, M, R: for a left tire L is the
/// outside, for a right tire the inside): the carcass temperatures in °C (LFtempCL...) and the tread remaining, 0-1
/// (LFwearL...). iRacing only updates both in the pit stall.</summary>
internal sealed record TireCorner(IReadOnlyList<double> TempC, IReadOnlyList<double> Wear);

/// <summary>All four tires' readings (TireCorner) when the car stopped in its pit stall.</summary>
internal sealed record TireReading(TireCorner Lf, TireCorner Rf, TireCorner Lr, TireCorner Rr);

/// <summary>A lap's weather, in iRacing's units: temperatures in °C, humidity 0-1, wind in m/s and radians (WindDir).
/// TrackUsage is iRacing's words for the session's rubber, e.g. "moderate usage". From 1.94.0 also the rain
/// (Precipitation, 0-1), iRacing's TrackWetness (0 unknown, 1 dry to 7 extremely wet), WeatherDeclaredWet and the
/// fitted tires (PlayerTireCompound, and its TireCompoundType from session info's DriverTires), for the website's
/// wet-weather coaching (src/lib/engineering/weatherContext.ts). They're left out of the JSON when unknown, so laps
/// without them are written exactly as before.</summary>
internal sealed record LapConditions(
    double? TrackTempC,
    double? AirTempC,
    double? RelativeHumidity,
    double? WindVelocity,
    double? WindDirection,
    string? TrackUsage,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? Precipitation = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? TrackWetness = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? DeclaredWet = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? TireCompound = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TireCompoundType = null)
{
    /// <summary>The conditions on the lap's last sample; null when telemetry has none of them.</summary>
    public static LapConditions? Create(float? trackTemp, float? airTemp, float? humidity, float? windSpeed, float? windDirection, string? trackUsage,
        float? precipitation = null, int? trackWetness = null, bool? declaredWet = null, int? tireCompound = null, string? tireCompoundType = null)
    {
        static double? Round(float? value, int digits) => value is { } v && float.IsFinite(v) ? Math.Round(v, digits) : null;
        var conditions = new LapConditions(
            Round(trackTemp, 1),
            Round(airTemp, 1),
            Round(humidity, 3),
            Round(windSpeed, 2),
            Round(windDirection, 3),
            string.IsNullOrWhiteSpace(trackUsage) ? null : trackUsage,
            precipitation is >= 0 and <= 1 ? Round(precipitation, 3) : null,
            trackWetness is >= 0 and <= 20 ? trackWetness : null,
            declaredWet,
            tireCompound is >= 0 and <= 50 ? tireCompound : null,
            string.IsNullOrWhiteSpace(tireCompoundType) ? null : tireCompoundType.Trim());
        return conditions == new LapConditions(null, null, null, null, null, null) ? null : conditions;
    }
}
