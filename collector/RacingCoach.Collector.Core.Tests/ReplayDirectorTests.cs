using RacingCoach.Collector.RaceDirector;
using RacingCoach.Collector.RaceDirector.Replay;
using Xunit;

namespace RacingCoach.Collector.Core.Tests;

/// <summary>AI Race Director's replay control and cameras, against a stand-in for iRacing with a virtual clock. It
/// behaves as the SDK documents; what a real iRacing does is what the collector's replay diagnostics are for.
/// docs/ai-race-director.md.</summary>
public sealed partial class ReplayDirectorTests
{
    private const double Lap = 90, Track = 4000;

    /// <summary>A replay of one race session from Start to End: commands land 0.1 s later, a seek loads for a while.</summary>
    private sealed class FakeSim : IReplayControl, IReplayClock
    {
        public double Start = 0, End = 1800, Loading = 1.5, Time = 600, Shift = 0;
        public int Session = 2, Speed = 1, CamCar, Group = 9, SlowConvention = 1;
        public bool Slow, Driving, Connected = true, IgnoreSeeks, IgnoreTimeSeeks, FromFile = true;
        /// <summary>Seconds of an earlier session on the tape before this one.</summary>
        public double Before = 0;
        public HashSet<int> MissingGroups = [];
        public List<string> Sent = [];
        public double Seconds { get; private set; }
        public Action<FakeSim>? Tick;
        private readonly List<(double At, Action Do)> _later = [];
        private double _frozenUntil;

        public Task Delay(double seconds, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            Seconds += seconds;
            foreach (var due in _later.Where(l => l.At <= Seconds).ToList())
            {
                _later.Remove(due);
                due.Do();
            }
            if (Seconds >= _frozenUntil)
                Time = Math.Clamp(Time + seconds * (Slow ? 1.0 / (Speed + SlowConvention) : Speed), Start - Before, End);
            _film?.Add((Seconds - _filmAt, Time));
            if (_film is not null && Slow)
                _slowed += seconds * (1 - 1.0 / (Speed + SlowConvention));
            Tick?.Invoke(this);
            return Task.CompletedTask;
        }

        public ReplayState? State => !Connected ? null : new ReplayState
        {
            FromFile = FromFile, Playing = FromFile || Speed != 0, Driving = Driving, Frame = (int)Math.Round((Time - Start + Before) * 60), FramesLeft = (int)((End - Time) * 60),
            Speed = Speed, SlowMotion = Slow, SessionNum = Time < Start ? Session - 1 : Session, SessionTime = Time < Start ? Time - Start + Before + 110 : Time, CameraCar = CamCar, CameraGroup = Group, Camera = 1,
            CameraState = CamState, CaptureEnabled = CaptureOn, Capturing = _film is not null,
        };

        // iRacing's own capture: starts a little after it's asked, and writes its file a little after it's stopped
        public bool CaptureOn = true, IgnoreCapture;
        public int CamState = 1;
        public string? FilmFolder;
        /// <summary>For each film, what the replay showed at each moment of it.</summary>
        public Dictionary<string, List<(double Second, double Time)>> Films = [];
        public double LoseSeconds;
        private double _slowed;
        private List<(double Second, double Time)>? _film;
        private double _filmAt;
        public void SetCameraState(int state) => Later($"state {state}", () => CamState = state);
        public void StartCapture() => Later("film", () =>
        {
            if (!IgnoreCapture)
                (_film, _filmAt, _slowed) = ([], Seconds, 0);
        });
        public void StopCapture()
        {
            Sent.Add("cut"); // allowed whatever the driver is doing
            _later.Add((Seconds + 0.1, () =>
            {
                if (_film is not { } film)
                    return;
                _film = null;
                var (name, length) = (Path.Combine(FilmFolder!, $"iRacing {Films.Count}.mp4"), Math.Max(0, Math.Floor(Seconds - _filmAt - 0.3 - LoseSeconds - _slowed - (Films.Count == 0 ? 1.2 : 0)))); // as seen on a real PC: whole seconds, the first is short, and slow motion too
                _later.Add((Seconds + 0.6, () => { File.WriteAllText(name, length.ToString(System.Globalization.CultureInfo.InvariantCulture)); Films[name] = film; }));
            }));
        }

        private void Later(string what, Action act)
        {
            Assert.False(Driving, $"sent {what} while driving");
            Sent.Add(what);
            _later.Add((Seconds + 0.1, act));
        }
        private void Jump(double time) => Later($"seek {time:0.#}", () =>
        {
            if (IgnoreSeeks)
                return;
            Time = Math.Clamp(time, Start - Before, End);
            _frozenUntil = Seconds + Loading;
        });
        public void SetSpeed(int speed, bool slowMotion) => Later($"speed {speed}{(slowMotion ? " slow" : "")}", () => (Speed, Slow) = (speed, slowMotion));
        public void SeekFrame(int frame) => Jump(Start - Before + frame / 60.0);
        public void SeekSessionTime(int sessionNum, int ms) { if (!IgnoreTimeSeeks) Jump(ms / 1000.0); }
        public void Search(ReplaySearch search) => Jump(search switch
        {
            ReplaySearch.NextLap => (Math.Floor(Time / Lap) + 1) * Lap, ReplaySearch.PreviousLap => (Math.Ceiling(Time / Lap) - 1) * Lap,
            ReplaySearch.NextIncident => Time + 40, _ => Time - 40,
        });
        public void SwitchCamera(string carNumber, int group, int camera) => Later($"camera #{carNumber} {group}", () =>
        {
            CamCar = int.Parse(carNumber) - 1;
            if (!MissingGroups.Contains(group))
                Group = group;
        });

        // Car i, as the race was driven; the replay's clock may be Shift ahead of the timeline's
        public static double Pct(int car, double t) => ((t / (Lap + car * 0.4) - car * 0.03) % 1 + 1) % 1;
        public IReadOnlyList<double> Pcts() => [.. Enumerable.Range(0, 10).Select(i => Pct(i, Time - Shift))];
    }

    private static readonly CameraGroup[] Groups = [new(1, "Nose"), new(4, "Cockpit"), new(9, "TV1"), new(12, "TV2"), new(14, "Blimp"), new(15, "Chase"), new(17, "Rear Chase"), new(19, "Scenic")];
    private static readonly ReplayCar[] Cars = [.. Enumerable.Range(0, 10).Select(i => new ReplayCar(i, $"{i + 1}", $"Driver {i}", 100 + i))];
    private static ReplayController Control(FakeSim sim) => new(sim, () => sim.State, sim);
    private static CancellationToken None => CancellationToken.None;

    [Fact]
    public void ControlIsRefusedWhileDrivingOrWithNoReplay()
    {
        var sim = new FakeSim { Driving = true };
        Assert.Equal(ReplayStop.Driving, Assert.Throws<ReplayStoppedException>(() => Control(sim).Take()).Reason);
        sim = new FakeSim { FromFile = false, Speed = 0 };
        Assert.Equal(ReplayStop.NoReplay, Control(sim).Refusal);
        sim = new FakeSim { Connected = false };
        Assert.Equal(ReplayStop.NotConnected, Control(sim).Refusal);
        var controller = Control(new FakeSim());
        _ = controller.Take();
        Assert.Equal(ReplayStop.Busy, controller.Refusal);
        Assert.Empty(sim.Sent);
    }

    [Fact]
    public async Task GettingInTheCarStopsEverythingAtOnceAndNothingIsPutBack()
    {
        var sim = new FakeSim();
        sim.Tick = s => s.Driving = s.Seconds > 4;
        var controller = Control(sim);
        var stopped = await Assert.ThrowsAsync<ReplayStoppedException>(async () =>
        {
            await using var hold = controller.Take();
            await new ShotPlayer(hold, Groups, i => Cars[i], new CameraRules()).PlayAsync(new("a", "overtake", 900, 930, 3, "tv", 1, false), 2, 0, null, None);
        });
        Assert.Equal(ReplayStop.Driving, stopped.Reason); // the stand-in fails the test on any command sent while driving
        Assert.False(controller.Busy);
    }

    [Fact]
    public async Task TheReplayIsPutBackAfterwardsAndAfterACancel()
    {
        var sim = new FakeSim { Time = 700, CamCar = 5, Group = 12 };
        using var cancel = new CancellationTokenSource();
        sim.Tick = s => { if (s.Seconds > 6) cancel.Cancel(); };
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
        {
            await using var hold = Control(sim).Take();
            hold.CarNumber = i => Cars[i].CarNumber;
            await new ShotPlayer(hold, Groups, i => Cars[i], new CameraRules()).PlayAsync(new("a", "overtake", 900, 960, 3, "chase", 1, false), 2, 0, null, cancel.Token);
        });
        await sim.Delay(0.2, None);
        Assert.InRange(sim.Time, 699, 702);
        Assert.Equal((5, 12, 1, false), (sim.CamCar, sim.Group, sim.Speed, sim.Slow));
    }

    [Fact]
    public async Task SeekWaitsForTheReplayToSettleAndSaysWhenItCannot()
    {
        var sim = new FakeSim { Loading = 4 };
        await using var hold = Control(sim).Take();
        var seek = await hold.SeekAsync(2, 1200, None);
        Assert.True(seek.Ok);
        Assert.InRange(seek.ErrorSeconds!.Value, -0.1, 0.1);
        Assert.False((await hold.SeekAsync(2, 5000, None)).Ok); // past the end of the tape
        sim.IgnoreSeeks = true;
        Assert.False((await hold.SeekAsync(2, 300, None)).Ok);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    public async Task DiagnosticsMeasureWhatWorksAndHowSlowMotionCounts(int convention)
    {
        var sim = new FakeSim { SlowConvention = convention, MissingGroups = [14] };
        ReplayDiagnosis result;
        await using (var hold = Control(sim).Take())
            result = await new ReplayDiagnostics(hold, () => new(10, 10, true, true, false, null, 0, 4)).RunAsync(Groups, Cars, [2], null, None);
        string Verdict(string name) => result.Checks.Single(c => c.Name == name).Verdict.ToString();
        Assert.True(result.CanSeek && result.CanPlay && result.CanSwitch, result.Report());
        Assert.Equal(convention, result.SlowMotionOffset);
        Assert.InRange(result.FramesPerSecond!.Value, 58, 62);
        Assert.Equal("NoResponse", Verdict("Camera Blimp"));
        Assert.Equal("Works", Verdict("Camera TV1"));
        Assert.Equal("Works", Verdict("Next lap"));
        Assert.Equal("Works", Verdict("Previous incident"));
        Assert.Equal("Works", Verdict("Seek to a frame"));
        Assert.Equal("NotReported", Verdict("Own incident count"));
        Assert.Contains("Skipped", result.Report());
        Assert.InRange(sim.Time, 599, 602); // back where it was
    }

    [Fact]
    public async Task DiagnosticsSayWhenAReplayIgnoresSeeks()
    {
        var sim = new FakeSim { IgnoreSeeks = true };
        await using var hold = Control(sim).Take();
        var result = await new ReplayDiagnostics(hold, () => null).RunAsync([], [], [], null, None);
        Assert.False(result.CanSwitch);
        Assert.Equal(ReplayVerdict.WrongResult, result.Checks.Single(c => c.Name == "Seek far by session time").Verdict);
        Assert.Equal(ReplayVerdict.NoResponse, result.Checks.Single(c => c.Name == "Seek to a frame").Verdict);
    }

    private static RaceMeta Replay(int subSession, string track = "spa", int firstCustomer = 100) => new()
    {
        RaceKey = "x", SubSessionId = subSession, SessionNum = 2, Track = "Spa", TrackKey = track, Car = "GT3",
        Drivers = [.. Enumerable.Range(0, 10).Select(i => new RaceDriver(i, $"Driver {i}", $"{i + 1}", firstCustomer + i, null, null, null, 1, null, null, null, null, i == 0))],
    };
    private static SiteRace Race(string id, int subSession, string track = "spa", int firstCustomer = 100) => new()
    {
        Id = id, SubSessionId = subSession, SessionNum = 2, Track = "Spa", TrackKey = track, Car = "GT3",
        Drivers = [.. Enumerable.Range(0, 10).Select(i => new SiteRaceDriver(i, $"Driver {i}", $"{i + 1}", firstCustomer + i))],
    };

    // As on the first real replay tried: a short earlier session first, and long jumps to a session time ignored
    [Fact]
    public async Task ARaceIsFoundByFrameWhenJumpsToASessionTimeAreIgnored()
    {
        FakeSim Sim() => new() { Start = 12, Before = 260, End = 1500, Time = -200, Loading = 0.2, IgnoreTimeSeeks = true };
        var sim = Sim();
        await using (var hold = Control(sim).Take())
        {
            var seek = await hold.SeekAsync(2, 1000, None);
            Assert.True(seek.Ok);
            Assert.InRange(seek.ErrorSeconds!.Value, -0.1, 0.1);
            Assert.InRange(seek.Seconds, 6, 14);
            Assert.False((await hold.SeekAsync(2, 5000, None)).Ok);
            Assert.False((await hold.SeekAsync(3, 100, None)).Ok);
            var start = await hold.FindAsync(2, 0, None);
            Assert.Equal(2, start!.SessionNum);
            Assert.InRange(start.SessionTime!.Value, 11.9, 12.1);
        }
        await using (var hold = Control(Sim()).Take())
        {
            var result = await new ReplayAnalyzer(hold).RunAsync(2, 16, _ => { }, () => false, null, None);
            Assert.True(result.Ok, result.Problem);
            Assert.InRange(result.FromTime, 11.9, 13);
            Assert.InRange(result.ToTime, 1499, 1500);
        }
        await using (var hold = Control(Sim()).Take())
        {
            var result = await new ReplayDiagnostics(hold, () => new(10, 10, true, true, false, null, 0, 4)).RunAsync(Groups, Cars, [2], null, None);
            var check = result.Checks.ToDictionary(c => c.Name);
            Assert.Contains("session 1 from 110 s at frame 0; session 2 from 12 s at frame 15600", check["Sessions on the tape"].Detail);
            Assert.Equal(ReplayVerdict.WrongResult, check["Seek far by session time"].Verdict);
            Assert.Equal(ReplayVerdict.Works, check["Seek far by frame"].Verdict);
        }
    }

    [Fact]
    public void OnlyIRacingsOwnIdsMakeAMatchCertain()
    {
        var races = new[] { Race("other", 8), Race("right", 7), Race("track", 7, "monza"), Race("offline", 0) };
        var found = Assert.Single(ReplayMatcher.Match([Replay(7)], races));
        Assert.Equal(("right", true, 100), (found.Race.Id, found.Certain, found.Score));
        // The same IDs with a different field is not taken on trust
        Assert.False(Assert.Single(ReplayMatcher.Match([Replay(7, firstCustomer: 500)], races)).Certain);
        // Offline there are no IDs: possible, never certain
        var offline = Assert.Single(ReplayMatcher.Match([Replay(0)], races));
        Assert.Equal(("offline", false), (offline.Race.Id, offline.Certain));
        Assert.Empty(ReplayMatcher.Match([Replay(0, firstCustomer: 500) with { Drivers = [] }], [Race("x", 0, "monza")]));
    }

    private static CalibrationWindow Window(double at, double edit = 0) => new(at, at - 15, 0.25,
        [.. Enumerable.Range(0, 10).Select(i => new CalibrationCar(i, [.. Enumerable.Range(0, 121).Select(k => FakeSim.Pct(i, at - 15 + k * 0.25 + edit))]))]);

    private static async Task<ReplaySync> Sync(FakeSim sim, params CalibrationWindow[] windows)
    {
        await using var hold = Control(sim).Take();
        return await ReplayCalibration.RunAsync(hold, 2, windows, i => i, Track, sim.Pcts, None);
    }

    [Fact]
    public async Task CalibrationFindsTheReplaysClockFromWhereTheCarsAre()
    {
        var same = await Sync(new FakeSim(), Window(300), Window(900), Window(1500));
        Assert.Equal(SyncStatus.Matched, same.Status);
        Assert.InRange(same.OffsetSeconds, -0.05, 0.05);
        var shifted = await Sync(new FakeSim { Shift = 4.2 }, Window(300), Window(900), Window(1500));
        Assert.Equal(SyncStatus.Matched, shifted.Status);
        Assert.InRange(shifted.OffsetSeconds, 4.1, 4.3);
    }

    [Fact]
    public async Task CalibrationRefusesAnotherRaceAndAnEditedReplayAndTakesPartOfOne()
    {
        Assert.Equal(SyncStatus.NoMatch, (await Sync(new FakeSim { Shift = 43 }, Window(300), Window(900), Window(1500))).Status);
        Assert.Equal(SyncStatus.Inconsistent, (await Sync(new FakeSim(), Window(300), Window(900, 3), Window(1500, 6))).Status);
        var part = await Sync(new FakeSim { Start = 700, End = 1200, Time = 800 }, Window(300), Window(900), Window(1500));
        Assert.Equal((SyncStatus.Matched, 1, 3), (part.Status, part.Reached, part.Tried));
        Assert.Equal(SyncStatus.NotReached, (await Sync(new FakeSim { Start = 1600 , Time = 1700 }, Window(300))).Status);
    }

    [Fact]
    public void ParkedCarsGiveNoFit()
    {
        var still = new CalibrationWindow(10, 0, 0.25, [new(0, [.. Enumerable.Repeat(0.5, 121)])]);
        Assert.Null(ReplayCalibration.Fit(still, 10, i => i, [0.5], Track));
    }

    [Fact]
    public void CamerasAreFoundByNameWhateverTheirNumbers()
    {
        Assert.Equal("TV1", CameraDirector.Choices("tv", Groups)[0].Name);
        Assert.Equal("Blimp", CameraDirector.Choices("overhead", Groups)[0].Name);
        Assert.Equal("Cockpit", CameraDirector.Choices("onboard", Groups)[0].Name);
        Assert.Equal("TV1", CameraDirector.Choices("pit", Groups)[0].Name); // this track has no pit lane camera
        CameraGroup[] odd = [new(3, "Scenic"), new(5, "Something New")];
        Assert.Equal(5, Assert.Single(CameraDirector.Choices("tv", odd)).Number);
        foreach (var kind in CameraDirector.Kinds) // the scenic one doesn't follow a car
            Assert.DoesNotContain(CameraDirector.Choices(kind, Groups), g => g.Name == "Scenic");
    }

    [Fact]
    public void LongScenesChangeCameraButNeverForAMoment()
    {
        var rules = new CameraRules();
        for (var length = 4.0; length <= 90; length += 0.5)
            foreach (var type in new[] { "battle", "raceStart", "overtake" })
                foreach (var speed in new[] { 1.0, 0.5 })
                {
                    var scene = new StoryScene("s", type, 100, 100 + length * speed, 1, "tvWide", speed, false);
                    var shots = CameraDirector.Shots(scene, rules);
                    Assert.Equal((scene.Start, scene.End), (shots[0].Start, Math.Round(shots[^1].End, 6)));
                    Assert.All(shots.Zip(shots.Skip(1)), p => Assert.Equal(p.First.End, p.Second.Start, 6));
                    if (shots.Count > 1)
                        Assert.All(shots, s => Assert.True((s.End - s.Start) / speed >= rules.MinShot - 1e-6));
                }
        Assert.Contains(CameraDirector.Shots(new("s", "battle", 0, 30, 1, "tv", 1, false), rules), s => s.Camera == "onboard");
        Assert.Single(CameraDirector.Shots(new("s", "overtake", 0, 60, 1, "tv", 1, false), rules));
    }

    [Fact]
    public async Task AShotPlaysToItsEndOnTheRightCarWithAFallbackCamera()
    {
        var sim = new FakeSim { MissingGroups = [14], Shift = 4 };
        await using var hold = Control(sim).Take();
        hold.SlowMotionOffset = 1;
        var player = new ShotPlayer(hold, Groups, i => Cars[i], new CameraRules());
        var wide = await player.PlayAsync(new("a", "raceStart", 60, 80, 6, "overhead", 1, false), 2, 4, null, None);
        Assert.True(wide.Ok && wide.Fallback, wide.Problem);
        Assert.Equal(["TV2", "TV1"], wide.Cameras);
        Assert.Equal(6, sim.CamCar);
        Assert.InRange(sim.Time, 84, 84.5); // the timeline's 80, by this replay's clock
        Assert.InRange(wide.PlayedSeconds, 20.5, 22);
        var slow = await player.PlayAsync(new("b", "overtake", 200, 204, 2, "onboard", 0.5, true), 2, 4, null, None);
        Assert.InRange(slow.PlayedSeconds, 9.5, 11); // four seconds and the lead-in, at half speed
        Assert.Equal("seek", (await player.PlayAsync(new("c", "overtake", 3000, 3010, 2, "tv", 1, false), 2, 4, null, None)).Problem);
        Assert.Equal("car", (await player.PlayAsync(new("d", "overtake", 200, 204, null, "tv", 1, false), 2, 4, null, None)).Problem);
    }

    [Fact]
    public async Task AReplayIsAnalyzedOnceThroughAndSlowsDownWhenSamplesAreTooFarApart()
    {
        var sim = new FakeSim { End = 1500 };
        await using (var hold = Control(sim).Take())
        {
            var on = new List<bool>();
            var result = await new ReplayAnalyzer(hold).RunAsync(2, 16, on.Add, () => false, null, None);
            Assert.True(result.Ok, result.Problem);
            Assert.Equal([true, false], on);
            Assert.InRange(result.ToTime, 1499, 1500);
            Assert.InRange(result.Seconds, 90, 100); // 25 minutes in about a minute and a half
            Assert.InRange(result.MaxGapMs, 200, 320);
        }
        // A PC giving a sample only every 50 ms
        sim = new FakeSim { End = 600, Time = 0 };
        var last = 0.0;
        ReplayState? held = null;
        var slowPc = new ReplayController(sim, () => { if (held is null || sim.Seconds - last >= 0.05) (held, last) = (sim.State, sim.Seconds); return held; }, sim);
        await using var second = slowPc.Take();
        Assert.True((await new ReplayAnalyzer(second).RunAsync(2, 16, _ => { }, () => false, null, None)).Speed < 16);
    }
}
