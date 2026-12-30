using System.Text.Json;

namespace Vela.Windows;

/// <summary>Window-thread policy for replacing a native player without replaying a stale plan.</summary>
internal sealed class PlaybackRecovery
{
    internal static readonly TimeSpan LaneTimeout = TimeSpan.FromSeconds(10);
    // Give the page's two recovery attempts a fresh player each. A blocked player may retain
    // its decoder and buffers until exit, so this budget is shared across titles.
    internal const int LaneReplacementLimit = 2;
    internal enum Recovery { None, ReplaceLane, UseSoftwareDecoder, Unavailable }
    internal enum PropsAction { Ignore, Update, Open }

    internal sealed record Attachment(string Session, string? Key)
    {
        internal static Attachment? Read(JsonElement props)
        {
            if (Get(props, "active").ValueKind == JsonValueKind.False ||
                Get(props, "serverError").ValueKind is JsonValueKind.Object or JsonValueKind.String)
                return null;
            return ReadText(Get(props, "plan"), "sessionId") is { Length: > 0 } session
                ? new(session, ReadText(props, "attachmentKey"))
                : null;
        }
    }

    internal sealed record Opening(Attachment Attachment, double SourceGeneration, string Path, FirstFrameWatchdog Watchdog)
    {
        internal bool Matches(JsonElement props)
        {
            var plan = Get(props, "plan");
            var generation = Get(plan, "sourceGeneration");
            return PlaybackRecovery.Attachment.Read(props) == Attachment &&
                ReadText(plan, "selectedPathId") == Path &&
                (generation.ValueKind == JsonValueKind.Number && generation.TryGetDouble(out var number) ? number : 0) == SourceGeneration;
        }
    }

    private int laneReplacements;
    private bool awaitingAttachment;
    private Attachment? abandonedAttachment;
    internal bool Unavailable { get; private set; }
    internal string? DecoderFallback { get; private set; }

    internal Recovery Check(bool unresponsive, Attachment? attempted, Opening? opening, JsonElement latest)
    {
        if (Unavailable) return Recovery.None;
        if (unresponsive)
        {
            if (laneReplacements == LaneReplacementLimit)
            {
                Unavailable = true;
                return Recovery.Unavailable;
            }
            laneReplacements++;
            if (!awaitingAttachment) abandonedAttachment = attempted;
            awaitingAttachment = true;
            return Recovery.ReplaceLane;
        }
        if (!awaitingAttachment && DecoderFallback == null && opening is not null &&
            opening.Matches(latest) && opening.Watchdog.TryFallback())
        {
            DecoderFallback = FirstFrameWatchdog.Reason;
            return Recovery.UseSoftwareDecoder;
        }
        return Recovery.None;
    }

    internal PropsAction Apply(JsonElement props, bool mount = false)
    {
        if (Unavailable) return PropsAction.Ignore;
        if (!awaitingAttachment) return mount ? PropsAction.Open : PropsAction.Update;
        if (Attachment.Read(props) is not { } next ||
            abandonedAttachment is { } abandoned && next.Session == abandoned.Session &&
                (next.Key == null || next.Key == abandoned.Key))
            return PropsAction.Ignore;
        awaitingAttachment = false;
        abandonedAttachment = null;
        return PropsAction.Open;
    }

    private static JsonElement Get(JsonElement value, string key) =>
        value.ValueKind == JsonValueKind.Object && value.TryGetProperty(key, out var property) ? property : default;
    private static string? ReadText(JsonElement value, string key) =>
        Get(value, key) is { ValueKind: JsonValueKind.String } property ? property.GetString() : null;
}
