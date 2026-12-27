using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Vela.Windows;

internal sealed class MainWindow : Form
{
    private WebView2 browser = new() { Dock = DockStyle.Fill };
    // libmpv draws here, behind the transparent WebView, so the page's player chrome lies over the picture.
    private Panel video = new() { Dock = DockStyle.Fill, BackColor = Color.Black, Visible = false };
    private readonly Label status = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter };
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 250 };
    // The bundled UI's own origin. *.localhost is a secure context (WebGPU, WebCodecs) that may still
    // reach plain-HTTP servers on the LAN; every server the viewer adds is cross-origin to it.
    internal const string AppOrigin = "http://vela.localhost";
    private static readonly Uri AppStart = new(AppOrigin + "/vela/");
    private Uri currentAppPage = AppStart;
    private bool recoveringWebView;
    private DateTimeOffset lastWebViewRecovery;
    private DateTimeOffset noticeUntil;
    private readonly string dataPath;
    private readonly WebViewPolicy webPolicy = new(AppOrigin);
    private readonly string windowPath;
    private sealed class PlaybackWorker
    {
        internal Playback? Player;
        internal volatile PlaybackRecovery.Attachment? Attempted;
        internal volatile string? MountId;
        private volatile Playback.Continuation? closedControls;
        // Guarded by the display lock, including publication of a newly constructed player.
        internal bool Retired;
        internal readonly PlaybackLane Lane;
        internal PlaybackWorker() => Lane = new(Close);
        internal Playback? Current => Volatile.Read(ref Player);
        internal Playback.Continuation? Controls => Current?.Controls ?? closedControls;
        internal void BeginOpen(string id, JsonElement props, Playback.Continuation? resume)
        {
            closedControls = resume;
            MountId = id;
            Attempted = PlaybackRecovery.Attachment.Read(props);
        }
        internal void Update(Playback player, JsonElement props)
        {
            // A stop or grant change can also block, so keep the last attachment until a new one starts.
            if (PlaybackRecovery.Attachment.Read(props) is { } next) Attempted = next;
            player.Update(props);
        }
        internal void Close()
        {
            if (Player is not { } player) return;
            try { player.Dispose(); }
            finally
            {
                closedControls = player.Controls;
                Volatile.Write(ref Player, null);
            }
        }
        internal void Post(Action<Playback> work) => Lane.Post(() => { if (Player is { } player) work(player); });
    }
    private PlaybackWorker playbackWorker = new();
    private readonly DisplayMatch displayMatch = new();
    private readonly PlaybackRecovery playbackRecovery = new();
    private (string? MountId, Playback.Continuation? Controls) playbackContinuation;
    private JsonElement playbackProps, captionInsets;
    private Downloads? downloads;
    private CompanionControllers? companionControllers;
    private PlaybackSettings playbackSettings = new();
    private string playerId = "";
    private string? mediaOrigin;
    private string? mediaPrefix;
    private Dictionary<string, string> mediaHeaders = new();
    private bool fullscreen;
    private bool closePrepared;
    private TaskCompletionSource<bool>? preparingClose;
    private Rectangle previousBounds;
    private FormWindowState previousState;

    internal MainWindow(string? smokeOutput = null)
    {
        Text = "Vela";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(9, 11, 14);
        ForeColor = Color.White;
        MinimumSize = new Size(960, 600);
        dataPath = smokeOutput == null ? HostConfiguration.DataPath : Path.GetFullPath(smokeOutput) + "-profile";
        windowPath = Path.Combine(dataPath, "window.txt");
        playbackSettings = PlaybackSettings.Load(dataPath);
        PlaceWindow();
        Controls.Add(browser);
        Controls.Add(video);
        Controls.Add(status);
        status.Text = "Starting Vela…";
        timer.Tick += (_, _) => TickPlayback();
        Shown += async (_, _) => await InitializeAsync(smokeOutput);
        FormClosing += PrepareWindowClose;
        FormClosed += (_, _) =>
        {
            timer.Stop();
            timer.Dispose();
            RetirePlaybackWorker(playbackWorker);
            downloads?.Dispose();
            companionControllers?.Dispose();
            browser.Dispose();
        };
    }

    private void TickPlayback()
    {
        var worker = playbackWorker;
        var opening = worker.MountId == playerId ? worker.Current?.FirstFrame : null;
        var recovery = playbackRecovery.Check(worker.Lane.Unresponsive(PlaybackRecovery.LaneTimeout),
            worker.Attempted, opening, playbackProps);
        switch (recovery)
        {
            case PlaybackRecovery.Recovery.UseSoftwareDecoder:
                AvReport.RecordDecoderFallback(dataPath);
                ReplacePlaybackWorker(worker);
                OpenNativePlayer();
                break;
            case PlaybackRecovery.Recovery.ReplaceLane:
                AvReport.RecordPlaybackLaneFailure(dataPath);
                ReplacePlaybackWorker(worker);
                ApplyPlaybackProps();
                break;
            case PlaybackRecovery.Recovery.Unavailable:
                AvReport.RecordPlaybackLaneFailure(dataPath);
                RetirePlaybackWorker(worker);
                ReportPlaybackUnavailable();
                break;
        }
        if (!playbackRecovery.Unavailable && playerId.Length != 0)
        {
            var current = playbackWorker;
            current.Lane.Tick(() => current.Player?.Tick());
        }
        if (status.Dock == DockStyle.Top && DateTimeOffset.Now >= noticeUntil) status.Visible = false;
    }

    private void ReplacePlaybackWorker(PlaybackWorker worker)
    {
        if (worker.MountId is { } id) playbackContinuation = (id, worker.Controls);
        RetirePlaybackWorker(worker);
        // The old renderer may still own its child window indefinitely.
        var previous = video;
        var wasVisible = previous.Visible;
        previous.Visible = false;
        video = new Panel { Dock = previous.Dock, Bounds = previous.Bounds, BackColor = Color.Black, Visible = wasVisible };
        Controls.Add(video);
        Controls.SetChildIndex(video, Controls.GetChildIndex(previous));
        browser.BringToFront();
        playbackWorker = new();
    }

    private void RetirePlaybackWorker(PlaybackWorker worker)
    {
        lock (displayMatch)
        {
            worker.Retired = true;
            worker.Current?.Abandon();
            displayMatch.Restore();
        }
        worker.Lane.Dispose();
    }

    private async void PrepareWindowClose(object? sender, FormClosingEventArgs e)
    {
        if (closePrepared || browser.CoreWebView2 is not { } page || e.CloseReason != CloseReason.UserClosing)
        {
            SaveWindow();
            return;
        }
        // Disposing WebView2 does not reliably deliver pagehide or keep its
        // requests alive. Wait briefly while the bundled UI closes its sessions.
        e.Cancel = true;
        if (preparingClose != null) return;
        preparingClose = new(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            var dispatched = page.ExecuteScriptAsync("""
                (async () => {
                  const work = [];
                  window.dispatchEvent(new CustomEvent('vela-window-closing', {
                    detail: { waitUntil: promise => work.push(promise) }
                  }));
                  await Promise.allSettled(work);
                  window.chrome.webview.postMessage({ kind: 'window-close-prepared' });
                })();
                """);
            await Task.WhenAll(dispatched, preparingClose.Task).WaitAsync(TimeSpan.FromSeconds(2));
        }
        catch { /* An unresponsive WebView must not prevent closing. */ }
        if (IsDisposed) return;
        closePrepared = true;
        Close();
    }

    private async Task InitializeAsync(string? smokeOutput, Uri? restore = null)
    {
        try
        {
            Directory.CreateDirectory(dataPath);
            HostConfiguration.IgnoreReleaseWebViewOverrides();
            var options = new CoreWebView2EnvironmentOptions();
            if (smokeOutput != null) options.AdditionalBrowserArguments = "--mute-audio";
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(dataPath, "WebView2"), options);
            await browser.EnsureCoreWebView2Async(environment);
            browser.DefaultBackgroundColor = Color.Transparent;
            browser.CoreWebView2.AddHostObjectToScript("velaSecrets", new SecretVault(dataPath));
            await browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(SecretsBridge);
            browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            browser.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
            browser.CoreWebView2.Settings.AreDevToolsEnabled = HostConfiguration.DevelopmentOverride("VELA_DEVTOOLS") == "1";
            // An app, not a browser tab: no page zoom, reload or find keys, swipe history or form autofill.
            browser.CoreWebView2.Settings.IsZoomControlEnabled = false;
            browser.CoreWebView2.Settings.IsPinchZoomEnabled = false;
            browser.CoreWebView2.Settings.IsSwipeNavigationEnabled = false;
            browser.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = false;
            browser.CoreWebView2.Settings.IsPasswordAutosaveEnabled = false;
            browser.CoreWebView2.Settings.IsGeneralAutofillEnabled = false;
            browser.CoreWebView2.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            browser.CoreWebView2.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                OpenExternal(e.Uri);
            };
            browser.CoreWebView2.NavigationStarting += (_, e) =>
            {
                if (Trusted(e.Uri))
                {
                    webPolicy.Reset();
                    return;
                }
                e.Cancel = true;
                OpenExternal(e.Uri);
            };
            browser.CoreWebView2.FrameNavigationStarting += (_, e) => e.Cancel = !webPolicy.AllowsFrame(e.Uri);
            browser.CoreWebView2.WebMessageReceived += Receive;
            browser.CoreWebView2.AddWebResourceRequestedFilter(AppOrigin + "/*", CoreWebView2WebResourceContext.All);
            foreach (var scheme in new[] { "http", "https" })
                browser.CoreWebView2.AddWebResourceRequestedFilter(
                    scheme + "://*/vela/v0/titles/*/launch", CoreWebView2WebResourceContext.Fetch,
                    CoreWebView2WebResourceRequestSourceKinds.Document);
            // Offline downloads live beside the WebView profile (%LOCALAPPDATA%\Vela\vela-downloads, or VELA_DATA_DIR's).
            downloads ??= new Downloads(Path.Combine(dataPath, "vela-downloads"), PostDownloadEvent, PickSaveTarget);
            browser.CoreWebView2.WebResourceRequested += (_, e) =>
            {
                var headers = e.Request.Headers;
                webPolicy.ObserveLaunch(e.Request.Uri, e.Request.Method,
                    headers.Contains("Origin") ? headers.GetHeader("Origin") : "",
                    headers.Contains("Authorization") && headers.GetHeader("Authorization").Length > 0);
                if (downloads?.TryServe(environment, e) != true) BundledUi.Serve(environment, e);
            };
            var installedView = browser;
            browser.CoreWebView2.ContainsFullScreenElementChanged += (sender, _) =>
            {
                if (ReferenceEquals(browser, installedView) && sender is CoreWebView2 view)
                    SetFullscreen(view.ContainsFullScreenElement);
            };
            var browserExited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            environment.BrowserProcessExited += (_, _) => browserExited.TrySetResult();
            browser.CoreWebView2.SourceChanged += (sender, _) =>
            {
                if (ReferenceEquals(browser, installedView) && sender is CoreWebView2 view &&
                    Trusted(view.Source)) currentAppPage = new Uri(view.Source);
            };
            browser.CoreWebView2.ProcessFailed += (_, e) =>
            {
                if (ReferenceEquals(browser, installedView)) HandleWebViewFailure(e, browserExited.Task);
            };
            browser.CoreWebView2.NavigationCompleted += (_, e) =>
            {
                if (!ReferenceEquals(browser, installedView) || e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                if (!e.IsSuccess) ShowError("Vela could not load. Close and reopen it.");
                else if (recoveringWebView)
                {
                    ShowNotice("The web player stopped. Vela returned to the previous page.");
                }
                else status.Visible = false;
                recoveringWebView = false;
            };
            // The bundled page learns it is the standalone Windows app (no implied server) with native playback.
            await browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                $"if (window === window.top && location.origin === {JsonSerializer.Serialize(AppOrigin)}) {{ " +
                "Object.defineProperty(window, '__VELA_DISPLAY_MATCHING__', { value: Object.freeze({version:1}) }); " +
                "Object.defineProperty(window, '__VELA_WINDOWS__', { value: Object.freeze({version:1}) }); " +
                "Object.defineProperty(window, '__VELA_DESKTOP__', { value: Object.freeze({version:1, platform:'windows'}) }); }");
            await browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(WindowKeys);
            await browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(DownloadsBridge);
            await browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(CompanionControllersBridge);
            if (smokeOutput != null)
            {
                browser.CoreWebView2.NavigationCompleted += async (_, e) =>
                {
                    try
                    {
                        if (!e.IsSuccess) throw new InvalidOperationException($"Navigation failed ({e.WebErrorStatus})");
                        await UiSmoke.CaptureAsync(browser.CoreWebView2, environment.BrowserVersionString, smokeOutput);
                    }
                    catch (Exception error) { UiSmoke.Fail(smokeOutput, error); }
                    finally { Close(); }
                };
            }
            browser.Source = restore ?? AppStart;
            timer.Start();
            if (restore == null && smokeOutput == null) _ = Updates.CheckAsync(this);
        }
        catch (Exception error)
        {
            recoveringWebView = false;
            if (smokeOutput == null)
                ShowError(restore == null
                    ? $"Could not start Vela ({error.GetType().Name}). Check that WebView2 is installed."
                    : "Vela could not recover its web player. Close and reopen Vela.");
            else
            {
                UiSmoke.Fail(smokeOutput, error);
                Close();
            }
        }
    }

    private void HandleWebViewFailure(CoreWebView2ProcessFailedEventArgs failure, Task browserExited)
    {
        try
        {
            var log = Path.Combine(dataPath, "webview-failures.log");
            if (File.Exists(log) && new FileInfo(log).Length > 64 * 1024) File.WriteAllText(log, "");
            File.AppendAllText(log, $"{DateTimeOffset.Now:O} {failure.ProcessFailedKind} {failure.Reason} {failure.ExitCode}\n");
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }

        var kind = failure.ProcessFailedKind;
        bool lostInteractiveFrame = kind == CoreWebView2ProcessFailedKind.FrameRenderProcessExited &&
            currentAppPage.AbsolutePath.StartsWith("/vela/play/app/", StringComparison.Ordinal);
        if (!lostInteractiveFrame && kind is not (CoreWebView2ProcessFailedKind.BrowserProcessExited or
            CoreWebView2ProcessFailedKind.RenderProcessExited)) return;
        if (recoveringWebView || IsDisposed || Disposing) return;
        if (DateTimeOffset.Now - lastWebViewRecovery < TimeSpan.FromSeconds(15))
        {
            ShowError("Vela could not recover its web player. Close and reopen Vela.");
            return;
        }

        var destination = WebViewRecovery.Destination(AppStart, currentAppPage.AbsoluteUri);
        bool recreate = kind == CoreWebView2ProcessFailedKind.BrowserProcessExited;
        lastWebViewRecovery = DateTimeOffset.Now;
        recoveringWebView = true;
        ShowError("Recovering Vela…");
        // Leave the WebView2 event before closing its controller or navigating its replacement.
        BeginInvoke(async () =>
        {
            if (IsDisposed || Disposing) return;
            try
            {
                DisposePlayback(clearWebLayer: false);
                companionControllers?.Dispose();
                companionControllers = null;
                if (recreate)
                {
                    Controls.Remove(browser);
                    browser.Dispose();
                    // The environment signals when the failed process has released its profile.
                    await Task.WhenAny(browserExited, Task.Delay(TimeSpan.FromSeconds(3)));
                    if (IsDisposed || Disposing) return;
                    browser = new WebView2 { Dock = DockStyle.Fill };
                    Controls.Add(browser);
                    status.BringToFront();
                    await InitializeAsync(null, destination);
                }
                else browser.CoreWebView2.Navigate(destination.AbsoluteUri);
            }
            catch (Exception)
            {
                recoveringWebView = false;
                ShowError("Vela could not recover its web player. Close and reopen Vela.");
            }
        });
    }

    // A dark title bar in Vela's page colour (Windows 10 20H1 and later; caption colours on Windows 11).
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int on = 1, caption = 0x000E0B09, text = 0x00E9F1F5;
        DwmSetWindowAttribute(Handle, 20, ref on, sizeof(int));
        DwmSetWindowAttribute(Handle, 35, ref caption, sizeof(int));
        DwmSetWindowAttribute(Handle, 36, ref text, sizeof(int));
    }

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    /// <summary>The last window placement, or one that fits the screen's height at 16:10.</summary>
    private void PlaceWindow()
    {
        StartPosition = FormStartPosition.Manual;
        var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1280, 800);
        try
        {
            var parts = File.ReadAllText(windowPath).Split(',').Select(int.Parse).ToArray();
            var saved = new Rectangle(parts[0], parts[1], parts[2], parts[3]);
            if (parts.Length == 5 && Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(saved)))
            {
                Bounds = saved;
                if (parts[4] == 1) WindowState = FormWindowState.Maximized;
                return;
            }
        }
        catch (Exception) { }
        int height = Math.Max(MinimumSize.Height, (int)(area.Height * 0.9));
        int width = Math.Min((int)(area.Width * 0.9), height * 16 / 10);
        Bounds = new Rectangle(area.X + (area.Width - width) / 2, area.Y + (area.Height - height) / 2, width, height);
    }

    private void SaveWindow()
    {
        var state = fullscreen ? previousState : WindowState;
        var bounds = fullscreen ? previousBounds : WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(windowPath)!);
            File.WriteAllText(windowPath, string.Join(',', bounds.X, bounds.Y, bounds.Width, bounds.Height,
                state == FormWindowState.Maximized ? 1 : 0));
        }
        catch (IOException) { }
    }

    private static bool Trusted(string address) => Uri.TryCreate(address, UriKind.Absolute, out var target)
        && target.GetLeftPart(UriPartial.Authority) == AppOrigin
        && (target.AbsolutePath == "/vela" || target.AbsolutePath.StartsWith("/vela/", StringComparison.Ordinal));

    /// <summary>A web link the page opens (plex.tv/link, a server's own site) goes to the system browser.</summary>
    internal static void OpenExternal(string address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var target) || target.Scheme is not ("http" or "https")) return;
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true }); }
        catch (Exception) { }
    }

    private void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!Trusted(e.Source)) return;
        try
        {
            using var document = JsonDocument.Parse(e.WebMessageAsJson);
            var message = document.RootElement;
            string? kind = TextOf(message, "kind");
            if (kind == "window-close-prepared")
            {
                preparingClose?.TrySetResult(true);
                return;
            }
            if (kind == "window-key")
            {
                SetFullscreen(TextOf(message, "key") == "F11" && !fullscreen);
                return;
            }
            if (kind == "companion-controllers-call")
            {
                CallCompanionControllers(message);
                return;
            }
            if (kind == "downloads-call")
            {
                CallDownloads(TextOf(message, "requestId"), TextOf(message, "method"),
                    message.TryGetProperty("args", out var args) ? args.Clone() : default);
                return;
            }
            if (kind == "display-matching-preferences")
            {
                var requestId = TextOf(message, "requestId");
                if (requestId == null) return;
                const string reply = "display-matching-reply";
                try
                {
                    if (message.TryGetProperty("key", out var key))
                    {
                        if (key.ValueKind != JsonValueKind.String || !message.TryGetProperty("enabled", out var enabled) ||
                            enabled.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return;
                        playbackSettings = PlaybackSettings.SetDisplayMatching(dataPath, key.GetString()!, enabled.GetBoolean());
                    }
                    else playbackSettings = PlaybackSettings.Load(dataPath);
                    Post(new { kind = reply, requestId, value = new {
                        matchFrameRate = playbackSettings.MatchFrameRate,
                        matchDynamicRange = playbackSettings.MatchDynamicRange,
                    } });
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or ArgumentException or InvalidOperationException)
                {
                    Post(new { kind = reply, requestId, error = true });
                }
                return;
            }
            if (kind == "playback-display")
            {
                var mode = DisplayMatch.Current(Handle);
                Post(new { kind, requestId = TextOf(message, "requestId"), value =
                    mode?.HdrSupported is bool supported ? new {
                        width = mode.Width, height = mode.Height, hdrSupported = supported, hdrActive = mode.HdrOn,
                        matchDynamicRange = fullscreen && playbackSettings.MatchDynamicRange,
                    } : null });
                return;
            }
            if (kind == "capabilities")
            {
                Post(new { kind, requestId = TextOf(message, "requestId"), value = Capabilities.Value(playbackSettings) });
                return;
            }
            if (kind == "media-access")
            {
                string? origin = TextOf(message, "origin");
                // The selected server may be Ether or one added in the app's server switcher (Jellyfin,
                // Emby, Plex); the message comes from the bundled page, so any web origin is accepted.
                if (origin != null && !(Uri.TryCreate(origin, UriKind.Absolute, out var media)
                    && media.Scheme is ("http" or "https") && media.UserInfo.Length == 0))
                    throw new InvalidOperationException("Invalid media origin");
                mediaOrigin = origin;
                mediaPrefix = TextOf(message, "pathPrefix");
                mediaHeaders = message.TryGetProperty("headers", out var headers)
                    ? JsonSerializer.Deserialize<Dictionary<string, string>>(headers.GetRawText()) ?? new() : new();
                var prefix = mediaPrefix;
                var accessHeaders = mediaHeaders;
                playbackWorker.Post(player => player.SetAccess(origin, prefix, accessHeaders));
                return;
            }
            string? id = TextOf(message, "id");
            if (kind == "dispose" && id == playerId)
            {
                DisposePlayback();
                return;
            }
            if (kind == "caption-insets" && id == playerId && playerId.Length != 0 && !playbackRecovery.Unavailable)
            {
                if (message.TryGetProperty("mpv", out var layout))
                {
                    var insets = captionInsets = layout.Clone();
                    playbackWorker.Post(player => player.SetCaptionInsets(insets));
                }
                return;
            }
            if (kind == "bounds" && id == playerId && playerId.Length != 0 && !playbackRecovery.Unavailable)
            {
                if (message.TryGetProperty("bounds", out var rect)) PlaceVideo(rect);
                return;
            }
            if (kind is not ("mount" or "update") || string.IsNullOrEmpty(id)) return;
            var props = message.GetProperty("props").Clone();
            if (kind == "mount")
            {
                DisposePlayback();
                playerId = id;
                if (playbackRecovery.Unavailable)
                {
                    ReportPlaybackUnavailable();
                    return;
                }
                SetNativeVideoLayer(true);
                // The whole window until the page sends the picture's bounds.
                video.Dock = DockStyle.Fill;
                video.Visible = true;
                browser.BringToFront();
                // Re-read so an edited playback.json applies from the next title on.
                playbackSettings = PlaybackSettings.Load(dataPath);
                playbackProps = props;
                ApplyPlaybackProps(mount: true);
                return;
            }
            if (id != playerId || playbackRecovery.Unavailable) return;
            playbackProps = props;
            ApplyPlaybackProps();
        }
        catch (Exception error)
        {
            Emit("error", new { kind = "source", message = $"Native player could not start ({error.GetType().Name}).",
                recoverable = false });
        }
    }

    private void ApplyPlaybackProps(bool mount = false)
    {
        var props = playbackProps;
        var worker = playbackWorker;
        switch (playbackRecovery.Apply(props, mount))
        {
            case PlaybackRecovery.PropsAction.Open:
                OpenNativePlayer();
                break;
            case PlaybackRecovery.PropsAction.Update:
                worker.Post(player => worker.Update(player, props));
                break;
        }
    }

    private void OpenNativePlayer()
    {
        var worker = playbackWorker;
        var id = playerId;
        var (previousMountId, resume) = playbackContinuation;
        playbackContinuation = default;
        // The web bridge numbers commands independently for each mount.
        if (resume != null && previousMountId != id) resume = resume with { Command = -1 };
        var handle = video.Handle;
        var settings = playbackSettings;
        var localDownloads = downloads;
        var isFullscreen = fullscreen;
        var origin = mediaOrigin;
        var prefix = mediaPrefix;
        var headers = mediaHeaders;
        var props = playbackProps;
        var insets = captionInsets;
        var fallback = playbackRecovery.DecoderFallback;
        worker.Lane.Post(() =>
        {
            try
            {
                worker.BeginOpen(id, props, resume);
                var player = new Playback(handle, (kind, value) => PostPlaybackEvent(worker, id, kind, value), settings,
                    localDownloads, displayMatch, fallback, resume) { Fullscreen = isFullscreen };
                lock (displayMatch)
                {
                    Volatile.Write(ref worker.Player, player);
                    // The lane will dispose the player even when construction outlasts retirement.
                    if (worker.Retired) { player.Abandon(); return; }
                }
                player.SetAccess(origin, prefix, headers);
                if (insets.ValueKind == JsonValueKind.Object) player.SetCaptionInsets(insets);
                worker.Update(player, props);
            }
            catch (Exception error)
            {
                PostPlaybackEvent(worker, id, "error", new { kind = "source",
                    message = $"Native player could not start ({error.GetType().Name}).", recoverable = false });
            }
        });
    }

    private void CallCompanionControllers(JsonElement request)
    {
        string? id = TextOf(request, "id");
        if (id is not { Length: > 0 and <= 24 } || !id.All(char.IsAsciiDigit)) return;
        string? method = TextOf(request, "method");
        var slot = request.TryGetProperty("slot", out var place) && place.ValueKind == JsonValueKind.Number &&
            place.TryGetInt32(out int parsed) ? parsed : -1;
        object? result = null;
        try
        {
            switch (method)
            {
                case "reserve" when slot is >= 2 and <= 4 && request.TryGetProperty("hints", out var hints):
                    companionControllers ??= CompanionControllers.Open(hints, payload =>
                    {
                        if (IsDisposed || Disposing || !IsHandleCreated) return;
                        BeginInvoke(() => { if (!IsDisposed) Post(new { kind = "companion-controllers-input", payload }); });
                    });
                    result = companionControllers?.Reserve(slot);
                    break;
                case "revoke" when companionControllers is not null && slot is >= 2 and <= 4:
                    companionControllers.Revoke(slot);
                    result = true;
                    break;
                case "close":
                    companionControllers?.Dispose();
                    companionControllers = null;
                    break;
            }
        }
        catch (Exception error) when (error is IOException or InvalidOperationException or System.Net.Sockets.SocketException) { }
        Post(new { kind = "companion-controllers-reply", id, result });
    }

    private const string CompanionControllersBridge = """
        if (window === window.top && location.origin === 'http://vela.localhost' && window.chrome?.webview) {
          const webview = window.chrome.webview;
          const pending = new Map();
          const listeners = new Set();
          let sequence = 0;
          webview.addEventListener('message', ({data}) => {
            if (data?.kind === 'companion-controllers-reply') {
              const resolve = pending.get(data.id);
              pending.delete(data.id);
              resolve?.(data.result);
            } else if (data?.kind === 'companion-controllers-input') {
              for (const listener of listeners) listener(data.payload);
            }
          });
          window.__VELA_COMPANION_CONTROLLERS__ = {
            canListen: true,
            call(method, slot, hints) {
              const id = String(++sequence);
              return new Promise(resolve => {
                pending.set(id, resolve);
                webview.postMessage({kind: 'companion-controllers-call', id, method, slot, hints});
                setTimeout(() => {
                  if (pending.delete(id)) resolve(null);
                }, 4000);
              });
            },
            subscribe(listener) {
              listeners.add(listener);
              return () => { listeners.delete(listener); };
            }
          };
        }
        """;

    /// <summary>A bridge call from the trusted page (Receive checked the source): a known method with a
    /// well-formed request id; Downloads validates every argument. Replies carry a message, never a URL.</summary>
    private async void CallDownloads(string? requestId, string? method, JsonElement args)
    {
        if (requestId is not { Length: > 0 and <= 64 } || !requestId.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_')) return;
        if (downloads == null || method == null || !Downloads.Methods.Contains(method))
        {
            Post(new { kind = "downloads-reply", requestId, ok = false, error = "Unknown downloads method" });
            return;
        }
        object reply;
        try { reply = new { kind = "downloads-reply", requestId, ok = true, value = await downloads.Call(method, args) }; }
        catch (Exception error) when (error is ArgumentException or InvalidOperationException)
        {
            reply = new { kind = "downloads-reply", requestId, ok = false, error = error.Message };
        }
        catch (Exception error)
        {
            reply = new { kind = "downloads-reply", requestId, ok = false, error = $"Downloads request failed ({error.GetType().Name})" };
        }
        if (!IsDisposed) Post(reply);
    }

    /// <summary>Transfer events arrive on worker threads; the WebView takes messages on the UI thread.</summary>
    private void PostDownloadEvent(Dictionary<string, object?> value)
    {
        if (IsDisposed || Disposing || !IsHandleCreated) return;
        try { BeginInvoke(() => { if (!IsDisposed) Post(new { kind = "downloads-event", @event = value }); }); }
        catch (InvalidOperationException) { }
    }

    /// <summary>Save a copy…: the viewer picks where; null when they cancel.</summary>
    private Task<string?> PickSaveTarget(string suggested, string extension)
    {
        var picked = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        BeginInvoke(() =>
        {
            try
            {
                using var dialog = new SaveFileDialog
                {
                    Title = "Save a copy", FileName = suggested, DefaultExt = extension, AddExtension = true, OverwritePrompt = true,
                    Filter = $"Video (*.{extension})|*.{extension}|All files (*.*)|*.*",
                    InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.MyVideos),
                };
                picked.TrySetResult(dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileName : null);
            }
            catch (Exception) { picked.TrySetResult(null); }
        });
        return picked.Task;
    }

    private void Emit(string kind, object value)
    {
        if (IsDisposed) return;
        Post(new { kind = "event", id = playerId, @event = kind, value });
    }

    private void PostPlaybackEvent(PlaybackWorker worker, string id, string kind, object value)
    {
        if (!IsHandleCreated || IsDisposed || Disposing) return;
        try
        {
            BeginInvoke(() =>
            {
                if (!IsDisposed && !Disposing && !playbackRecovery.Unavailable && playbackWorker == worker && playerId == id) Emit(kind, value);
            });
        }
        catch (InvalidOperationException) { }
    }

    private void ReportPlaybackUnavailable()
    {
        const string message = "The native player stopped responding. Close and reopen Vela to play again.";
        video.Visible = false;
        SetNativeVideoLayer(false);
        // The page can replace the session before receiving its scoped error.
        ShowNotice(message);
        if (playerId.Length != 0) Emit("error", new { kind = "action", message, recoverable = false });
    }

    private void Post(object value)
    {
        if (browser.CoreWebView2 != null && Trusted(browser.Source?.ToString() ?? ""))
            browser.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(value));
    }

    /// <summary>The picture's rectangle in CSS pixels of the WebView (it moves into the Up Next inset). The
    /// panel follows it, as the macOS and Linux shells do, so libmpv scales the whole frame into it.</summary>
    private void PlaceVideo(JsonElement rect)
    {
        double Number(string name) => rect.ValueKind == JsonValueKind.Object && rect.TryGetProperty(name, out var value)
            && value.ValueKind == JsonValueKind.Number ? value.GetDouble() : double.NaN;
        double x = Number("x"), y = Number("y"), width = Number("width"), height = Number("height"), scale = Number("scaleFactor");
        if (!new[] { x, y, width, height, scale }.All(double.IsFinite) || width < 0 || height < 0 || scale <= 0) return;
        // Edges are rounded, not position and size, so the panel meets the inset's edges without a seam.
        int Pixel(double css) => (int)Math.Floor(css * scale + 0.5);
        video.Dock = DockStyle.None;
        video.Bounds = Rectangle.FromLTRB(browser.Left + Pixel(x), browser.Top + Pixel(y), browser.Left + Pixel(x + width), browser.Top + Pixel(y + height));
        video.Visible = video.Width > 0 && video.Height > 0;
    }

    private void DisposePlayback(bool clearWebLayer = true)
    {
        var worker = playbackWorker;
        worker.Current?.FirstFrame?.Watchdog.Finished();
        worker.Lane.Post(worker.Close);
        playerId = "";
        playbackProps = captionInsets = default;
        video.Visible = false;
        if (clearWebLayer) SetNativeVideoLayer(false);
    }

    private void SetNativeVideoLayer(bool active)
    {
        if (browser.CoreWebView2 != null)
            _ = browser.CoreWebView2.ExecuteScriptAsync($"({NativeVideoLayer})({(active ? "true" : "false")})");
    }

    // The bundled Windows bridge clears backgrounds, but the navigator also keeps previous
    // screens mounted. Hide only siblings above the watch stage, preserving its player controls.
    private const string NativeVideoLayer = """
        active => {
          window.__velaRestoreVideoLayer?.();
          delete window.__velaRestoreVideoLayer;
          if (!active) return;
          const stage = document.querySelector('[data-testid="watch-stage"]');
          if (!stage) return;
          const saved = [];
          for (let node = stage; node && node !== document.body; node = node.parentElement) {
            for (const sibling of node.parentElement?.children || []) {
              if (sibling === node || !(sibling instanceof HTMLElement)) continue;
              const style = sibling.style;
              saved.push([style, style.getPropertyValue('visibility'), style.getPropertyPriority('visibility')]);
              style.setProperty('visibility', 'hidden', 'important');
            }
          }
          window.__velaRestoreVideoLayer = () => {
            for (const [style, value, priority] of saved) {
              if (value) style.setProperty('visibility', value, priority);
              else style.removeProperty('visibility');
            }
          };
        }
        """;

    private const string SecretsBridge = """
        if (window === window.top && location.origin === 'http://vela.localhost') {
          const vault = window.chrome.webview.hostObjects.sync.velaSecrets;
          Object.defineProperty(window, '__VELA_SECRETS__', {
            value: Object.freeze({
              version: 1,
              get: key => JSON.parse(vault.Get(key)),
              set: (key, value) => { vault.Set(key, value); },
            }),
          });
        }
        """;

    // The page's DownloadsPort (apps/vela/src/data/downloads-shell.ts, "Desktop bridge (version 1)" in
    // docs/downloads.md) over WebView2 messages: calls carry a request id the reply echoes, transfer
    // events arrive as downloads-event. Installed only in the app's own top-level document.
    private const string DownloadsBridge = """
        if (window === window.top && location.origin === 'http://vela.localhost' && window.chrome && window.chrome.webview) {
          const webview = window.chrome.webview;
          const methods = ['readSnapshot', 'writeSnapshot', 'freeBytes', 'startTransfer', 'pauseTransfer', 'resumeTransfer',
            'removeTitle', 'removeViewer', 'removeServer', 'reveal', 'exportCopy'];
          const pending = new Map();
          const listeners = new Set();
          let sequence = 0;
          webview.addEventListener('message', e => {
            const message = e.data;
            if (!message || typeof message !== 'object') return;
            if (message.kind === 'downloads-reply') {
              const waiting = pending.get(message.requestId);
              if (!waiting) return;
              pending.delete(message.requestId);
              if (message.ok === true) waiting.resolve(message.value);
              else waiting.reject(new Error(typeof message.error === 'string' ? message.error : 'Downloads request failed'));
            } else if (message.kind === 'downloads-event' && message.event && typeof message.event === 'object') {
              for (const listener of Array.from(listeners)) {
                try { listener(message.event); } catch (error) { setTimeout(() => { throw error; }); }
              }
            }
          });
          const call = (method, ...args) => new Promise((resolve, reject) => {
            if (!methods.includes(method)) { reject(new Error('Unknown downloads method')); return; }
            const requestId = 'downloads-' + (++sequence);
            pending.set(requestId, { resolve, reject });
            try { webview.postMessage({ kind: 'downloads-call', requestId, method, args }); }
            catch (error) { pending.delete(requestId); reject(new Error('Downloads are unavailable')); }
          });
          const subscribe = listener => {
            if (typeof listener !== 'function') return () => {};
            listeners.add(listener);
            return () => { listeners.delete(listener); };
          };
          Object.defineProperty(window, '__VELA_DOWNLOADS__', {
            value: Object.freeze({ version: 1, base: 'http://vela.localhost/vela-downloads/', call, subscribe }),
          });
        }
        """;

    // F11 fills the screen anywhere in the app; Escape leaves it before the page sees it. Fullscreen
    // the page asked for (the player's button or F) is left through the page so it hears the change.
    private const string WindowKeys = """
        if (window === window.top && window.chrome && window.chrome.webview) {
          let full = false;
          window.chrome.webview.addEventListener('message', e => {
            if (e.data && e.data.kind === 'window-fullscreen') full = e.data.value === true;
          });
          window.addEventListener('keydown', e => {
            if (e.key !== 'F11' && !(e.key === 'Escape' && (full || document.fullscreenElement))) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (e.repeat) return;
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            else window.chrome.webview.postMessage({ kind: 'window-key', key: e.key });
          }, true);
        }
        """;

    private void SetFullscreen(bool on)
    {
        if (on == fullscreen) return;
        if (on)
        {
            previousBounds = Bounds;
            previousState = WindowState;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = Screen.FromControl(this).Bounds;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            Bounds = previousBounds;
            WindowState = previousState;
        }
        fullscreen = on;
        lock (displayMatch) displayMatch.SetFullscreen(on);
        playbackWorker.Post(player => player.Fullscreen = on);
        Post(new { kind = "window-fullscreen", value = on });
    }

    private void ShowError(string message)
    {
        status.Text = message;
        status.Dock = DockStyle.Fill;
        status.Visible = true;
        status.BringToFront();
    }

    private void ShowNotice(string message)
    {
        status.Text = message;
        status.Height = 36;
        status.Dock = DockStyle.Top;
        status.Visible = true;
        status.BringToFront();
        noticeUntil = DateTimeOffset.Now.AddSeconds(8);
    }

    private static string? TextOf(JsonElement element, string name) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
