using SVappsLAB.iRacingTelemetrySDK;

namespace RacingCoach.Collector;

/// <summary>What Driver Radio is doing, for the Radio window: Recording while the button is held, Sending while the
/// site turns it into text (and the Race Engineer answers), then Said (the text, and the engineer's Reply when it
/// answered) or Problem (why not) for a few seconds; Since is when it started.</summary>
internal enum RadioState { Idle, Recording, Sending, Said, Problem, Practice }

/// <summary>Driver Radio's state for the window. A problem of its own has a TextKey (a Loc key, with Text as its {0}),
/// so the window shows it in the user's language while the log keeps it in English.</summary>
internal sealed record RadioStatus(RadioState State, string? Text, DateTime Since, string? Reply = null, string? TextKey = null);

/// <summary>
/// Driver Radio (src/lib/driverRadio.ts in the website): while the driver holds iRacing's radio (push to talk) button,
/// or the wheel button picked in the window's Live Racing tab, the microphone is recorded; once it's let go the
/// recording goes to RacingCoach.app (POST /api/collector/radio), which turns it into text, shows it on the Live
/// Racing page and plays it there in the site's Driver Radio voice. The text comes back and is shown in the Radio
/// window over the sim, and in the activity log.
///
/// iRacing's radio button is seen in telemetry: RadioTransmitCarIdx is the driver's own car while they transmit. That
/// needs iRacing's voice chat (online sessions), and what's said also goes out on iRacing's radio channel as usual. A
/// wheel button works anywhere, iRacing running or not, and goes to nobody else in iRacing unless it's also bound
/// there.
///
/// The site's Race Engineer answers when what was said needs an answer (a question, "box this lap", ...): it knows the
/// live timing (gaps, position, fuel, laps left) and looks through the session's uploaded laps, and its reply is said
/// in the coach voice and shown in the Radio window. Silver and Gold members only, like the In-Car AI Coach.
///
/// The In-Car AI Coach waits while the driver talks, so the microphone doesn't hear it.
///
/// The Live Racing tab's Connect to Live Engineer button (or its global shortcut, Ctrl+Alt+Shift+E, for an Elgato
/// Stream Deck) turns the whole thing on and off: disconnected, no button records and nothing is sent. It's connected
/// whenever the collector opens. Its Push To Talk / Open Mic switch (Push To Talk at every start) picks how a message
/// starts: holding a button, or, with Open Mic, simply speaking: the microphone is listened to while connected, a
/// message starts when it hears speech and ends after a moment of quiet, and nothing is heard while the coach or an
/// engineer is speaking, so their voices aren't sent back.
/// </summary>
internal sealed class DriverRadio : IDisposable
{
    private const int MaxSeconds = 30;
    // Held for less than this is a slip of the thumb; and recording goes on this long after letting go, so the last
    // word isn't cut off
    private static readonly TimeSpan MinHold = TimeSpan.FromMilliseconds(400);
    private static readonly TimeSpan Tail = TimeSpan.FromMilliseconds(250);
    private static readonly TimeSpan PollEvery = TimeSpan.FromMilliseconds(20);
    // iRacing's radio counts as held only while telemetry keeps coming
    private static readonly TimeSpan SampleFresh = TimeSpan.FromMilliseconds(500);
    // The speech to text, then the Race Engineer, which may look through the laps
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(45);
    // Open Mic: a 100 ms peak this loud (about -24 dB) is speech; a message ends after this much quiet, and one with
    // less speech than OpenMicMinSpeech in it (a cough, a knock on the desk) isn't sent
    private const double OpenMicThreshold = 0.06;
    private static readonly TimeSpan OpenMicQuiet = TimeSpan.FromMilliseconds(900);
    private static readonly TimeSpan OpenMicMinSpeech = TimeSpan.FromMilliseconds(350);
    // After the coach or an engineer stops speaking, how long before Open Mic listens again (the room's echo)
    private static readonly TimeSpan OpenMicAfterVoice = TimeSpan.FromMilliseconds(600);

    private readonly Func<RacingCoachApi?> _api;
    private readonly Func<RacingCoachApi, CoachRadioContext> _radioContext;
    private readonly Action<string, bool> _log;
    // Told once a run that the Race Engineer is for Silver and Gold members
    private bool _toldMembersOnly;
    private readonly MicRecorder _mic = new();
    // Open Mic's listener: the microphone open, keeping nothing, only to hear when speech starts
    private readonly MicRecorder _listener = new();
    private bool _listening;
    private bool _connected = true;
    private bool _openMic;
    private DateTime _lastSpeech = DateTime.MinValue;
    private DateTime _voiceQuietSince = DateTime.MinValue;
    private TimeSpan _speech;
    private readonly CancellationTokenSource _stop = new();
    private readonly object _lock = new();
    private RadioStatus _status = new(RadioState.Idle, null, DateTime.UtcNow);
    private bool _iRacingHeld;
    private DateTime _sampleAt = DateTime.MinValue;
    private WheelButton? _button;
    // Set Wheel Button: waiting for any controller button to be pressed, with what was held when it started
    private bool _picking;
    private Action<WheelButton?>? _picked;
    private DateTime _pickUntil;

    public DriverRadio(Func<RacingCoachApi?> api, Func<RacingCoachApi, CoachRadioContext> radioContext, Action<string, bool> log, WheelButton? button)
    {
        _api = api;
        _radioContext = radioContext;
        _log = log;
        _button = button;
        new Thread(Run) { IsBackground = true, Name = "Driver Radio" }.Start();
    }

    public RadioStatus Status { get { lock (_lock) return _status; } }

    /// <summary>How loud the microphone is while recording or listening for Open Mic, 0 to 1 (<see cref="MicRecorder.Level"/>).</summary>
    public double MicLevel => Math.Max(_mic.Level, _listener.Level);

    /// <summary>Connected to the Live Engineer: messages are recorded and sent. On whenever the collector opens.</summary>
    public bool Connected
    {
        get { lock (_lock) return _connected; }
        set
        {
            lock (_lock)
            {
                if (_connected == value)
                    return;
                _connected = value;
            }
            _log(value ? "Driver Radio: connected to the Live Engineer." : "Driver Radio: disconnected from the Live Engineer.", false);
            ConnectedChanged?.Invoke();
        }
    }

    /// <summary>Connected was changed (on the thread that changed it).</summary>
    public event Action? ConnectedChanged;

    /// <summary>Open Mic: a message starts when the driver speaks, rather than while a button is held.</summary>
    public bool OpenMic
    {
        get { lock (_lock) return _openMic; }
        set
        {
            lock (_lock)
            {
                if (_openMic == value)
                    return;
                _openMic = value;
            }
            _log(value ? "Driver Radio: Open Mic, just speak." : "Driver Radio: Push To Talk.", false);
        }
    }

    /// <summary>The wheel button that's push to talk, or null for iRacing's radio button only.</summary>
    public WheelButton? Button
    {
        get { lock (_lock) return _button; }
        set { lock (_lock) _button = value; }
    }

    /// <summary>Waits up to 10 s for a controller button to be pressed, then calls picked with it (null if none was),
    /// on the Driver Radio thread.</summary>
    public void PickButton(Action<WheelButton?> picked)
    {
        var controllers = WheelButtons.StartPicking();
        _log(controllers.Count == 0
            ? "Driver Radio: no game controllers with buttons were found. Check the wheel is connected and shows in Windows' Game Controllers (joy.cpl)."
            : $"Driver Radio: press the wheel button to use (10 s). Controllers: {string.Join(", ", controllers.Select(c => $"{c.Name} ({c.Buttons} buttons)"))}.",
            controllers.Count == 0);
        lock (_lock)
        {
            _picking = true;
            _picked = picked;
            _pickUntil = DateTime.UtcNow.AddSeconds(10);
        }
    }

    public void OnSample(in TelemetryData d)
    {
        var held = d.IsReplayPlaying != true && d.RadioTransmitCarIdx is { } talking and >= 0 && talking == d.PlayerCarIdx;
        lock (_lock)
        {
            _iRacingHeld = held;
            _sampleAt = DateTime.UtcNow;
        }
    }

    public void Dispose()
    {
        _stop.Cancel();
        _mic.Dispose();
        _listener.Dispose();
    }

    private void Set(RadioState state, string? text = null, string? textKey = null)
    {
        lock (_lock)
            _status = new RadioStatus(state, text, DateTime.UtcNow, TextKey: textKey);
    }

    private bool Held()
    {
        WheelButton? button;
        lock (_lock)
        {
            if (!_connected)
                return false;
            if (_openMic)
                return false; // SpeechHeld decides
            if (_iRacingHeld && DateTime.UtcNow - _sampleAt < SampleFresh)
                return true;
            button = _button;
        }
        return button is not null && WheelButtons.IsDown(button);
    }

    // Open Mic: whether the driver is speaking (or paused for less than OpenMicQuiet while recording). Opens the
    // listener while it's wanted and closes it otherwise; never hears while the coach or an engineer speaks.
    private bool SpeechHeld(bool recording, DateTime now)
    {
        bool wanted;
        lock (_lock)
            wanted = _connected && _openMic;
        if (!wanted)
        {
            StopListening();
            return false;
        }
        if (Voice.Busy)
            _voiceQuietSince = DateTime.MaxValue;
        else if (_voiceQuietSince == DateTime.MaxValue)
            _voiceQuietSince = now;
        var voiceSpeaking = _voiceQuietSince == DateTime.MaxValue || now - _voiceQuietSince < OpenMicAfterVoice;
        if (!recording)
        {
            if (voiceSpeaking)
                return false;
            if (!_listening)
            {
                try
                {
                    _listener.Start(0);
                    _listening = true;
                }
                catch (InvalidOperationException e)
                {
                    Set(RadioState.Problem, e.Message, "radio.micFailed");
                    _log($"Driver Radio: Open Mic couldn't listen: {e.Message}. Push To Talk is back on.", true);
                    OpenMic = false;
                    return false;
                }
            }
            if (_listener.Level < OpenMicThreshold)
                return false;
            _lastSpeech = now;
            _speech = TimeSpan.Zero;
            return true;
        }
        if (_mic.Level >= OpenMicThreshold)
        {
            _speech += PollEvery;
            _lastSpeech = now;
        }
        return now - _lastSpeech < OpenMicQuiet;
    }

    private void StopListening()
    {
        if (!_listening)
            return;
        _listener.Stop();
        _listening = false;
    }

    private void Run()
    {
        DateTime? pressedAt = null;
        DateTime? releasedAt = null;
        while (!_stop.IsCancellationRequested)
        {
            Thread.Sleep(PollEvery);
            try
            {
                if (Picking())
                    continue;
                var now = DateTime.UtcNow;
                var openMic = OpenMic && Connected;
                var held = openMic ? SpeechHeld(pressedAt is not null, now) : Held();
                if (!openMic)
                    StopListening();
                // Disconnected mid-message: it's dropped, never sent
                if (pressedAt is not null && !Connected)
                {
                    _mic.Stop();
                    Voice.HoldFor(TimeSpan.Zero);
                    pressedAt = null;
                    Set(RadioState.Idle);
                    continue;
                }
                if (pressedAt is null)
                {
                    if (!held)
                        continue;
                    if (!StartRecording())
                    {
                        while (Held() && !_stop.IsCancellationRequested)
                            Thread.Sleep(PollEvery); // wait for the button to be let go before trying again
                        continue;
                    }
                    pressedAt = now;
                    releasedAt = null;
                    continue;
                }
                if (held)
                    releasedAt = null;
                else
                    releasedAt ??= now;
                var tooLong = _mic.Recorded >= TimeSpan.FromSeconds(MaxSeconds);
                if (releasedAt is { } released && now - released < Tail && !tooLong)
                    continue;
                if (releasedAt is null && !tooLong)
                    continue;

                var wav = _mic.Stop();
                Voice.HoldFor(TimeSpan.Zero);
                var heldFor = (releasedAt ?? now) - pressedAt.Value;
                pressedAt = null;
                if (openMic && _speech < OpenMicMinSpeech)
                    heldFor = TimeSpan.Zero; // a cough or a knock, not a message
                if (wav is null || heldFor < MinHold)
                {
                    Set(RadioState.Idle);
                    continue;
                }
                Send(wav);
                if (tooLong && !openMic)
                {
                    while (Held() && !_stop.IsCancellationRequested)
                        Thread.Sleep(PollEvery); // the next message starts with the next press
                }
            }
            catch (Exception e)
            {
                pressedAt = null;
                _mic.Stop();
                Set(RadioState.Problem, e.Message);
                _log($"Driver Radio: {e.Message}", true);
            }
        }
    }

    // Set Wheel Button: true while it's waiting for a button
    private bool Picking()
    {
        lock (_lock)
        {
            if (!_picking)
                return false;
        }
        var pressed = WheelButtons.NewlyPressed();
        if (pressed is null && DateTime.UtcNow < _pickUntil)
            return true;
        Action<WheelButton?>? picked;
        lock (_lock)
        {
            picked = _picked;
            _picking = false;
            _picked = null;
        }
        picked?.Invoke(pressed);
        // the button is still down: it starts a message only once it's been let go
        while (pressed is not null && WheelButtons.IsDown(pressed) && !_stop.IsCancellationRequested)
            Thread.Sleep(PollEvery);
        WheelButtons.Keep(pressed ?? Button);
        return true;
    }

    private bool StartRecording()
    {
        try
        {
            _mic.Start(MaxSeconds + 1);
        }
        catch (InvalidOperationException e)
        {
            var problem = $"Couldn't record: {e.Message}. Check the microphone in Windows' Sound settings, and that Privacy & security > Microphone lets desktop apps use it.";
            Set(RadioState.Problem, e.Message, "radio.micFailed");
            _log($"Driver Radio: {problem}", true);
            return false;
        }
        // The In-Car AI Coach waits, so the microphone doesn't hear it (released once the recording stops)
        Voice.HoldFor(TimeSpan.FromSeconds(MaxSeconds + 1));
        Set(RadioState.Recording);
        return true;
    }

    // Turns the recording into text on the site, on its own task so the next press is seen meanwhile
    private void Send(byte[] wav)
    {
        var client = _api();
        if (client is null)
        {
            Set(RadioState.Problem, textKey: "radio.needsKey");
            return;
        }
        Set(RadioState.Sending);
        _ = Task.Run(async () =>
        {
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
                timeout.CancelAfter(RequestTimeout);
                var answer = await client.SendRadioAsync(wav, _radioContext(client), timeout.Token);
                if (string.IsNullOrWhiteSpace(answer.Text))
                {
                    SetUnlessRecording(RadioState.Problem, null, textKey: "radio.didntCatch");
                    return;
                }
                var reply = string.IsNullOrWhiteSpace(answer.Reply) ? null : answer.Reply.Trim();
                SetUnlessRecording(RadioState.Said, answer.Text, reply);
                // The activity log goes to RacingCoach.app (LogUploader) and the log file, so it never holds what was said:
                // the Privacy Policy keeps radio text in the server's memory for minutes only. The Radio window shows it
                _log(answer.Shared
                    ? $"Driver Radio: message sent ({answer.Text.Length} characters, shared on Live Racing)"
                    : $"Driver Radio: message sent ({answer.Text.Length} characters, not on Live Racing: you're not sharing live right now)", false);
                if (reply is not null)
                {
                    var who = answer.Speaker switch
                    {
                        "setupEngineer" => "Setup Engineer",
                        "raceStrategist" => "Race Strategist",
                        _ => "Race Engineer",
                    };
                    _log($"{who}: answered ({reply.Length} characters)", false);
                    // The Setup Engineer and Race Strategist speak in the voices picked for them on the Account page
                    Voice.Say(reply, speaker: answer.Speaker);
                }
                else if (answer.Engineer == "liveRadio")
                    // The website's Live Radio is connected: what was said went to its AI Race Engineer, who answers
                    // there (docs/live-radio.md); nothing to say here
                    _log("Driver Radio: passed to Live Radio's Race Engineer.", false);
                else if (answer.Engineer == "membershipRequired" && !_toldMembersOnly)
                {
                    _toldMembersOnly = true;
                    _log("Race Engineer: answers over the radio are for Silver and Gold members.", false);
                }
                else if (answer.Engineer is "rateLimited" or "failed")
                    _log(answer.Engineer == "rateLimited"
                        ? "Race Engineer: no answer, you've reached your AI limit for now."
                        : "Race Engineer: couldn't answer that one.", true);
            }
            catch (Exception e) when (e is HttpRequestException or UnauthorizedAccessException or TaskCanceledException)
            {
                var problem = e is TaskCanceledException ? "RacingCoach.app didn't answer in time" : e.Message;
                // The Radio window is in the driver's language: the site's own messages already are, and the rest (Windows'
                // network errors are in Windows' language) are shown as one of the window's own
                var textKey = e switch
                {
                    TaskCanceledException => "main.siteTimeout",
                    UnauthorizedAccessException => "main.keyNotAccepted",
                    HttpRequestException { StatusCode: null } => "main.siteUnreachable",
                    _ => null,
                };
                SetUnlessRecording(RadioState.Problem, problem, textKey: textKey);
                _log($"Driver Radio: {problem}", true);
            }
        });
    }

    // A late answer doesn't hide the next message being recorded
    private void SetUnlessRecording(RadioState state, string? text, string? reply = null, string? textKey = null)
    {
        lock (_lock)
        {
            if (_status.State != RadioState.Recording)
                _status = new RadioStatus(state, text, DateTime.UtcNow, reply, textKey);
        }
    }
}
