using System.Diagnostics;
using System.IO.Pipes;
using System.Text.Json;

namespace Vela.Windows;

/// <summary>The playback lane owns requests. The window watchdog can terminate the child even
/// while the lane is waiting on libmpv initialization, a command, or native teardown.</summary>
internal sealed class MpvProcess(string executable)
{
    readonly object gate = new();
    Process? child;
    NamedPipeServerStream? pipe;
    StreamReader? reader;
    StreamWriter? writer;
    bool retired;
    volatile bool disconnected;
    internal bool Failed
    {
        get { lock (gate) return disconnected || child is { HasExited: true }; }
    }

    internal void Open(IntPtr window, Dictionary<string, string> options)
    {
        NamedPipeServerStream connection;
        lock (gate)
        {
            ObjectDisposedException.ThrowIf(retired, this);
            string name = "vela-mpv-" + Guid.NewGuid().ToString("N");
            connection = new(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            pipe = connection;
            var start = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = true };
            start.ArgumentList.Add("--mpv-worker");
            start.ArgumentList.Add(name);
            start.ArgumentList.Add(Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture));
            child = Process.Start(start) ?? throw new InvalidOperationException("Could not launch libmpv worker.");
        }
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        try { connection.WaitForConnectionAsync(timeout.Token).GetAwaiter().GetResult(); }
        catch (OperationCanceledException)
        {
            disconnected = true;
            throw;
        }
        reader = new(connection, leaveOpen: true);
        writer = new(connection, leaveOpen: true) { AutoFlush = true };
        Request<bool>(new("open", Window: window.ToInt64(), Options: options));
    }

    internal void Abort()
    {
        lock (gate)
        {
            retired = true;
            Terminate();
        }
    }

    void Terminate()
    {
        var process = child;
        child = null;
        var connection = pipe;
        pipe = null;
        try
        {
            if (process is { HasExited: false }) process.Kill();
        }
        catch (InvalidOperationException) { } // The child exited concurrently.
        finally
        {
            connection?.Dispose();
            process?.Dispose();
        }
    }

    internal void Close()
    {
        lock (gate)
        {
            if (child == null) return;
        }
        try
        {
            if (!disconnected && writer != null) Request<bool>(new("close"));
        }
        finally
        {
            lock (gate) Terminate();
            reader = null;
            writer = null;
        }
    }

    internal void Command(params string[] args) => Request<bool>(new("command", Args: args));
    internal bool TrySet(string name, string value) => Request<bool>(new("set", Args: [name, value]));
    internal string? Property(string name) => Request<string?>(new("property", Args: [name]));
    internal JsonElement? Node(string name) => Mpv.ParseNode(Property(name));
    internal int NextEvent(out bool failed)
    {
        var next = Request<Event>(new("event"));
        if (next.Id == Mpv.Shutdown)
        {
            disconnected = true;
            throw new IOException("libmpv worker shut down.");
        }
        failed = next.Failed;
        return next.Id;
    }

    T Request<T>(Message message)
    {
        Reply reply;
        try
        {
            writer!.WriteLine(JsonSerializer.Serialize(message));
            var line = reader!.ReadLine() ?? throw new EndOfStreamException();
            reply = JsonSerializer.Deserialize<Reply>(line)!;
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException or JsonException)
        {
            disconnected = true;
            throw new IOException("Lost connection to the libmpv worker.", error);
        }
        if (reply.Error != null) throw new InvalidOperationException(reply.Error);
        return reply.Value.Deserialize<T>()!;
    }

    sealed record Message(string Op, long Window = 0, Dictionary<string, string>? Options = null, string[]? Args = null);
    sealed record Reply(JsonElement Value, string? Error = null);
    sealed record Event(int Id, bool Failed);

    internal static void Run(string name, int parentId)
    {
        using var parent = Process.GetProcessById(parentId);
        parent.EnableRaisingEvents = true;
        parent.Exited += (_, _) => Environment.Exit(0);
        if (parent.HasExited) return;
        using var connection = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.CurrentUserOnly);
        connection.Connect(5_000);
        using var input = new StreamReader(connection, leaveOpen: true);
        using var output = new StreamWriter(connection, leaveOpen: true) { AutoFlush = true };
        Mpv? player = null;
        try
        {
            while (input.ReadLine() is { } line)
            {
                try
                {
                    var message = JsonSerializer.Deserialize<Message>(line)!;
                    var args = message.Args ?? [];
                    object? result = true;
                    switch (message.Op)
                    {
                        case "open" when player == null: player = new(new IntPtr(message.Window), message.Options!); break;
                        case "command": player!.Command(args); break;
                        case "set": result = player!.TrySet(args[0], args[1]); break;
                        case "property": result = player!.Property(args[0]); break;
                        case "event": result = new Event(player!.NextEvent(out bool failed), failed); break;
                        case "close": player?.Dispose(); player = null; break;
                        default: throw new InvalidOperationException("Unknown libmpv worker operation.");
                    }
                    output.WriteLine(JsonSerializer.Serialize(new Reply(JsonSerializer.SerializeToElement(result))));

                }
                catch (InvalidOperationException error)
                {
                    output.WriteLine(JsonSerializer.Serialize(new Reply(JsonSerializer.SerializeToElement<object?>(null), error.Message)));
                }
            }
        }
        finally { player?.Dispose(); }
    }
}
