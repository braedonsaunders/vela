using System.Diagnostics;
using System.IO.Pipes;
using System.Text.Json;
using Vela.Windows;

if (args is ["--mpv-worker", var pipe, _])
{
    using var connection = new NamedPipeClientStream(".", pipe, PipeDirection.InOut);
    connection.Connect();
    using var reader = new StreamReader(connection);
    using var writer = new StreamWriter(connection) { AutoFlush = true };
    bool hangOnClose = false;
    while (reader.ReadLine() is { } line)
    {
        using var message = JsonDocument.Parse(line);
        switch (message.RootElement.GetProperty("Op").GetString())
        {
            case "open":
                hangOnClose = message.RootElement.GetProperty("Options").TryGetProperty("hangOnClose", out _);
                writer.WriteLine("""{"Value":true}""");
                break;
            case "property":
                writer.WriteLine(JsonSerializer.Serialize(new { Value = Environment.ProcessId.ToString() }));
                break;
            case "command":
                if (message.RootElement.GetProperty("Args")[0].GetString() == "crash") Environment.Exit(1);
                writer.WriteLine("""{"Value":true}""");
                break;
            case "close":
                if (hangOnClose)
                {
                    // Send no close reply, so the host's request stays blocked until its watchdog aborts.
                    reader.ReadLine();
                    return;
                }
                writer.WriteLine("""{"Value":true}""");
                break;
        }
    }
    return;
}

var executable = Environment.ProcessPath!;
var player = new MpvProcess(executable);
for (int i = 0; i < 51; i++)
{
    player.Open(IntPtr.Zero, []);
    player.Command("loadfile", "test");
    using var child = Process.GetProcessById(int.Parse(player.Property("pid")!));
    player.Close();
    Expect(child.WaitForExit(5_000), "Each playback closes its child");
    Expect(!player.Failed, "Expected child shutdown does not mark the player failed");
}

player.Open(IntPtr.Zero, []);
try { player.Command("crash"); throw new Exception("Expected an IPC failure"); }
catch (IOException) { }
Expect(player.Failed, "A crashed child marks the player failed");
player.Abort();

player = new(executable);
player.Open(IntPtr.Zero, new() { ["hangOnClose"] = "yes" });
using (var child = Process.GetProcessById(int.Parse(player.Property("pid")!)))
{
    var teardown = Task.Run(player.Close);
    Expect(!teardown.Wait(TimeSpan.FromMilliseconds(200)), "Teardown is waiting for the child");
    player.Abort();
    try { await teardown.WaitAsync(TimeSpan.FromSeconds(5)); }
    catch (IOException) { }
    Expect(child.WaitForExit(5_000), "Aborting releases a child stuck during teardown");
}

player = new(executable);
player.Open(IntPtr.Zero, []);
player.Command("loadfile", "replacement");
player.Close();
Console.WriteLine("51 child lifecycles and crash/teardown recovery passed.");

static void Expect(bool condition, string description)
{
    if (!condition) throw new Exception(description);
}
