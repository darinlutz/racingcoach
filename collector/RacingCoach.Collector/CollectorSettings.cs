using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RacingCoach.Collector;

/// <summary>
/// The collector's saved settings, in %APPDATA%\RacingCoach\collector.json. The upload key is
/// encrypted with Windows DPAPI, so only the same Windows user on the same PC can read it.
/// </summary>
internal sealed class CollectorSettings
{
    public const string DefaultSiteUrl = "https://racingcoach.app";

    private static readonly string FilePath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RacingCoach", "collector.json");

    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    // Distinguishes our DPAPI blobs from any other program's
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("RacingCoach.Collector upload key");

    public string SiteUrl { get; set; } = DefaultSiteUrl;
    /// <summary>The upload key, DPAPI-encrypted and base64-encoded.</summary>
    public string? EncryptedUploadKey { get; set; }
    /// <summary>The account may use AI Race Director, as the site last said (GET /api/collector/me).</summary>
    public bool RaceDirector { get; set; }
    /// <summary>The driver's own switch in the AI Race Director tab: race timelines are recorded.</summary>
    public bool RecordRaceTimelines { get; set; } = true;
    /// <summary>What the site's Admins allowed when it was last asked.</summary>
    public RaceDirector.DirectorLimits RaceDirectorLimits { get; set; } = new();
    /// <summary>How this iRacing counts slow motion, as the replay diagnostics measured it (ReplayHold.SlowMotionOffset).</summary>
    public int ReplaySlowMotionOffset { get; set; } = 1;
    /// <summary>AI Race Director's videos: where they're saved (null: RacingCoach in Windows' Videos folder), with the
    /// simulator's sound, with fades, and high, standard or small.</summary>
    public string? VideoFolder { get; set; }
    public bool VideoSound { get; set; } = true;
    public bool VideoFades { get; set; } = true;
    /// <summary>With the storyboard's commentary, when it has any.</summary>
    public bool VideoCommentary { get; set; } = true;
    public string VideoQuality { get; set; } = "high";
    /// <summary>A GraphicsStyle and a VideoShape, by name.</summary>
    public string VideoGraphics { get; set; } = "professional";
    public string VideoShape { get; set; } = "film";
    /// <summary>A VideoTarget, by name; it sets the shape and quality in place of the ones above.</summary>
    public string VideoTarget { get; set; } = "none";
    /// <summary>Driver Radio's push to talk button on a wheel or button box, or null for iRacing's radio button only.</summary>
    public WheelButton? RadioButton { get; set; }
    /// <summary>The Live Racing tab's satellite imagery opacity under the map, 0-100 (the website's default, 60).</summary>
    public int SatelliteOpacity { get; set; } = 60;
    /// <summary>The Live Racing tab's Track map / Circle switch: the lap drawn as a circle (off: the track map).</summary>
    public bool CircleMap { get; set; }
    /// <summary>The Target Telemetry window's Show Throttle: the driver's own throttle trace over the Target Lap's.</summary>
    public bool ShowThrottle { get; set; }
    /// <summary>The Target Telemetry window's Incident Flash: the whole window flashes light red twice at each new incident (off by default).</summary>
    public bool IncidentFlash { get; set; }
    /// <summary>Driver Radio's microphone, by its Windows name, or null for Windows' default (<see cref="MicRecorder.DeviceName"/>).</summary>
    public string? Microphone { get; set; }
    /// <summary>The driver's wheel rotation, lock to lock in degrees (the window's Wheel rotation, or --steering-range),
    /// which turns ACC's steering input into an angle. Null: never set (reading ACC sets the default, 900);
    /// <see cref="SteeringRangeCleared"/>: the driver emptied the box, so ACC's steering angle is left out.</summary>
    public int? SteeringRange { get; set; }

    public const int SteeringRangeCleared = 0;

    /// <summary>The wheel rotation to use, or null for none.</summary>
    public int? UsableSteeringRange => SteeringRange is > 0 and var range ? range : null;
    /// <summary>The window's Simulator picker: "iracing" (the default) or "acc". --simulator overrides it and is saved.</summary>
    public string Simulator { get; set; } = IRacingAdapter.Id;
    /// <summary>Manage Overlays: each overlay's Enabled switch, where it was left and its opacity, by its id
    /// (<see cref="OverlayManager"/>: targetTelemetry, rotation, steering, relative). Missing: the overlay's defaults.</summary>
    public Dictionary<string, OverlayPlacement> Overlays { get; set; } = [];
    /// <summary>Manage Overlays' Overlay Color Scheme: "racingCoach" (RacingCoach Theme, the default) or "multiColor"
    /// (<see cref="OverlayTheme"/>), for every overlay.</summary>
    public string OverlayColorScheme { get; set; } = OverlayTheme.RacingCoachId;
    /// <summary>The Relative overlay's cars ahead of and behind the driver (1-6 each).</summary>
    public int RelativeAhead { get; set; } = 3;
    public int RelativeBehind { get; set; } = 3;
    /// <summary>The Standings overlay's cars of the driver's class, and of each other class (0 leaves them out).</summary>
    public int StandingsMyClass { get; set; } = 10;
    public int StandingsOtherClasses { get; set; } = 3;
    /// <summary>The telemetry adjustment (Wet ... Push + 2): its hotkeys, the rotary encoder switch and the profile to start
    /// in. Null: never changed, so its defaults.</summary>
    public Simulators.TelemetryAdjusterSettings? TelemetryAdjuster { get; set; }

    public static CollectorSettings Load()
    {
        try
        {
            return File.Exists(FilePath)
                ? JsonSerializer.Deserialize<CollectorSettings>(File.ReadAllText(FilePath), JsonOptions) ?? new()
                : new();
        }
        catch (JsonException)
        {
            return new(); // unreadable; start over and ask for the key again
        }
    }

    public void Save()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(this, JsonOptions));
    }

    /// <summary>The upload key, or null if none is saved or it can't be decrypted (e.g. copied from another PC).</summary>
    public string? GetUploadKey()
    {
        if (EncryptedUploadKey is null)
            return null;
        try
        {
            var bytes = ProtectedData.Unprotect(Convert.FromBase64String(EncryptedUploadKey), Entropy, DataProtectionScope.CurrentUser);
            return Encoding.UTF8.GetString(bytes);
        }
        catch (Exception e) when (e is CryptographicException or FormatException)
        {
            return null;
        }
    }

    public void SetUploadKey(string key) =>
        EncryptedUploadKey = Convert.ToBase64String(
            ProtectedData.Protect(Encoding.UTF8.GetBytes(key), Entropy, DataProtectionScope.CurrentUser));

    /// <summary>Upload keys come from the Account page: rck_ and 43 base64url characters.</summary>
    public static bool LooksLikeUploadKey(string key) =>
        key.Length == 47 && key.StartsWith("rck_", StringComparison.Ordinal)
        && key.Skip(4).All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');
}

/// <summary>One overlay's saved settings: whether Launch Overlays opens it, where it was left (screen coordinates in
/// device-independent pixels; null until it's been moved or opened) and its opacity (0.3-1).</summary>
internal sealed class OverlayPlacement
{
    public bool Enabled { get; set; }
    public double? Left { get; set; }
    public double? Top { get; set; }
    public double? Width { get; set; }
    public double? Height { get; set; }
    public double? Opacity { get; set; }
}
