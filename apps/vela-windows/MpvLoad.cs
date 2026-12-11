namespace Vela.Windows;

/// <summary>mpv's file-loaded has no ID. It belongs to the preceding start-file in the event queue.</summary>
internal sealed class MpvLoad
{
    long? expectedEntry;
    string? kind;
    bool opened;

    internal bool Started { get; private set; }
    internal string? Strategy => opened ? kind : null;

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
        return Started = Matches(entry);
    }

    internal void Opened() => opened = Started && expectedEntry != null;
    internal void Failed() => kind = null;

    internal void Clear()
    {
        expectedEntry = null;
        Started = opened = false;
        kind = null;
    }
}
