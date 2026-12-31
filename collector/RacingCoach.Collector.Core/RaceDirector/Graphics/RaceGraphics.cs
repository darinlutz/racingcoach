using System.Text.Json;
using System.Text.Json.Serialization;

namespace RacingCoach.Collector.RaceDirector.Graphics;

/// <summary>What a video's graphics show, as the site answers it: RaceGraphics in src/lib/raceDirector/graphics.ts, which
/// says what each value means. Change both together, with scripts/fixtures/race-graphics.json.</summary>
public sealed record RaceGraphics(
    GraphicsWords Words, string SpeedUnit, GraphicsTitle Title, int? Driver, IReadOnlyList<GraphicsCar> Cars, IReadOnlyList<int> Grid,
    IReadOnlyList<GraphicsResult> Results, bool ResultsFinal, IReadOnlyList<GraphicsFact> Summary, GraphicsMap? Map, IReadOnlyList<SceneGraphics> Scenes, GraphicsReview? Review = null)
{
    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, WriteIndented = false, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
    /// <summary>Null when it isn't what it should be.</summary>
    public static RaceGraphics? Read(string json)
    {
        try
        {
            return JsonSerializer.Deserialize<RaceGraphics>(json, Json) is { Words: not null, Title: not null, Cars: not null, Grid: not null, Results: not null, Summary: not null, Scenes: not null } read ? read : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}

public sealed record GraphicsWords(string Replay, string SlowMotion, string Classification, string Provisional, string Summary, string Gap, string Gear, string Throttle, string Brake, string Steering, string MadeWith);
public sealed record GraphicsTitle(string Track, string? Config, DateTimeOffset StartedAt, string? Car, string? ClassName, string? Driver, string? CarNumber, string Field);
public sealed record GraphicsCar(int Car, string Name, string Short, string? Number, string? Model, string Color, string? ClassColor);
public sealed record GraphicsResult(int Car, int Place, string Gap, string? Best);
public sealed record GraphicsFact(string Label, string Value);
public sealed record GraphicsCorner(string Name, double Start, double End);
/// <summary>Points: 0-1 of the longer side, y down, evenly round the lap from the start line.</summary>
public sealed record GraphicsMap(IReadOnlyList<double[]> Points, IReadOnlyList<GraphicsCorner> Corners);
public sealed record GraphicsOrder(double T, string Head, string? Left, IReadOnlyList<int> Cars, IReadOnlyList<string> Gaps);
public sealed record GraphicsPlaces(double From, double Step, IReadOnlyList<GraphicsPath> Cars);
public sealed record GraphicsPath(int Car, IReadOnlyList<double> Pcts);
public sealed record GraphicsGap(double T, string Gap);
public sealed record GraphicsMoment(string Kind, string Title, double At, double Until, int? Car, int? Other, int? From, int? To, string? Note, IReadOnlyList<GraphicsGap> Gaps);
/// <summary>Rows of speed, gear, rpm, throttle and brake (0-100) and steering (degrees, + right).</summary>
public sealed record GraphicsInputs(double From, double Step, IReadOnlyList<int[]?> Rows);
public sealed record SceneGraphics(string Id, string? OrderName, IReadOnlyList<GraphicsOrder> Order, GraphicsPlaces? Places, IReadOnlyList<GraphicsMoment> Moments, GraphicsInputs? Inputs);

/// <summary>An incident's review (incidentReview.ts): a value each Step seconds of the race from From, At being the incident.
/// Speeds are in the video's unit, Gaps already words; Estimated ones were worked out from positions.</summary>
public sealed record GraphicsReview(string Title, string Note, double At, double From, double Step, IReadOnlyList<GraphicsAngle> Angles, IReadOnlyList<GraphicsReviewCar> Cars, IReadOnlyList<string?> Gaps, GraphicsStretch? Map);
public sealed record GraphicsAngle(string Id, string Text);
public sealed record GraphicsReviewCar(int Car, bool Estimated, IReadOnlyList<int?> Speeds);
/// <summary>The part of the track it happened on: evenly from From to To of the lap, To past 1 round the line.</summary>
public sealed record GraphicsStretch(IReadOnlyList<double[]> Points, double From, double To);
