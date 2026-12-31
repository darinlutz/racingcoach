using System.Diagnostics;
using System.IO.Compression;
using System.Text.Json.Nodes;
using RacingCoach.Collector.RaceDirector;
using Xunit;
using Xunit.Abstractions;

namespace RacingCoach.Collector.Core.Tests;

/// <summary>The race timeline for AI Race Director: its format (shared with the website), what it keeps, saving,
/// recovering and uploading it. docs/ai-race-director.md.</summary>
public sealed class RaceTimelineTests(ITestOutputHelper output) : IDisposable
{
    private readonly string _folder = Path.Combine(Path.GetTempPath(), $"rc-race-{Guid.NewGuid():n}");
    private readonly List<string> _log = [];

    public void Dispose()
    {
        if (Directory.Exists(_folder))
            Directory.Delete(_folder, true);
    }

    private static CarSample Car(double lap, int position = 0, int surface = 3, bool pit = false) => new()
    {
        Pct = (int)Math.Round((lap - Math.Floor(lap)) * 1e6) % 1_000_000, Lap = (int)Math.Floor(lap), LapsCompleted = Math.Max(0, (int)Math.Floor(lap) - 1),
        Position = position, ClassPosition = position, Surface = surface, OnPitRoad = pit, GapMs = -1, LastLapMs = -1, BestLapMs = -1,
    };

    private static RaceFrame Frame(long ms, Func<int, CarSample?> car, int cars = 4, int state = 4, int incidents = 0, int session = 2)
    {
        var all = new CarSample[64];
        for (var i = 0; i < all.Length; i++)
            all[i] = i < cars && car(i) is { } sample ? sample : CarSample.Missing;
        return new RaceFrame
        {
            SessionNum = session, TimeMs = ms, Cars = all, PlayerCarIdx = 0,
            Player = new PlayerSample(5000, incidents, null, 0, 0, 0, true, false),
            Session = new SessionSample(0x10000000, state, 600_000, null),
        };
    }

    private static RaceMeta Meta(int subSession = 777) => new()
    {
        RaceKey = subSession > 0 ? $"sub-{subSession}-s2" : "local-new", SubSessionId = subSession, SessionNum = 2, SessionUniqueId = 9,
        Track = "Test Track", TrackKey = "test", CarPath = "car", PlayerCarIdx = 0,
        Drivers = [new(0, "Me", "1", 1, null, null, null, 1, "GT3", null, null, null, true), new(1, "Other", "2", 2, null, null, null, 1, "GT3", null, null, null, false)],
    };

    private RaceTimelineRecorder Recorder(RaceTimelineStore store) => new(store, (m, _) => { lock (_log) _log.Add(m); }) { Enabled = true };

    private static async Task Drive(RaceTimelineRecorder recorder, long fromMs, long toMs, int cars = 4, int state = 4)
    {
        for (var ms = fromMs; ms <= toMs; ms += 100)
        {
            Assert.True(recorder.Wants(2, ms / 1000.0));
            recorder.Offer(Frame(ms, i => Car(1 + ms / 90_000.0 - i * 0.03, i + 1), cars, state));
            if (ms % 5000 == 0)
                await Task.Delay(1); // a real race gives the worker far longer
        }
    }

    [Fact]
    public void FormatMatchesTheFixtureTheWebsiteReads()
    {
        var encoder = new RaceTimelineEncoder();
        encoder.WriteSession(1000, new SessionSample(0x90000004, 4, 1_800_000, null));
        encoder.WriteField(1000, [(0, Car(1.25, 2)), (5, Car(0.999999, 1) with { GapMs = 0, LastLapMs = 91234, BestLapMs = 90000 })]);
        encoder.WritePlayer(1000, new PlayerSample(6512, 0, null, -350, 1200, -900, true, false));
        encoder.WriteField(1500, [(0, Car(1.256, 1)), (5, Car(1.0001, 2, surface: 0))]);
        encoder.WriteMarker(1600, """{"kind":"driver","carIdx":5,"name":"Zoë"}""");
        encoder.WriteField(301_600, [(0, CarSample.Missing), (5, Car(4.5, 1, surface: 1, pit: true))]);
        encoder.WriteSession(301_600, new SessionSample(null, null, null, 3));
        var bytes = encoder.Take();
        var fixture = JsonNode.Parse(File.ReadAllText(Path.Combine(RepositoryRoot(), "scripts", "fixtures", "race-timeline-v1.json")))!;
        Assert.Equal((string)fixture["base64"]!, Convert.ToBase64String(bytes));
        Assert.Equal((bytes.Length, 1000L, 301_600L, 7), RaceTimelineScan.Whole(bytes));
    }

    private static string RepositoryRoot()
    {
        var folder = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(folder, "AGENTS.md")))
            folder = Path.GetDirectoryName(folder)!;
        return folder;
    }

    [Fact]
    public void ACutOffFileIsReadUpToItsLastWholeRecord()
    {
        var encoder = new RaceTimelineEncoder();
        for (var i = 0; i < 20; i++)
            encoder.WriteField(i * 500, [(1, Car(1 + i * 0.01))]);
        var bytes = encoder.Take();
        var full = RaceTimelineScan.Whole(bytes);
        Assert.Equal((bytes.Length, 20), (full.Length, full.Records));
        for (var cut = 0; cut < bytes.Length; cut++)
        {
            var (length, _, _, records) = RaceTimelineScan.Whole(bytes.AsSpan(0, cut));
            Assert.True(length <= cut && records < 20);
        }
        Assert.Equal(0, RaceTimelineScan.Whole("not a timeline"u8).Records);
    }

    private static Dictionary<int, List<long>> Sample(IEnumerable<RaceFrame> frames)
    {
        var kept = new Dictionary<int, List<long>>();
        var sampler = new RaceTimelineSampler((frame, cars) =>
        {
            foreach (var (idx, _) in cars)
                (kept.TryGetValue(idx, out var list) ? list : kept[idx] = []).Add(frame.TimeMs);
        });
        foreach (var frame in frames)
            sampler.Push(frame);
        sampler.Flush();
        return kept;
    }

    private static double Rate(List<long> times, long from, long to) => times.Count(t => t >= from && t < to) / ((to - from) / 1000.0);

    [Fact]
    public void CarsApartAreKeptTwiceASecondAndBattlesFiveTimes()
    {
        // 0 and 1 are 0.5 s apart; 2 is on its own
        var kept = Sample(Enumerable.Range(0, 600).Select(n => Frame(n * 100, i => Car(1 + n / 900.0 - i switch { 0 => 0, 1 => 0.0055, _ => 0.4 }), 3)));
        Assert.InRange(Rate(kept[2], 20_000, 50_000), 1.9, 2.1);
        Assert.InRange(Rate(kept[0], 20_000, 50_000), 4.8, 5.2);
        Assert.InRange(Rate(kept[1], 20_000, 50_000), 4.8, 5.2);
    }

    [Fact]
    public void AnIncidentIsKeptAtTheFullRateFromBeforeItHappened()
    {
        // Car 1 goes off at 30 s; car 2 is right there, car 3 is half a lap away
        var kept = Sample(Enumerable.Range(0, 600).Select(n => Frame(n * 100,
            i => Car(1 + n / 900.0 - i switch { 0 => 0.3, 1 => 0, 2 => 0.011, _ => 0.6 }, surface: i == 1 && n is > 300 and < 330 ? 0 : 3))));
        Assert.InRange(Rate(kept[1], 25_000, 35_000), 9.5, 10.1);
        Assert.InRange(Rate(kept[2], 25_000, 35_000), 9.5, 10.1);
        Assert.InRange(Rate(kept[3], 25_000, 35_000), 1.8, 2.2);
        Assert.InRange(Rate(kept[0], 10_000, 20_000), 1.8, 2.2);
    }

    [Fact]
    public void AnIncidentPointKeepsTheDriversCarAtTheFullRate()
    {
        var kept = Sample(Enumerable.Range(0, 400).Select(n => Frame(n * 100, i => Car(1 + n / 900.0 - i * 0.2), incidents: n > 200 ? 2 : 0)));
        Assert.InRange(Rate(kept[0], 15_000, 25_000), 9.5, 10.1);
        Assert.InRange(Rate(kept[1], 15_000, 25_000), 1.8, 2.2);
    }

    [Fact]
    public void ACarLeavingTheWorldIsWrittenOnceAndNoMore()
    {
        var kept = Sample(Enumerable.Range(0, 300).Select(n => Frame(n * 100, i => i == 1 && n >= 100 ? null : Car(1 + n / 900.0 - i * 0.2))));
        Assert.Equal(10_000, kept[1][^1]);
    }

    [Fact]
    public async Task ARaceIsSavedInChunksThatCanBeRead()
    {
        var store = new RaceTimelineStore(_folder);
        var recorder = Recorder(store);
        recorder.SetRaces([Meta()]);
        Assert.False(recorder.Wants(0, 5)); // practice
        await Drive(recorder, 0, 400_000);
        Assert.Equal(RaceRecorderState.Recording, recorder.Status.State);
        await recorder.DisposeAsync();
        var record = store.Load("sub-777-s2")!;
        Assert.True(record.Ended);
        Assert.False(record.SawFinish);
        Assert.Equal(0, record.DroppedFrames);
        Assert.Equal([1, 2, 3], record.Chunks.Select(c => c.Seq));
        foreach (var chunk in record.Chunks)
        {
            var raw = Unzip(File.ReadAllBytes(store.ChunkPath("sub-777-s2", chunk.Seq)));
            Assert.Equal(raw.Length, RaceTimelineScan.Whole(raw).Length);
        }
        Assert.Equal(400_000, record.Chunks[^1].ToMs);
        Assert.Empty(Directory.GetFiles(Path.Combine(_folder, "sub-777-s2"), "current-*"));
    }

    private static byte[] Unzip(byte[] body)
    {
        using var gzip = new GZipStream(new MemoryStream(body), CompressionMode.Decompress);
        using var raw = new MemoryStream();
        gzip.CopyTo(raw);
        return raw.ToArray();
    }

    [Fact]
    public async Task RejoiningARaceCarriesOnWithTheSameOne()
    {
        var store = new RaceTimelineStore(_folder);
        await using var recorder = Recorder(store);
        recorder.SetRaces([Meta()]);
        await Drive(recorder, 0, 20_000);
        await recorder.StopAsync();
        recorder.SetRaces([Meta()]);
        await Drive(recorder, 60_000, 80_000);
        await recorder.StopAsync();
        var record = Assert.Single(store.Keys().Select(store.Load))!;
        Assert.Equal(2, record.Chunks.Count);
        Assert.Contains("\"kind\":\"resume\"", System.Text.Encoding.UTF8.GetString(Unzip(File.ReadAllBytes(store.ChunkPath("sub-777-s2", 2)))));
    }

    [Fact]
    public async Task TheRaceEndsAfterItsCoolDownAndLaterFramesAreIgnored()
    {
        var store = new RaceTimelineStore(_folder);
        await using var recorder = Recorder(store);
        recorder.SetRaces([Meta()]);
        await Drive(recorder, 0, 10_000);
        await Drive(recorder, 10_100, 20_000, state: 5);
        await Drive(recorder, 20_100, 200_000, state: 6);
        await recorder.StopAsync();
        var record = store.Load("sub-777-s2")!;
        Assert.True(record.SawFinish && record.Ended);
        Assert.InRange(record.Chunks[^1].ToMs, 105_000, 112_000);
    }

    [Fact]
    public async Task AnOfflineRaceGetsItsOwnKeyAndARestartIsAnotherRace()
    {
        var store = new RaceTimelineStore(_folder);
        await using var recorder = Recorder(store);
        recorder.SetRaces([Meta(0)]);
        await Drive(recorder, 0, 30_000);
        await Drive(recorder, 0, 10_000);
        await recorder.StopAsync();
        Assert.Equal(2, store.Keys().Count);
        Assert.All(store.Keys(), k => Assert.StartsWith("local-", k));
    }

    [Fact]
    public async Task WhatACrashLeftIsRecoveredOnce()
    {
        var store = new RaceTimelineStore(_folder);
        store.Update("sub-1-s2", r => r.Meta = Meta(1));
        var encoder = new RaceTimelineEncoder();
        for (var i = 0; i < 50; i++)
            encoder.WriteField(i * 500, [(1, Car(1 + i * 0.01))]);
        var bytes = encoder.Take();
        store.Append("sub-1-s2", 1, bytes[..^2]); // cut off mid-record
        Assert.Equal(1, new RaceTimelineStore(_folder).Recover());
        Assert.Equal(0, new RaceTimelineStore(_folder).Recover());
        var record = store.Load("sub-1-s2")!;
        Assert.True(record.Ended);
        Assert.Equal(24_000, Assert.Single(record.Chunks).ToMs);
        await Task.CompletedTask;
    }

    [Fact]
    public async Task ADiskThatFailsStopsOnlyTheTimeline()
    {
        File.WriteAllText(_folder, "a file where the folder should be");
        var recorder = Recorder(new RaceTimelineStore(_folder));
        recorder.SetRaces([Meta()]);
        await Drive(recorder, 0, 10_000);
        await recorder.DisposeAsync();
        Assert.Single(_log, m => m.Contains("could not save"));
        File.Delete(_folder);
    }

    private sealed class FakeSite : IRaceTimelineApi
    {
        public readonly Dictionary<int, string> Chunks = [];
        public int Uploads, Finalized, Begun;
        public int FailAfter = int.MaxValue;
        public RaceApiOutcome Begin = RaceApiOutcome.Ok;

        public Task<(RaceApiOutcome, RaceBegun?, string)> BeginRaceAsync(string metaJson, CancellationToken ct)
        {
            Begun++;
            return Task.FromResult<(RaceApiOutcome, RaceBegun?, string)>(
                (Begin, new RaceBegun("r1", [.. Chunks.Select(c => new RaceChunkHave(c.Key, c.Value))]), "no"));
        }

        public Task<(RaceApiOutcome, string)> UploadRaceChunkAsync(string raceId, RaceChunk chunk, byte[] body, CancellationToken ct)
        {
            if (Uploads >= FailAfter)
                return Task.FromResult((RaceApiOutcome.RetryLater, "offline"));
            Assert.Equal(chunk.Sha256, Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(body)));
            Uploads++;
            Chunks[chunk.Seq] = chunk.Sha256;
            return Task.FromResult((RaceApiOutcome.Ok, ""));
        }

        public Task<(RaceApiOutcome, RaceCounts?, string)> FinalizeRaceAsync(string raceId, int chunks, bool sawFinish, CancellationToken ct)
        {
            if (chunks != Chunks.Count)
                return Task.FromResult<(RaceApiOutcome, RaceCounts?, string)>((RaceApiOutcome.RetryLater, null, "incomplete"));
            Finalized++;
            return Task.FromResult<(RaceApiOutcome, RaceCounts?, string)>((RaceApiOutcome.Ok, new RaceCounts(5, 1, 0, 2, 1), ""));
        }
    }

    private async Task<RaceTimelineStore> SavedRace()
    {
        var store = new RaceTimelineStore(_folder);
        var recorder = Recorder(store);
        recorder.SetRaces([Meta()]);
        await Drive(recorder, 0, 400_000);
        await recorder.DisposeAsync();
        return store;
    }

    [Fact]
    public async Task AnInterruptedUploadCarriesOnAndNothingGoesTwice()
    {
        var store = await SavedRace();
        var site = new FakeSite { FailAfter = 1 };
        await using (var first = new RaceTimelineUploader(store, (_, _) => { }))
        {
            first.UseApi(site);
            Assert.False(await first.SendAllAsync(default));
        }
        Assert.Equal((1, 0), (site.Uploads, site.Finalized));
        Assert.True(File.Exists(store.ChunkPath("sub-777-s2", 1))); // kept until the whole race is there
        // The site got chunk 2 but the answer never arrived
        site.Chunks[2] = store.Load("sub-777-s2")!.Chunks[1].Sha256;
        site.FailAfter = int.MaxValue;
        await using var second = new RaceTimelineUploader(new RaceTimelineStore(_folder), (_, _) => { });
        second.UseApi(site);
        Assert.True(await second.SendAllAsync(default));
        Assert.Equal((2, 1), (site.Uploads, site.Finalized));
        Assert.Equal(5, second.LastCounts!.Events);
        Assert.False(File.Exists(store.ChunkPath("sub-777-s2", 1)));
        Assert.True(await second.SendAllAsync(default));
        Assert.Equal((2, 1), (site.Uploads, site.Finalized));
    }

    [Fact]
    public async Task ARefusedRaceIsKeptAndNotSentAgainThisRun()
    {
        var store = await SavedRace();
        var site = new FakeSite { Begin = RaceApiOutcome.Refused };
        await using var uploader = new RaceTimelineUploader(store, (_, _) => { });
        uploader.UseApi(site);
        await uploader.SendAllAsync(default);
        await uploader.SendAllAsync(default);
        Assert.Equal(1, site.Begun);
        Assert.Equal("no", store.Load("sub-777-s2")!.Error);
        Assert.True(File.Exists(store.ChunkPath("sub-777-s2", 1)));
    }

    /// <summary>Prints what a race costs. Run with -c Release for the figures in docs/ai-race-director.md.</summary>
    [Theory]
    [InlineData(20, 20)]
    [InlineData(40, 45)]
    [InlineData(60, 60)]
    [InlineData(60, 360)]
    public async Task WhatARaceCosts(int cars, int minutes)
    {
        var random = new Random(1);
        var pace = Enumerable.Range(0, 64).Select(_ => 90_000 + random.Next(-600, 900)).ToArray();
        var offAt = Enumerable.Range(0, minutes / 2).ToDictionary(_ => random.Next(60, minutes * 60), _ => random.Next(cars));
        var store = new RaceTimelineStore(_folder);
        var recorder = Recorder(store);
        recorder.SetRaces([Meta()]);
        // Speed that goes up and down round the lap, and noise, so it doesn't compress better than a race would
        static double Lap(double x) => x + 0.02 * Math.Sin(2 * Math.PI * 5 * x) + 0.008 * Math.Sin(2 * Math.PI * 13 * x);
        var before = GC.GetTotalAllocatedBytes();
        var offering = new Stopwatch();
        var last = minutes * 60_000L;
        for (long ms = 0; ms <= last; ms += 100)
        {
            var second = (int)(ms / 1000);
            offering.Start();
            if (recorder.Wants(2, ms / 1000.0))
                recorder.Offer(Frame(ms, i => Car(Lap(ms / (double)pace[i]) + random.NextDouble() * 2e-5 - i * 0.004 + 1, i + 1, surface: offAt.TryGetValue(second, out var off) && off == i ? 0 : 3), cars));
            offering.Stop();
            if (ms % 5000 == 0)
                while (recorder.Backlog > 100)
                    await Task.Delay(1);
        }
        var worker = recorder.Status;
        await recorder.DisposeAsync();
        var size = store.Load("sub-777-s2")!.Chunks.Sum(c => (long)c.Bytes);
        output.WriteLine($"{cars} cars, {minutes} min: {size / 1024.0 / 1024:0.00} MB uploaded ({size * 8.0 / (minutes * 60) / 1000:0.0} kbit/s), " +
            $"worker {worker.WorkerMs / (minutes * 60_000.0) * 100:0.000}% of one core, telemetry thread {offering.Elapsed.TotalMilliseconds / (last / 100) * 1000:0.0} us per frame, " +
            $"{(GC.GetTotalAllocatedBytes() - before) / 1024.0 / (minutes * 60):0} KB/s allocated, {worker.Dropped} dropped");
        Assert.Equal(0, worker.Dropped);
        Assert.InRange(size / (double)minutes / cars, 1, 4096); // under 4 KB a car a minute
    }
}
