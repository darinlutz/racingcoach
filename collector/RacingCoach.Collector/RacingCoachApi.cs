using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;

namespace RacingCoach.Collector;

/// <summary>The session details sent with every lap of a session folder.</summary>
internal sealed record SessionInfo(string Track, string Car, string Driver, int SessionId, int SubSessionId,
    string Simulator = IRacingAdapter.Id, string? AdapterVersion = null, string? CarKey = null, string? TrackKey = null);

internal sealed record CoachRadioContext(Guid[] Laps, string Briefing, string[] Recent);

internal enum UploadOutcome
{
    /// <summary>RacingCoach.app has the lap (just now, or from an earlier attempt).</summary>
    Uploaded,
    /// <summary>RacingCoach.app refused the lap itself; sending it again won't help.</summary>
    Rejected,
    /// <summary>RacingCoach.app doesn't accept the upload key.</summary>
    Unauthorized,
    /// <summary>The lap is past its retention period on RacingCoach.app (or was deleted there), so it's never stored;
    /// its local copy is deleted too.</summary>
    Expired,
    /// <summary>No connection, a timeout or a server error; try again later.</summary>
    RetryLater,
}

/// <summary>
/// iRacing's track key (WeekendInfo.TrackName, e.g. "twinring fullrc") for each track name the collector gives its
/// laps (e.g. "Mobility Resort Motegi (Full Road Course)"), from session info. Sent with track requests and laps,
/// because the site's Track Data can name the layout differently ("Mobility Resort Motegi (Grand Prix)").
/// Laps from earlier runs whose track hasn't been driven in this run go without it, and are matched by name.
/// Also iRacing's length of the track (WeekendInfo.TrackLength) and its location (WeekendInfo.TrackLatitude and
/// TrackLongitude), sent with laps so the site has them for Track Data (its length and satellite picture).
/// </summary>
internal static class TrackKeys
{
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> Keys = new(StringComparer.OrdinalIgnoreCase);
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, double> LengthsFeet = new(StringComparer.OrdinalIgnoreCase);
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (double Latitude, double Longitude)> Locations = new(StringComparer.OrdinalIgnoreCase);

    public static void Set(string track, string? key, string? length, string? latitude, string? longitude)
    {
        if (!string.IsNullOrWhiteSpace(key))
            Keys[track] = key.Trim();
        if (BrakeBeeps.IRacingLengthFeet(length) is > 0 and var feet)
            LengthsFeet[track] = feet;
        if (Degrees(latitude, 90) is { } lat && Degrees(longitude, 180) is { } lon && (lat != 0 || lon != 0))
            Locations[track] = (lat, lon);
    }

    /// <summary>iRacing's location of the track in degrees, or null when it isn't known.</summary>
    public static (double Latitude, double Longitude)? Location(string track) =>
        Locations.TryGetValue(track, out var location) ? location : null;

    // Session info writes them with a unit that isn't one, e.g. "43.797310 m"
    private static double? Degrees(string? value, double limit)
    {
        var number = value?.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
        return double.TryParse(number, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var degrees)
            && Math.Abs(degrees) <= limit
            ? degrees
            : null;
    }

    /// <summary>Another simulator's track (as its laps name it, e.g. ACC's "spa"), mapped to a Track Data track: the
    /// live features' requests then carry Track Data's key, as iRacing's do. Null forgets the mapping.</summary>
    public static void SetMapped(string track, string? siteKey, double? lengthFeet)
    {
        if (siteKey is null)
            Keys.TryRemove(track, out _);
        else
            Keys[track] = siteKey;
        if (lengthFeet is > 0 and var feet)
            LengthsFeet[track] = feet;
        else
            LengthsFeet.TryRemove(track, out _);
    }

    public static string? For(string track) => Keys.TryGetValue(track, out var key) ? key : null;

    /// <summary>iRacing's length of the track in feet, or null when it isn't known.</summary>
    public static double? LengthFeet(string track) => LengthsFeet.TryGetValue(track, out var feet) ? feet : null;

    /// <summary>"&amp;key=..." for a request's query string, or "" when the track's key isn't known.</summary>
    public static string Param(string track) => For(track) is { } key ? $"&key={Uri.EscapeDataString(key)}" : "";

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (string Car, string? CarPath, string Simulator)> Cars = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>The current simulator and car on a track, including iRacing’s CarPath when available.</summary>
    public static void SetCar(string track, string? car, string? carPath, string simulator = "iracing")
    {
        if (string.IsNullOrWhiteSpace(car))
            Cars.TryRemove(track, out _);
        else
            Cars[track] = (car.Trim(), string.IsNullOrWhiteSpace(carPath) ? null : carPath.Trim(), simulator);
    }

    public static string? CarPath(string track, string car, string simulator) =>
        Cars.TryGetValue(track, out var c) && c.Car == car && c.Simulator == simulator ? c.CarPath : null;

    /// <summary>"&amp;car=...&amp;carPath=...&amp;sim=iracing" for the requests about the live target (the overlay's track,
    /// the brake beeps and the Target Lap), so the site can give an Admin the expert reference of exactly this car
    /// (src/lib/expertReferences/liveTarget.ts); "" when the car isn't known.</summary>
    public static string CarParam(string track) => Cars.TryGetValue(track, out var c)
        ? $"&car={Uri.EscapeDataString(c.Car)}{(c.CarPath is null ? "" : $"&carPath={Uri.EscapeDataString(c.CarPath)}")}&sim={Uri.EscapeDataString(c.Simulator)}"
        : "";
}

/// <summary>
/// Talks to RacingCoach.app's collector API (src/app/api/collector in the website), authenticated with
/// the user's upload key from the Account page.
/// </summary>
internal sealed class RacingCoachApi(string siteUrl, string uploadKey) : IDisposable, RaceDirector.IRaceTimelineApi, RaceDirector.Video.IVideoLibraryApi, RaceDirector.Video.IProductionApi
{
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    /// <summary>Bump when a lap's details or CSV change meaning, with a way for the site to read the old one
    /// (collectorLapSchema in src/lib/collectorLaps.ts). Adding a field the site can ignore isn't a new version.</summary>
    private const int LapPayloadVersion = 1;

    private readonly HttpClient _http = new()
    {
        BaseAddress = new Uri(siteUrl.TrimEnd('/') + "/"),
        Timeout = TimeSpan.FromSeconds(60),
        DefaultRequestHeaders = { Authorization = new AuthenticationHeaderValue("Bearer", uploadKey) },
    };

    // Lap uploads get longer than other requests: a long lap (the Nordschleife, a lap with a pit stop) can be
    // several MB compressed, and a sim PC's upload speed is often slow
    private readonly HttpClient _uploadHttp = new()
    {
        BaseAddress = new Uri(siteUrl.TrimEnd('/') + "/"),
        Timeout = TimeSpan.FromMinutes(10),
        DefaultRequestHeaders = { Authorization = new AuthenticationHeaderValue("Bearer", uploadKey) },
    };

    // For the private storage's signed addresses, which are another company's: never given the upload key
    private readonly HttpClient _storageHttp = new() { Timeout = TimeSpan.FromMinutes(20) };

    public string SiteUrl { get; } = siteUrl.TrimEnd('/');

    /// <summary>The account name the key belongs to, or null if RacingCoach.app doesn't accept it.
    /// Throws HttpRequestException or TaskCanceledException if the site can't be reached.</summary>
    public async Task<string?> CheckKeyAsync(CancellationToken ct)
    {
        using var response = await _http.GetAsync("api/collector/me", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            return null;
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<MeResponse>(JsonOptions, ct);
        return body?.UserName ?? "your account";
    }

    /// <summary>Whether the user's Preferred Units on the Account page are Metric (meters, kph, °C, liters) rather
    /// than Standard (feet, mph, °F, gallons; also for a site from before there were units), their Preferred
    /// Language ("en", "pt", "es", "de", "fr" or "it"; "en" from a site from before it was sent), and "Beeps before braking" and its
    /// volume (10-100; null from a site from before they were sent). Throws like GetTrackJsonAsync.</summary>
    public async Task<AccountPreferences> GetPreferencesAsync(CancellationToken ct)
    {
        using var response = await _http.GetAsync("api/collector/me", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<MeResponse>(JsonOptions, ct);
        return new AccountPreferences(body?.Units == "metric", Loc.Normalize(body?.Language), body?.BrakeBeeps, body?.BrakeBeepsVolume,
            body?.PoliciesAccepted, body?.Role, body?.RaceDirector, body?.RaceDirectorLimits);
    }

    /// <summary>The Track Data track another simulator's track is mapped to (the Coach page's Simulator Mapping), or
    /// null when it isn't mapped. Throws like GetTrackOutlineAsync.</summary>
    public async Task<SimulatorTrackInfo?> GetSimulatorTrackAsync(string simulator, string nativeKey, string name, CancellationToken ct)
    {
        using var response = await _http.GetAsync(
            $"api/collector/simulator-track?simulator={Uri.EscapeDataString(simulator)}&key={Uri.EscapeDataString(nativeKey)}&name={Uri.EscapeDataString(name)}", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        var body = await response.Content.ReadFromJsonAsync<SimulatorTrackResponse>(JsonOptions, ct);
        return body?.Track;
    }

    /// <summary>Reports the installer's acceptance of the Terms of Service and Privacy Policy to the account; true if
    /// the site recorded it (only the current versions are). Throws like GetPreferencesAsync.</summary>
    public async Task<bool> ReportLegalAcceptanceAsync(LegalAcceptance acceptance, CancellationToken ct)
    {
        using var response = await _http.PostAsJsonAsync("api/collector/policy-acceptance", acceptance, JsonOptions, ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        var body = await response.Content.ReadFromJsonAsync<RecordedResponse>(JsonOptions, ct);
        return body?.Recorded == true;
    }

    /// <summary>Sends the names of the folders in iRacing's setups folder (its car paths), for the website's 3D Car
    /// Models to offer; answers how many the site recorded. Throws like GetPreferencesAsync.</summary>
    public async Task<int> ReportSetupFoldersAsync(IReadOnlyList<string> folders, CancellationToken ct)
    {
        using var response = await _http.PostAsJsonAsync("api/collector/setup-folders", new { folders }, JsonOptions, ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        var body = await response.Content.ReadFromJsonAsync<SetupFoldersResponse>(JsonOptions, ct);
        return body?.Recorded ?? 0;
    }

    /// <summary>Saves "Beeps before braking" (enabled) and/or its volume (10-100) to the account, from the window's
    /// checkbox and slider; null leaves one as it is. Throws like GetBrakeTargetsAsync.</summary>
    public async Task SaveBrakeBeepsAsync(bool? enabled, int? volume, CancellationToken ct)
    {
        var body = new Dictionary<string, object>();
        if (enabled is { } e)
            body["enabled"] = e;
        if (volume is { } v)
            body["volume"] = v;
        using var response = await _http.PutAsJsonAsync("api/collector/brake-beeps", body, JsonOptions, ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
    }

    /// <summary>The Track Data track for an iRacing track name, as the JSON TelemetryEngine.js reads from
    /// its TrackConfig (TrackFileName, TrackLengthInFeet and areas), or null if they have no such track;
    /// whether their Preferred Units on the Account page are Metric (meters, kph) rather than Standard
    /// (feet, mph; also for a site from before there were units); and where the areas' targets came from: "set"
    /// (the user's Target Lap), "none" (they have no Target Lap, so there are none), "otherTrack" (their Target Lap
    /// is of another track, so there are none), or null (no such track, or a site from before it was sent).
    /// Throws UnauthorizedAccessException if the key isn't accepted, and HttpRequestException or
    /// TaskCanceledException if the site can't be reached.</summary>
    public async Task<(string? Json, bool Metric, string? TargetLap)> GetTrackJsonAsync(string trackName, CancellationToken ct)
    {
        using var response = await _http.GetAsync($"api/collector/track?name={Uri.EscapeDataString(trackName)}{TrackKeys.Param(trackName)}{TrackKeys.CarParam(trackName)}", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        response.EnsureSuccessStatusCode();
        using var body = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
        var json = body.RootElement.TryGetProperty("track", out var track) && track.ValueKind == JsonValueKind.Object
            ? track.GetRawText()
            : null;
        var metric = body.RootElement.TryGetProperty("units", out var units) && units.ValueKind == JsonValueKind.String
            && units.GetString() == "metric";
        var targetLap = body.RootElement.TryGetProperty("targetLap", out var target) && target.ValueKind == JsonValueKind.String
            ? target.GetString()
            : null;
        return (json, metric, targetLap);
    }

    /// <summary>For BrakeBeeps: whether "Beeps before braking" is on (the window's checkbox, saved to the account), its volume (10-100%
    /// of full volume; null from a site without the setting), the Track Data
    /// track's length in feet (0 when it isn't set, or there's no such track), the user's Target Lap (null when
    /// they have none) and where it first brakes in each of the track's focus areas, as fractions of a lap (empty
    /// when beeps are off, there's no Target Lap, or it's from another track; older sites sent the areas' Track
    /// Data target brakepoints in feet without a Target Lap). Throws like GetTrackJsonAsync, and
    /// HttpRequestException for a server error.</summary>
    public async Task<BrakeTargets> GetBrakeTargetsAsync(string trackName, CancellationToken ct)
    {
        using var response = await _http.GetAsync($"api/collector/brake-beeps?track={Uri.EscapeDataString(trackName)}{TrackKeys.Param(trackName)}{TrackKeys.CarParam(trackName)}", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        return await response.Content.ReadFromJsonAsync<BrakeTargets>(JsonOptions, ct)
            ?? throw new HttpRequestException("the site sent no brakepoints");
    }

    /// <summary>For the Target Telemetry window: the user's Target Lap's brake, throttle and
    /// steering traces (null Lap when they have none),
    /// the Track Data length of the track being driven (0 when it isn't set, there's no such track, or track is
    /// null) and whether their Preferred Units are Metric. Throws like GetTrackJsonAsync.</summary>
    public async Task<TargetLapResponse> GetTargetLapAsync(string? trackName, CancellationToken ct)
    {
        var query = trackName is null ? "" : $"?track={Uri.EscapeDataString(trackName)}{TrackKeys.Param(trackName)}{TrackKeys.CarParam(trackName)}";
        using var response = await _http.GetAsync($"api/collector/target-lap{query}", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        return await response.Content.ReadFromJsonAsync<TargetLapResponse>(JsonOptions, ct)
            ?? throw new HttpRequestException("the site sent no Target Lap");
    }

    /// <summary>Live Racing: the driver's live position and lap details (LiveRacing.cs). Answers how many others are
    /// watching, whether to send the approximate outline next time, and whether the track has a saved outline.
    /// Throws UnauthorizedAccessException if the key isn't accepted, HttpRequestException (also for a server error) or
    /// TaskCanceledException.</summary>
    public async Task<LiveAnswer> SendLiveAsync(object update, CancellationToken ct)
    {
        using var response = await _http.PostAsJsonAsync("api/collector/live", update, JsonOptions, ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        return await response.Content.ReadFromJsonAsync<LiveAnswer>(JsonOptions, ct)
            ?? throw new HttpRequestException("the site sent no answer");
    }

    /// <summary>Live Racing: the driver has gone (closing, or iRacing closed). Throws like SendLiveAsync.</summary>
    public async Task ClearLiveAsync(CancellationToken ct)
    {
        using var response = await _http.DeleteAsync("api/collector/live", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        response.EnsureSuccessStatusCode();
    }

    /// <summary>Live Racing: the outline and focus areas of the track with this iRacing track key, or null when the
    /// site has no such track. Throws like SendLiveAsync.</summary>
    public async Task<LiveTrackInfo?> GetTrackOutlineAsync(string trackKey, CancellationToken ct)
    {
        using var response = await _http.GetAsync($"api/collector/track-outline?key={Uri.EscapeDataString(trackKey)}", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        var body = await response.Content.ReadFromJsonAsync<TrackOutlineResponse>(JsonOptions, ct);
        return body?.Track;
    }

    /// <summary>Live Racing: whether the site has satellite imagery set up for the map, and its credit line (null when
    /// not). Throws like SendLiveAsync.</summary>
    public async Task<MapSettings> GetMapSettingsAsync(CancellationToken ct)
    {
        using var response = await _http.GetAsync("api/map-tiles", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        return await response.Content.ReadFromJsonAsync<MapSettings>(JsonOptions, ct) ?? new MapSettings(false, null);
    }

    /// <summary>Live Racing: one satellite imagery tile (Web Mercator zoom/x/y, a 256 px image), or null when the site
    /// can't give it.</summary>
    public async Task<byte[]?> GetMapTileAsync(int zoom, int x, int y, CancellationToken ct)
    {
        using var response = await _http.GetAsync($"api/map-tiles/{zoom}/{x}/{y}", ct);
        return response.IsSuccessStatusCode ? await response.Content.ReadAsByteArrayAsync(ct) : null;
    }

    /// <summary>The in-session debrief for uploaded laps (by clientLapId): what to say, e.g. "Area 1 average
    /// time was 12.3 seconds", and the focus area's name; or the reason there's none as Error.</summary>
    public async Task<(string? Message, string? AreaName, string? Error)> GetDebriefAsync(IEnumerable<Guid> clientLapIds, CancellationToken ct)
    {
        try
        {
            using var response = await _http.PostAsJsonAsync("api/collector/debrief", new { clientLapIds }, JsonOptions, ct);
            if (!response.IsSuccessStatusCode)
                return (null, null, await ErrorMessageAsync(response, ct));
            var body = await response.Content.ReadFromJsonAsync<DebriefResponse>(JsonOptions, ct);
            return string.IsNullOrWhiteSpace(body?.Message) ? (null, null, "the site sent no debrief") : (body.Message, body.Area?.Name, null);
        }
        catch (HttpRequestException e)
        {
            return (null, null, e.Message);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return (null, null, "the request timed out");
        }
    }

    public async Task<string[]> GetPracticeAsync(string track, string car, string simulator, double? air, double? humidity, CancellationToken ct)
    {
        var path = $"api/collector/debrief-practice?track={Uri.EscapeDataString(track)}{TrackKeys.Param(track)}&car={Uri.EscapeDataString(car)}&sim={Uri.EscapeDataString(simulator)}";
        if (TrackKeys.CarPath(track, car, simulator) is { } carPath) path += $"&carPath={Uri.EscapeDataString(carPath)}";
        if (air is not null) path += FormattableString.Invariant($"&airC={air:F3}");
        if (humidity is >= 0 and <= 1) path += FormattableString.Invariant($"&humidityPct={humidity * 100:F2}");
        using var response = await _http.GetAsync(path, ct);
        if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized) return [];
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<string[]>(JsonOptions, ct) ?? [];
    }

    /// <summary>The In-Car AI Coach's plan for a track: the user's In-Car AI Coach Instructions turned into rules
    /// to run on live telemetry, how to deliver lap feedback, and the track's focus areas. Throws
    /// UnauthorizedAccessException if the key isn't accepted, HttpRequestException (also for a server error,
    /// e.g. the AI being unavailable) or TaskCanceledException if the site can't be reached, and
    /// CoachNotAvailableException when the account isn't a Silver or Gold member.</summary>
    public async Task<CoachPlanResponse> GetCoachPlanAsync(string trackName, CancellationToken ct)
    {
        using var response = await _http.GetAsync($"api/collector/in-car-coach?track={Uri.EscapeDataString(trackName)}{TrackKeys.Param(trackName)}", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (response.StatusCode == HttpStatusCode.Forbidden)
            throw new CoachNotAvailableException(await ErrorMessageAsync(response, ct));
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        return await response.Content.ReadFromJsonAsync<CoachPlanResponse>(JsonOptions, ct)
            ?? throw new HttpRequestException("the site sent no plan");
    }

    /// <summary>What the In-Car AI Coach wants to tell the driver now, from the session's uploaded laps (by
    /// clientLapId, oldest first) and what it said recently; often nothing. Error is why there's no answer. Throws
    /// CoachNotAvailableException when the account isn't a Silver or Gold member.</summary>
    public async Task<(IReadOnlyList<CoachCallout> Callouts, string? Error)> GetCoachCalloutsAsync(
        IEnumerable<Guid> clientLapIds, IEnumerable<string> recentCallouts, string briefing, CancellationToken ct)
    {
        try
        {
            using var response = await _http.PostAsJsonAsync("api/collector/in-car-coach", new { clientLapIds, recentCallouts, briefing }, JsonOptions, ct);
            if (response.StatusCode == HttpStatusCode.Forbidden)
                throw new CoachNotAvailableException(await ErrorMessageAsync(response, ct));
            if (!response.IsSuccessStatusCode)
                return ([], await ErrorMessageAsync(response, ct));
            var body = await response.Content.ReadFromJsonAsync<CalloutsResponse>(JsonOptions, ct);
            return (body?.Callouts ?? [], null);
        }
        catch (HttpRequestException e)
        {
            return ([], e.Message);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return ([], "the request timed out");
        }
    }

    /// <summary>Speech in the user's coach voice and Preferred Language, as a WAV file: text (already in their
    /// language), or a fixed phrase (coachSpeech in the website's dictionaries, e.g. "newLap"). Throws
    /// HttpRequestException (also for a refused key or a server error) or TaskCanceledException. speaker
    /// ("setupEngineer" or "raceStrategist") says text in that engineer's voice, picked on the Account page.</summary>
    public async Task<byte[]> GetSpeechAsync(string? text, string? phrase, CancellationToken ct, string? speaker = null)
    {
        object body = phrase is not null ? new { phrase } : speaker is not null ? new { text, speaker } : new { text };
        using var response = await _http.PostAsJsonAsync("api/collector/speech", body, JsonOptions, ct);
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        return await response.Content.ReadAsByteArrayAsync(ct);
    }

    /// <summary>Driver Radio: what the driver said while holding the radio button, as a WAV recording, with the
    /// session's uploaded laps (by clientLapId, oldest first) for the Race Engineer to look through. Answers the words
    /// (empty when nothing was heard), whether they went to the Live Racing page, and the Race Engineer's reply (null
    /// when it has nothing to say, with why in Engineer). Throws UnauthorizedAccessException if the key isn't
    /// accepted, HttpRequestException (with the site's message, e.g. a rate limit or Driver Radio turned off) or
    /// TaskCanceledException.</summary>
    public async Task<RadioAnswer> SendRadioAsync(byte[] wav, CoachRadioContext context, CancellationToken ct)
    {
        using var content = new ByteArrayContent(wav);
        content.Headers.ContentType = new MediaTypeHeaderValue("audio/wav");
        // Keep spoken text out of the URL and access logs. The audio body stays compatible with older servers.
        var notes = string.Join(" ", context.Recent);
        var briefing = context.Briefing;
        if (Encoding.UTF8.GetByteCount(briefing) > 3600) briefing = briefing[..Math.Min(900, briefing.Length)];
        if (Encoding.UTF8.GetByteCount(briefing + notes) > 4000) notes = "";
        if (briefing.Length > 0)
            content.Headers.Add("X-Coach-Briefing", Convert.ToBase64String(Encoding.UTF8.GetBytes(briefing)));
        if (notes.Length > 0)
            content.Headers.Add("X-Coach-Recent", Convert.ToBase64String(Encoding.UTF8.GetBytes(notes)));
        var laps = string.Join(",", context.Laps.TakeLast(30).Select(id => id.ToString("D")));
        using var response = await _http.PostAsync($"api/collector/radio?engineer=1&laps={laps}", content, ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        // With its status code, so Driver Radio can tell the site's own message (in the driver's language) from no answer
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct), null, response.StatusCode);
        return await response.Content.ReadFromJsonAsync<RadioAnswer>(JsonOptions, ct)
            ?? throw new HttpRequestException("the site sent no answer");
    }

    /// <summary>Live Racing: a watcher's voice message to the driver (Hold to Talk on the website), as the WAV they
    /// recorded, or null once it's gone. Throws UnauthorizedAccessException if the key isn't accepted,
    /// HttpRequestException or TaskCanceledException.</summary>
    public async Task<byte[]?> GetVoiceMessageAsync(string audioId, CancellationToken ct)
    {
        using var response = await _http.GetAsync($"api/collector/voice-message/{Uri.EscapeDataString(audioId)}", ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        if (response.StatusCode == HttpStatusCode.NotFound)
            return null;
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException(await ErrorMessageAsync(response, ct));
        return await response.Content.ReadAsByteArrayAsync(ct);
    }

    /// <summary>Sends activity log lines (LogUploader). Throws UnauthorizedAccessException if the key isn't accepted,
    /// HttpRequestException (also for a server error) or TaskCanceledException.</summary>
    public async Task UploadLogAsync(Guid runId, string version, IEnumerable<CollectorLogLine> lines, CancellationToken ct)
    {
        using var response = await _http.PostAsJsonAsync("api/collector/log", new { runId, version, lines }, JsonOptions, ct);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
            throw new UnauthorizedAccessException("RacingCoach.app doesn't accept the upload key");
        response.EnsureSuccessStatusCode();
    }

    /// <summary>Uploads one lap: its details as JSON and its CSV, gzip-compressed.</summary>
    public async Task<(UploadOutcome Outcome, string Message)> UploadLapAsync(string csvPath, SessionInfo session, ManifestLap lap, CancellationToken ct)
    {
        byte[] csvGzip;
        try
        {
            csvGzip = await CompressAsync(csvPath, ct);
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
        {
            return (UploadOutcome.Rejected, "the lap's CSV file is missing");
        }

        // TrackKeys is iRacing's, by track name, so another simulator's track of the same name never picks up its details
        var iRacing = session.Simulator == IRacingAdapter.Id;
        var details = new
        {
            // Which simulator, and the format of these details: the site treats a lap without them as iRacing's, format 1
            simulator = session.Simulator,
            payloadVersion = LapPayloadVersion,
            adapterVersion = session.AdapterVersion,
            carKey = session.CarKey,
            clientLapId = lap.ClientLapId,
            session.Track,
            trackKey = iRacing ? TrackKeys.For(session.Track) : session.TrackKey,
            trackLengthFeet = iRacing ? TrackKeys.LengthFeet(session.Track) : null,
            trackLatitude = iRacing ? TrackKeys.Location(session.Track)?.Latitude : null,
            trackLongitude = iRacing ? TrackKeys.Location(session.Track)?.Longitude : null,
            session.Car,
            session.Driver,
            session.SessionId,
            session.SubSessionId,
            lap.SessionNum,
            lap.SessionType,
            lap.LapNumber,
            lap.LapTimeSeconds,
            lap.Samples,
            lap.MissingSamples,
            lap.Incidents,
            lap.PitRoad,
            lap.OffTrack,
            // From 1.107.0: the lap left pit road (Pit (out) on the website) and the flags shown during it
            lap.PitOut,
            // From 1.138.0: where OnPitRoad (ACC/AC isInPitLane) became true and false, for Track Studio's pit lane
            pitLaneEntryPct = lap.PitLaneEntryPct,
            pitLaneExitPct = lap.PitLaneExitPct,
            flags = lap.Flags ?? [],
            // From 1.110.0: each timing sector's time (null for one not driven in full), none without the track's sectors
            sectorTimes = lap.SectorTimes,
            // From 1.111.0: the car's setup, and the tires when the car stopped in its pit stall after the run's last lap
            setupName = lap.SetupName,
            setupFixed = lap.SetupFixed,
            tires = lap.Tires,
            lap.RecordedAt,
            lap.Conditions,
        };

        // The parts' Content-Disposition headers are written by hand: .NET's own leave the names unquoted
        // and add a filename* parameter, and Node 20's form parser (the website's server) rejects both.
        using var form = new MultipartFormDataContent();
        var lapContent = new StringContent(JsonSerializer.Serialize(details, JsonOptions), Encoding.UTF8, "application/json");
        lapContent.Headers.ContentDisposition = new ContentDispositionHeaderValue("form-data") { Name = "\"lap\"" };
        form.Add(lapContent);
        var csvContent = new ByteArrayContent(csvGzip);
        csvContent.Headers.ContentType = new MediaTypeHeaderValue("application/gzip");
        csvContent.Headers.ContentDisposition = new ContentDispositionHeaderValue("form-data") { Name = "\"csv\"", FileName = "\"lap.csv.gz\"" };
        form.Add(csvContent);

        try
        {
            using var response = await _uploadHttp.PostAsync("api/collector/laps", form, ct);
            if (response.IsSuccessStatusCode)
                return (UploadOutcome.Uploaded, "");
            var (message, code) = await ErrorAsync(response, ct);
            return (int)response.StatusCode switch
            {
                401 => (UploadOutcome.Unauthorized, message),
                422 when code == "lapExpired" => (UploadOutcome.Expired, message),
                400 or 413 or 422 => (UploadOutcome.Rejected, message),
                _ => (UploadOutcome.RetryLater, message),
            };
        }
        catch (HttpRequestException e)
        {
            return (UploadOutcome.RetryLater, e.Message);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return (UploadOutcome.RetryLater, "the request timed out");
        }
    }

    /// <summary>The tire readings of a lap RacingCoach.app already has (PitStallTires), for Session Debrief's Fuel &amp;
    /// Tires. 404 (no such lap: refused, or expired) isn't retried.</summary>
    public async Task<(UploadOutcome Outcome, string Message)> UploadTiresAsync(Guid clientLapId, TireReading tires, CancellationToken ct)
    {
        try
        {
            using var response = await _http.PostAsJsonAsync("api/collector/laps/tires", new { clientLapId, tires }, JsonOptions, ct);
            if (response.IsSuccessStatusCode)
                return (UploadOutcome.Uploaded, "");
            var message = await ErrorMessageAsync(response, ct);
            return (int)response.StatusCode switch
            {
                401 => (UploadOutcome.Unauthorized, message),
                400 or 404 or 413 or 422 => (UploadOutcome.Rejected, message),
                _ => (UploadOutcome.RetryLater, message),
            };
        }
        catch (HttpRequestException e)
        {
            return (UploadOutcome.RetryLater, e.Message);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return (UploadOutcome.RetryLater, "the request timed out");
        }
    }

    /// <summary>Uploads one race result for Race Trends; sending the same race again replaces it.</summary>
    public async Task<(UploadOutcome Outcome, string Message)> UploadRaceResultAsync(RaceResult result, CancellationToken ct)
    {
        try
        {
            using var response = await _http.PostAsJsonAsync("api/collector/race-result", result, JsonOptions, ct);
            if (response.IsSuccessStatusCode)
                return (UploadOutcome.Uploaded, "");
            var message = await ErrorMessageAsync(response, ct);
            return (int)response.StatusCode switch
            {
                401 => (UploadOutcome.Unauthorized, message),
                400 or 413 or 422 => (UploadOutcome.Rejected, message),
                _ => (UploadOutcome.RetryLater, message),
            };
        }
        catch (HttpRequestException e)
        {
            return (UploadOutcome.RetryLater, e.Message);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return (UploadOutcome.RetryLater, "the request timed out");
        }
    }

    // ---- AI Race Director's race timelines (RaceTimelineUploader in Core decides what to send and when)

    public Task<(RaceDirector.RaceApiOutcome Outcome, RaceDirector.RaceBegun? Value, string Message)> BeginRaceAsync(string metaJson, CancellationToken ct) =>
        RaceRequestAsync<RaceDirector.RaceBegun>(HttpMethod.Post, "api/collector/race-director/races",
            () => new StringContent(metaJson, System.Text.Encoding.UTF8, "application/json"), ct);

    public async Task<(RaceDirector.RaceApiOutcome Outcome, string Message)> UploadRaceChunkAsync(string raceId, RaceDirector.RaceChunk chunk, byte[] body, CancellationToken ct)
    {
        var (outcome, _, message) = await RaceRequestAsync<object>(HttpMethod.Put,
            $"api/collector/race-director/races/{Uri.EscapeDataString(raceId)}/chunks/{chunk.Seq}?sha256={chunk.Sha256}", () =>
            {
                var content = new ByteArrayContent(body);
                content.Headers.ContentType = new MediaTypeHeaderValue("application/gzip");
                return content;
            }, ct);
        return (outcome, message);
    }

    public Task<(RaceDirector.RaceApiOutcome Outcome, RaceDirector.RaceCounts? Value, string Message)> FinalizeRaceAsync(string raceId, int chunks, bool sawFinish, CancellationToken ct) =>
        RaceRequestAsync<RaceDirector.RaceCounts>(HttpMethod.Post, $"api/collector/race-director/races/{Uri.EscapeDataString(raceId)}/finalize",
            () => JsonContent.Create(new { chunks, sawFinish }, options: JsonOptions), ct);

    // Matching an open replay with one of the driver's races, and previewing its scenes (RaceDirectorReplay)

    public sealed record ReplayRaces(IReadOnlyList<RaceDirector.Replay.SiteRace> Races);
    public sealed record Calibration(IReadOnlyList<RaceDirector.Replay.CalibrationWindow> Windows);

    public Task<(RaceDirector.RaceApiOutcome Outcome, ReplayRaces? Value, string Message)> GetReplayRacesAsync(int subSessionId, CancellationToken ct) =>
        RaceRequestAsync<ReplayRaces>(HttpMethod.Get, $"api/collector/race-director/races{(subSessionId > 0 ? $"?subsession={subSessionId}" : "")}", null, ct);

    public Task<(RaceDirector.RaceApiOutcome Outcome, Calibration? Value, string Message)> GetRaceCalibrationAsync(string raceId, CancellationToken ct) =>
        RaceRequestAsync<Calibration>(HttpMethod.Get, $"api/collector/race-director/races/{Uri.EscapeDataString(raceId)}/calibration", null, ct);

    public Task<(RaceDirector.RaceApiOutcome Outcome, RaceDirector.Replay.PreviewScenes? Value, string Message)> GetPreviewScenesAsync(string raceId, CancellationToken ct) =>
        RaceRequestAsync<RaceDirector.Replay.PreviewScenes>(HttpMethod.Get, $"api/collector/race-director/races/{Uri.EscapeDataString(raceId)}/storyboards", null, ct);

    /// <summary>What the graphics over these scenes show, as JSON (RaceGraphics). The storyboard says when they're an incident's review.</summary>
    public async Task<(RaceDirector.RaceApiOutcome Outcome, string? Json, string Message)> GetRaceGraphicsAsync(string raceId, string? storyboard, IEnumerable<RaceDirector.Replay.StoryScene> scenes, CancellationToken ct)
    {
        var (outcome, value, message) = await RaceRequestAsync<System.Text.Json.Nodes.JsonObject>(HttpMethod.Post, $"api/collector/race-director/races/{Uri.EscapeDataString(raceId)}/graphics",
            () => JsonContent.Create(new { storyboard, scenes = scenes.Select(s => new { s.Id, s.Type, s.Start, s.End, s.Car }) }, options: JsonOptions), ct);
        return (outcome, value?.ToJsonString(), message);
    }

    /// <summary>A spoken line of a storyboard's commentary, an MP3 of a few hundred KB. Null when it can't be had.</summary>
    public async Task<byte[]?> GetRaceSpeechAsync(string id, CancellationToken ct)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                using var response = await _uploadHttp.GetAsync($"api/collector/race-director/speech/{Uri.EscapeDataString(id)}", ct);
                if (response.IsSuccessStatusCode)
                    return await response.Content.ReadAsByteArrayAsync(ct);
                if ((int)response.StatusCode is < 500 and not 429)
                    return null;
            }
            catch (Exception e) when (e is HttpRequestException || e is TaskCanceledException && !ct.IsCancellationRequested)
            {
                // tried again below
            }
            if (attempt == 3)
                return null;
            await Task.Delay(TimeSpan.FromSeconds(attempt * 2), ct);
        }
    }

    public Task<(RaceDirector.RaceApiOutcome Outcome, object? Value, string Message)> SaveReplayMatchAsync(string raceId, RaceDirector.Replay.SavedReplayMatch match, CancellationToken ct) =>
        RaceRequestAsync<object>(HttpMethod.Post, $"api/collector/race-director/races/{Uri.EscapeDataString(raceId)}/replay", () => JsonContent.Create(match, options: JsonOptions), ct);

    /// <summary>The replay and the race couldn't be lined up, which the site only counts.</summary>
    public Task<(RaceDirector.RaceApiOutcome Outcome, object? Value, string Message)> ReportReplayUnmatchedAsync(string raceId, CancellationToken ct) =>
        RaceRequestAsync<object>(HttpMethod.Post, $"api/collector/race-director/races/{Uri.EscapeDataString(raceId)}/replay", () => JsonContent.Create(new { status = "failed" }, options: JsonOptions), ct);

    public Task<RaceDirector.Video.VideoAnswer<object>> ReportProductionAsync(RaceDirector.Video.ProductionReport report, CancellationToken ct) =>
        RaceAnswerAsync<object>(HttpMethod.Post, "api/collector/race-director/productions", () => JsonContent.Create(report, options: JsonOptions), ct);

    public Task<RaceDirector.Video.VideoAnswer<RaceDirector.Video.VideoUploadBegun>> BeginVideoAsync(RaceDirector.Video.VideoToUpload video, CancellationToken ct) =>
        RaceAnswerAsync<RaceDirector.Video.VideoUploadBegun>(HttpMethod.Post, "api/collector/race-director/videos", () => JsonContent.Create(video, options: JsonOptions), ct);

    private sealed record VideoParts(IReadOnlyList<RaceDirector.Video.VideoPart> Parts);
    public async Task<RaceDirector.Video.VideoAnswer<IReadOnlyList<RaceDirector.Video.VideoPart>>> VideoPartsAsync(string id, IReadOnlyList<int> parts, CancellationToken ct)
    {
        var answer = await RaceAnswerAsync<VideoParts>(HttpMethod.Post, $"api/collector/race-director/videos/{Uri.EscapeDataString(id)}/parts", () => JsonContent.Create(new { parts }, options: JsonOptions), ct);
        return new(answer.Outcome, answer.Value?.Parts, answer.Code, answer.Message);
    }

    public async Task<bool> SendPartAsync(string url, ReadOnlyMemory<byte> body, CancellationToken ct)
    {
        // Encrypted, unless the site itself is a developer's own
        if (!Uri.TryCreate(url, UriKind.Absolute, out var address) || address.Scheme != Uri.UriSchemeHttps && !address.IsLoopback)
            return false;
        try
        {
            using var response = await _storageHttp.PutAsync(address, new ReadOnlyMemoryContent(body), ct);
            return response.IsSuccessStatusCode;
        }
        catch (Exception e) when (e is HttpRequestException || e is TaskCanceledException && !ct.IsCancellationRequested)
        {
            return false;
        }
    }

    public Task<RaceDirector.Video.VideoAnswer<object>> FinishVideoAsync(string id, CancellationToken ct) =>
        RaceAnswerAsync<object>(HttpMethod.Post, $"api/collector/race-director/videos/{Uri.EscapeDataString(id)}/complete", null, ct);
    public Task CancelVideoAsync(string id, CancellationToken ct) =>
        RaceAnswerAsync<object>(HttpMethod.Delete, $"api/collector/race-director/videos/{Uri.EscapeDataString(id)}", null, ct);

    private async Task<(RaceDirector.RaceApiOutcome Outcome, T? Value, string Message)> RaceRequestAsync<T>(HttpMethod method, string path, Func<HttpContent>? content, CancellationToken ct)
        where T : class
    {
        var answer = await RaceAnswerAsync<T>(method, path, content, ct);
        return (answer.Outcome, answer.Value, answer.Message);
    }

    private async Task<RaceDirector.Video.VideoAnswer<T>> RaceAnswerAsync<T>(HttpMethod method, string path, Func<HttpContent>? content, CancellationToken ct)
        where T : class
    {
        try
        {
            using var request = new HttpRequestMessage(method, path) { Content = content?.Invoke() };
            using var response = await _uploadHttp.SendAsync(request, ct);
            if (response.IsSuccessStatusCode)
                return new(RaceDirector.RaceApiOutcome.Ok, await response.Content.ReadFromJsonAsync<T>(JsonOptions, ct));
            var (message, code) = await ErrorAsync(response, ct);
            return new((int)response.StatusCode switch
            {
                401 => RaceDirector.RaceApiOutcome.Unauthorized,
                403 => RaceDirector.RaceApiOutcome.NotAllowed,
                400 or 404 or 410 or 413 or 422 => RaceDirector.RaceApiOutcome.Refused,
                _ => RaceDirector.RaceApiOutcome.RetryLater, // 409: chunks are missing; the next try sends them
            }, null, code, message);
        }
        catch (Exception e) when (e is HttpRequestException or System.Text.Json.JsonException)
        {
            return new(RaceDirector.RaceApiOutcome.RetryLater, Message: e.Message);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return new(RaceDirector.RaceApiOutcome.RetryLater, Message: "the request timed out");
        }
    }

    /// <summary>The car's setup as iRacing has it loaded (SetupCapture.cs), for the Setups page. 409 (the account's
    /// setups are full) isn't retried; 429 and failures are.</summary>
    public async Task<(UploadOutcome Outcome, string Message)> UploadSetupAsync(SetupCaptureData capture, CancellationToken ct)
    {
        try
        {
            using var response = await _http.PostAsJsonAsync("api/collector/setup", capture, JsonOptions, ct);
            if (response.IsSuccessStatusCode)
                return (UploadOutcome.Uploaded, "");
            var message = await ErrorMessageAsync(response, ct);
            return (int)response.StatusCode switch
            {
                401 => (UploadOutcome.Unauthorized, message),
                400 or 409 or 413 or 422 => (UploadOutcome.Rejected, message),
                _ => (UploadOutcome.RetryLater, message),
            };
        }
        catch (HttpRequestException e)
        {
            return (UploadOutcome.RetryLater, e.Message);
        }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested)
        {
            return (UploadOutcome.RetryLater, "the request timed out");
        }
    }

    // ---- The iRacing Setups library (Get Car Setups, CarSetupImporter.cs). Admins only, checked by the site ----

    /// <summary>Lists every setup found, with its files' hashes; the answer says which to send. Throws
    /// CarSetupRequestException when the site refuses (403 adminOnly for anyone but an Admin), HttpRequestException or
    /// TaskCanceledException when it can't be reached.</summary>
    public async Task<CarSetupPlan> PlanCarSetupImportAsync(string collectorVersion, IReadOnlyList<CarSetupCarListing> cars,
        IReadOnlyList<CarSetupProblem> unreadable, CancellationToken ct)
    {
        using var response = await _http.PostAsJsonAsync("api/collector/car-setups/plan",
            new { simulator = "iracing", collectorVersion, cars, unreadable }, JsonOptions, ct);
        await ThrowIfRefusedAsync(response, ct);
        return await response.Content.ReadFromJsonAsync<CarSetupPlan>(JsonOptions, ct)
            ?? throw new CarSetupRequestException("the site sent no plan", null, (int)response.StatusCode);
    }

    /// <summary>Sends one new or changed setup's files byte for byte, with its listing so the site can check them.</summary>
    public async Task<CarSetupStored> UploadCarSetupAsync(int importId, string folder, CarSetupListing listing, byte[] sto, byte[]? htm,
        CancellationToken ct)
    {
        using var form = new MultipartFormDataContent();
        var meta = JsonSerializer.Serialize(new
        {
            importId,
            folder,
            listing.Path,
            listing.StoFileName,
            listing.StoSha256,
            listing.StoBytes,
            listing.HtmFileName,
            listing.HtmSha256,
            listing.HtmBytes,
        }, JsonOptions);
        form.Add(new StringContent(meta, System.Text.Encoding.UTF8, "application/json"), "meta");
        var stoContent = new ByteArrayContent(sto);
        stoContent.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        form.Add(stoContent, "sto", listing.StoFileName);
        if (htm is not null && listing.HtmFileName is not null)
        {
            var htmContent = new ByteArrayContent(htm);
            htmContent.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            form.Add(htmContent, "htm", listing.HtmFileName);
        }
        using var response = await _http.PostAsync("api/collector/car-setups", form, ct);
        await ThrowIfRefusedAsync(response, ct);
        return await response.Content.ReadFromJsonAsync<CarSetupStored>(JsonOptions, ct)
            ?? throw new CarSetupRequestException("the site sent no answer", null, (int)response.StatusCode);
    }

    /// <summary>Ends the import with the setups that failed.</summary>
    public async Task<CarSetupFinished> FinishCarSetupImportAsync(int importId, IReadOnlyList<CarSetupProblem> failures, CancellationToken ct)
    {
        using var response = await _http.PostAsJsonAsync("api/collector/car-setups/finish", new { importId, failures }, JsonOptions, ct);
        await ThrowIfRefusedAsync(response, ct);
        return await response.Content.ReadFromJsonAsync<CarSetupFinished>(JsonOptions, ct)
            ?? throw new CarSetupRequestException("the site sent no answer", null, (int)response.StatusCode);
    }

    private static async Task ThrowIfRefusedAsync(HttpResponseMessage response, CancellationToken ct)
    {
        if (response.IsSuccessStatusCode)
            return;
        var (message, code) = await ErrorAsync(response, ct);
        throw new CarSetupRequestException(message, code, (int)response.StatusCode);
    }

    private static async Task<byte[]> CompressAsync(string path, CancellationToken ct)
    {
        await using var input = File.OpenRead(path);
        using var output = new MemoryStream();
        await using (var gzip = new GZipStream(output, CompressionLevel.Optimal, leaveOpen: true))
            await input.CopyToAsync(gzip, ct);
        return output.ToArray();
    }

    private static async Task<string> ErrorMessageAsync(HttpResponseMessage response, CancellationToken ct) =>
        (await ErrorAsync(response, ct)).Message;

    // The error's message, and its code when the site sends one (e.g. "lapExpired")
    private static async Task<(string Message, string? Code)> ErrorAsync(HttpResponseMessage response, CancellationToken ct)
    {
        try
        {
            var body = await response.Content.ReadFromJsonAsync<ErrorResponse>(JsonOptions, ct);
            if (!string.IsNullOrWhiteSpace(body?.Error))
                return (body.Error, body.Code);
        }
        catch (Exception e) when (e is JsonException or NotSupportedException)
        {
            // not JSON (e.g. a proxy's error page)
        }
        return ($"HTTP {(int)response.StatusCode}", null);
    }

    public void Dispose()
    {
        _http.Dispose();
        _uploadHttp.Dispose();
        _storageHttp.Dispose();
    }

    private sealed record MeResponse(string? UserName, string? Units, string? Language, bool? BrakeBeeps, int? BrakeBeepsVolume,
        bool? PoliciesAccepted, string? Role = null, bool? RaceDirector = null, RaceDirector.DirectorLimits? RaceDirectorLimits = null);

    private sealed record SimulatorTrackResponse(SimulatorTrackInfo? Track);

    private sealed record RecordedResponse(bool? Recorded);
    private sealed record SetupFoldersResponse(int? Recorded);

    private sealed record ErrorResponse(string? Error, string? Code = null);

    private sealed record DebriefResponse(string? Message, DebriefArea? Area);

    private sealed record DebriefArea(string? Name);

    private sealed record CalloutsResponse(List<CoachCallout>? Callouts);

    private sealed record TrackOutlineResponse(LiveTrackInfo? Track);
}

/// <summary>POST /api/collector/live: how many others are watching the driver, whether the site wants the collector's
/// approximate outline of the track, whether it has a saved one, watchers' messages to say to the driver, and how
/// long the driver's own Race Announcers are speaking, to hold the coach for, and the other RacingCoach.app drivers'
/// cars in the session with their colors on the driver's Live Racing page (sent by the site since collector 1.113.0),
/// and whether the driver's Live Radio is connected, which holds the coach's own speech (Voice.SetLiveRadio).</summary>
internal sealed record LiveAnswer(int Watchers, bool NeedsOutline, bool SavedOutline, bool NeedsField = false,
    List<LiveMessage>? Messages = null, int AnnouncerSpeakingMs = 0, List<LiveCarColor>? RacingCoachCars = null,
    bool LiveRadio = false);

/// <summary>Another RacingCoach.app driver's car in the session (iRacing's car index) and its color (hex).</summary>
internal sealed record LiveCarColor(int Idx, string Color);

/// <summary>POST /api/collector/radio: the words the driver said, whether they went to the Live Racing page, and the
/// Race Engineer's answer (null when it has none; Engineer says why: answered, silent, membershipRequired,
/// rateLimited or failed). SetupEngineer or RaceStrategist is true when the Race Engineer handed the question to one
/// of them, whose answer is said in their own voice (Voice.Say's speaker).</summary>
internal sealed record RadioAnswer(string Text, bool Shared, string? Reply = null, string? Engineer = null,
    bool SetupEngineer = false, bool RaceStrategist = false)
{
    /// <summary>Who answered, for the speech: "setupEngineer", "raceStrategist", or null for the Race Engineer.</summary>
    public string? Speaker => SetupEngineer ? "setupEngineer" : RaceStrategist ? "raceStrategist" : null;
}

/// <summary>A watcher's message to the driver from the website's Live Racing page, said in the coach voice; or, with
/// AudioId, spoken by the watcher (GetVoiceMessageAsync gives the recording).</summary>
internal sealed record LiveMessage(string From, string Text, string? AudioId = null);

/// <summary>GET /api/collector/track-outline: the track's name, iRacing's length (null when unknown), its outline
/// (null until a clean lap of it has been uploaded with track positions) and its focus areas.</summary>
internal sealed record LiveTrackInfo(string Name, double? LengthFeet, TrackOutlineData? Outline, List<CoachArea>? Areas);

/// <summary>"latlon": each point [latitude, longitude] in degrees, point i at LapDistPct i / Points.Length.</summary>
internal sealed record TrackOutlineData(string Kind, double[][] Points);

/// <summary>GET /api/map-tiles: whether satellite imagery is set up, and the provider's credit line.</summary>
internal sealed record MapSettings(bool Available, string? Attribution);

/// <summary>The account's preferences from GET /api/collector/me, and whether it has accepted the current Terms of
/// Service and Privacy Policy (null from a site from before it was sent).</summary>
internal sealed record AccountPreferences(bool Metric, string Language, bool? BrakeBeeps, int? BrakeBeepsVolume, bool? PoliciesAccepted,
    string? Role = null, bool? RaceDirector = null, RaceDirector.DirectorLimits? RaceDirectorLimits = null)
{
    /// <summary>Coaches and Admins (canCoach in src/lib/roles.ts), who get the Rotation Overlay button.</summary>
    public bool CanCoach => Role is "Admin" or "Coach";

    /// <summary>Admins (isAdmin in src/lib/roles.ts), who get Get Car Setups. Only what the window shows: the site
    /// checks the role again on every car setup request.</summary>
    public bool IsAdmin => Role is "Admin";
}

/// <summary>POST /api/collector/car-setups/plan: one setup as listed, with its files' names, sizes and hashes.</summary>
internal sealed record CarSetupListing(string Path, string StoFileName, string StoSha256, int StoBytes, string? HtmFileName, string? HtmSha256,
    int? HtmBytes);

internal sealed record CarSetupCarListing(string Folder, IReadOnlyList<CarSetupListing> Setups);

internal sealed record CarSetupProblem(string Path, string Error);

/// <summary>The plan's answer: the import's ID, each car folder's Car Data car (or why it isn't one), and each setup's
/// decision: new, changed, unchanged or unresolvedCar.</summary>
internal sealed record CarSetupPlan(int ImportId, IReadOnlyList<CarSetupCarResolution> Cars, IReadOnlyList<CarSetupPlanned> Setups);

internal sealed record CarSetupCarResolution(string Folder, bool Resolved, int? CarId, string? CarName, string? Reason);

internal sealed record CarSetupPlanned(string Folder, string Path, string Decision, int? SetupId);

/// <summary>POST /api/collector/car-setups: what became of one setup's files.</summary>
internal sealed record CarSetupStored(int SetupId, string Decision, int Version, string HtmStatus);

internal sealed record CarSetupFinished(int NewCount, int ChangedCount, int UnchangedCount, int FailedCount, string Status);

/// <summary>The site refused a car setup request; Message is its reason (English diagnostics), Code its code, e.g.
/// adminOnly, hashMismatch or unresolvedCar.</summary>
internal sealed class CarSetupRequestException(string message, string? code, int status) : Exception(message)
{
    public string? Code { get; } = code;
    public int Status { get; } = status;
}

/// <summary>GET /api/collector/simulator-track: the Track Data track another simulator's track is mapped to.</summary>
internal sealed record SimulatorTrackInfo(string TrackKey, string? TrackName, double? LengthFeet);

/// <summary>GET /api/collector/in-car-coach (src/lib/inCarCoach.ts in the website).</summary>
/// <summary>The site doesn't give this account the In-Car AI Coach (it's for Silver and Gold members); Message says why.</summary>
internal sealed class CoachNotAvailableException(string message) : Exception(message);

internal sealed record CoachPlanResponse(string? Instructions, CoachPlan? Plan, List<CoachArea>? Areas, string? Locale);

/// <summary>Rules to run on live telemetry, and how to deliver the lap feedback.</summary>
internal sealed record CoachPlan(List<CoachRule>? Rules, bool Speak, bool Show, bool HoldInFocusAreas, bool LapFeedback, int FeedbackEveryLaps);

/// <summary>On Event (in Area, for areaEntry/areaExit; null = any), say or show Text, or play Sound.</summary>
internal sealed record CoachRule(string Event, string? Area, string Action, string? Text, string? Sound);

/// <summary>GET /api/collector/brake-beeps: "Play beeps before braking" and what it beeps for on one track (see
/// GetBrakeTargetsAsync). SameTrack is false when the Target Lap's file name names another track, null when it
/// doesn't say.</summary>
internal sealed record BrakeTargets(bool Enabled, int? Volume, double TrackLengthFeet, TargetLapName? TargetLap, bool? SameTrack, List<BrakeTarget>? Brakepoints);

/// <summary>The Target Lap's file name, and the track that names (null if it doesn't say).</summary>
internal sealed record TargetLapName(string FileName, string? Track);

/// <summary>GET /api/collector/target-lap: the Target Lap (null when the user has none), the track's Track Data
/// length in feet (0 when unknown) and the user's Preferred Units ("standard" or "metric").</summary>
internal sealed record TargetLapResponse(TargetLapTrace? TargetLap, double TrackLengthFeet, string? Units);

/// <summary>The Target Lap's file name, the track its file name names (null if it doesn't say), whether that's
/// the track being driven (null when unknown), and per sample its LapDistPct (unwrapped: it keeps increasing past
/// the start/finish line), Brake and Throttle (0-1) and SteeringWheelAngle (radians, positive to the left);
/// Throttles and Steerings are null from sites before they were added; where it changed gear (null from sites
/// before that was added); and Speed per sample (m/s; null from sites before it was added).</summary>
internal sealed record TargetLapTrace(string FileName, string? Track, bool? SameTrack, double[] Pcts, double[] Brakes,
    double[]? Throttles, double[]? Steerings, TargetGearChange[]? GearChanges, double[]? Speeds, string? Simulator = null);

/// <summary>Where the Target Lap went into another forward gear: LapDistPct (unwrapped like Pcts), the gear it was in and the new gear.</summary>
internal sealed record TargetGearChange(double Pct, int From, int Gear);

/// <summary>A focus area's brakepoint: where the Target Lap first brakes in it, as a fraction of a lap (0-1), or
/// without a Target Lap, its target brakepoint from Track Data, in feet from the start/finish line.</summary>
internal sealed record BrakeTarget(string Area, double? Pct, double? Feet);

/// <summary>A focus area from Track Data: where it starts and ends, as fractions of a lap.</summary>
internal sealed record CoachArea(string Name, double Start, double End);

/// <summary>Something the coach wants to tell the driver, and a sound to play first (null for none).</summary>
internal sealed record CoachCallout(string Text, string? Sound);
