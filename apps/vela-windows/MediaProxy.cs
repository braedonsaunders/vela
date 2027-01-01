using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Vela.Windows;

/// <summary>Token-scoped streaming proxy for mpv, including HLS resources.</summary>
public sealed class MediaProxy : IDisposable
{
    private const int MaxPlaylistBytes = 2 * 1024 * 1024;
    private readonly HttpListener listener = new();
    private readonly HttpClient client = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false }) { Timeout = Timeout.InfiniteTimeSpan };
    private readonly CancellationTokenSource stopping = new();
    private const int MaxRoutes = 16384;
    private sealed record Resource(Uri Uri, LiveTimeline.Startup? Startup, bool Media, Action? SubtitleComplete = null);
    private readonly MediaRoutes<Resource> resources = new(MaxRoutes);
    private readonly string token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
    private readonly Uri origin;
    private readonly string pathPrefix;
    private readonly Dictionary<string, string> headers;
    private readonly Uri endpoint;
    private readonly Action<int>? mediaWritten;
    private readonly LiveTimeline.Encoder? encoder;
    /// <summary>The live channel went on with another encoder: open it again once the player reached the end.</summary>
    internal bool EncoderEnded => encoder?.Ended == true;
    private double segmentSeconds;
    private long mediaBytes;
    internal long MediaBytes => Interlocked.Read(ref mediaBytes);
    private int disposed;

    /// <summary>How long the newest media playlist's segments run, or null before one.</summary>
    public double? SegmentSeconds => Volatile.Read(ref segmentSeconds) is var value && value > 0 ? value : null;

    public MediaProxy(Uri origin, string pathPrefix, Dictionary<string, string> headers, Action<int>? mediaWritten = null, bool live = false)
    {
        encoder = live ? new() : null;
        this.origin = origin;
        this.pathPrefix = pathPrefix;
        this.headers = new(headers, StringComparer.OrdinalIgnoreCase);
        this.mediaWritten = mediaWritten;
        if (!pathPrefix.StartsWith('/') || !MediaScope.Contains(origin, "/", origin))
            throw new ArgumentException("Invalid media access grant.");
        // Reserve an ephemeral loopback port; HttpListener binds it immediately afterward.
        var socket = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        socket.Start();
        int port = ((IPEndPoint)socket.LocalEndpoint).Port;
        socket.Stop();
        endpoint = new Uri($"http://127.0.0.1:{port}/{token}/");
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.Start();
        _ = AcceptAsync();
    }

    public Uri Register(string source) => Register(source, null);

    internal Uri Register(string source, LiveTimeline.Startup? startup, bool media = false) =>
        Register(new Uri(origin, source), startup, media);

    internal Uri RegisterSubtitleWindow(string source, long fromMs, Action complete)
    {
        var uri = new UriBuilder(new Uri(origin, source));
        var fields = uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Where(field => Uri.UnescapeDataString(field.Split('=', 2)[0]) != "from_ms");
        uri.Query = string.Join("&", fields.Append(FormattableString.Invariant($"from_ms={fromMs}")));
        return Register(uri.Uri, null, false, complete);
    }

    private Uri Register(Uri source, LiveTimeline.Startup? startup, bool media, Action? subtitleComplete = null)
    {
        if (!MediaScope.Contains(origin, pathPrefix, source))
            throw new HttpRequestException("Media is outside the session access grant.");
        return new Uri(endpoint, resources.Register(new(source, startup, media, subtitleComplete)));
    }

    private async Task AcceptAsync()
    {
        while (!stopping.IsCancellationRequested)
        {
            try { var context = await listener.GetContextAsync().ConfigureAwait(false); _ = ServeAsync(context); }
            catch (Exception) when (stopping.IsCancellationRequested) { break; }
            catch (HttpListenerException) { break; }
        }
    }

    private async Task ServeAsync(HttpListenerContext context)
    {
        bool startedBody = false;
        try
        {
            var request = context.Request;
            string[] parts = request.Url!.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
            if ((request.HttpMethod != "GET" && request.HttpMethod != "HEAD") || parts.Length != 2 || parts[0] != token || resources.Find(parts[1]) is not { } resource)
            { context.Response.StatusCode = 404; return; }
            Uri target = resource.Uri;
            HttpResponseMessage? upstream = null;
            try
            {
                for (int redirects = 0; ; redirects++)
                {
                    using var outgoing = new HttpRequestMessage(new HttpMethod(request.HttpMethod), target);
                    if (request.Headers["Range"] is string range) outgoing.Headers.TryAddWithoutValidation("Range", range);
                    if (request.Headers["If-Range"] is string ifRange) outgoing.Headers.TryAddWithoutValidation("If-Range", ifRange);
                    if (!MediaScope.Contains(origin, pathPrefix, target))
                        throw new HttpRequestException("Media redirect is outside the session access grant.");
                    foreach (var pair in headers) outgoing.Headers.TryAddWithoutValidation(pair.Key, pair.Value);
                    upstream = await client.SendAsync(outgoing, HttpCompletionOption.ResponseHeadersRead, stopping.Token).ConfigureAwait(false);
                    if ((int)upstream.StatusCode < 300 || (int)upstream.StatusCode >= 400 || upstream.Headers.Location == null) break;
                    if (redirects >= 5) throw new HttpRequestException("Too many redirects.");
                    target = new Uri(target, upstream.Headers.Location);
                    upstream.Dispose();
                    upstream = null;
                }
                var response = context.Response;
                response.StatusCode = (int)upstream.StatusCode;
                if (request.HttpMethod == "GET" && upstream.IsSuccessStatusCode &&
                    upstream.Headers.TryGetValues("X-Ether-Subtitle-Complete", out var complete) && complete.Contains("1"))
                    resource.SubtitleComplete?.Invoke();
                foreach (string name in new[] { "Accept-Ranges", "Content-Range", "ETag", "Last-Modified" })
                    if (upstream.Headers.TryGetValues(name, out var values) || upstream.Content.Headers.TryGetValues(name, out values)) response.Headers[name] = string.Join(", ", values);
                string? contentType = upstream.Content.Headers.ContentType?.ToString();
                if (contentType != null) response.ContentType = contentType;
                bool playlist = request.HttpMethod == "GET" && upstream.IsSuccessStatusCode && (target.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase) || contentType?.Contains("mpegurl", StringComparison.OrdinalIgnoreCase) == true);
                if (playlist)
                {
                    using var input = await upstream.Content.ReadAsStreamAsync(stopping.Token).ConfigureAwait(false);
                    using var buffer = new MemoryStream();
                    byte[] chunk = new byte[8192]; int read;
                    while ((read = await input.ReadAsync(chunk, stopping.Token).ConfigureAwait(false)) != 0) { if (buffer.Length + read > MaxPlaylistBytes) throw new HttpRequestException("Playlist too large."); buffer.Write(chunk, 0, read); }
                    string text = Encoding.UTF8.GetString(buffer.ToArray());
                    if (LiveTimeline.SegmentSeconds(text) is double seconds) Volatile.Write(ref segmentSeconds, seconds);
                    double[] skipped = [];
                    if (encoder != null && text.StartsWith("#EXTM3U", StringComparison.Ordinal))
                        (text, skipped) = encoder.Apply(resource.Uri.GetLeftPart(UriPartial.Path), text);
                    if (resource.Startup is { } startup && text.StartsWith("#EXTM3U", StringComparison.Ordinal))
                    {
                        string? Header(string name) => upstream.Headers.TryGetValues(name, out var values) ? values.FirstOrDefault() : null;
                        text = startup.Apply(text, Header("X-Ether-Live-Media-Sequence"), Header("X-Ether-Live-Window-Start"), skipped);
                    }
                    string rewritten = Regex.Replace(text, @"(?m)^(?!#)([^\r\n]+)|URI=""([^""]+)""", match =>
                    {
                        string value = match.Groups[1].Success ? match.Groups[1].Value.Trim() : match.Groups[2].Value;
                        // URI attributes point at init files, rendition manifests or keys. A media
                        // playlist's segment lines, and any child manifests on those lines, inherit the watch.
                        string url = Register(new Uri(target, value), resource.Startup, resource.Media && match.Groups[1].Success).ToString();
                        return match.Groups[1].Success ? url : "URI=\"" + url + "\"";
                    });
                    byte[] bytes = Encoding.UTF8.GetBytes(rewritten); response.ContentLength64 = bytes.Length;
                    startedBody = true;
                    await response.OutputStream.WriteAsync(bytes, stopping.Token).ConfigureAwait(false);
                }
                else
                {
                    if (upstream.Content.Headers.ContentLength is long length) response.ContentLength64 = length;
                    if (request.HttpMethod != "HEAD")
                    {
                        startedBody = true;
                        if (resource.Media && upstream.IsSuccessStatusCode)
                            await CopyMediaAsync(upstream.Content, response.OutputStream).ConfigureAwait(false);
                        else await upstream.Content.CopyToAsync(response.OutputStream, stopping.Token).ConfigureAwait(false);
                    }
                }
            }
            finally { upstream?.Dispose(); }
        }
        catch (Exception)
        {
            // A partial response must remain a failed read, including for chunked upstream media.
            try
            {
                if (startedBody) context.Response.Abort();
                else { context.Response.StatusCode = 502; context.Response.ContentLength64 = 0; }
            }
            catch { }
        }
        finally { try { context.Response.Close(); } catch { } }
    }

    private async Task CopyMediaAsync(HttpContent content, Stream output)
    {
        using var input = await content.ReadAsStreamAsync(stopping.Token).ConfigureAwait(false);
        byte[] buffer = System.Buffers.ArrayPool<byte>.Shared.Rent(64 * 1024);
        try
        {
            int read;
            while ((read = await input.ReadAsync(buffer.AsMemory(0, 64 * 1024), stopping.Token).ConfigureAwait(false)) > 0)
            {
                await output.WriteAsync(buffer.AsMemory(0, read), stopping.Token).ConfigureAwait(false);
                Interlocked.Add(ref mediaBytes, read);
                mediaWritten?.Invoke(read);
            }
        }
        finally { System.Buffers.ArrayPool<byte>.Shared.Return(buffer); }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        stopping.Cancel(); resources.Close(); listener.Close(); client.Dispose(); stopping.Dispose();
    }
}
