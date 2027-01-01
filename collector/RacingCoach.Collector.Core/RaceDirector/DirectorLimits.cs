using System.Text.Json.Serialization;
using RacingCoach.Collector.RaceDirector.Graphics;

namespace RacingCoach.Collector.RaceDirector;

/// <summary>What the site's Admins allow (collectorLimits in src/lib/raceDirector/settings.ts, from GET /api/collector/me).
/// What a site from before it was sent leaves out is as it was then. MaxLines: the picture's shorter side.</summary>
public sealed record DirectorLimits(bool Recording = true, double MaxSeconds = 1800, int MaxLines = 1080, string? Branding = null, bool Diagnostics = false)
{
    /// <summary>LENGTH_SLACK in settings.ts: a storyboard lands near the length asked for, not on it.</summary>
    private const double Slack = 1.1;
    public bool TooLong(double sceneSeconds) => sceneSeconds > MaxSeconds * Slack;
    [JsonIgnore] public Branding Mark => Branding switch { "closing" => Graphics.Branding.Closing, "always" => Graphics.Branding.Always, _ => Graphics.Branding.None };
}
