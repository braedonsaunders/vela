using System.Text.Json;

namespace Vela.Windows;

/// <summary>mpv's file-loaded has no ID. It belongs to the preceding start-file in the event queue.</summary>
internal sealed class MpvLoad
{
    long? expectedEntry;
    string? kind;
    bool opened;
    object? lastVideo;

    internal bool Started { get; private set; }
    internal string? Strategy => opened ? kind : null;
    internal object? Facts { get; set; }
    internal object? Output { get; set; }
    internal (object? Video, object? Mpv, object? Output) ConfirmedFacts =>
        Strategy == null ? default : (lastVideo, Facts, Output);

    internal void Begin(long? entry, string? strategy)
    {
        Clear();
        expectedEntry = entry;
        kind = strategy;
    }

    // Older libraries can still play, but an unidentifiable load cannot confirm delivery.
    internal bool Matches(long? entry) => expectedEntry == null || expectedEntry == entry;

    internal bool Start(long? entry)
    {
        opened = false;
        ClearFacts();
        return Started = Matches(entry);
    }

    internal void Opened()
    {
        opened = Started && expectedEntry != null;
        ClearFacts();
    }

    internal void Failed()
    {
        kind = null;
        ClearFacts();
    }

    internal object? PresentedVideo(bool hasFrame, JsonElement? parameters, string? codec)
    {
        if (Strategy == null || !hasFrame || parameters is not { ValueKind: JsonValueKind.Object } output ||
            !output.TryGetProperty("dw", out var dw) || !output.TryGetProperty("dh", out var dh) ||
            dw.ValueKind != JsonValueKind.Number || dh.ValueKind != JsonValueKind.Number ||
            !dw.TryGetInt32(out int width) || !dh.TryGetInt32(out int height) || width <= 0 || height <= 0)
            return null;

        // The display size includes pixel aspect ratio. The VO applies any remaining rotation.
        if (output.TryGetProperty("rotate", out var rotation) && rotation.ValueKind == JsonValueKind.Number &&
            rotation.TryGetInt32(out int degrees) && Math.Abs(degrees % 180) == 90)
            (width, height) = (height, width);
        return lastVideo = new { width, height, codec = codec ?? "", dynamicRange = (string?)null };
    }

    internal void Clear()
    {
        expectedEntry = null;
        Started = opened = false;
        kind = null;
        ClearFacts();
    }

    void ClearFacts() => lastVideo = Facts = Output = null;
}
