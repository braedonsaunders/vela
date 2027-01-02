using System.Globalization;
using System.Text.Json;
namespace Vela.Windows;

internal sealed class Playback : IDisposable
{
    readonly Mpv mpv;
    MediaProxy? proxy;
    readonly Action<string, object> emit;
    readonly IntPtr window;
    readonly PlaybackSettings settings;
    readonly Downloads? downloads;
    readonly DisplayMatch display;
    readonly string? decoderFallback;
    internal sealed record Continuation(long Command = -1, long Sequence = 0, bool Muted = false,
        double Volume = 1, double Speed = 1, bool Paused = false);
    volatile Continuation controls = new();
    internal Continuation Controls => controls;
    internal PlaybackRecovery.Opening? FirstFrame => Volatile.Read(ref firstFrame);
    PlaybackRecovery.Opening? firstFrame;
    bool waitingForFrame, seekFailed, playbackRestarted, videoPresented;
    volatile bool abandoned;
    AudioEndpointInfo endpoint;
    Uri? origin;
    string mediaPrefix = "/";
    Dictionary<string, string> mediaHeaders = new();
    JsonElement plan;
    string source = "", seek = "", phase = "idle", subtitleAppearance = "";
    readonly MpvLoad load = new();
    string? attachmentKey;
    long lastCommand = -1;
    double offset, captionLift;
    double subtitlePosition = 100, subtitleOffset;
    double? appliedSubtitleDelay;
    SubtitleWindow? subtitleWindow;

    sealed class SubtitleWindow(string url, long from, string seekKey)
    {
        internal readonly string Url = url, SeekKey = seekKey;
        internal readonly long From = from;
        internal DateTime NextPoll;
        internal string? Track;
        internal volatile bool Complete;
        internal void MarkComplete() => Complete = true;
    }
    long sequence;
    DateTime observed, described;
    bool disposed, fullscreen;
    double? pendingSeek, earliestEnd, vodSeekTarget;
    double lastPosition;
    AudioShaping? audioShaping;
    string? audioFilters;
    bool shapingUnavailable;
    DateTime lastLevelAt;
    double levelGainDB;
    string AudioShapingState => shapingUnavailable ? "unavailable" : audioShaping == null || audioFilters == null ? "off" : "applied";
    string appliedAudio = "", appliedSubtitle = "", matchedSource = "";
    // Live timeshift: when the plan arrived (a Start over edge grows from then), the behind-live verdict held
    // between snapshots, and a local live seek in flight (on the axis of the reported position).
    DateTime planReceivedAt, liveSeekAt;
    bool liveBehind, startupLiveSeek;
    double? resumedAt;
    double? liveSeekTarget;
    LiveTimeline.Startup? liveStartup;
    string? loadedLiveSession;
    static JsonElement Get(JsonElement e, string k) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(k, out var v) ? v : default;
    static string? Str(JsonElement e, string k) => Get(e,k).ValueKind == JsonValueKind.String ? Get(e,k).GetString() : null;
    static double Num(JsonElement e,string k) => Get(e,k).TryGetDoubleSafe();
    static string Format(double n) => n.ToString(CultureInfo.InvariantCulture);

    /// <summary>libmpv's video and audio outputs for a home-theatre PC. gpu-next over Direct3D 11 with
    /// hardware decoding with copied frames; HDR goes to the display as HDR10 when Windows HDR is on (target-colorspace-hint)
    /// and is tone-mapped by libplacebo otherwise; Dolby Vision RPUs are applied by libplacebo. Audio is
    /// WASAPI: bitstreams the receiver accepts pass through (exclusive, IEC 61937), PCM is shared or, when
    /// asked, exclusive at the source's own rate and bit depth.</summary>
    internal static IEnumerable<KeyValuePair<string, string>> Options(PlaybackSettings settings, AudioEndpointInfo endpoint, bool software = false)
    {
        var options = new Dictionary<string, string>
        {
            ["vo"] = "gpu-next", ["gpu-api"] = "d3d11", ["gpu-context"] = "d3d11",
            // Keep decoder surfaces out of the D3D11 renderer. Sharing them can hang the device.
            ["hwdec"] = software ? "no" : HostConfiguration.DevelopmentOverride("VELA_HWDEC") ?? "auto-copy",
            // Use the stream's HDR metadata without dispatching a peak detection shader per frame.
            ["hdr-compute-peak"] = "no",
            ["target-colorspace-hint"] = "auto", ["deinterlace"] = "auto",
            ["ao"] = "wasapi", ["audio-spdif"] = Spdif(settings, endpoint),
            ["audio-exclusive"] = settings.Exclusive ? "yes" : "no",
            ["audio-channels"] = settings.Exclusive ? "auto" : "auto-safe",
            ["keep-open"] = "yes", ["idle"] = "yes", ["osd-level"] = "0", ["osd-bar"] = "no",
            ["cursor-autohide"] = "no", ["input-cursor"] = "no", ["sub-auto"] = "no", ["audio-file-auto"] = "no",
            ["ytdl"] = "no", ["cache"] = "yes", ["demuxer-max-bytes"] = "400MiB", ["demuxer-max-back-bytes"] = "100MiB",
            ["network-timeout"] = "20",
        };
        if (settings.AudioDevice.Length > 0) options["audio-device"] = settings.AudioDevice;
        if (HostConfiguration.DevelopmentOverride("VELA_MPV_LOG") is { Length: > 0 } log)
        {
            options["log-file"] = software ? log + ".software" : log;
            options["msg-level"] = "all=v";
        }
        return options;
    }

    /// <summary>The wanted bitstreams the endpoint accepts. mpv decodes anything else, losslessly for lossless codecs.</summary>
    static string Spdif(PlaybackSettings settings, AudioEndpointInfo endpoint) =>
        string.Join(',', settings.WantedPassthrough().Where(endpoint.Passthrough.Contains));

    public Playback(IntPtr videoHandle, Action<string, object> emit, PlaybackSettings settings, Downloads? downloads = null,
        DisplayMatch? display = null, string? decoderFallback = null, Continuation? resume = null)
    {
        this.emit = emit; this.settings = settings; this.downloads = downloads; window = videoHandle;
        this.display = display ?? new();
        this.decoderFallback = decoderFallback;
        controls = resume ?? new();
        lastCommand = controls.Command;
        sequence = controls.Sequence;
        endpoint = AudioEndpointInfo.Probe(settings.AudioDevice);
        var options = Options(settings, endpoint, decoderFallback != null).ToDictionary();
        options["mute"] = controls.Muted ? "yes" : "no";
        options["volume"] = Format(controls.Volume * 100);
        options["speed"] = Format(controls.Speed);
        options["pause"] = controls.Paused ? "yes" : "no";
        mpv = new(videoHandle, options);
    }

    /// <summary>Frame-rate and range matching apply only while the window fills the screen.</summary>
    public bool Fullscreen
    {
        set
        {
            if (fullscreen == value) return;
            fullscreen = value; matchedSource = "";
        }
    }

    public void SetAccess(string? accessOrigin, string? prefix, Dictionary<string,string> headers)
    {
        Stop();
        origin = accessOrigin == null ? null : new Uri(accessOrigin);
        mediaPrefix = prefix ?? "/";
        mediaHeaders = new(headers, StringComparer.OrdinalIgnoreCase);
    }
    /// <summary>What mpv opens: a downloaded file (the local plan's http://vela.localhost/vela-downloads/… original
    /// or sidecar) as its validated path, with no proxy and no credentials; every server URL through the
    /// origin-scoped proxy. A local URL that fails validation is refused, never proxied.</summary>
    string Url(string url, LiveTimeline.Startup? startup = null, FirstFrameWatchdog? watchdog = null)
    {
        if (url.StartsWith(DownloadPaths.Base, StringComparison.OrdinalIgnoreCase))
            return downloads?.LocalFile(url) ?? throw new InvalidOperationException("The downloaded file is missing");
        return ServerUrl(url, startup, watchdog);
    }
    string ServerUrl(string url, LiveTimeline.Startup? startup, FirstFrameWatchdog? watchdog)
    {
        if (proxy == null)
        {
            Action<int>? reportMedia = watchdog == null ? null : watchdog.MediaWritten;
            var created = new MediaProxy(origin ?? throw new InvalidOperationException("Media access is unavailable."),
                mediaPrefix, mediaHeaders, reportMedia,
                live: LiveTimeline.IsLive(plan) && !LiveTimeline.IsStartOver(plan));
            Volatile.Write(ref proxy, created);
            if (abandoned) CloseMediaProxy();
        }
        return Volatile.Read(ref proxy)?.Register(url, startup, media: true).ToString()
            ?? throw new InvalidOperationException("Media access was closed.");
    }

    void CloseMediaProxy()
    {
        Interlocked.Exchange(ref proxy, null)?.Dispose();
    }

    internal void Abandon()
    {
        abandoned = true;
        FirstFrame?.Watchdog.Finished();
        // Cancellation can invoke HTTP continuations. Keep it off the window and the blocked mpv lane.
        _ = Task.Run(CloseMediaProxy);
    }

    public void Update(JsonElement props)
    {
        if (abandoned) return;
        try
        {
            if (Get(props,"active").ValueKind == JsonValueKind.False) { Stop(); return; }
            if (Get(props,"serverError").ValueKind is JsonValueKind.Object or JsonValueKind.String) { Fail(); return; }
            ApplySubtitleAppearance(Get(props, "subtitleAppearance"));
            var next = Get(props,"plan"); if (next.ValueKind != JsonValueKind.Object) { Stop(); return; }
            if (Str(plan,"sessionId") == Str(next,"sessionId") && (Num(next,"sourceGeneration") < Num(plan,"sourceGeneration") || Num(next,"seekGeneration") < Num(plan,"seekGeneration"))) return;
            // Command ids keep rising across sessions; a session change must not replay the last one.
            if (Str(plan,"sessionId") != Str(next,"sessionId"))
            {
                if (plan.ValueKind != JsonValueKind.Undefined) sequence = 0;
                controls = controls with { Sequence = sequence };
                liveBehind = false; liveSeekTarget = null;
            }
            if (Str(plan,"sessionId") != Str(next,"sessionId") || Num(plan,"revision") != Num(next,"revision")) planReceivedAt = DateTime.UtcNow;
            plan = next.Clone();
            var path = SelectedPath();
            if (Str(path, "readiness") != "ready" || Str(path, "url") is not string pathUrl)
            {
                if (source.Length != 0) Stop();
                lastPosition = Num(plan, "positionSeconds");
                ReportWaiting();
                return;
            }
            string key = $"{Str(plan,"sessionId")}:{Str(path,"id")}:{Num(plan,"sourceGeneration")}";
            string seekKey = $"{key}:{Num(plan,"seekGeneration")}";
            var nextAttachment = Str(props, "attachmentKey");
            earliestEnd = Get(props, "earliestEnd") is { ValueKind: JsonValueKind.Number } boundary && boundary.TryGetDouble(out var minimum)
                && double.IsFinite(minimum) && minimum > 0 ? minimum : null;
            var nextShaping = AudioShaping.Read(Get(props, "audioShaping"));
            var shapingChanged = nextShaping != audioShaping;
            var bypassChanged = (nextShaping == null) != (audioShaping == null);
            audioShaping = nextShaping;
            if (shapingChanged) shapingUnavailable = false;
            var cmd = Get(props,"command");
            bool liveRetry = LiveTimeline.IsLive(plan) && Get(cmd, "position").ValueKind == JsonValueKind.Number;
            bool retry = source == key && attachmentKey == nextAttachment &&
                Str(cmd, "type") == "retry" && Num(cmd, "id") > lastCommand && (!LiveTimeline.IsLive(plan) || liveRetry);
            double start = retry ? (liveRetry ? Num(cmd, "position") : vodSeekTarget ?? lastPosition) : Num(plan, "positionSeconds");
            // The server moved a timeshifted channel: follow it inside mpv's buffer, or open the stream there.
            bool moved = source == key && attachmentKey == nextAttachment && seek != seekKey && LiveTimeline.IsTimeshifted(plan);
            double livePosition = moved ? Read("time-pos") + offset : 0;
            double? moveTo = moved ? LiveTimeline.ServerSeekTarget(ReadLiveWindow(), livePosition, plan) : null;
            bool opening = retry || source != key || attachmentKey != nextAttachment || moved && moveTo == null;
            if (opening)
                Open(path, pathUrl, key, nextAttachment, start, retry && liveRetry ? start : null, continuing: retry && liveRetry);
            if (!opening && bypassChanged)
            {
                if (audioShaping == null) ApplyAudioShaping(0, null);
                mpv.TrySet("audio-spdif", audioShaping == null ? Spdif(settings, endpoint) : "");
            }
            if (opening || seek != seekKey)
            {
                pendingSeek = LiveTimeline.PendingSeek(plan, start, offset, opening);
                seekFailed = false;
                if (!retry)
                    vodSeekTarget = !LiveTimeline.IsLive(plan) && (!opening || start > offset) ? start : null;
                if (opening && !retry) lastPosition = start;
                seek = seekKey;
                if (!opening && moveTo is double moment && Math.Abs(moment - livePosition) > 0.25) LiveSeek(moment, startup: true);
            }

            // Fullscreen and picture-in-picture belong to the page and the window, never the session.
            if (cmd.ValueKind == JsonValueKind.Object && Num(cmd, "id") is var id && id > lastCommand)
            {
                lastCommand = (long)id;
                string? type = Str(cmd, "type");
                controls = type switch
                {
                    "mute" => controls with { Command = lastCommand, Muted = Get(cmd, "muted").ValueKind == JsonValueKind.True },
                    "volume" => controls with { Command = lastCommand, Volume = Math.Clamp(Num(cmd, "value"), 0, 1) },
                    "speed" => controls with { Command = lastCommand, Speed = RateLocked() ? 1 : Math.Clamp(Num(cmd, "value"), .25, 4) },
                    "play" or "pause" => controls with { Command = lastCommand, Paused = type == "pause" },
                    _ => controls with { Command = lastCommand },
                };
                string? refusal = null;
                bool ok = LiveTimeline.IsLive(plan) && type is "play" or "pause" or "seek" or "seekBy" or "catchUp"
                    ? (refusal = LiveCommand(type!, cmd)) == null
                    : type == "catchUp" ? (refusal = "Only a live stream can catch up to live") == null
                    : type switch
                {
                    "retry" => retry,
                    "seek" or "seekBy" => Session(type, Get(cmd, "seconds")),
                    "audio" or "subtitle" => Session(type, Get(cmd, "trackId")),
                    "switchPath" => Session(type, Get(cmd, "pathId")),
                    "play" or "pause" => Session(type, default),
                    "volume" => mpv.TrySet("volume", Format(Math.Clamp(Num(cmd, "value"), 0, 1) * 100)),
                    "mute" => mpv.TrySet("mute", Get(cmd, "muted").ValueKind == JsonValueKind.True ? "yes" : "no"),
                    "livePace" => LivePace(Num(cmd, "value")),
                    "speed" => mpv.TrySet("speed", Format(RateLocked() ? 1 : Math.Clamp(Num(cmd, "value"), .25, 4))),
                    _ => false,
                };
                emit("command", ok ? new { id, ok }
                    : refusal != null ? new { id, ok, failure = new { kind = "action", message = refusal, recoverable = true } }
                    : (object)new { id, ok, failure = new { kind = "unsupported", message = "Not supported by the native player", recoverable = false } });
            }
        }
        catch { Fail(); }
    }
    /// <summary>Opens the plan's stream. <paramref name="continuing"/> is the same channel opened again at the
    /// position it had reached: no first frame to watch over.</summary>
    void Open(JsonElement path, string pathUrl, string key, string? nextAttachment, double start, double? liveStart, bool continuing)
    {
        load.Clear();
        FirstFrame?.Watchdog.Finished();
        Volatile.Write(ref firstFrame, null);
        CloseMediaProxy();
        if (!(Str(path,"transport") == "hls" || Str(path,"transport") == "file" && Get(path,"original").ValueKind == JsonValueKind.True)) throw new InvalidOperationException();
        offset = Num(path,"timelineOriginSeconds");
        // The receiver may have been switched or replaced since the last title.
        endpoint = AudioEndpointInfo.Probe(settings.AudioDevice);
        mpv.TrySet("audio-spdif", audioShaping == null ? Spdif(settings, endpoint) : "");
        ApplyAudioShaping(0, null);
        subtitleWindow = null; appliedSubtitleDelay = null;
        source = key; attachmentKey = nextAttachment; phase = "loading"; appliedAudio = ""; appliedSubtitle = ""; matchedSource = "";
        // The server probed the original: switch the display before the first frame. A transcode's
        // range may differ from the original's, so it waits for the decoded stream.
        if (Get(path, "original").ValueKind == JsonValueKind.True) MatchDisplay(OriginalFrameRate(path), OriginalHdr(path));
        // The demuxer reads these when it opens: live's bounded timeshift buffer, Start over from its first segment.
        var live = Get(plan, "live");
        var sessionId = Str(plan, "sessionId");
        liveStartup = Str(path, "transport") == "hls" && LiveTimeline.IsTimeshifted(plan)
            ? new(live, liveStart ?? LiveTimeline.RequestedLiveStart(plan, loadedLiveSession != sessionId)) : null;
        foreach (var (name, value) in LiveTimeline.DemuxerOptions(plan, liveStartup != null)) mpv.TrySet(name, value);
        liveBehind = false; liveSeekTarget = null; resumedAt = null;
        var watchdog = !continuing && decoderFallback == null && HostConfiguration.DevelopmentOverride("VELA_HWDEC") != "no"
            && !pathUrl.StartsWith(DownloadPaths.Base, StringComparison.OrdinalIgnoreCase) ? new FirstFrameWatchdog() : null;
        waitingForFrame = seekFailed = playbackRestarted = videoPresented = false;
        while (mpv.NextEvent(out _, out _) != 0) { }
        if (watchdog != null)
        {
            Volatile.Write(ref firstFrame, new PlaybackRecovery.Opening(
                new(Str(plan, "sessionId") ?? "", nextAttachment), Num(plan, "sourceGeneration"),
                Str(path, "id") ?? "", watchdog));
        }
        var url = Url(pathUrl, liveStartup, watchdog);
        load.Begin(mpv.LoadFile(LiveTimeline.LoadCommand(url, plan, start, offset)), Str(path, "kind"));
        if (LiveTimeline.IsLive(plan)) loadedLiveSession = sessionId;
        // keep-open pauses mpv at EOF. Replacing that file must restore the viewer's intent.
        mpv.TrySet("pause", controls.Paused ? "yes" : "no");
    }

    /// <summary>Another encoder carries the channel on. mpv has played the first one to its end, and decodes the
    /// next only as a new file.</summary>
    void OpenNextEncoder()
    {
        var path = SelectedPath();
        double at = Maybe("time-pos") is double clock ? clock + offset : lastPosition;
        Open(path, Str(path, "url")!, source, attachmentKey, at, at, continuing: true);
        lastPosition = at;
        // A channel without a dated playlist starts its clock over: count on from here.
        resumedAt = at;
        ReportWaiting();
    }

    JsonElement SelectedPath() => Get(plan,"paths").ValueKind == JsonValueKind.Array
        ? Get(plan,"paths").EnumerateArray().FirstOrDefault(p => Str(p,"id") == Str(plan,"selectedPathId")) : default;
    /// <summary>Live and anything carrying a live policy play at rate 1; the viewer cannot change the speed.</summary>
    /// The live clock while a channel makes up lost time. A bitstream to a receiver keeps its own clock.
    bool LivePace(double value)
    {
        if (!LiveTimeline.IsLive(plan)) return true;
        bool passthrough = mpv.Node("audio-out-params") is JsonElement output && Str(output, "format")?.StartsWith("spdif-", StringComparison.Ordinal) == true;
        return mpv.TrySet("speed", Format(passthrough || !double.IsFinite(value) ? 1 : Math.Clamp(value, 1, 1.1)));
    }
    bool RateLocked() => LiveTimeline.IsLive(plan) || Get(plan, "livePolicy").ValueKind == JsonValueKind.Object;

    static double? OriginalFrameRate(JsonElement path) => Num(Get(path, "originalVideo"), "frameRate") is var fps && fps > 0 ? fps : null;
    static bool? OriginalHdr(JsonElement path)
    {
        var video = Get(path, "originalVideo");
        if (Get(video, "dvProfile").ValueKind == JsonValueKind.Number) return true;
        return Str(video, "colorTransfer") is string transfer ? transfer is "smpte2084" or "pq" or "arib-std-b67" or "hlg" : null;
    }

    void MatchDisplay(double? fps, bool? hdr)
    {
        if (!fullscreen || source.Length == 0 || matchedSource == source || fps == null && hdr == null) return;
        lock (display) if (!abandoned) display.Apply(window, fps, hdr, settings);
        if (fps != null && hdr != null) matchedSource = source;
    }

    void RestoreDisplay()
    {
        lock (display) if (!abandoned) display.Restore();
    }

    void ApplySubtitles(double position, bool positioning)
    {
        var id = Str(plan, "selectedSubtitleTrackId");
        var list = Get(plan, "subtitleTracks");
        var track = id != null && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().FirstOrDefault(t => Str(t, "id") == id) : default;
        var delivery = Get(track, "delivery");
        var external = Str(delivery, "kind") == "external";
        double delay = subtitleOffset - (external ? offset : 0);
        if (appliedSubtitleDelay != delay && mpv.TrySet("sub-delay", Format(delay))) appliedSubtitleDelay = delay;

        if (external && Str(delivery, "format") == "webvtt-window" && Str(delivery, "url") is string url)
        {
            if (positioning) return;
            appliedSubtitle = "";
            long stamp = (long)Math.Max(0, Math.Floor((position - subtitleOffset) * 1000));
            var window = subtitleWindow;
            if (window?.Url == url && window.Complete) return;
            if (window == null || window.Url != url || window.SeekKey != seek || stamp < window.From || stamp >= window.From + 60_000)
            {
                RemoveSubtitleWindow();
                subtitleWindow = window = new(url, stamp, seek);
            }
            var now = DateTime.UtcNow;
            if (now < window.NextPoll || proxy == null) return;
            window.NextPoll = now.AddSeconds(3);
            try
            {
                var address = proxy.RegisterSubtitleWindow(window.Url, window.From, window.MarkComplete);
                mpv.Command("sub-add", address.ToString(), "select");
                var selected = mpv.Property("sid");
                if (window.Track != null && window.Track != selected) mpv.Command("sub-remove", window.Track);
                window.Track = selected;
            }
            catch (InvalidOperationException) { window.Complete = false; }
            return;
        }
        RemoveSubtitleWindow();
        ApplyTrack("subtitle", id);
    }

    void RemoveSubtitleWindow()
    {
        if (subtitleWindow?.Track is string id && int.TryParse(id, out _))
        {
            // The demuxer can discard the old track before the next host tick.
            try { mpv.Command("sub-remove", id); }
            catch (InvalidOperationException) { }
        }
        subtitleWindow = null;
    }

    void ApplyTrack(string kind,string? id)
    {
        if (kind == "audio" && appliedAudio == id || kind == "subtitle" && appliedSubtitle == (id ?? "none")) return;
        string property = kind == "audio" ? "aid" : "sid";
        if (id == null) { if (kind == "subtitle") { mpv.Command("set",property,"no"); appliedSubtitle = "none"; } return; }
        var list = Get(plan,kind == "audio" ? "audioTracks" : "subtitleTracks");
        if (list.ValueKind != JsonValueKind.Array) return;
        var track = list.EnumerateArray().FirstOrDefault(t => Str(t,"id") == id);
        var native = mpv.Node("track-list");
        // Only a subtitle stream of the source has an index to match; a sidecar (one downloaded
        // mid-session too) has none, and must not take the first sidecar's ff-index 0.
        bool indexed = kind == "audio" || Get(track,"streamIndex").ValueKind == JsonValueKind.Number && Str(Get(track,"delivery"),"kind") != "external";
        if (indexed && native is JsonElement items && items.ValueKind == JsonValueKind.Array)
            foreach (var item in items.EnumerateArray())
                if (Str(item,"type") == (kind == "audio" ? "audio" : "sub") && Num(item,"ff-index") == Num(track,"streamIndex")) { mpv.Command("set",property,Format(Num(item,"id"))); if (kind == "audio") appliedAudio=id; else appliedSubtitle=id; return; }
        var delivery = Get(track,"delivery");
        if (kind == "subtitle" && Str(delivery,"kind") == "external" && (Str(delivery,"url") ?? Str(track,"url")) is string url) { mpv.Command("sub-add",Url(url),"select"); appliedSubtitle=id; }
    }

    /// <summary>The page's subtitle preferences as libmpv styles them. Text subtitles (SRT, WebVTT) take
    /// all of them; styled ASS keeps its own look and takes only the size; bitmaps (PGS, VobSub) are drawn as authored.</summary>
    void ApplySubtitleAppearance(JsonElement appearance)
    {
        if (appearance.ValueKind != JsonValueKind.Object) return;
        string raw = appearance.GetRawText();
        if (raw == subtitleAppearance) return;
        subtitleAppearance = raw;
        captionFontFactor = Str(appearance, "subtitleSize") switch { "small" => 0.8, "large" => 1.25, "xl" => 1.5, _ => 1 };
        ApplyCaptionSize();
        mpv.TrySet("sub-color", Str(appearance, "subtitleColor") == "yellow" ? "#FFFFE14D" : "#FFFFFFFF");
        subtitlePosition = Str(appearance, "subtitlePosition") == "raised" ? 88 : 100;
        ApplyCaptionLift();
        switch (Str(appearance, "subtitleBackground"))
        {
            case "box": mpv.TrySet("sub-border-style", "background-box"); mpv.TrySet("sub-back-color", "#B0000000"); mpv.TrySet("sub-shadow-offset", "0"); break;
            case "none": mpv.TrySet("sub-border-style", "outline-and-shadow"); mpv.TrySet("sub-shadow-offset", "0"); mpv.TrySet("sub-border-size", "1.5"); break;
            default: mpv.TrySet("sub-border-style", "outline-and-shadow"); mpv.TrySet("sub-shadow-offset", "1.5"); mpv.TrySet("sub-border-size", "2.5"); break;
        }
        subtitleOffset = Num(appearance, "offsetSeconds");
    }

    double captionFontFactor = 1, captionTextScale = 1;

    void ApplyCaptionSize() => mpv.TrySet("sub-font-size", Format(Math.Clamp(38 * captionFontFactor * captionTextScale, 1, 900)));

    void ApplyCaptionLift() => mpv.TrySet("sub-pos", Format(Math.Min(subtitlePosition, 100 - captionLift)));

    public void SetCaptionInsets(JsonElement layout)
    {
        captionLift = Math.Clamp(Num(layout, "lift"), 0, 100);
        captionTextScale = Get(layout, "textScale").ValueKind == JsonValueKind.Number ? Math.Clamp(Num(layout, "textScale"), 0, 1) : 1;
        ApplyCaptionSize();
        ApplyCaptionLift();
        mpv.TrySet("sub-margin-y", Format(Math.Clamp(Num(layout, "verticalMargin"), 34, 720)));
        mpv.TrySet("sub-margin-x", Format(Math.Clamp(Math.Round(Num(layout, "margin")), 19, 4096)));
        mpv.TrySet("sub-align-x", Str(layout, "align") switch { "left" => "left", "right" => "right", _ => "center" });
    }

    /// <summary>A command the session must apply: the server answers with a new plan.</summary>
    bool Session(string type, JsonElement value)
    {
        var payload = new Dictionary<string, object?>
        {
            ["kind"] = type switch { "play" => "resume", "audio" or "subtitle" => "tracks", "seekBy" => "seek", "switchPath" => "switch", _ => type },
            ["sourceGeneration"] = Num(plan, "sourceGeneration"), ["seekGeneration"] = Num(plan, "seekGeneration"),
            ["idempotencyKey"] = Guid.NewGuid().ToString(),
        };
        double now = Read("time-pos") + offset;
        switch (type)
        {
            case "play": mpv.Command("set", "pause", "no"); break;
            case "pause": mpv.Command("set", "pause", "yes"); break;
            case "seek": case "seekBy":
                double target = Math.Max(0, (type == "seekBy" ? now : 0) + value.TryGetDoubleSafe());
                payload["positionSeconds"] = target;
                if (Str(plan, "sessionId")?.StartsWith("local-", StringComparison.Ordinal) == true)
                {
                    pendingSeek = Math.Max(0, target - offset);
                }
                break;
            case "audio": payload["audioTrackId"] = value.ValueKind == JsonValueKind.String ? value.GetString() : null; break;
            case "subtitle": payload["subtitleTrackId"] = value.ValueKind == JsonValueKind.String ? value.GetString() : null; break;
            case "switchPath": payload["pathId"] = value.ValueKind == JsonValueKind.String ? value.GetString() : null; payload["atSeconds"] = now; break;
        }
        emit("session-command", new { sessionId = Str(plan, "sessionId"), command = payload });
        return true;
    }

    /// <summary>The live window now, on the axis of the reported position.</summary>
    LiveWindow? ReadLiveWindow() =>
        LiveTimeline.Read(plan, mpv.Node("demuxer-cache-state"), offset, planReceivedAt, DateTime.UtcNow, proxy?.SegmentSeconds);

    /// <summary>A live plan's play, pause, seek and catchUp stay in mpv, inside the window it holds; none becomes
    /// a session command (positions here are on mpv's timeline, not the server's). A refusal, or null when done.</summary>
    string? LiveCommand(string type, JsonElement cmd)
    {
        double position = Read("time-pos") + offset;
        var window = ReadLiveWindow();
        double from = liveSeekTarget ?? position;
        switch (type)
        {
            case "pause": mpv.Command("set", "pause", "yes"); return null;
            case "play":
                // A long pause: the window may have slid past the position. Resume inside it, never at the edge.
                if (liveSeekTarget == null && window != null && LiveTimeline.ResumeTarget(window, position) is double resume) LiveSeek(resume);
                mpv.Command("set", "pause", "no"); return null;
            case "catchUp":
                if (window == null || LiveTimeline.CatchUpTarget(window, from) is not double latest) return "No newer live media to catch up to";
                return LiveSeek(latest) ? null : "The live seek failed";
        }
        if (Get(cmd, "seconds").ValueKind != JsonValueKind.Number) return "A seek needs seconds";
        double seconds = Get(cmd, "seconds").TryGetDoubleSafe();
        if (window == null || LiveTimeline.Clamp(window, type == "seekBy" ? from + seconds : seconds) is not double target)
            return window?.Edge == null ? "The live window is not known yet" : "This live stream keeps no history to rewind";
        return LiveSeek(target) ? null : "The live seek failed";
    }

    bool LiveSeek(double target, bool startup = false)
    {
        pendingSeek = null;
        try { mpv.Command("seek", Format(Math.Max(0, target - offset)), "absolute+exact"); }
        catch (InvalidOperationException) { liveSeekTarget = null; return false; }
        liveSeekTarget = target; liveSeekAt = DateTime.UtcNow; startupLiveSeek = startup;
        return true;
    }

    double Read(string property) => double.TryParse(mpv.Property(property),NumberStyles.Float,CultureInfo.InvariantCulture,out var n) && double.IsFinite(n) ? n : 0;
    double? Maybe(string property) => double.TryParse(mpv.Property(property),NumberStyles.Float,CultureInfo.InvariantCulture,out var n) && double.IsFinite(n) ? n : null;

    void ApplyAudioShaping(int channels, string? layout)
    {
        var filters = audioShaping?.Filters(channels, layout) ?? "";
        if (filters == audioFilters || shapingUnavailable) return;
        if (mpv.TrySet("af", filters))
        {
            audioFilters = filters;
            lastLevelAt = DateTime.UtcNow;
            levelGainDB = 0;
        }
        else
        {
            shapingUnavailable = true;
            mpv.TrySet("af", "");
            mpv.TrySet("audio-spdif", Spdif(settings, endpoint));
            audioFilters = null;
        }
    }

    void UpdateLocalLoudness()
    {
        if (audioShaping?.Meter is not { } meter || shapingUnavailable) return;
        var now = DateTime.UtcNow;
        var seconds = (now - lastLevelAt).TotalSeconds;
        if (seconds < 0.25) return;
        lastLevelAt = now;
        var metadata = mpv.Node("af-metadata/vela-meter");
        if (metadata is not JsonElement values ||
            !double.TryParse(Str(values, "lavfi.r128.I"), NumberStyles.Float, CultureInfo.InvariantCulture, out var measured) ||
            !double.IsFinite(measured) || measured <= meter.Gate) return;
        var target = Math.Clamp(meter.Target - measured, 0, meter.MaxGain);
        var next = levelGainDB + (target - levelGainDB) * (1 - Math.Exp(-Math.Min(seconds, 0.5) / meter.AdjustmentSeconds));
        if (Math.Abs(next - levelGainDB) < 0.005) return;
        try
        {
            mpv.Command("af-command", "vela-level", "volume", Format(Math.Pow(10, next / 20)));
            levelGainDB = next;
        }
        catch (InvalidOperationException)
        {
            // The meter can publish one final frame while mpv reconfigures the selected audio.
        }
    }

    /// <summary>mpv's own description of the stream and both outputs, for the info card
    /// (modules/vela-player/src/windows/mpv-format.ts maps it). Read once a second.</summary>
    void Describe()
    {
        if ((DateTime.UtcNow - described).TotalSeconds < 1 && load.Facts != null) return;
        described = DateTime.UtcNow;
        var videoTrack = mpv.Node("current-tracks/video");
        var videoParams = mpv.Node("video-params");
        double? fps = Maybe("container-fps");
        bool? hdr = videoTrack is JsonElement track && Get(track, "dolby-vision-profile").ValueKind == JsonValueKind.Number ? true
            : videoParams is JsonElement vp && Str(vp, "gamma") is string gamma ? gamma is "pq" or "hlg" : null;
        MatchDisplay(fps, hdr);
        var audioOut = mpv.Node("audio-out-params");
        bool passthrough = audioOut is JsonElement ao && Str(ao, "format")?.StartsWith("spdif-", StringComparison.Ordinal) == true;
        load.Facts = new Dictionary<string, object?>
        {
            ["videoTrack"] = videoTrack, ["audioTrack"] = mpv.Node("current-tracks/audio"),
            ["video-params"] = videoParams, ["video-target-params"] = mpv.Node("video-target-params"),
            ["audio-params"] = mpv.Node("audio-params"), ["audio-out-params"] = audioOut,
            ["hwdec-current"] = mpv.Property("hwdec-current"), ["container-fps"] = fps,
            ["deinterlace-active"] = mpv.Property("deinterlace-active") is string d ? d == "yes" : null,
            ["volume"] = Maybe("volume"), ["speed"] = Maybe("speed"),
        };
        var mode = DisplayMatch.Current(window);
        // What the panel shows now against the content, whether or not Vela switched it.
        string? frameRateMatch = !settings.MatchFrameRate ? "off" : mode == null || fps == null ? null
            : DisplayMatch.Multiple(mode.RefreshRate, fps.Value) > 0 ? "matched" : display.FrameRateState == "unsupported" ? "unsupported" : "unmatched";
        string? rangeMatch = !settings.MatchDynamicRange ? "off" : mode == null || hdr == null ? null
            : mode.HdrSupported != true ? "unsupported" : mode.HdrOn == hdr ? "matched" : "unmatched";
        load.Output = new Dictionary<string, object?>
        {
            ["display"] = mode == null ? null : new { width = mode.Width, height = mode.Height, refreshRate = mode.RefreshRate, hdr = mode.HdrOn },
            ["frameRateMatch"] = frameRateMatch,
            ["rangeMatch"] = rangeMatch,
            ["exclusive"] = passthrough || settings.Exclusive,
            ["route"] = endpoint.Route.Length > 0 ? endpoint.Route : null,
            ["decoderFallback"] = decoderFallback,
        };
    }

    public void Tick()
    {
        if (disposed || abandoned || source.Length == 0) return;
        try {
            var opening = FirstFrame;
            for (int kind; (kind = mpv.NextEvent(out var entry, out bool failed)) != 0;)
            {
                if (kind == Mpv.StartFile)
                {
                    waitingForFrame = load.Start(entry);
                    playbackRestarted = videoPresented = false;
                }
                if (kind == Mpv.EndFile && !load.Matches(entry)) continue;
                if (kind == Mpv.FileLoaded) load.Opened();
                if (load.Started && kind == Mpv.PlaybackRestart) playbackRestarted = true;
                if (failed && load.Started)
                {
                    if (vodSeekTarget == null) { Fail("The media read failed.", recoverable: true, position: lastPosition); return; }
                    MarkSeekFailed();
                }
                if (waitingForFrame && kind is Mpv.PlaybackRestart or Mpv.EndFile)
                {
                    opening?.Watchdog.Finished();
                    waitingForFrame = false;
                }
            }
            if (load.Started && proxy?.EncoderEnded == true && mpv.Property("eof-reached") == "yes") { OpenNextEncoder(); return; }
            // mpv can emit PlaybackRestart when a video track reaches EOF with no frame.
            // The interlace flag exists only when the video output has a current frame.
            bool hasFrame = playbackRestarted && mpv.Property("video-frame-info/interlaced") != null;
            if (hasFrame) videoPresented = true;
            if (seekFailed || !load.Started || opening?.Watchdog.Pending == true || mpv.Property("time-pos") == null)
            {
                ReportWaiting();
                return;
            }
            if (resumedAt is double resumed)
            {
                resumedAt = null;
                if (liveStartup?.Selected == null) offset = resumed - Read("time-pos");
            }
            if (liveStartup?.Selected is { } startupLanding)
            {
                double openingClock = Read("time-pos");
                offset = liveStartup.ClockOrigin ??= startupLanding.ClockOrigin(openingClock);
                if (!liveStartup.Placed)
                {
                    double relative = startupLanding.Position - offset;
                    if (startupLanding.Position > startupLanding.SegmentStart && Math.Abs(openingClock - relative) > 0.1)
                    {
                        var window = ReadLiveWindow();
                        bool cached = window?.Start is double start && window.Edge is double edge && startupLanding.Position >= start && startupLanding.Position < edge;
                        if (cached && LiveSeek(startupLanding.Position, startup: true))
                        {
                            liveStartup.Placed = true;
                            return;
                        }
                        if ((DateTime.UtcNow - liveStartup.OpenedAt).TotalSeconds < 10) return;
                    }
                    liveStartup.Placed = true;
                }
            }
            if (pendingSeek is double target)
            {
                pendingSeek = null;
                if (subtitleWindow is { Complete: false }) RemoveSubtitleWindow();
                try { mpv.Command("seek", Format(target), "absolute+exact"); }
                catch (InvalidOperationException) when (vodSeekTarget != null) { MarkSeekFailed(); }
                ReportWaiting();
                return;
            }
            ApplyTrack("audio", Str(plan, "selectedAudioTrackId"));
            if (audioShaping != null && mpv.Node("audio-params") is JsonElement audio)
            {
                ApplyAudioShaping((int)Num(audio, "channel-count"), Str(audio, "channels"));
                UpdateLocalLoudness();
            }
            if (Maybe("time-pos") is not double clock)
            {
                ReportWaiting();
                return;
            }
            double position = clock + offset;
            double? ahead = Maybe("demuxer-cache-duration");
            bool eof = mpv.Property("eof-reached") == "yes";
            bool buffering = mpv.Property("paused-for-cache") == "yes";
            bool seeking = mpv.Property("seeking") == "yes";
            if (vodSeekTarget is double landingPoint)
            {
                if (seeking || buffering || Math.Abs(position - landingPoint) > 2 || eof && earliestEnd is double end && position < end)
                {
                    ReportWaiting();
                    return;
                }
                vodSeekTarget = null;
            }
            ApplySubtitles(position, seeking || buffering || liveSeekTarget != null);
            lastPosition = position;
            if (eof && earliestEnd is double minimum && position < minimum)
            {
                Fail("The stream ended before the title finished.", recoverable: true, position: position);
                return;
            }
            Describe();
            string state=eof ? "ended" : buffering ? "buffering" : mpv.Property("pause")=="yes" ? "paused" : "playing";
            Awake(state == "playing" || state == "buffering");
            Dictionary<string, object?>? live = null;
            if (LiveTimeline.IsLive(plan))
            {
                if (liveSeekTarget is double landing && (!seeking && Math.Abs(position - landing) < 2 || (DateTime.UtcNow - liveSeekAt).TotalSeconds > 10)) liveSeekTarget = null;
                // A stall while playing is the connection, not a seek or a pause.
                bool reconnecting = state == "buffering" && mpv.Property("pause") != "yes" && !seeking && liveSeekTarget == null && pendingSeek == null;
                (live, liveBehind) = LiveTimeline.Snapshot(ReadLiveWindow(), liveSeekTarget ?? position, liveBehind, reconnecting);
            }
            // A partial, unindexed original may report only the duration mpv has scanned.
            // Keep the plan's title clock until mpv can describe the whole title.
            double duration = Read("duration") + offset;
            double? trustedDuration = live == null && duration > 0 && duration >= (earliestEnd ?? 0) ? duration : null;
            var video = hasFrame ? load.PresentedVideo(hasFrame, mpv.Node("video-out-params"), mpv.Property("video-format")) : null;
            var (_, facts, output) = load.ConfirmedFacts;
            // mpv estimates the current frame from timestamps and source FPS. Only deltas
            // within one continuous playback window are meaningful.
            var totalFrames = Maybe("estimated-frame-number");
            var droppedFrames = Maybe("frame-drop-count");
            emit("snapshot",new { sessionId=Str(plan,"sessionId"),sourceGeneration=Num(plan,"sourceGeneration"),seekGeneration=Num(plan,"seekGeneration"),
                state,audioShapingState=AudioShapingState,videoPresented,video,strategy=load.Strategy,position,duration=trustedDuration,live,seekTarget=liveSeekTarget,loadProgress=proxy?.MediaBytes,receivedMediaBytes=proxy?.MediaBytes,bufferAheadSeconds=ahead,volume=Read("volume")/100,muted=mpv.Property("mute")=="yes",
                speed=Read("speed"),speeds=RateLocked() ? new[]{1.0} : new[]{.5,.75,1,1.25,1.5,2},droppedFrames,totalFrames,mpv=facts,output });
            if ((!startupLiveSeek || liveSeekTarget == null) && (state!=phase || (DateTime.UtcNow-observed).TotalSeconds>=1)) {
                observed=DateTime.UtcNow; phase=state; sequence++;
                controls = controls with { Sequence = sequence };
                var observation = new Dictionary<string, object?> {
                    ["idempotencyKey"] = $"{seek}:{sequence}", ["sourceGeneration"] = Num(plan, "sourceGeneration"),
                    ["seekGeneration"] = Num(plan, "seekGeneration"), ["sequence"] = sequence, ["observedAt"] = observed.ToString("O"),
                    ["positionSeconds"] = position, ["state"] = state, ["selectedPathId"] = Str(plan, "selectedPathId"),
                    ["audioTrackId"] = Str(plan, "selectedAudioTrackId"), ["subtitleTrackId"] = Str(plan, "selectedSubtitleTrackId"),
                    ["playableRanges"] = ahead is > 0 ? new[] { new { startSeconds = position, endSeconds = position + ahead.Value } } : Array.Empty<object>(),
                };
                if (droppedFrames.HasValue) observation["droppedFrames"] = droppedFrames.Value;
                emit("observation", new {sessionId=Str(plan,"sessionId"),observation});
            }
        } catch { Fail(); }
    }
    void MarkSeekFailed()
    {
        seekFailed = true;
        load.Failed();
    }

    void ReportWaiting()
    {
        var (video, facts, output) = load.ConfirmedFacts;
        emit("snapshot", new { sessionId = Str(plan, "sessionId"), sourceGeneration = Num(plan, "sourceGeneration"),
            seekGeneration = Num(plan, "seekGeneration"), state = vodSeekTarget == null ? "loading" : "buffering",
            strategy = load.Strategy, video, videoPresented = video != null, mpv = facts, output,
            position = lastPosition, seekTarget = vodSeekTarget, loadProgress = seekFailed ? null : proxy?.MediaBytes,
            muted = controls.Muted, volume = controls.Volume });
    }

    void Fail(string message = "Native playback failed", bool recoverable = false, double? position = null) {
        FirstFrame?.Watchdog.Finished();
        double at = position ?? (Maybe("time-pos") is double clock ? clock + offset : lastPosition);
        controls = controls with { Sequence = ++sequence };
        emit("observation", new { sessionId = Str(plan, "sessionId"), observation = new {
            idempotencyKey = Guid.NewGuid().ToString(), sequence,
            sourceGeneration = Num(plan, "sourceGeneration"), seekGeneration = Num(plan, "seekGeneration"),
            observedAt = DateTime.UtcNow.ToString("O"), positionSeconds = at,
            state = "buffering", selectedPathId = Str(plan, "selectedPathId"), playableRanges = Array.Empty<object>(),
            error = new { @class = "source", message }
        }});
        Stop();
        emit("snapshot", new { sessionId = Str(plan, "sessionId"), sourceGeneration = Num(plan, "sourceGeneration"),
            seekGeneration = Num(plan, "seekGeneration"), state = "failed", position = at,
            failure = new { message, kind = "source", recoverable } });
    }
    public void Stop() { FirstFrame?.Watchdog.Finished(); if (!disposed) { try {mpv.Command("stop");} catch {} } CloseMediaProxy(); source="";load.Clear();attachmentKey=null;seek="";phase="idle";vodSeekTarget=null;pendingSeek=null;seekFailed=false;matchedSource="";RestoreDisplay();Awake(false); }
    // No screensaver, display sleep or lock while a film plays (or buffers to play); released when
    // paused, ended or stopped. The playback thread holds the execution state.
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    const uint EsContinuous = 0x80000000, EsSystemRequired = 0x00000001, EsDisplayRequired = 0x00000002;
    bool awake;
    void Awake(bool on) {
        if (on == awake) return;
        awake = on;
        SetThreadExecutionState(on ? EsContinuous | EsSystemRequired | EsDisplayRequired : EsContinuous);
    }
    public void Dispose() { if(disposed)return; Stop();disposed=true;mpv.Dispose(); }
}
internal static class PlaybackJson { internal static double TryGetDoubleSafe(this JsonElement e) => e.ValueKind==JsonValueKind.Number && e.TryGetDouble(out var n) && double.IsFinite(n) ? n : 0; }
