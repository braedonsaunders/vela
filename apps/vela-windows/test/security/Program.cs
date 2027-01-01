using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Security.Cryptography.X509Certificates;
using Vela.Windows;

static void Expect(bool value, string message)
{
    if (!value) throw new InvalidOperationException(message);
}

static void Refuses<T>(Action action) where T : Exception
{
    try { action(); }
    catch (T) { return; }
    throw new InvalidOperationException($"Expected {typeof(T).Name}.");
}

const string installer = "Vela-Setup-0.2.91-x64.exe";
const string release = "https://github.com/braedonsaunders/vela/releases/download/v0.2.91/";
Expect(UpdateAssets.InstallerName(installer, "v0.2.91", "x64") == installer, "Accept the expected filename");
Refuses<InvalidDataException>(() => UpdateAssets.InstallerName("../" + installer, "v0.2.91", "x64"));
Refuses<InvalidDataException>(() => UpdateAssets.InstallerName(installer, "v0.2.91", "arm64"));
Refuses<InvalidDataException>(() => UpdateAssets.ReleaseAsset(release.Replace("0.2.91", "0.2.90") + installer, "v0.2.91", installer));
Refuses<InvalidDataException>(() => UpdateAssets.ReleaseAsset(release.Replace("https:", "http:") + installer, "v0.2.91", installer));
Expect(UpdateAssets.ReleaseAsset(release + installer, "v0.2.91", installer).AbsoluteUri == release + installer, "Accept the same release");
string hash = new('a', 64);
Expect(UpdateAssets.Checksum($"{hash}  {installer}\n", installer).Length == 32, "Parse build.ps1 checksum");
Refuses<InvalidDataException>(() => UpdateAssets.Checksum($"{hash}  another.exe", installer));
Refuses<InvalidDataException>(() => UpdateAssets.Checksum($"x{hash}  {installer}", installer));

using var signingKey = RSA.Create(2048);
X509Certificate2 CreateCertificate(string subject) =>
    new CertificateRequest(subject, signingKey, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1)
        .CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1), DateTimeOffset.UtcNow.AddMinutes(1));
using (var publisher = CreateCertificate("CN=Braedon Saunders, O=Braedon Saunders, L=Port Dover, S=on, C=CA"))
using (var impostor = CreateCertificate("CN=Braedon Saunders, O=Another Publisher, L=Port Dover, S=on, C=CA"))
{
    Expect(Authenticode.IsPublisher(publisher), "Accept the full publisher subject");
    Expect(!Authenticode.IsPublisher(impostor), "Reject a different publisher with the same common name");
}
if (OperatingSystem.IsWindows())
{
    using var unsigned = File.OpenRead(typeof(Program).Assembly.Location);
    Expect(!Authenticode.IsVelaInstaller(unsigned.Name, unsigned.SafeFileHandle), "Reject an unsigned assembly");
}

var server = new Uri("https://media.example.test:8443");
bool InScope(string target) => MediaScope.Contains(server, "/stream", new Uri(server, target));
Expect(InScope("/stream/live/playlist.m3u8"), "Allow scoped playlists");
Expect(InScope("/stream/segment.ts?token=1"), "Allow scoped segments");
foreach (var target in new[] { "http://media.example.test:8443/stream/a", "https://media.example.test/stream/a",
    "https://other.example.test:8443/stream/a", "https://name@media.example.test:8443/stream/a",
    "/stream-extra/a", "/stream/../other/a", "/stream/a%2f..%2fb", "/stream/a%252fb" })
    Expect(!InScope(target), "Refuse target outside the media grant");

var routes = new MediaRoutes<string>(2);
string playlist = routes.Register("playlist");
string stale = routes.Register("old.ts");
Expect(routes.Register("playlist") == playlist, "Reloads reuse a stable playlist route");
string fresh = routes.Register("fresh.ts");
Expect(routes.Find(stale) == null && routes.Find(playlist) == "playlist" && routes.Find(fresh) == "fresh.ts", "Evict the least recent route");
routes.Close();
Expect(routes.Find(playlist) == null, "End of session clears routes");
Refuses<ObjectDisposedException>(() => routes.Register("late.ts"));

var reservation = new TcpListener(IPAddress.Loopback, 0);
reservation.Start();
int port = ((IPEndPoint)reservation.LocalEndpoint).Port;
reservation.Stop();
using (var fixture = new HttpListener())
{
    var upstream = new Uri($"http://127.0.0.1:{port}/");
    fixture.Prefixes.Add(upstream.AbsoluteUri);
    fixture.Start();
    var serverLoop = Task.Run(async () =>
    {
        foreach (string path in new[] { "/stream/live.m3u8", "/stream/live.m3u8", "/stream/segment.ts", "/stream/foreign.m3u8", "/stream/redirect" })
        {
            var request = await fixture.GetContextAsync();
            using var response = request.Response;
            Expect(request.Request.Url?.AbsolutePath == path, "Expected only the granted upstream requests");
            Expect(request.Request.Headers["X-Vela-Test"] == "fixture", "Apply scoped headers");
            if (path.EndsWith("/segment.ts"))
            {
                response.ContentType = "video/mp2t";
                await response.OutputStream.WriteAsync(new byte[FirstFrameWatchdog.ReadyBytes]);
                continue;
            }
            if (path.EndsWith("/redirect"))
            {
                response.Redirect("http://localhost:" + port + "/stream/elsewhere");
                continue;
            }
            response.ContentType = "application/vnd.apple.mpegurl";
            string segment = path.EndsWith("/live.m3u8") ? "segment.ts" : $"http://localhost:{port}/stream/segment.ts";
            await response.OutputStream.WriteAsync(Encoding.UTF8.GetBytes($"#EXTM3U\n#EXT-X-TARGETDURATION:6\n{segment}\n"));
        }
    });
    int written = 0;
    using var proxy = new MediaProxy(upstream, "/stream", new() { ["X-Vela-Test"] = "fixture" },
        count => Interlocked.Add(ref written, count));
    using var browser = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
    var live = proxy.Register("/stream/live.m3u8", null, media: true);
    string first = await browser.GetStringAsync(live);
    Expect(first.Contains("127.0.0.1") && first == await browser.GetStringAsync(live), "Reload the same rewritten HLS routes");
    Expect(written == 0, "Manifests never start the first-frame deadline");
    var segmentUrl = first.Split('\n').Single(line => line.StartsWith("http://"));
    Expect((await browser.GetByteArrayAsync(segmentUrl)).Length == FirstFrameWatchdog.ReadyBytes &&
        written == FirstFrameWatchdog.ReadyBytes, "Count the successfully proxied media payload");
    using var foreign = await browser.GetAsync(proxy.Register("/stream/foreign.m3u8"));
    Expect(foreign.StatusCode == HttpStatusCode.BadGateway, "Refuse a foreign playlist URL");
    using var redirect = await browser.GetAsync(proxy.Register("/stream/redirect"));
    Expect(redirect.StatusCode == HttpStatusCode.BadGateway, "Refuse an out-of-origin redirect");
    await serverLoop.WaitAsync(TimeSpan.FromSeconds(10));
}

const string app = "http://vela.localhost";
var frames = new WebViewPolicy(app);
string player = $"{server}prefix/vela/v0/launch/ticket/player/";
string launch = $"{server}prefix/vela/v0/titles/id/launch";
Expect(frames.AllowsFrame("https://www.youtube-nocookie.com/embed/video"), "Allow the trailer origin");
Expect(!frames.AllowsFrame(player), "Refuse player before launch");
frames.ObserveLaunch(launch, "POST", "https://other.example.test", true);
frames.ObserveLaunch(launch, "POST", app, false);
Expect(!frames.AllowsFrame(player), "Ignore foreign and unauthenticated launch requests");
frames.ObserveLaunch(launch, "POST", app, true);
Expect(frames.AllowsFrame(player), "Allow player from the authenticated launch origin and prefix");
Expect(!frames.AllowsFrame(player.Replace("8443", "443")), "Refuse a redirect outside the origin");
Expect(!frames.AllowsFrame(player.Replace("/player/", "/other/")), "Refuse non-player documents");
frames.Reset();
Expect(!frames.AllowsFrame(player), "Navigation revokes the old document's grant");

Environment.SetEnvironmentVariable("VELA_DEVTOOLS", "1");
#if DEBUG
Expect(HostConfiguration.DevelopmentOverride("VELA_DEVTOOLS") == "1", "Allow overrides in Debug");
#else
Expect(HostConfiguration.DevelopmentOverride("VELA_DEVTOOLS") == null, "Ignore overrides in Release");
#endif
Environment.SetEnvironmentVariable("VELA_DEVTOOLS", null);

if (OperatingSystem.IsWindows())
{
    string directory = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
    try
    {
        var vault = new SecretVault(directory);
        const string key = "vela.viewer-session.server.viewer.profile";
        const string token = "fictional-test-token";
        Expect(vault.Get(key) == "null", "No token before storage");
        vault.Set(key, token);
        Expect(new SecretVault(directory).Get(key) == $"\"{token}\"", "Credential survives reopening the vault");
        var file = Directory.GetFiles(Path.Combine(directory, "secrets")).Single();
        Expect(!File.ReadAllText(file).Contains(token), "File does not reveal plaintext");
        vault.Set(key, "");
        Expect(vault.Get(key) == "\"\"", "An explicit cleared credential survives reopening the vault");
        Refuses<ArgumentException>(() => vault.Set("../outside", token));
    }
    finally
    {
        if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
    }
}

using (var entered = new ManualResetEventSlim())
using (var resumeWorker = new ManualResetEventSlim())
using (var ticked = new ManualResetEventSlim())
using (var closed = new ManualResetEventSlim())
{
    long clock = 0;
    int ticks = 0;
    using var worker = new PlaybackLane(closed.Set, () => Interlocked.Read(ref clock));
    worker.Post(() => { entered.Set(); resumeWorker.Wait(TimeSpan.FromSeconds(5)); });
    try
    {
        Expect(entered.Wait(TimeSpan.FromSeconds(5)), "Playback ran on its worker");
        for (int i = 0; i < 100; i++) worker.Tick(() => { ticks++; ticked.Set(); });
        Expect(!worker.Unresponsive(TimeSpan.FromSeconds(10)), "Only a prolonged native call is unresponsive");
        Interlocked.Exchange(ref clock, 10_000);
        Expect(worker.Unresponsive(TimeSpan.FromSeconds(10)), "A blocked native call is detectable without waiting for it");
        Expect(ticks == 0, "Polling waits behind the command");
    }
    finally { resumeWorker.Set(); }
    Expect(ticked.Wait(TimeSpan.FromSeconds(5)), "Polling resumes after the command");
    worker.Post(() => throw new InvalidOperationException("Test worker failure"));
    Expect(closed.Wait(TimeSpan.FromSeconds(5)), "A fault closes the native player");
    Expect(ticks == 1, "Only one poll was queued while the worker was blocked");
    Expect(worker.Unresponsive(TimeSpan.FromSeconds(10)), "The window can see a failed worker");
}

PlaybackRecoveryChecks.Run();

using (var vod = JsonDocument.Parse("{}"))
using (var channel = JsonDocument.Parse("""{"live":{}}"""))
using (var startOver = JsonDocument.Parse("""{"live":{"mode":"startOver"}}"""))
{
    Expect(LiveTimeline.PendingSeek(vod.RootElement, 90, 90, opening: true) == null,
        "A newly opened stream starts at its own timeline origin without seeking");
    Expect(LiveTimeline.PendingSeek(vod.RootElement, 90, 90, opening: false) == 0,
        "Seeking back to zero on an open stream still works");
    Expect(LiveTimeline.LoadCommand("video", vod.RootElement, 90.173411, 0)
        .SequenceEqual(new[] { "loadfile", "video", "replace", "-1", "start=90.173411" }),
        "Pinning the playing release attaches the held position to the replacement file");
    Expect(LiveTimeline.LoadCommand("video", vod.RootElement, 100, 90).Last() == "start=10",
        "An on-demand replacement starts at the requested position relative to its timeline origin");
    Expect(LiveTimeline.LoadCommand("video", vod.RootElement, 90, 90).Length == 3,
        "An on-demand replacement needs no start option at its timeline origin");
    Expect(LiveTimeline.PendingSeek(vod.RootElement, 90, 0, opening: true) == null,
        "The outgoing file cannot consume an on-demand replacement's pending seek");
    Expect(LiveTimeline.PendingSeek(channel.RootElement, 90, 0, opening: true) == null,
        "A live channel starts at the edge");
    Expect(LiveTimeline.PendingSeek(startOver.RootElement, 90, 0, opening: true) == 90,
        "Start over keeps its requested position");
    Expect(LiveTimeline.LoadCommand("live", startOver.RootElement, 90, 0).Length == 3,
        "Start over waits for its live media before seeking");
}

{
    long clock = 0;
    var watchdog = new FirstFrameWatchdog(() => clock);
    watchdog.MediaWritten(FirstFrameWatchdog.ReadyBytes - 1);
    clock = 70_000;
    Expect(!watchdog.TryFallback(), "Slow delivery does not start the hardware deadline");
    watchdog.MediaWritten(1);
    clock += FirstFrameWatchdog.TimeoutMs - 1;
    watchdog.MediaWritten(100);
    Expect(!watchdog.TryFallback(), "Give the hardware decoder the full time from the first media bytes");
    clock++;
    Expect(watchdog.TryFallback() && !watchdog.TryFallback(), "Replace the timed-out decoder exactly once");

    var presented = new FirstFrameWatchdog(() => clock);
    presented.MediaWritten(FirstFrameWatchdog.ReadyBytes);
    presented.Finished();
    clock += FirstFrameWatchdog.TimeoutMs * 2;
    Expect(!presented.TryFallback(), "A presented or superseded load never falls back");
}

var load = new MpvLoad();
load.Begin(101, "direct");
if (!load.Start(101) || load.Strategy != null) throw new Exception("start-file confirmed a slow URL");
load.Failed();
if (load.Strategy != null) throw new Exception("a failed open reported delivery");

load.Begin(102, "remux");
load.Begin(103, "transcode");
if (load.Start(102) || load.Matches(102)) throw new Exception("retired file events matched the new load");
load.Opened();
if (load.Strategy != null) throw new Exception("a retired file-loaded confirmed the replacement");
if (!load.Start(103) || load.Strategy != null) throw new Exception("replacement was confirmed before file-loaded");
load.Opened();
if (load.Strategy != "transcode") throw new Exception("the loaded replacement did not confirm delivery");
load.Failed();
if (load.Strategy != null) throw new Exception("a failed resume seek retained confirmed delivery");

load.Begin(null, "direct");
load.Start(104);
load.Opened();
if (load.Strategy != null) throw new Exception("a load without a returned ID confirmed delivery");
load.Begin(105, "direct");
load.Start(105);
load.Opened();
load.Clear();
if (load.Strategy != null || load.Started) throw new Exception("stop retained the load");

using var uhd = JsonDocument.Parse("""{"w":3840,"h":2160,"dw":3840,"dh":2160,"rotate":0}""");
using var scope = JsonDocument.Parse("""{"w":852,"h":362,"dw":852,"dh":362}""");
using var anamorphic = JsonDocument.Parse("""{"w":720,"h":576,"dw":1024,"dh":576,"rotate":90}""");
load.Begin(106, "direct");
load.Start(105);
load.Opened();
Expect(load.PresentedVideo(true, uhd.RootElement, "hevc") == null, "Retired entry has no presented size");
load.Start(106);
Expect(load.PresentedVideo(true, uhd.RootElement, "hevc") == null, "StartFile alone has no presented size");
load.Opened();
Expect(load.PresentedVideo(false, uhd.RootElement, "hevc") == null, "FileLoaded without frame has no presented size");
foreach (var (value, width, height) in new[] { (uhd.RootElement, 3840, 2160), (scope.RootElement, 852, 362), (anamorphic.RootElement, 576, 1024) })
{
    var picture = JsonSerializer.SerializeToElement(load.PresentedVideo(true, value, "hevc"));
    Expect(picture.GetProperty("width").GetInt32() == width && picture.GetProperty("height").GetInt32() == height,
        "Presented dimensions follow the current post-filter display raster and rotation");
}
var lastPicture = load.ConfirmedFacts.Video;
var mpvFacts = new { audio = "passthrough", range = "hdr10" };
var displayFacts = new { mode = "hdr" };
load.Facts = mpvFacts;
load.Output = displayFacts;
Expect(lastPicture != null && load.PresentedVideo(false, null, null) == null, "An in-place seek may have no current frame");
Expect(load.ConfirmedFacts == (lastPicture, mpvFacts, displayFacts), "A waiting report keeps the last confirmed picture, mpv, and display facts");
load.Begin(107, "transcode");
Expect(load.ConfirmedFacts == default, "Replacing a source clears the waiting report");
load.Start(107);
load.Opened();
Expect(load.ConfirmedFacts == default, "Opening another file cannot revive old output facts");
load.PresentedVideo(true, scope.RootElement, "h264");
load.Facts = mpvFacts;
load.Output = displayFacts;
load.Failed();
Expect(load.ConfirmedFacts == default, "A failed seek clears the waiting report");
Expect(load.PresentedVideo(true, uhd.RootElement, "hevc") == null, "Failed load has no presented size");
load.Clear();
Expect(load.PresentedVideo(true, uhd.RootElement, "hevc") == null && load.ConfirmedFacts == default,
    "Stopped load has no presented size or output facts");

Console.WriteLine("Windows security and playback checks passed.");

{
    var clockLanding = new LiveTimeline.Landing(348, 724, 725);
    Expect(clockLanding.ClockOrigin(348.125) == 376, "The fMP4 clock can retain the offset within the playlist");
    Expect(clockLanding.ClockOrigin(0.125) == 724, "The opening segment can also start a fresh clock");
    var liveOpeningPlaylist = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n" +
        string.Concat(Enumerable.Range(0, 24).Select(i => $"#EXTINF:10,\nseg-{i}.ts\n"));
    foreach (var (generation, source, first, cursor, recovery, mode, expectedPosition, expectedSegment)
        in new (int, int, bool, int, double?, string, double?, int)[]
    {
        (1, 1, true, 120, null, "adaptive", null, 210),
        (1, 2, true, 120, null, "adaptive", 120, 120),
        (1, 1, false, 120, null, "adaptive", 120, 120),
        (1, 1, true, 120, 1000, "adaptive", 120, 120),
        (2, 1, true, 126, null, "adaptive", 126, 120),
        (2, 1, true, 240, null, "adaptive", null, 210),
        (2, 1, true, 244, null, "adaptive", null, 210),
        (1, 1, true, 0, null, "startOver", 0, 0),
    })
    {
        using var json = JsonSerializer.SerializeToDocument(new
        {
            seekGeneration = generation,
            sourceGeneration = source,
            positionSeconds = cursor,
            timeshiftRecoveryAtMs = recovery,
            live = new { mode, liveEdgeSeconds = 240 },
        });
        var requested = LiveTimeline.RequestedLiveStart(json.RootElement, first);
        Expect(requested == expectedPosition, $"Live cursor for {mode} source {source}, seek {generation} at {cursor}");
        if (mode == "startOver")
        {
            Expect(LiveTimeline.DemuxerOptions(json.RootElement).Last().Value == "live_start_index=0",
                "Start over opens from the EVENT playlist start");
            continue;
        }
        var startup = new LiveTimeline.Startup(json.RootElement.GetProperty("live"), requested);
        startup.Apply(liveOpeningPlaylist, "0", "0");
        Expect(startup.Selected?.SegmentStart == expectedSegment,
            $"Playlist segment for generation {generation} at {cursor}");
    }
}

{
    // Another encoder takes the channel over with its own EXT-X-MAP: mpv plays the first one out, then opens the next.
    const string before = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-MAP:URI=\"/live/init.mp4?t=1\"\n#EXTINF:2.0,\n10.m4s\n#EXTINF:2.0,\n11.m4s\n";
    const string both = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:11\n#EXT-X-MAP:URI=\"/live/init.mp4?t=2\"\n#EXTINF:2.0,\n11.m4s\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI=\"/live/init-2.mp4\"\n#EXTINF:1.0,\n12.m4s\n";
    const string after = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:12\n#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI=\"/live/init-2.mp4\"\n#EXTINF:1.0,\n12.m4s\n#EXTINF:1.0,\n13.m4s\n";
    var encoder = new LiveTimeline.Encoder();
    Expect(encoder.Apply("/live/index.m3u8", before).Playlist == before && !encoder.Ended, "One encoder is served as it is");
    Expect(encoder.Apply("/live/index.m3u8", before.Replace("t=1", "t=9")).Playlist.Contains("11.m4s") && !encoder.Ended, "A new signature is the same encoder");
    var cut = encoder.Apply("/live/index.m3u8", both).Playlist;
    Expect(cut.Contains("11.m4s") && !cut.Contains("12.m4s") && !cut.Contains("init-2") && cut.Contains("#EXT-X-ENDLIST") && encoder.Ended, "The first encoder is played to its end");
    var gone = new LiveTimeline.Encoder();
    gone.Apply("/live/index.m3u8", before);
    var empty = gone.Apply("/live/index.m3u8", after).Playlist;
    Expect(!empty.Contains(".m4s") && empty.Contains("#EXT-X-ENDLIST") && gone.Ended, "A playlist of only the next encoder ends the first");
    var reopened = new LiveTimeline.Encoder();
    var (next, skipped) = reopened.Apply("/live/index.m3u8", both);
    Expect(next.Contains("#EXT-X-MEDIA-SEQUENCE:12") && next.Contains("12.m4s") && !next.Contains("11.m4s") && !next.Contains("ENDLIST") && skipped.SequenceEqual([2.0]) && !reopened.Ended, "Opened again, it starts with the next encoder");
    using var live = JsonDocument.Parse("{}");
    var startup = new LiveTimeline.Startup(live.RootElement, 102);
    startup.Apply(next, "11", "100", skipped);
    Expect(startup.Selected?.SegmentStart == 102, "The next encoder keeps the channel's clock");
    Expect(reopened.Apply("/live/index.m3u8", after).Playlist == after && !reopened.Ended, "The next encoder is followed");
}

{
    // A channel is timeshifted by its current plan: the one it opens with has nothing published yet.
    foreach (var (plan, expected) in new[]
    {
        ("""{"channelId":"c1","live":{"mode":"adaptive"}}""", false),
        ("""{"channelId":"c1","live":{"mode":"adaptive","timeshift":{"maxMinutes":60},"liveEdgeSeconds":56}}""", true),
        ("""{"live":{"mode":"startOver","timeshift":{"maxMinutes":60}}}""", false),
        ("{}", false),
    })
    {
        using var json = JsonDocument.Parse(plan);
        Expect(LiveTimeline.IsTimeshifted(json.RootElement) == expected, $"Timeshifted: {plan}");
    }
    // The live latency follows the segments published, not the ceiling announced.
    static string Playlist(params string[] seconds) => "#EXTM3U\n#EXT-X-TARGETDURATION:5\n" + string.Concat(seconds.Select(s => $"#EXTINF:{s},\na.m4s\n"));
    using var bare = JsonDocument.Parse("{}");
    foreach (var (listing, segment, latency) in new (string, double?, double)[]
    {
        (Playlist("5.000", "1.000", "2.000000000", "2.002000000"), 2.002, 6.006),
        (Playlist("1.000", "2.000"), 2, 6),
        (Playlist("4", "5", "4"), 5, 15),
        (Playlist(), 5, 15),
        ("#EXTM3U\n", null, 6),
    })
    {
        var measured = LiveTimeline.SegmentSeconds(listing);
        Expect(measured == segment && Math.Abs(LiveTimeline.Latency(bare.RootElement, measured) - latency) < 0.001, $"Live latency for {listing}");
    }
}

{
    // A server move of a timeshifted channel lands inside what mpv holds, or reopens the stream.
    var held = new LiveWindow(0, 56, 12, 4, "buffer");
    foreach (var (window, position, wanted, edge, expected, what) in new (LiveWindow?, double, double, double, double?, string)[]
    {
        (held, 34, 58, 58, 44, "Go live after a short pause"),
        (held, 44, 58, 58, 44, "Go live while live"),
        (held, 34, 358, 358, null, "Go live after a pause longer than the buffer"),
        (held, 44, 20, 58, 20, "Rewind inside the buffer"),
        (held with { Start = 30 }, 44, 20, 58, null, "Rewind to before the buffer"),
        (held, 44, 200, 400, null, "Beyond the buffer but not live"),
        (held with { Start = null }, 44, 20, 58, null, "Unknown buffer start"),
        (null, 44, 20, 58, null, "Unknown buffer"),
    })
    {
        using var json = JsonSerializer.SerializeToDocument(new { positionSeconds = wanted, live = new { liveEdgeSeconds = edge } });
        Expect(LiveTimeline.ServerSeekTarget(window, position, json.RootElement) == expected, what);
    }
}
