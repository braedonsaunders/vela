using System.Runtime.InteropServices;
using System.Text.Json;

namespace Vela.Windows;

// Player calls are serialized by PlaybackLane. JSON property reads avoid native struct ownership.
internal sealed class Mpv : IDisposable
{
    private IntPtr handle;
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern IntPtr mpv_create();
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int mpv_initialize(IntPtr ctx);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int mpv_set_option_string(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, [MarshalAs(UnmanagedType.LPUTF8Str)] string value);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int mpv_command(IntPtr ctx, IntPtr args);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int mpv_command_ret(IntPtr ctx, IntPtr args, out ResultNode result);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern void mpv_free_node_contents(ref ResultNode result);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern IntPtr mpv_get_property_string(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern void mpv_free(IntPtr value);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern IntPtr mpv_wait_event(IntPtr ctx, double timeout);
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern void mpv_terminate_destroy(IntPtr ctx);
    /// <summary>Options are applied before initialization (the video and audio outputs are chosen then).
    /// One libmpv build may lack an option another has; those are skipped and listed in <see cref="Skipped"/>.</summary>
    internal Mpv(IntPtr window, IEnumerable<KeyValuePair<string, string>> options)
    {
        handle = mpv_create();
        if (handle == IntPtr.Zero) throw new InvalidOperationException("mpv_create failed");
        try
        {
            Check(mpv_set_option_string(handle, "config", "no"));
            Check(mpv_set_option_string(handle, "load-scripts", "no"));
            if (window != IntPtr.Zero) Check(mpv_set_option_string(handle, "wid", window.ToInt64().ToString(System.Globalization.CultureInfo.InvariantCulture)));
            Check(mpv_set_option_string(handle, "input-default-bindings", "no"));
            foreach (var (name, value) in options)
                if (mpv_set_option_string(handle, name, value) < 0) Skipped.Add(name);
            Check(mpv_initialize(handle));
        }
        catch { Dispose(); throw; }
    }
    internal List<string> Skipped { get; } = new();
    // mpv_event starts with mpv_event_id. These IDs are part of the stable client ABI.
    internal const int StartFile = 6, EndFile = 7, FileLoaded = 8, PlaybackRestart = 21;
    [StructLayout(LayoutKind.Sequential)]
    private struct Event
    {
        public int Id, Error;
        public ulong ReplyUserdata;
        public IntPtr Data;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct EndFileEvent
    {
        public int Reason, Error;
        public long Entry;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ResultNode
    {
        // The native union holds both int64 and pointer values.
        public long Value;
        public int Format;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ResultList
    {
        public int Count;
        public IntPtr Values, Keys;
    }

    internal int NextEvent(out long? entry, out bool failed)
    {
        var next = Marshal.PtrToStructure<Event>(mpv_wait_event(handle, 0));
        entry = null;
        failed = false;
        if (next.Data != IntPtr.Zero && next.Id == StartFile)
            entry = Marshal.ReadInt64(next.Data);
        if (next.Data != IntPtr.Zero && next.Id == EndFile)
        {
            var ended = Marshal.PtrToStructure<EndFileEvent>(next.Data);
            entry = ended.Entry;
            failed = ended.Reason == 4; // MPV_END_FILE_REASON_ERROR
        }
        return next.Id;
    }

    private static long? ReadLoadResult(ResultNode result)
    {
        if (result.Format != 8 || result.Value == 0) return null; // MPV_FORMAT_NODE_MAP
        var map = Marshal.PtrToStructure<ResultList>(new IntPtr(result.Value));
        for (int i = 0; i < map.Count; i++)
        {
            if (Marshal.PtrToStringUTF8(Marshal.ReadIntPtr(map.Keys, i * IntPtr.Size)) != "playlist_entry_id") continue;
            var entry = Marshal.PtrToStructure<ResultNode>(map.Values + i * Marshal.SizeOf<ResultNode>());
            return entry.Format == 4 ? entry.Value : null; // MPV_FORMAT_INT64
        }
        return null;
    }
    /// <summary>Sets a property, reporting rather than throwing when this build refuses the value.</summary>
    internal bool TrySet(string name, string value)
    {
        ObjectDisposedException.ThrowIf(handle == IntPtr.Zero, this);
        return mpv_set_property_string(handle, name, value) >= 0;
    }
    [DllImport("libmpv-2.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int mpv_set_property_string(IntPtr ctx, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, [MarshalAs(UnmanagedType.LPUTF8Str)] string value);
    /// <summary>A map or list property (video-params, current-tracks/audio) as JSON, or null when unavailable.</summary>
    internal JsonElement? Node(string name)
    {
        var raw = Property(name);
        if (string.IsNullOrEmpty(raw)) return null;
        try { using var document = JsonDocument.Parse(raw); return document.RootElement.Clone(); }
        catch (JsonException) { return null; }
    }
    internal void Command(params string[] args) => Command(args, readLoadResult: false);
    internal long? LoadFile(string[] args) => Command(args, readLoadResult: true);

    private long? Command(string[] args, bool readLoadResult)
    {
        ObjectDisposedException.ThrowIf(handle == IntPtr.Zero, this);
        var strings = args.Select(Marshal.StringToCoTaskMemUTF8).ToArray();
        var array = Marshal.AllocHGlobal((strings.Length + 1) * IntPtr.Size);
        try
        {
            for (int i = 0; i < strings.Length; i++) Marshal.WriteIntPtr(array, i * IntPtr.Size, strings[i]);
            Marshal.WriteIntPtr(array, strings.Length * IntPtr.Size, IntPtr.Zero);
            if (!readLoadResult)
            {
                Check(mpv_command(handle, array));
                return null;
            }
            Check(mpv_command_ret(handle, array, out var result));
            try { return ReadLoadResult(result); }
            finally { mpv_free_node_contents(ref result); }
        }
        finally { Marshal.FreeHGlobal(array); foreach (var value in strings) Marshal.FreeCoTaskMem(value); }
    }
    internal string? Property(string name)
    {
        ObjectDisposedException.ThrowIf(handle == IntPtr.Zero, this);
        var value = mpv_get_property_string(handle, name);
        try { return Marshal.PtrToStringUTF8(value); }
        finally { if (value != IntPtr.Zero) mpv_free(value); }
    }
    private static void Check(int result)
    {
        if (result < 0) throw new InvalidOperationException($"libmpv operation failed ({result})");
    }
    public void Dispose()
    {
        var current = handle; handle = IntPtr.Zero;
        if (current != IntPtr.Zero) mpv_terminate_destroy(current);
    }
}
