using RacingCoach.Collector;
using Xunit;

namespace RacingCoach.Collector.Tests;

// The collector deletes only the .ibt files it recorded itself; the driver's own recordings in iRacing's telemetry
// folder are never touched (other tools read them)
public sealed class OwnedIbtFilesTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "rc-owned-ibt-" + Guid.NewGuid().ToString("N"));
    private string Folder => Path.Combine(_root, "telemetry");
    private string Store => Path.Combine(_root, "owned-ibt.json");

    public OwnedIbtFilesTests() => Directory.CreateDirectory(Folder);

    public void Dispose()
    {
        try { Directory.Delete(_root, recursive: true); } catch (IOException) { }
    }

    private string Ibt(string name, DateTime createdUtc, DateTime? writtenUtc = null)
    {
        var path = Path.Combine(Folder, name);
        File.WriteAllText(path, "ibt");
        File.SetCreationTimeUtc(path, createdUtc);
        File.SetLastWriteTimeUtc(path, writtenUtc ?? createdUtc);
        return path;
    }

    [Fact]
    public void Deletes_only_files_recorded_while_the_collector_owned_the_recording()
    {
        var now = DateTime.UtcNow;
        var drivers = Ibt("drivers.ibt", now.AddMinutes(-30));
        var owned = new OwnedIbtFiles(Store);
        owned.BeginOwnership(now.AddMinutes(-10));
        var ours = Ibt("ours.ibt", now.AddMinutes(-9));
        owned.Claim(Folder);

        Assert.True(owned.Owns(ours));
        Assert.False(owned.Owns(drivers));
        Assert.False(owned.TryDelete(drivers));
        Assert.True(File.Exists(drivers));
        Assert.True(owned.TryDelete(ours));
        Assert.False(File.Exists(ours));
    }

    [Fact]
    public void Files_recorded_after_the_driver_turned_recording_off_are_theirs()
    {
        var now = DateTime.UtcNow;
        var owned = new OwnedIbtFiles(Store);
        owned.BeginOwnership(now.AddMinutes(-10));
        var ours = Ibt("ours.ibt", now.AddMinutes(-9));
        owned.EndOwnership(Folder);
        Assert.False(owned.Owning);
        var later = Ibt("later.ibt", now.AddMinutes(-1));
        owned.Claim(Folder);

        Assert.True(owned.Owns(ours));
        Assert.False(owned.Owns(later));
    }

    [Fact]
    public void Without_ownership_nothing_is_claimed()
    {
        var owned = new OwnedIbtFiles(Store);
        var file = Ibt("any.ibt", DateTime.UtcNow);
        owned.Claim(Folder);
        Assert.False(owned.TryDelete(file));
        Assert.True(File.Exists(file));
    }

    [Fact]
    public void Ownership_is_remembered_for_the_next_run()
    {
        var now = DateTime.UtcNow;
        var first = new OwnedIbtFiles(Store);
        first.BeginOwnership(now.AddMinutes(-5));
        var ours = Ibt("ours.ibt", now.AddMinutes(-4));
        first.EndOwnership(Folder);

        var next = new OwnedIbtFiles(Store);
        Assert.True(next.Owns(ours));
        Assert.False(next.Owning);
    }

    [Fact]
    public void The_age_clean_up_leaves_the_drivers_old_files_alone()
    {
        var now = DateTime.UtcNow;
        var old = now - IbtEnricher.MaxIbtAge - TimeSpan.FromDays(1);
        var drivers = Ibt("drivers-old.ibt", old.AddMinutes(-30));
        var owned = new OwnedIbtFiles(Store);
        owned.BeginOwnership(old);
        var oursOld = Ibt("ours-old.ibt", old.AddMinutes(1));
        owned.EndOwnership(Folder);
        owned.BeginOwnership(now.AddMinutes(-2));
        var oursNew = Ibt("ours-new.ibt", now.AddMinutes(-1));
        owned.EndOwnership(Folder);

        Assert.Equal(1, IbtEnricher.DeleteOldIbtFiles(Folder, owned));
        Assert.True(File.Exists(drivers));
        Assert.False(File.Exists(oursOld));
        Assert.True(File.Exists(oursNew));
    }
}
