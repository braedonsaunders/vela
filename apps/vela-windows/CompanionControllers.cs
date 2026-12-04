using System.Collections.Concurrent;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Vela.Windows;

/// <summary>Direct phone controls on one private LAN interface, with no HTTP.sys URL reservation.</summary>
internal sealed partial class CompanionControllers : IDisposable
{
    private sealed class Pairing(string token)
    {
        internal readonly string Token = token;
        internal readonly long Expires = Environment.TickCount64 + 120_000;
        internal TcpClient? Phone;
    }

    private readonly TcpListener listener;
    private readonly CancellationTokenSource stop = new();
    private readonly ConcurrentDictionary<TcpClient, byte> active = new();
    private readonly Dictionary<int, Pairing> slots = [];
    private readonly Dictionary<string, byte[]> assets;
    private readonly string authority;
    private readonly string origin;
    private readonly JsonElement? configuration;
    private readonly int firstSlot;
    private readonly int lastSlot;
    private readonly Action<object> emit;

    private CompanionControllers(IPAddress address, Dictionary<string, byte[]> assets, JsonElement? configuration, int firstSlot,
        int lastSlot, Action<object> emit)
    {
        this.assets = assets;
        this.configuration = configuration;
        this.firstSlot = firstSlot;
        this.lastSlot = lastSlot;
        this.emit = emit;
        listener = new(address, 0);
        listener.Start(8);
        authority = listener.LocalEndpoint.ToString()!;
        origin = "http://" + authority;
        _ = Serve();
    }

    internal static CompanionControllers? Open(JsonElement hints, Action<object> emit)
    {
        if (hints.ValueKind != JsonValueKind.Object || !hints.TryGetProperty("firstSlot", out var first) ||
            !first.TryGetInt32(out int minimum) || minimum is < 2 or > 16 ||
            !hints.TryGetProperty("lastSlot", out var last) || !last.TryGetInt32(out int maximum) ||
            maximum < minimum || maximum > 16 || !hints.TryGetProperty("assets", out var bundle) ||
            bundle.ValueKind != JsonValueKind.Object || !bundle.TryGetProperty("index.html", out _)) return null;
        Dictionary<string, byte[]> files = [];
        int bytes = 0;
        foreach (var file in bundle.EnumerateObject())
        {
            if (files.Count >= 17 || file.Name != "index.html" && !AssetFilename().IsMatch(file.Name) ||
                file.Value.ValueKind != JsonValueKind.String) return null;
            var content = Encoding.UTF8.GetBytes(file.Value.GetString()!);
            bytes += content.Length;
            if (content.Length > 96 * 1024 || bytes > 384 * 1024 || !files.TryAdd(file.Name, content)) return null;
        }
        JsonElement? configuration = hints.TryGetProperty("configuration", out var config) ? config.Clone() : null;
        var nic = NetworkInterface.GetAllNetworkInterfaces().FirstOrDefault(network =>
            network.OperationalStatus == OperationalStatus.Up &&
            network.NetworkInterfaceType is NetworkInterfaceType.Ethernet or NetworkInterfaceType.Wireless80211 &&
            network.GetIPProperties().GatewayAddresses.Any(gateway => gateway.Address.AddressFamily == AddressFamily.InterNetwork));
        var address = nic?.GetIPProperties().UnicastAddresses.Select(item => item.Address)
            .FirstOrDefault(ip => ip.AddressFamily == AddressFamily.InterNetwork && PrivateAddress().IsMatch(ip.ToString()));
        if (address is null) return null;
        return new CompanionControllers(address, files, configuration, minimum, maximum, emit);
    }

    internal string? Reserve(int slot)
    {
        lock (slots)
        {
            if (stop.IsCancellationRequested || slot < firstSlot || slot > lastSlot) return null;
            Revoke(slot);
            string token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(18)).Replace('+', '-').Replace('/', '_');
            slots[slot] = new(token);
            return $"{origin}/companion/{token}/";
        }
    }

    internal void Revoke(int slot)
    {
        lock (slots)
        {
            if (slots.Remove(slot, out var pair) && pair.Phone is not null)
            {
                pair.Phone.Dispose();
                emit(new { type = "left", slot });
            }
        }
    }

    public void Dispose()
    {
        lock (slots)
        {
            if (stop.IsCancellationRequested) return;
            stop.Cancel();
            listener.Stop();
            foreach (int slot in slots.Keys.ToArray()) Revoke(slot);
            foreach (TcpClient client in active.Keys) client.Dispose();
        }
    }

    private async Task Serve()
    {
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var client = await listener.AcceptTcpClientAsync(stop.Token);
                if (active.Count >= 8) client.Dispose();
                else
                {
                    active.TryAdd(client, 0);
                    _ = Exchange(client);
                }
            }
        }
        catch (Exception) when (stop.IsCancellationRequested) { }
    }

    private async Task Exchange(TcpClient client)
    {
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            deadline.CancelAfter(5000);
            using NetworkStream stream = client.GetStream();
            string request = await Header(stream, deadline.Token);
            var lines = request.Split("\r\n");
            var first = lines[0].Split(' ');
            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var line in lines.Skip(1).Where(line => line.Length != 0))
            {
                int split = line.IndexOf(':');
                if (split < 1 || !headers.TryAdd(line[..split], line[(split + 1)..].Trim())) return;
            }
            if (first.Length != 3 || first[0] != "GET" || first[2] != "HTTP/1.1" ||
                headers.GetValueOrDefault("Host") != authority) return;
            var match = CompanionPath().Match(first[1]);
            if (!match.Success) { await Reply(stream, "404 Not Found", [], "", deadline.Token); return; }
            KeyValuePair<int, Pairing> selected;
            lock (slots)
                selected = slots.FirstOrDefault(entry => entry.Value.Token == match.Groups[1].Value && entry.Value.Expires > Environment.TickCount64);
            if (selected.Value is null) { await Reply(stream, "404 Not Found", [], "", deadline.Token); return; }
            string root = $"/companion/{selected.Value.Token}/";
            if (!first[1].StartsWith(root, StringComparison.Ordinal))
            {
                await Reply(stream, "307 Temporary Redirect", [], $"Location: {root}\r\n", deadline.Token);
                return;
            }
            string name = match.Groups[2].Value is "" ? "index.html" : match.Groups[2].Value;
            if (name == "socket")
            {
                await Upgrade(client, stream, selected.Key, selected.Value, headers, deadline.Token);
                return;
            }
            if (!assets.TryGetValue(name, out var bytes)) { await Reply(stream, "404 Not Found", [], "", deadline.Token); return; }
            string mime = Path.GetExtension(name) switch
            {
                ".html" => "text/html", ".js" or ".mjs" => "text/javascript", ".css" => "text/css",
                ".svg" => "image/svg+xml", _ => "application/json"
            };
            await Reply(stream, "200 OK", bytes, $"Content-Type: {mime}; charset=utf-8\r\n", deadline.Token);
        }
        catch (Exception error) when (error is IOException or SocketException or OperationCanceledException or WebSocketException or ObjectDisposedException) { }
        finally
        {
            client.Dispose();
            active.TryRemove(client, out _);
        }
    }

    private static async Task<string> Header(NetworkStream stream, CancellationToken token)
    {
        byte[] bytes = new byte[8192];
        for (int i = 0; i < bytes.Length; i++)
        {
            if (await stream.ReadAsync(bytes.AsMemory(i, 1), token) != 1) throw new IOException();
            if (i >= 3 && bytes[i] == 10 && bytes[i - 1] == 13 && bytes[i - 2] == 10 && bytes[i - 3] == 13)
                return Encoding.ASCII.GetString(bytes, 0, i + 1);
        }
        throw new IOException();
    }

    private async Task Reply(NetworkStream stream, string status, byte[] data, string extra, CancellationToken token)
    {
        string header = $"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {data.Length}\r\n" +
            "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n" +
            $"Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src ws://{authority}; frame-ancestors 'none'\r\n{extra}\r\n";
        await stream.WriteAsync(Encoding.ASCII.GetBytes(header), token);
        await stream.WriteAsync(data, token);
    }

    private async Task Upgrade(TcpClient client, NetworkStream stream, int slot, Pairing pair, Dictionary<string, string> headers, CancellationToken deadline)
    {
        string? key = headers.GetValueOrDefault("Sec-WebSocket-Key");
        if (headers.GetValueOrDefault("Origin") != origin || headers.GetValueOrDefault("Sec-WebSocket-Version") != "13" ||
            !string.Equals(headers.GetValueOrDefault("Upgrade"), "websocket", StringComparison.OrdinalIgnoreCase) ||
            !(headers.GetValueOrDefault("Connection") ?? "").Split(',').Any(value => value.Trim().Equals("upgrade", StringComparison.OrdinalIgnoreCase)) ||
            key is null || !SocketKey().IsMatch(key))
        {
            await Reply(stream, "403 Forbidden", [], "", deadline);
            return;
        }
        lock (slots)
        {
            if (slots.GetValueOrDefault(slot) != pair || pair.Phone is not null || pair.Expires <= Environment.TickCount64) return;
            pair.Phone = client;
        }
        try
        {
            string accept = Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
            await stream.WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                $"Sec-WebSocket-Accept: {accept}\r\n\r\n"), deadline);
            using var phone = WebSocket.CreateFromStream(stream, true, null, TimeSpan.FromSeconds(15));
            lock (slots)
            {
                if (slots.GetValueOrDefault(slot) != pair) return;
                emit(new { type = "joined", slot });
            }
            Dictionary<string, object> greeting = new() { ["type"] = "joined", ["slot"] = slot };
            if (configuration is not null) greeting["configuration"] = configuration.Value;
            await phone.SendAsync(JsonSerializer.SerializeToUtf8Bytes(greeting),
                WebSocketMessageType.Text, true, stop.Token);
            await Receive(phone, slot, pair);
        }
        finally
        {
            lock (slots)
                if (slots.GetValueOrDefault(slot) == pair) Revoke(slot);
        }
    }

    private async Task Receive(WebSocket socket, int slot, Pairing pair)
    {
        byte[] bytes = new byte[1025];
        long last = 0;
        int rate = 0;
        var start = Environment.TickCount64;
        while (socket.State == WebSocketState.Open && !stop.IsCancellationRequested)
        {
            var frame = await socket.ReceiveAsync(bytes.AsMemory(), stop.Token);
            if (frame.MessageType != WebSocketMessageType.Text || !frame.EndOfMessage || frame.Count > 1024) return;
            if (Environment.TickCount64 - start >= 1000) { start = Environment.TickCount64; rate = 0; }
            if (++rate > 300) return;
            try
            {
                using var document = JsonDocument.Parse(bytes.AsMemory(0, frame.Count));
                var message = document.RootElement;
                if (message.ValueKind != JsonValueKind.Object || !message.TryGetProperty("seq", out var seqElement) ||
                    !seqElement.TryGetInt64(out var seq) || seq <= last || seq > 9007199254740991L) continue;
                string? type = Text(message, "type");
                object? input = null;
                string? button = Text(message, "button");
                if (type == "button" && button is { Length: > 0 and <= 64 } &&
                    message.TryGetProperty("down", out var down) && down.ValueKind is JsonValueKind.False or JsonValueKind.True)
                    input = new { type, slot, seq, button, down = down.GetBoolean() };
                string? axis = Text(message, "axis");
                if (type == "axis" &&
                    axis is "lx" or "ly" or "rx" or "ry" && message.TryGetProperty("value", out var amount) &&
                    amount.TryGetDouble(out var value) && value is >= -1 and <= 1)
                    input = new { type, slot, seq, axis, value };
                if (input is null) continue;
                lock (slots)
                {
                    if (slots.GetValueOrDefault(slot) != pair) return;
                    last = seq;
                    emit(input);
                }
            }
            catch (JsonException) { }
            catch (InvalidOperationException) { }
        }
    }

    private static string? Text(JsonElement source, string name) =>
        source.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.(css|js|mjs|json|svg)$")]
    private static partial Regex AssetFilename();
    [GeneratedRegex(@"^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|169\.254\.)")]
    private static partial Regex PrivateAddress();
    [GeneratedRegex(@"^/companion/([A-Za-z0-9_-]{24})(?:/([A-Za-z0-9][A-Za-z0-9_.-]{0,70})?)?$")]
    private static partial Regex CompanionPath();
    [GeneratedRegex(@"^[A-Za-z0-9+/]{22}==$")]
    private static partial Regex SocketKey();
}
