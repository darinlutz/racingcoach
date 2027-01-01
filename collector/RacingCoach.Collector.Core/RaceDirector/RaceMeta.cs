using System.Text.Json;
using System.Text.Json.Serialization;

namespace RacingCoach.Collector.RaceDirector;

/// <summary>One car of the race, as session info lists it: said once, never with each sample. A team car's Name is
/// whoever is driving it now; a change during the race is a "driver" marker in the timeline.</summary>
public sealed record RaceDriver(int CarIdx, string Name, string? CarNumber, int? CustomerId, string? TeamName, string? Car,
    string? CarPath, int? ClassId, string? ClassName, string? ClassColor, int? IRating, string? License, bool IsPlayer);

/// <summary>A car's place on the grid, 1-based.</summary>
public sealed record RaceGridSlot(int CarIdx, int? Position, int? ClassPosition);

/// <summary>A car's result as session info has it, provisional until RaceMeta.ResultsOfficial. Positions are 1-based.</summary>
public sealed record RaceResultRow(int CarIdx, int? Position, int? ClassPosition, int? LapsComplete, int? LapsLed,
    int? Incidents, double? BestLapSeconds, double? GapSeconds, string? ReasonOut);

public sealed record RaceWeather(double? AirC, double? TrackC, double? Humidity, double? WindMps, int? Skies,
    double? Precipitation, int? TrackWetness, bool? DeclaredWet);

/// <summary>
/// What identifies a race and is said about it once, as POST /api/collector/race-director/races takes it (raceMetaSchema in
/// the website's src/lib/raceDirector/schemas.ts). Null: iRacing didn't say.
/// </summary>
public sealed record RaceMeta
{
    /// <summary>Which race it is, the same every time it's seen: sub-(subsession)-s(session number) online. Offline,
    /// iRacing has no ID for a session, so it's one the collector made (local-...), kept across a restart.</summary>
    public required string RaceKey { get; init; }
    public string Simulator { get; init; } = "iracing";
    /// <summary>"live", or "replay" for one analyzed from its replay afterwards.</summary>
    public string Source { get; init; } = "live";
    public int SubSessionId { get; init; }
    public int? SessionId { get; init; }
    public required int SessionNum { get; init; }
    public int? SessionUniqueId { get; init; }
    public string? SessionType { get; init; }
    public string? SessionName { get; init; }
    public DateTimeOffset StartedAt { get; init; }
    public required string Track { get; init; }
    public string? TrackConfig { get; init; }
    public string? TrackKey { get; init; }
    public int? TrackId { get; init; }
    public double? TrackLengthM { get; init; }
    public int? SeriesId { get; init; }
    public bool? Official { get; init; }
    public bool? TeamRace { get; init; }
    public string? Car { get; init; }
    public string? CarPath { get; init; }
    public string? CarClass { get; init; }
    public string? DriverName { get; init; }
    public int? CustomerId { get; init; }
    public string? CarNumber { get; init; }
    public int PlayerCarIdx { get; init; } = -1;
    public int? ScheduledLaps { get; init; }
    public double? ScheduledSeconds { get; init; }
    /// <summary>The fastest lap of qualifying, whoever's: what a timed race's laps are estimated from.</summary>
    public double? FastestQualifyingSeconds { get; init; }
    public int? IncidentLimit { get; init; }
    public int? NumClasses { get; init; }
    public bool? StandingStart { get; init; }
    public RaceWeather? Weather { get; init; }
    public IReadOnlyList<RaceDriver> Drivers { get; init; } = [];
    public IReadOnlyList<RaceGridSlot> Grid { get; init; } = [];
    public IReadOnlyList<RaceResultRow> Results { get; init; } = [];
    public bool ResultsOfficial { get; init; }

    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}

public sealed class RaceChunk
{
    public int Seq { get; set; }
    public string Sha256 { get; set; } = "";
    public int Bytes { get; set; }
    public long FromMs { get; set; }
    public long ToMs { get; set; }
    public bool Uploaded { get; set; }
}

/// <summary>race.json: a race's folder on this PC, and what the site has of it.</summary>
public sealed class RaceRecord
{
    public RaceMeta? Meta { get; set; }
    public List<RaceChunk> Chunks { get; set; } = [];
    /// <summary>Recording stopped (the race ended, or the driver left it). It starts again if they come back.</summary>
    public bool Ended { get; set; }
    /// <summary>The race was seen to its checkered flag.</summary>
    public bool SawFinish { get; set; }
    /// <summary>Frames the recorder had to skip because it was behind.</summary>
    public long DroppedFrames { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
    public string? RaceId { get; set; }
    /// <summary>How many chunks, and which metadata, the site had when it last finalized the race; -1 never.</summary>
    public int FinalizedChunks { get; set; } = -1;
    public bool MetaChanged { get; set; } = true;
    /// <summary>Why the site refused it; tried again at the next start.</summary>
    public string? Error { get; set; }
    public RaceCounts? Counts { get; set; }
}

/// <summary>What the site found in a finalized race.</summary>
public sealed record RaceCounts(int Events, int Overtakes, int TimesOvertaken, int Battles, int Incidents);
