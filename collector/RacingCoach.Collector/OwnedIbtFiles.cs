using System.Text.Json;

namespace RacingCoach.Collector;

/// <summary>
/// The iRacing telemetry (.ibt) files the collector itself caused to be recorded, the only ones it may ever delete.
/// iRacing's telemetry folder is the driver's: other tools (MoTeC, VRS, Track Titan, ...) read those files, so a
/// recording the driver made (Alt+L, or recording left on in iRacing) is never deleted, only read for track positions.
///
/// A file is the collector's when it was created while the collector owned the recording: from when the collector
/// turned iRacing's recording on itself (it was off: BeginOwnership) until the recording is turned off (the driver
/// pressing Alt+L) or iRacing disconnects (EndOwnership). Restarting a recording that's already on doesn't make it
/// the collector's. Claim names the files created in that time, and the names are kept in
/// %APPDATA%\RacingCoach\owned-ibt.json, so a file recorded in one run can be deleted in the next. A file not claimed
/// (e.g. the collector closed while it was still being recorded) is kept: when in doubt, nothing is deleted.
/// </summary>
internal sealed class OwnedIbtFiles(string storePath)
{
    // A file iRacing created just before the start command reached it still counts
    private static readonly TimeSpan StartSlack = TimeSpan.FromSeconds(2);

    public static string DefaultStorePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RacingCoach", "owned-ibt.json");

    private readonly object _lock = new();
    private HashSet<string>? _names; // file names (no folder), case-insensitive like Windows
    private DateTime? _ownedSince;

    /// <summary>Whether the collector owns the recording now (it turned it on and it hasn't been turned off).</summary>
    public bool Owning
    {
        get { lock (_lock) return _ownedSince is not null; }
    }

    /// <summary>The collector has just turned iRacing's recording on itself.</summary>
    public void BeginOwnership(DateTime utcNow)
    {
        lock (_lock)
            _ownedSince ??= utcNow - StartSlack;
    }

    /// <summary>Recording was turned off, or iRacing disconnected: files created from now on aren't the collector's.
    /// Claims what was created until now first.</summary>
    public void EndOwnership(string folder)
    {
        lock (_lock)
        {
            ClaimLocked(folder);
            _ownedSince = null;
        }
    }

    /// <summary>Notes every .ibt file in the folder created since the collector took ownership of the recording.</summary>
    public void Claim(string folder)
    {
        lock (_lock)
            ClaimLocked(folder);
    }

    /// <summary>Whether the collector recorded this file, so may delete it.</summary>
    public bool Owns(string path)
    {
        lock (_lock)
            return Names().Contains(Path.GetFileName(path));
    }

    /// <summary>Deletes the file if, and only if, the collector recorded it; answers whether it's gone. A file another
    /// program has open is left for the next time.</summary>
    public bool TryDelete(string path)
    {
        lock (_lock)
        {
            var name = Path.GetFileName(path);
            if (!Names().Contains(name))
                return false;
            try
            {
                File.Delete(path);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                return false;
            }
            Names().Remove(name);
            Save();
            return true;
        }
    }

    /// <summary>Forgets the names of files no longer in the folder (deleted by the driver or another program).</summary>
    public void Prune(string folder)
    {
        lock (_lock)
        {
            if (!Directory.Exists(folder))
                return;
            if (Names().RemoveWhere(name => !File.Exists(Path.Combine(folder, name))) > 0)
                Save();
        }
    }

    private void ClaimLocked(string folder)
    {
        if (_ownedSince is not { } since || !Directory.Exists(folder))
            return;
        var added = false;
        foreach (var path in Directory.EnumerateFiles(folder, "*.ibt"))
        {
            try
            {
                if (File.GetCreationTimeUtc(path) >= since)
                    added |= Names().Add(Path.GetFileName(path));
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
            }
        }
        if (added)
            Save();
    }

    private HashSet<string> Names()
    {
        if (_names is not null)
            return _names;
        _names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            if (File.Exists(storePath) && JsonSerializer.Deserialize<string[]>(File.ReadAllText(storePath)) is { } names)
                _names.UnionWith(names);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            // An unreadable list owns nothing, so nothing is deleted
        }
        return _names;
    }

    private void Save()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(storePath)!);
            var temp = storePath + ".tmp";
            File.WriteAllText(temp, JsonSerializer.Serialize(Names().Order(StringComparer.OrdinalIgnoreCase).ToArray()));
            File.Move(temp, storePath, overwrite: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
        }
    }
}
