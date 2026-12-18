using System.Media;
using System.Speech.Synthesis;
using System.Threading.Channels;

namespace RacingCoach.Collector;

/// <summary>
/// Speaks to the driver (the In-Car AI Coach, the in-session debrief, the Race Engineer, watchers' messages) in the coach
/// voice they picked on the Account page, with a native accent in their Preferred Language: RacingCoach.app makes
/// the speech with Google Chirp 3 HD (POST /api/collector/speech) and it's played here. One thing at a time, in order. Speech
/// is kept for a while, so things said often (e.g. a rule's callout) play straight away after the first time.
/// Without an upload key, or when the site can't make it, Windows' own voice says it instead.
///
/// The driver's own Race Announcers on the Live Racing page never talk over it: Busy goes to the site with each live
/// update, and the page waits for it before each line; and while a line plays the site has LiveRacing hold this
/// (HoldFor), so anything said meanwhile waits for it to end.
/// </summary>
internal static class Voice
{
    // Recording: a watcher's own voice message to fetch and play (Live Racing's Hold to Talk), with Text said instead
    // when it can't be had. Speaker: the Setup Engineer or Race Strategist, said in their own voice (null: the coach voice)
    private sealed record Item(string? Text, string? Phrase, string Fallback, long Generation, Func<Task<byte[]?>>? Recording = null,
        string? Speaker = null, Func<bool>? PracticeCurrent = null);

    private const int CacheSize = 64;
    private static readonly TimeSpan CacheFor = TimeSpan.FromMinutes(30);
    private static readonly TimeSpan ReportProblemsEvery = TimeSpan.FromMinutes(5);

    private static readonly Channel<Item> Queue = Channel.CreateUnbounded<Item>(new UnboundedChannelOptions { SingleReader = true });
    private static readonly object Lock = new();
    private static readonly Dictionary<string, (byte[] Wav, DateTime At)> Cache = [];
    private static Func<RacingCoachApi?> _site = () => null;
    private static RacingCoachApi? _cachedFor;
    private static Action<string> _log = _ => { };
    private static long _generation;
    private static SoundPlayer? _playing;
    private static DateTime _problemReportedAt = DateTime.MinValue;
    // Things waiting to be said or being said, and until when the Race Announcers have the floor
    private static int _pending;
    private static DateTime _holdUntil = DateTime.MinValue;
    private static readonly TimeSpan MaxHold = TimeSpan.FromSeconds(30);

    // Windows' voice, created on first use and kept for the app's lifetime (null if Windows has no voice)
    private static readonly Lazy<SpeechSynthesizer?> Synthesizer = new(() =>
    {
        try
        {
            var voice = new SpeechSynthesizer();
            voice.SetOutputToDefaultAudioDevice();
            return voice;
        }
        catch
        {
            return null;
        }
    });

    static Voice() => _ = Task.Factory.StartNew(RunAsync, TaskCreationOptions.LongRunning).Unwrap();

    /// <summary>Where speech comes from (the site connection for the upload key in use), the driver's Preferred
    /// Language (for Windows' voice), and where problems are logged.</summary>
    public static void UseSite(Func<RacingCoachApi?> site, Func<string> language, Action<string> log)
    {
        _site = site;
        _language = language;
        _log = log;
    }

    private static Func<string> _language = () => Loc.English;
    private static string? _windowsVoiceLanguage;

    // Windows' voice in the driver's language when one is installed, as the text is in their language and a voice of
    // another language mangles it. Windows has voices for its own display language, and others can be added in
    // Settings > Time & language > Speech. Without one, Windows' default voice says it, and the log says so once.
    private static void UseWindowsVoiceFor(SpeechSynthesizer voice)
    {
        var language = Loc.Normalize(_language());
        if (language == _windowsVoiceLanguage)
            return;
        _windowsVoiceLanguage = language;
        try
        {
            var match = voice.GetInstalledVoices()
                .Where(v => v.Enabled)
                .Select(v => v.VoiceInfo)
                .FirstOrDefault(v => v.Culture.TwoLetterISOLanguageName == language);
            if (match is not null)
                voice.SelectVoice(match.Name);
            else
                _log($"Windows has no voice for the {language} language installed, so its default voice speaks instead " +
                     "(add one in Settings > Time & language > Speech).");
        }
        catch (Exception e) when (e is InvalidOperationException or ArgumentException)
        {
            // keep whichever voice it has
        }
    }

    /// <summary>Says text (in the driver's language) after anything already being said, or instead of it with interrupt.
    /// speaker ("setupEngineer" or "raceStrategist") says it in that engineer's voice rather than the coach's.</summary>
    public static void Say(string text, bool interrupt = false, string? speaker = null)
    {
        if (!string.IsNullOrWhiteSpace(text))
            Enqueue(new Item(text.Trim(), null, text.Trim(), 0, Speaker: speaker), interrupt);
    }

    // Only the radio window reads this caption. Its lifetime follows actual playback, including announcer holds.
    private static volatile RadioStatus? _practice;
    public static RadioStatus? Practice => _practice;

    public static void SayPractice(string text, Func<bool> current)
    {
        if (!LiveRadio)
            Enqueue(new Item(text, null, text, 0, PracticeCurrent: current), false);
    }

    /// <summary>Plays a recording (a watcher's voice message from the Live Racing page) in turn with everything else,
    /// fetched when its turn comes; text is said in the coach voice when it can't be fetched.</summary>
    public static void PlayRecording(Func<Task<byte[]?>> recording, string text)
    {
        Enqueue(new Item(text.Trim(), null, text.Trim(), 0, recording), false);
    }

    // The driver's Live Radio (the website's AI Race Engineer) is connected: the site says so in each live update's answer
    // (from 1.134.0), and it lasts LiveRadioWindow after the last answer that did, so a lost update doesn't let the coach
    // speak over the engineer, and a closed radio gives the coach its voice back within seconds
    private static readonly TimeSpan LiveRadioWindow = TimeSpan.FromSeconds(15);
    private static long _liveRadioUntilTicks;

    /// <summary>The site's answer to a live update: whether the driver's Live Radio is connected.</summary>
    public static void SetLiveRadio(bool connected) =>
        Interlocked.Exchange(ref _liveRadioUntilTicks, connected ? (DateTime.UtcNow + LiveRadioWindow).Ticks : 0);

    /// <summary>The driver's Live Radio is connected: the unified Race Engineer is their one voice, so the In-Car AI
    /// Coach, the in-session debrief and the practice briefing hold their own speech (docs/live-radio.md).</summary>
    public static bool LiveRadio => DateTime.UtcNow.Ticks < Interlocked.Read(ref _liveRadioUntilTicks);

    /// <summary>Says the In-Car AI Coach's own words, unless the driver's Live Radio is connected; false when held.</summary>
    public static bool SayCoach(string text, bool interrupt = false)
    {
        if (LiveRadio)
            return false;
        Say(text, interrupt);
        return true;
    }

    /// <summary>Something is being said, or waiting to be.</summary>
    public static bool Busy => Volatile.Read(ref _pending) > 0;

    /// <summary>Holds speech for this long (the driver's Race Announcers are speaking): what's playing finishes, and
    /// the rest waits. A later hold replaces it.</summary>
    public static void HoldFor(TimeSpan time)
    {
        lock (Lock)
            _holdUntil = DateTime.UtcNow + (time > MaxHold ? MaxHold : time);
    }

    private static bool Held()
    {
        lock (Lock)
            return DateTime.UtcNow < _holdUntil;
    }

    private static void Enqueue(Item item, bool interrupt)
    {
        Interlocked.Increment(ref _pending);
        long generation;
        lock (Lock)
        {
            if (interrupt)
            {
                _generation++; // whatever is queued or being fetched is dropped
                _playing?.Stop();
                Synthesizer.Value?.SpeakAsyncCancelAll();
            }
            generation = _generation;
        }
        Queue.Writer.TryWrite(item with { Generation = generation });
    }

    private static bool Current(Item item)
    {
        lock (Lock)
            return item.Generation == _generation && item.PracticeCurrent?.Invoke() != false;
    }

    private static async Task RunAsync()
    {
        await foreach (var item in Queue.Reader.ReadAllAsync())
        {
            try
            {
                if (!Current(item))
                    continue;
                var wav = await GetSpeechAsync(item);
                while (Held() && Current(item))
                    await Task.Delay(100);
                if (!Current(item))
                    continue;
                if (item.PracticeCurrent is not null)
                    _practice = new RadioStatus(RadioState.Practice, item.Text, DateTime.UtcNow);
                if (wav is not null)
                {
                    Play(wav);
                }
                else if (Synthesizer.Value is { } windowsVoice)
                {
                    UseWindowsVoiceFor(windowsVoice);
                    // Async so an interrupt (SpeakAsyncCancelAll) can cut it short
                    var prompt = windowsVoice.SpeakAsync(item.Fallback);
                    while (!prompt.IsCompleted)
                        await Task.Delay(50);
                }
            }
            catch (Exception e) when (e is InvalidOperationException or OperationCanceledException or IOException)
            {
                // a cancelled Windows voice, or a sound device that went away; carry on with the next
            }
            catch (Exception e)
            {
                // anything else would end this loop, and the coach would never speak again until a restart
                _log($"The coach couldn't play speech ({e.GetType().Name}).");
            }
            finally
            {
                _practice = null;
                Interlocked.Decrement(ref _pending);
            }
        }
    }

    private static void Play(byte[] wav)
    {
        using var player = new SoundPlayer(new MemoryStream(wav));
        lock (Lock)
            _playing = player;
        try
        {
            player.PlaySync(); // returns early when Stop() interrupts it
        }
        finally
        {
            lock (Lock)
                _playing = null;
        }
    }

    // The speech from the site (or kept from earlier), or null to use Windows' voice
    private static async Task<byte[]?> GetSpeechAsync(Item item)
    {
        if (item.Recording is not null)
        {
            try
            {
                if (await item.Recording() is { } recording)
                    return recording;
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or UnauthorizedAccessException)
            {
                _log($"Couldn't fetch the voice message ({e.Message}); the coach says it instead.");
            }
            item = item with { Recording = null };
        }
        if (_site() is not { } site)
            return null;
        var key = item.Phrase is not null ? $"phrase:{item.Phrase}" : $"text:{item.Speaker}:{item.Text}";
        lock (Lock)
        {
            if (site != _cachedFor)
            {
                Cache.Clear(); // another account, maybe another voice
                _cachedFor = site;
            }
            if (Cache.TryGetValue(key, out var kept) && DateTime.UtcNow - kept.At < CacheFor)
                return kept.Wav;
        }

        try
        {
            var wav = await site.GetSpeechAsync(item.Text, item.Phrase, CancellationToken.None, item.Speaker);
            lock (Lock)
            {
                if (Cache.Count >= CacheSize)
                    Cache.Remove(Cache.MinBy(entry => entry.Value.At).Key);
                Cache[key] = (wav, DateTime.UtcNow);
            }
            return wav;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
        {
            if (DateTime.UtcNow - _problemReportedAt > ReportProblemsEvery)
            {
                _problemReportedAt = DateTime.UtcNow;
                _log($"The coach voice isn't available ({e.Message}); using Windows' voice for now.");
            }
            return null;
        }
    }
}
