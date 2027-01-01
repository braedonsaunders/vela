using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
namespace Vela.Windows;

/// <summary>A live stream's window on the axis of the reported position (mpv time-pos + the path's timeline
/// origin). <see cref="Start"/> is null when nothing behind the edge can be played.</summary>
internal sealed record LiveWindow(double? Start, double? Edge, double Latency, double Segment, string Source);

/// <summary>Live timeshift arithmetic for the snapshot and the commands: the same rules as the web player
/// (modules/vela-player/web/engine/live-behind.ts, host/live.ts), the Apple player (ios/PlayerState.swift
/// LiveTimeline) and the Linux host (apps/vela-desktop/linux/logic.js). Live stays at rate 1 and is never
/// moved by the host on its own; only the viewer's seek, catchUp and play commands move it.</summary>
internal static class LiveTimeline
{
    static JsonElement Get(JsonElement e, string k) => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(k, out var v) ? v : default;
    static double? Number(JsonElement e, string k) => Get(e, k).ValueKind == JsonValueKind.Number && Get(e, k).TryGetDouble(out var n) && double.IsFinite(n) ? n : null;

    /// <summary>A live channel, or a Start over plan (<c>live.mode: "startOver"</c>, a growing EVENT playlist from 0).</summary>
    internal static bool IsLive(JsonElement plan) =>
        Get(plan, "channelId").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null) || Get(plan, "live").ValueKind == JsonValueKind.Object;
    internal static bool IsStartOver(JsonElement plan) =>
        Get(Get(plan, "live"), "mode") is { ValueKind: JsonValueKind.String } mode && mode.GetString() == "startOver";

    /// <summary>A channel the server can move (Go live, a seek). The plan a channel opens with may not say so yet:
    /// the server names the rewind window once it has published media, so ask the current plan.</summary>
    internal static bool IsTimeshifted(JsonElement plan) =>
        Get(Get(plan, "live"), "timeshift").ValueKind == JsonValueKind.Object && !IsStartOver(plan);

    /// <summary>How long a live playlist's newest segments run: the longest of the three FFmpeg joins behind.
    /// EXT-X-TARGETDURATION is only a ceiling (a server may announce 5 s and publish 2 s), so it counts only for a
    /// playlist without segments. Null when neither can be read.</summary>
    internal static double? SegmentSeconds(string playlist)
    {
        var newest = Regex.Matches(playlist, @"(?m)^#EXTINF:\s*(\d+(?:\.\d+)?)").TakeLast(3).Select(match => match.Groups[1].Value).ToArray();
        if (newest.Length == 0 && Regex.Match(playlist, @"(?m)^#EXT-X-TARGETDURATION:\s*(\d+(?:\.\d+)?)\s*$") is { Success: true } target) newest = [target.Groups[1].Value];
        double longest = newest.Select(value => double.Parse(value, NumberStyles.Float, CultureInfo.InvariantCulture)).DefaultIfEmpty().Max();
        return longest is > 0 and <= 60 ? longest : null;
    }

    internal static double? RequestedLiveStart(JsonElement plan, bool firstLoad)
    {
        var live = Get(plan, "live");
        var position = Number(plan, "positionSeconds");
        if (IsStartOver(plan)) return position;
        var edge = Number(live, "liveEdgeSeconds");
        if (position >= edge) return null;
        bool recovering = Number(plan, "timeshiftRecoveryAtMs") != null;
        if (firstLoad && (Number(plan, "seekGeneration") ?? 1) <= 1 &&
            (Number(plan, "sourceGeneration") ?? 1) <= 1 && !recovering) return null;
        return edge != null || recovering ? position : null;
    }

    internal static string[] LoadCommand(string url, JsonElement plan, double position, double origin)
    {
        // loadfile returns while the outgoing file can still expose time-pos. Attach
        // the start point to the incoming VOD file so the old one cannot consume it.
        double target = position - origin;
        return !IsLive(plan) && target > 0
            ? ["loadfile", url, "replace", "-1", "start=" + target.ToString("R", CultureInfo.InvariantCulture)]
            : ["loadfile", url, "replace"];
    }

    internal static double? PendingSeek(JsonElement plan, double position, double origin, bool opening)
    {
        double target = Math.Max(0, position - origin);
        // A live channel joins at its edge. Start over opens at the first segment.
        if (IsLive(plan)) return IsStartOver(plan) && target > 0 ? target : null;
        // On-demand opens carry their start point in loadfile. Only an in-place
        // seek applies to the file already loaded.
        return opening ? null : target;
    }

    /// <summary>mpv's demuxer cache for a plan, set before its loadfile. On-demand keeps 400 MiB ahead and
    /// 100 MiB behind. Live has a smaller budget of 320 MiB in all: 192 MiB ahead and 128 MiB behind. At the
    /// edge little is ahead, and mpv's buffer donation lets the back buffer use the unused forward part, so the
    /// timeshift window mpv can seek in (demuxer-cache-state seekable-ranges) reaches about 5 minutes at
    /// 8 Mbit/s, 10 at 4 Mbit/s. The forward part is how far a pause or a rewind can fall behind while mpv keeps
    /// reading the stream (about 3 minutes at 8 Mbit/s); past that the reader waits, and a server whose
    /// playlist dropped those segments meanwhile continues from its oldest one. Start over reads its EVENT playlist from its first segment (FFmpeg otherwise joins
    /// three segments from the end), so position 0 is the programme's start.</summary>
    internal static IEnumerable<KeyValuePair<string, string>> DemuxerOptions(JsonElement plan, bool timeshiftStart = false)
    {
        bool live = IsLive(plan);
        yield return new("demuxer-max-bytes", live ? "192MiB" : "400MiB");
        yield return new("demuxer-max-back-bytes", live ? "128MiB" : "100MiB");
        yield return new("demuxer-lavf-o", timeshiftStart ? "prefer_x_start=1" : IsStartOver(plan) ? "live_start_index=0" : "");
    }

    internal sealed record Landing(double Offset, double SegmentStart, double Position)
    {
        // libavformat may retain the playlist-relative start (notably fMP4),
        // or reset time-pos at the opening segment (common with transport streams).
        internal double ClockOrigin(double firstClock) =>
            Offset > 0 && Math.Abs(firstClock - Offset) < Math.Abs(firstClock) ? SegmentStart - Offset : SegmentStart;
    }

    /// <summary>A live playlist as FFmpeg can play it: one encoder's segments. Another encoder that takes a channel
    /// over (the converting server died, the encoder was started again) brings its own EXT-X-MAP, and FFmpeg keeps
    /// decoding with the first one's setup: a garbled picture. The playlist ends where the opened encoder ends, and
    /// the host opens the channel again once mpv has played that far.</summary>
    internal sealed class Encoder
    {
        private readonly Dictionary<string, string> opened = [];
        private volatile bool ended;
        /// <summary>The channel went on with another encoder: the opened stream plays to its end and no further.</summary>
        internal bool Ended => ended;

        private const string HeadTags = @"^#(EXTM3U|EXT-X-(VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|START|INDEPENDENT-SEGMENTS|SERVER-CONTROL|PART-INF|PLAYLIST-TYPE))\b";
        private static bool IsMap(string line) => line.StartsWith("#EXT-X-MAP:", StringComparison.Ordinal);
        // A signed address may change its query on every read.
        private static string MapOf(string line) =>
            Regex.Match(line, @"URI=""([^""?]*)").Groups[1].Value + Regex.Match(line, @"BYTERANGE=""([^""]*)").Groups[1].Value;

        /// <summary>The playlist to serve, and the durations of the segments left out before it.</summary>
        internal (string Playlist, double[] Skipped) Apply(string address, string playlist)
        {
            if (Regex.IsMatch(playlist, @"(?m)^#EXT-X-ENDLIST\s*$")) return (playlist, []);
            List<string> head = [], pending = [];
            var segments = new List<(List<string> Lines, string Map, double Duration)>();
            string map = "";
            double duration = 0;
            foreach (var raw in playlist.Split('\n'))
            {
                var line = raw.TrimEnd();
                if (line.Length == 0) continue;
                if (Regex.IsMatch(line, HeadTags)) { head.Add(line); continue; }
                if (IsMap(line)) map = MapOf(line);
                if (line.StartsWith("#EXTINF:", StringComparison.Ordinal))
                    double.TryParse(line["#EXTINF:".Length..].Split(',')[0], NumberStyles.Float, CultureInfo.InvariantCulture, out duration);
                pending.Add(line);
                if (line[0] == '#') continue;
                segments.Add((pending, map, duration));
                pending = [];
                duration = 0;
            }
            // A master playlist names no segment durations and carries no map.
            if (segments.Count == 0) return (playlist, []);
            string encoder;
            lock (opened) if (!opened.TryGetValue(address, out encoder!)) opened[address] = encoder = segments[^1].Map;
            if (segments.TrueForAll(segment => segment.Map == encoder)) return (playlist, []);
            int first = segments.FindIndex(segment => segment.Map == encoder), last = segments.FindLastIndex(segment => segment.Map == encoder);
            bool over = segments[^1].Map != encoder;
            int skipped = Math.Max(0, first);
            var lines = head.Select(line => Regex.Match(line, @"^#EXT-X-MEDIA-SEQUENCE:\s*(\d+)") is { Success: true } sequence
                ? "#EXT-X-MEDIA-SEQUENCE:" + (long.Parse(sequence.Groups[1].Value, CultureInfo.InvariantCulture) + skipped).ToString(CultureInfo.InvariantCulture)
                : line).ToList();
            if (first >= 0) foreach (var segment in segments.GetRange(first, last - first + 1)) lines.AddRange(segment.Lines);
            if (over) { lines.Add("#EXT-X-ENDLIST"); ended = true; }
            else lines.AddRange(pending);
            return (string.Join('\n', lines) + "\n", segments.Take(skipped).Select(segment => segment.Duration).ToArray());
        }
    }

    // The playlist header is authoritative. A plan anchor can also date a segment still in the list.
    internal sealed class Startup(JsonElement live, double? requested)
    {
        private Landing? landing;
        internal Landing? Selected => Volatile.Read(ref landing);
        internal DateTime OpenedAt { get; } = DateTime.UtcNow;
        internal bool Placed { get; set; }
        internal double? ClockOrigin { get; set; }
        static double? Parse(string? value) =>
            double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var n) && double.IsFinite(n) ? n : null;

        internal string Apply(string playlist, string? headerSequence, string? headerStart, double[]? skipped = null)
        {
            if (Regex.IsMatch(playlist, @"(?m)^#EXT-X-ENDLIST\s*$")) return playlist;
            var sequenceMatch = Regex.Match(playlist, @"(?m)^#EXT-X-MEDIA-SEQUENCE:[ \t]*(\d+)[ \t\r]*$");
            double? sequence = sequenceMatch.Success ? Parse(sequenceMatch.Groups[1].Value) : 0;
            var starts = new List<double> { 0 };
            foreach (Match match in Regex.Matches(playlist, @"(?m)^#EXTINF:([\d.]+),"))
            {
                if (Parse(match.Groups[1].Value) is not double duration || duration <= 0) return playlist;
                starts.Add(starts[^1] + duration);
            }
            int segments = starts.Count - 1;
            var anchor = Get(live, "anchor");
            bool hasHeaders = !string.IsNullOrWhiteSpace(headerSequence) && !string.IsNullOrWhiteSpace(headerStart);
            double? mediaSequence = hasHeaders ? Parse(headerSequence) : Number(anchor, "mediaSequence");
            double? windowStart = hasHeaders ? Parse(headerStart) : Number(anchor, "windowStartSeconds");
            if (sequence is not double first || first < 0 || first > 9007199254740991 ||
                mediaSequence is not double anchored || anchored > 9007199254740991 || windowStart is not double anchorStart) return playlist;
            double index = anchored - first;
            // The anchor may date a segment of an encoder left out before this one.
            if (index < -(skipped?.Length ?? 0) || index >= segments || index != Math.Truncate(index)) return playlist;
            double origin = index < 0 ? anchorStart + skipped!.TakeLast((int)-index).Sum() : anchorStart - starts[(int)index];
            if (origin < 0) return playlist;
            double position = requested is double cursor && cursor >= origin && cursor < origin + starts[^1] - 1
                ? cursor : origin + starts[Math.Max(0, segments - 3)];
            double offset = starts.FindLast(start => origin + start <= position);
            var selected = new Landing(offset, origin + offset, position);
            Interlocked.CompareExchange(ref landing, selected, null);
            string tag = "#EXT-X-START:TIME-OFFSET=" + offset.ToString("F6", CultureInfo.InvariantCulture);
            return Regex.Replace(playlist, @"(?m)^#EXT-X-START:[^\r\n]*\r?\n", "").Insert("#EXTM3U".Length, "\n" + tag);
        }
    }

    /// <summary>How far behind the edge live normally plays: the plan's target (else 6 s), and never closer than
    /// the three segments FFmpeg joins behind the newest one, or a normal lag would be told as a delay.</summary>
    internal static double Latency(JsonElement plan, double? segmentSeconds)
    {
        double wanted = Number(Get(plan, "livePolicy"), "targetLatencySeconds") is double t && t > 0 ? t : 6;
        return segmentSeconds is double segment && segment > 0 ? Math.Max(wanted, 3 * segment) : wanted;
    }

    /// <summary>The live window, or null while unknown. A channel's is what mpv holds and can seek in: the newest
    /// of its cached seekable ranges. Start over's starts at the programme's start; its edge is the plan's, grown
    /// in real time since the plan arrived, or the cache's when newer.</summary>
    internal static LiveWindow? Read(JsonElement plan, JsonElement? cacheState, double origin, DateTime receivedAt, DateTime now, double? segmentSeconds)
    {
        if (!IsLive(plan)) return null;
        double latency = Latency(plan, segmentSeconds), segment = segmentSeconds is double d && d > 0 ? d : 2;
        (double Start, double End)? newest = null;
        if (cacheState is JsonElement state && Get(state, "seekable-ranges") is { ValueKind: JsonValueKind.Array } ranges)
            foreach (var range in ranges.EnumerateArray())
                if (Number(range, "start") is double start && Number(range, "end") is double end && end >= start && (newest == null || end > newest.Value.End))
                    newest = (start, end);
        if (IsStartOver(plan))
        {
            var live = Get(plan, "live");
            double? planned = Number(live, "liveEdgeSeconds") is double edge ? edge + Math.Max(0, (now - receivedAt).TotalSeconds) : null;
            double? cached = newest is { } n ? n.End + origin : null;
            if (planned == null && cached == null) return null;
            bool server = cached == null || planned >= cached;
            return new(Number(live, "windowStartSeconds") ?? 0, server ? planned : cached, latency, segment, server ? "server" : "seekable");
        }
        return newest is { } r ? new(r.Start + origin, r.End + origin, latency, segment, "seekable") : null;
    }

    /// <summary>Seconds playback trails its usual live position, or null when that cannot be told: no edge, or a
    /// position before the window (where the player is about to be put).</summary>
    internal static double? Lag(LiveWindow window, double position)
    {
        if (window.Edge is not double edge || !double.IsFinite(position)) return null;
        if (window.Start is double start && position < start - 1) return null;
        return Math.Max(0, edge - window.Latency - position);
    }

    /// <summary>Behind live enough to tell the viewer: at least 10 s (or two segments), held until back within 3 s.</summary>
    internal static bool Behind(double? lag, bool wasBehind, double segment) =>
        lag is double l && (wasBehind ? l > 3 : l >= Math.Max(10, 2 * segment));

    /// <summary>Where catching up lands: the edge less the latency, inside the window; null when that is not
    /// ahead of <paramref name="position"/>, so there is nothing newer to go to.</summary>
    internal static double? CatchUpTarget(LiveWindow window, double position)
    {
        if (window.Edge is not double edge) return null;
        double target = edge - window.Latency;
        if (window.Start is double start)
        {
            if (edge - start < 0.25) return null;
            target = Math.Max(start + 0.05, target);
        }
        return target > position + 0.25 ? Math.Min(target, edge - 0.1) : null;
    }

    /// <summary>A seek target held inside the window, a second short of the edge; null without a window to seek in.</summary>
    internal static double? Clamp(LiveWindow window, double seconds)
    {
        if (!double.IsFinite(seconds) || window.Start is not double start || window.Edge is not double edge || edge < start) return null;
        return Math.Min(Math.Max(seconds, start), Math.Max(start, edge - 1));
    }

    /// <summary>Where mpv goes when the server moved a timeshifted channel (Go live or a seek: a new seek generation
    /// on the same source). Null when mpv doesn't hold that moment, so the stream has to be opened there.</summary>
    internal static double? ServerSeekTarget(LiveWindow? window, double position, JsonElement plan)
    {
        if (Number(plan, "positionSeconds") is not double wanted || window?.Start is not double start || window.Edge is not double held) return null;
        if (Number(Get(plan, "live"), "liveEdgeSeconds") is double edge && wanted >= edge - 0.5)
        {
            // A long pause fills the buffer and mpv stops reading: what it holds is no longer live.
            if (edge - held > window.Latency + 2 * window.Segment) return null;
            return CatchUpTarget(window, position) ?? position;
        }
        return wanted < start || wanted > held + window.Latency ? null : Clamp(window, wanted);
    }

    /// <summary>Where a paused live stream resumes when the window slid past its position meanwhile: a little
    /// inside its start, so the next slide does not take it again at once. Null when still inside.</summary>
    internal static double? ResumeTarget(LiveWindow window, double position)
    {
        if (window.Start is not double start || window.Edge is not double edge || !(position < start)) return null;
        return start + Math.Min(5, Math.Max(0, edge - 1 - start));
    }

    /// <summary>The snapshot's model.ts LiveSnapshot, and the behind-live verdict to hold for the next one.</summary>
    internal static (Dictionary<string, object?> Live, bool Behind) Snapshot(LiveWindow? window, double position, bool wasBehind, bool reconnecting)
    {
        double? lag = window == null ? null : Lag(window, position);
        bool behind = window != null && Behind(lag, wasBehind, window.Segment) && CatchUpTarget(window, position) != null;
        return (new Dictionary<string, object?>
        {
            ["edgeSeconds"] = window?.Edge, ["windowStartSeconds"] = window?.Start,
            ["driftSeconds"] = behind ? lag : 0, ["edgeSource"] = window?.Source,
            ["reconnecting"] = reconnecting, ["delivery"] = window?.Edge != null && !reconnecting ? "available" : "unknown",
            ["canCatchUp"] = behind,
        }, behind);
    }
}
