// The Expo module: VelaPlayer.setMediaAccess and the VelaPlayerView view (packages/player-api).
import AVFoundation
import AVKit
import ExpoModulesCore
import Foundation
import UIKit

#if os(iOS)
public final class VelaDownloadsAppDelegateSubscriber: ExpoAppDelegateSubscriber {
    public func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        OfflineDownloads.shared.handleEventsForBackgroundURLSession(identifier: identifier, completionHandler: completionHandler)
    }
}
#else
// expo-module.config.json registers this subscriber for every Apple platform; tvOS has no
// offline downloads, so it subscribes to nothing there.
public final class VelaDownloadsAppDelegateSubscriber: ExpoAppDelegateSubscriber {}
#endif

// Opt-in UI timing for device benchmarks. No display link exists in normal builds.
private final class UIFrameTiming: NSObject {
    static let shared = UIFrameTiming()
    private var link: CADisplayLink?
    private var previous: CFTimeInterval = 0
    private var intervals: [Double] = []
    private var missed = 0

    func sample(_ enabled: Bool) -> [String: Any] {
        if !enabled {
            link?.invalidate()
            link = nil
            previous = 0
        } else if link == nil {
            let next = CADisplayLink(target: self, selector: #selector(tick(_:)))
            next.add(to: .main, forMode: .common)
            link = next
        }
        let sorted = intervals.sorted()
        let result: [String: Any] = ["frames": sorted.count,
            "p95": sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))],
            "max": sorted.last ?? 0, "missed": missed]
        intervals.removeAll(keepingCapacity: true)
        missed = 0
        return result
    }

    @objc private func tick(_ sender: CADisplayLink) {
        if previous > 0, intervals.count < 12000 {
            let elapsed = sender.timestamp - previous
            intervals.append(elapsed * 1000)
            let expected = max(0.001, sender.targetTimestamp - sender.timestamp)
            missed += max(0, Int((elapsed / expected).rounded()) - 1)
        }
        previous = sender.timestamp
    }
}

@MainActor
private final class DiscSounds {
    static let shared = DiscSounds()
    private struct Cue {
        let player: AVQueuePlayer
        let looper: AVPlayerLooper?
        let end: NSObjectProtocol?
    }
    private var active: [Int: Cue] = [:]

    func start(id: Int, source: String, loop: Bool) {
        guard let url = URL(string: source), ["http", "https"].contains(url.scheme ?? ""),
              url.host != nil, url.user == nil, url.password == nil else { return }
        if active.count >= 8, let oldest = active.keys.min() { stop(id: oldest) }
        let player = AVQueuePlayer()
        let item = AVPlayerItem(url: url)
        let looper = loop ? AVPlayerLooper(player: player, templateItem: item) : nil
        var end: NSObjectProtocol?
        if !loop {
            player.insert(item, after: nil)
            end = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.stop(id: id) }
            }
        }
        active[id] = Cue(player: player, looper: looper, end: end)
        player.play()
    }

    func stop(id: Int) {
        guard let cue = active.removeValue(forKey: id) else { return }
        if let end = cue.end { NotificationCenter.default.removeObserver(end) }
        cue.looper?.disableLooping()
        cue.player.pause()
        cue.player.removeAllItems()
    }
}

public final class VelaPlayerModule: Module {
    private var displayObservers: [NSObjectProtocol] = []
    #if os(tvOS)
    private var focusMoveObserver: NSObjectProtocol?

    /// The press fact stream stopped (its last listener went, or this module was destroyed): if this module
    /// set the emitter, it goes and every claim generation retires.
    private func emitterGone() {
        let owner = ObjectIdentifier(self)
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                guard TVPressScope.emitOwner == owner else { return }
                TVPressScope.emitOwner = nil
                TVPressScope.emit = nil
                TVClaimLedger.shared.emitterGone()
            }
        }
    }

    private func stopObservingFocusMoves() {
        if let observer = focusMoveObserver { NotificationCenter.default.removeObserver(observer) }
        focusMoveObserver = nil
    }
    #endif

    private var upscalingObserver: NSObjectProtocol?
    private func observeUpscaling() {
        stopObservingUpscaling()
        upscalingObserver = NotificationCenter.default.addObserver(
            forName: VideoUpscaling.changed, object: nil, queue: .main
        ) { [weak self] _ in self?.sendEvent("onVideoUpscalingChanged", [:]) }
    }

    private func stopObservingUpscaling() {
        if let upscalingObserver { NotificationCenter.default.removeObserver(upscalingObserver) }
        upscalingObserver = nil
    }

    private func stopObservingDisplay() {
        displayObservers.forEach(NotificationCenter.default.removeObserver)
        displayObservers.removeAll()
    }

    private func observeDisplay() {
        stopObservingDisplay()
        var notifications: [Notification.Name] = [
            AVPlayer.eligibleForHDRPlaybackDidChangeNotification, UIApplication.didBecomeActiveNotification,
        ]
        #if os(tvOS)
        notifications += [
            UIWindow.didBecomeKeyNotification, .AVPlayerAvailableHDRModesDidChange,
            .AVDisplayManagerModeSwitchEnd, .AVDisplayManagerModeSwitchSettingsChanged,
            UIScreen.modeDidChangeNotification, TVHDROutput.refusalChanged,
        ]
        #endif
        displayObservers = notifications.map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
                #if os(tvOS)
                if notification.name == .AVDisplayManagerModeSwitchEnd ||
                    notification.name == .AVDisplayManagerModeSwitchSettingsChanged ||
                    notification.name == UIScreen.modeDidChangeNotification {
                    MainActor.assumeIsolated { TVHDROutput.changed() }
                }
                #endif
                self?.sendEvent("onCapabilitiesChanged", [:])
            }
        }
    }

    /// The audio player, reporting to this module's JavaScript.
    @MainActor
    private func audio() -> AudioPlayback {
        let audio = AudioPlayback.shared
        audio.emit = { [weak self] body in self?.sendEvent("onAudio", body) }
        return audio
    }

    private func downloads() -> OfflineDownloads {
        let manager = OfflineDownloads.shared
        manager.emit = { [weak self] body in self?.sendEvent("onDownload", body) }
        return manager
    }

    public func definition() -> ModuleDefinition {
        Name("VelaPlayer")
        Constant("liveScrubSeek") { false }

        AsyncFunction("sampleUIFrames") { (enabled: Bool) -> [String: Any] in
            let result = UIFrameTiming.shared.sample(enabled)
            if enabled, let data = try? JSONSerialization.data(withJSONObject: result), let json = String(data: data, encoding: .utf8) { print("[vela-guide-ui] \(json)") }
            return result
        }.runOnQueue(.main)

        OnCreate {
            TVTextFields.install()
            // Segments a killed session left in tmp (AetherEngine holds a lock on every live one).
            let swept = PlaybackCacheBudget.removeStaleSessions()
            if swept > 0 { print("[vela-aether-cache] launch swept=\(swept)") }
            #if os(iOS)
            _ = self.downloads()
            #endif
        }

        // The app takes the remote's play/pause for itself (an alert toast's action) until released.
        // onAudio: the audio player's status and the system's media commands (AudioPlayback).
        // onNetwork: the network path connection or metering changed.
        // onDownload: background transfer progress, completion and failure (OfflineDownloads).
        Events("onClaimedPlayPause", "onAudio", "onNetwork", "onDownload", "onCapabilitiesChanged", "onFocusMove", "onVideoUpscalingChanged", "onPressFact")
        #if os(tvOS)
        // "AppleTV5,3": a server tells an Apple TV HD from a 4K by it.
        Constant("deviceModel") { () -> String in
            #if targetEnvironment(simulator)
            return ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? ""
            #else
            var system = utsname()
            uname(&system)
            return withUnsafePointer(to: &system.machine) {
                $0.withMemoryRebound(to: CChar.self, capacity: Int(_SYS_NAMELEN)) { String(cString: $0) }
            }
            #endif
        }
        Constant("reportsPressFocus") {
            NotificationCenter.default.responds(to: NSSelectorFromString(
                "postNavigationPressEventWithType:keyAction:tag:target:focusEnvironment:"
            ))
        }
        Constant("reportsFocusMoves") { true }
        OnStartObserving("onFocusMove") {
            self.stopObservingFocusMoves()
            self.focusMoveObserver = TVFocusMoves.observe { [weak self] move in
                self?.sendEvent("onFocusMove", move)
            }
        }
        OnStopObserving("onFocusMove") { self.stopObservingFocusMoves() }
        // Each phase of every remote press that began inside a player's press scope (TVPressScope), with
        // that scope's token.
        OnStartObserving("onPressFact") {
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    TVPressScope.emitOwner = ObjectIdentifier(self)
                    TVPressScope.emit = { [weak self] fact in self?.sendEvent("onPressFact", fact.body) }
                    // Arming requests that came before the emitter are answered now.
                    TVClaimLedger.shared.retryWaiting()
                }
            }
        }
        OnStopObserving("onPressFact") { self.emitterGone() }
        // Menu presses the watch screen's player owns (TVPressClaim.swift): arm a generation for a player's
        // press scope (answered on onPressFact with `armed` or `unarmed`) and disarm it (answered `disarmed`).
        AsyncFunction("armPressClaims") { (scope: String, request: Int) in
            MainActor.assumeIsolated { TVClaimLedger.shared.arm(scope, request: request) }
        }.runOnQueue(.main)
        // Left and Right in the Back hand-off (TVArrowClaim): whether a Back on this scope's player hands focus
        // to the picture with this identifier (empty: it does not).
        AsyncFunction("arrowHandOff") { (scope: String, picture: String) in
            MainActor.assumeIsolated { TVArrowClaim.shared.eligible(scope, picture: picture.isEmpty ? nil : picture) }
        }.runOnQueue(.main)
        // The shared code ended the hand-off this owned Menu press (generation, id) opened: its window closes.
        AsyncFunction("arrowResolved") { (scope: String, claim: Int, id: Int) in
            MainActor.assumeIsolated { TVArrowClaim.shared.resolved(scope: scope, generation: claim, id: id) }
        }.runOnQueue(.main)
        AsyncFunction("disarmPressClaims") { (scope: String, request: Int) in
            MainActor.assumeIsolated { TVClaimLedger.shared.disarm(scope, request: request) }
        }.runOnQueue(.main)
        // A player control's focus, looked up inside the press scope with that token and declined while a
        // press that began inside that scope is down (TVPressScope.requestFocus): "granted" or "declined";
        // rejects when the control is not mounted there.
        AsyncFunction("requestFocus") { (target: String, scope: String?) throws -> String in
            try MainActor.assumeIsolated { try TVPressScope.requestFocus(target, scope: scope) }
        }.runOnQueue(.main)
        AsyncFunction("borrowFocus") { (ids: String) in
            MainActor.assumeIsolated { TVFocusLoan.borrow(ids) }
        }.runOnQueue(.main)
        AsyncFunction("reviveFocus") {
            MainActor.assumeIsolated { TVFocusLoan.giveBack() }
        }.runOnQueue(.main)
        // Lab builds with the remote trace on (TVRemoteTrace); never called otherwise.
        AsyncFunction("traceRemote") {
            MainActor.assumeIsolated { TVRemoteTrace.install() }
        }.runOnQueue(.main)
        Function("remoteTraceClock") { () -> Double in TVRemoteTrace.now() }
        #endif
        OnStartObserving("onCapabilitiesChanged") { self.observeDisplay() }
        OnStopObserving("onCapabilitiesChanged") { self.stopObservingDisplay() }
        OnStartObserving("onVideoUpscalingChanged") { self.observeUpscaling() }
        OnStopObserving("onVideoUpscalingChanged") { self.stopObservingUpscaling() }
        OnDestroy {
            self.stopObservingUpscaling()
            self.stopObservingDisplay()
            #if os(tvOS)
            // A destroyed module (a reload) cannot leave the claim owning Menu presses with nobody listening.
            self.emitterGone()
            self.stopObservingFocusMoves()
            #endif
        }
        Function("networkMetered") { [weak self] () -> Bool in
            let path = NetworkPath.shared
            path.changed = { metered, connected in
                self?.sendEvent("onNetwork", ["metered": metered, "connected": connected])
            }
            return path.metered
        }
        AsyncFunction("claimPlayPause") { [weak self] (claimed: Bool) in
            MainActor.assumeIsolated {
                SystemMediaControls.shared.playPauseClaim = claimed ? { self?.sendEvent("onClaimedPlayPause", [:]) } : nil
            }
        }.runOnQueue(.main)

        AsyncFunction("startDiscSound") { (id: Int, url: String, loop: Bool) in
            MainActor.assumeIsolated { DiscSounds.shared.start(id: id, source: url, loop: loop) }
        }.runOnQueue(.main)
        AsyncFunction("stopDiscSound") { (id: Int) in
            MainActor.assumeIsolated { DiscSounds.shared.stop(id: id) }
        }.runOnQueue(.main)

        // Music, audiobooks and podcasts: one AVPlayer for the app (modules/vela-player/src/audio.ts).
        AsyncFunction("audioLoad") { [weak self] (request: [String: Any]) in
            MainActor.assumeIsolated {
                let audio = self?.audio() ?? AudioPlayback.shared
                let id = (request["id"] as? NSNumber)?.intValue ?? 0
                let access = (request["access"] as? [String: Any]).flatMap { try? VelaMediaAuth($0) }
                guard let text = request["url"] as? String, let url = URL(string: text), url.scheme == "http" || url.scheme == "https" else {
                    audio.emit?(["id": id, "type": "status", "state": "failed", "position": 0, "duration": 0, "error": "This item has no playable audio"])
                    return
                }
                audio.load(id: id, url: url, access: access, start: (request["start"] as? NSNumber)?.doubleValue ?? 0,
                           rate: (request["rate"] as? NSNumber)?.doubleValue ?? 1)
            }
        }.runOnQueue(.main)
        AsyncFunction("audioPreload") { [weak self] (request: [String: Any]?) in
            MainActor.assumeIsolated {
                let audio = self?.audio() ?? AudioPlayback.shared
                let url = (request?["url"] as? String).flatMap(URL.init(string:)).flatMap { $0.scheme == "http" || $0.scheme == "https" ? $0 : nil }
                // AutoMix: `crossfade = { seconds, at }` (docs/sound.md); without it the join is gapless.
                let fade = (request?["crossfade"] as? [String: Any]).flatMap { fade -> (seconds: Double, at: Double)? in
                    guard let seconds = (fade["seconds"] as? NSNumber)?.doubleValue, let at = (fade["at"] as? NSNumber)?.doubleValue,
                          seconds.isFinite, at.isFinite else { return nil }
                    return (seconds, at)
                }
                audio.preload(id: (request?["id"] as? NSNumber)?.intValue, url: url,
                              access: (request?["access"] as? [String: Any]).flatMap { try? VelaMediaAuth($0) },
                              start: (request?["start"] as? NSNumber)?.doubleValue ?? 0,
                              gain: (request?["gain"] as? NSNumber)?.doubleValue ?? 1, crossfade: fade)
            }
        }.runOnQueue(.main)
        // Levelling and the EQ: the playing item's gain (linear) and the EQ for every item (null: none).
        AsyncFunction("audioSound") { [weak self] (sound: [String: Any]) in
            MainActor.assumeIsolated {
                let audio = self?.audio() ?? AudioPlayback.shared
                let eq = (sound["eq"] as? [String: Any]).map { eq in
                    SoundEQ(preGainDb: (eq["preGainDb"] as? NSNumber)?.doubleValue ?? 0,
                            filters: (eq["filters"] as? [[String: Any]] ?? []).compactMap { filter -> SoundFilter? in
                                let kinds: [String: SoundFilter.Kind] = ["lowshelf": .lowshelf, "peaking": .peaking, "highshelf": .highshelf]
                                guard let kind = (filter["type"] as? String).flatMap({ kinds[$0] }),
                                      let frequency = (filter["frequency"] as? NSNumber)?.doubleValue else { return nil }
                                return SoundFilter(kind: kind, frequency: frequency, q: (filter["q"] as? NSNumber)?.doubleValue ?? 2.0.squareRoot(),
                                                   gainDb: (filter["gainDb"] as? NSNumber)?.doubleValue ?? 0)
                            })
                }
                audio.setSound(gain: (sound["gain"] as? NSNumber)?.doubleValue ?? 1, eq: eq)
            }
        }.runOnQueue(.main)
        // Debug builds: capture every tap's processed output to `path` (.f32 + .json) and silence the
        // output for the rest of the process; null writes the capture. Release builds ignore it.
        AsyncFunction("audioCapture") { [weak self] (path: String?) in
            MainActor.assumeIsolated { (self?.audio() ?? AudioPlayback.shared).capture(path: path) }
        }.runOnQueue(.main)
        AsyncFunction("audioPlay") { [weak self] in
            MainActor.assumeIsolated { (self?.audio() ?? AudioPlayback.shared).play() }
        }.runOnQueue(.main)
        AsyncFunction("audioPause") { [weak self] in
            MainActor.assumeIsolated { (self?.audio() ?? AudioPlayback.shared).pause() }
        }.runOnQueue(.main)
        AsyncFunction("audioSeek") { [weak self] (seconds: Double) in
            MainActor.assumeIsolated { (self?.audio() ?? AudioPlayback.shared).seek(seconds) }
        }.runOnQueue(.main)
        AsyncFunction("audioSetRate") { [weak self] (rate: Double) in
            MainActor.assumeIsolated { (self?.audio() ?? AudioPlayback.shared).setRate(rate) }
        }.runOnQueue(.main)
        AsyncFunction("audioUnload") { [weak self] in
            MainActor.assumeIsolated { (self?.audio() ?? AudioPlayback.shared).unload() }
        }.runOnQueue(.main)
        AsyncFunction("audioNowPlaying") { [weak self] (info: [String: Any]?) in
            MainActor.assumeIsolated {
                let audio = self?.audio() ?? AudioPlayback.shared
                guard let info else {
                    audio.setNowPlaying(nil)
                    return
                }
                let artwork = (info["artwork"] as? String).flatMap { $0.isEmpty ? nil : URL(string: $0) }
                audio.setNowPlaying(.init(title: info["title"] as? String ?? "", artist: info["artist"] as? String ?? "",
                                          album: info["album"] as? String ?? "", artwork: artwork, spoken: info["spoken"] as? Bool ?? false))
            }
        }.runOnQueue(.main)

        // Offline original-file downloads on iPhone and iPad (OfflineDownloads).
        Function("downloadsBaseDirectoryUrl") { [weak self] () -> String in
            (self?.downloads() ?? OfflineDownloads.shared).baseDirectoryUrl()
        }
        AsyncFunction("downloadsFreeBytes") { [weak self] () -> Double? in
            (self?.downloads() ?? OfflineDownloads.shared).freeBytes().map(Double.init)
        }
        AsyncFunction("downloadsReadSnapshot") { [weak self] () -> [String: Any] in
            (self?.downloads() ?? OfflineDownloads.shared).readSnapshot()
        }
        AsyncFunction("downloadsWriteSnapshot") { [weak self] (snapshot: [String: Any]) in
            try (self?.downloads() ?? OfflineDownloads.shared).writeSnapshot(snapshot)
        }
        AsyncFunction("downloadsStartTransfer") { [weak self] (request: [String: Any]) in
            try (self?.downloads() ?? OfflineDownloads.shared).startTransfer(request)
        }
        AsyncFunction("downloadsResumeTransfer") { [weak self] (request: [String: Any]) in
            try (self?.downloads() ?? OfflineDownloads.shared).resumeTransfer(request)
        }
        AsyncFunction("downloadsPauseTransfer") { [weak self] (serverId: String, viewerId: String, titleId: String) in
            (self?.downloads() ?? OfflineDownloads.shared).pauseTransfer(serverId: serverId, viewerId: viewerId, titleId: titleId)
        }
        AsyncFunction("downloadsRemoveTitle") { [weak self] (serverId: String, viewerId: String, titleId: String) in
            (self?.downloads() ?? OfflineDownloads.shared).removeTitle(serverId: serverId, viewerId: viewerId, titleId: titleId)
        }
        AsyncFunction("downloadsRemoveViewer") { [weak self] (serverId: String, viewerId: String) in
            (self?.downloads() ?? OfflineDownloads.shared).removeViewer(serverId: serverId, viewerId: viewerId)
        }
        AsyncFunction("downloadsRemoveServer") { [weak self] (serverId: String) in
            (self?.downloads() ?? OfflineDownloads.shared).removeServer(serverId: serverId)
        }

        AsyncFunction("automaticPictureInPicturePreference") { (enabled: Bool?) -> Bool? in
            MainActor.assumeIsolated { PictureInPicture.preference(enabled) }
        }.runOnQueue(.main)

        AsyncFunction("videoUpscalingPreference") { (enabled: Bool?) -> Bool? in
            MainActor.assumeIsolated {
                guard VideoUpscaling.availableOnDevice else { return nil }
                if let enabled {
                    var preferences = PlaybackPreferences.current
                    preferences.aiUpscaling = enabled
                    PlaybackPreferences.current = preferences
                    NotificationCenter.default.post(name: VideoUpscaling.changed, object: nil)
                }
                return PlaybackPreferences.current.aiUpscaling
            }
        }.runOnQueue(.main)

        // What this device plays (VideoToolbox's hardware decoders, AetherEngine's audio and subtitles).
        AsyncFunction("capabilities") { () -> [String: Any] in
            MainActor.assumeIsolated { PlayerCapabilities.probe() }
        }.runOnQueue(.main)
        #if os(tvOS)
        // Read the display on the main queue when deciding whether to restart in SDR.
        AsyncFunction("hdrOutputState") { () -> String? in
            MainActor.assumeIsolated { TVHDROutput.recoveryState?.rawValue }
        }.runOnQueue(.main)
        #endif

        // The trusted playback controller's media access; null clears it.
        Function("setMediaAccess") { (access: [String: Any]?) in
            guard let access else {
                VelaMediaAccessStore.set(nil)
                return
            }
            VelaMediaAccessStore.set(try VelaMediaAuth(access), generation: (access["generation"] as? NSNumber)?.intValue ?? 0)
        }

        Function("attachPlaybackURL") { (plan: String, source: String, authorized: String, generation: Int) -> Bool in
            guard let source = URL(string: source), let authorized = URL(string: authorized) else { return false }
            return VelaMediaAccessStore.attach(plan: plan, source: source, authorized: authorized, generation: generation)
        }
        Function("detachPlaybackURL") { (plan: String, generation: Int) in
            VelaMediaAccessStore.detach(plan: plan, generation: generation)
        }

        View(VelaPlayerView.self) {
            Events("onMediaAuthorization", "onSnapshot", "onError", "onObservation", "onCommand", "onSessionCommand", "onSessionRefresh", "onPictureInPicture")

            OnViewDidUpdateProps { (view: VelaPlayerView) in view.commitProps() }

            Prop("previewPictureInPicture") { (view: VelaPlayerView, value: Bool?) in
                view.setPreviewPictureInPicture(value ?? false)
            }
            Prop("promotePreview") { (view: VelaPlayerView, value: Bool?) in
                view.setPromotePreview(value ?? false)
            }
            Prop("ambient") { (view: VelaPlayerView, ambient: Bool?) in
                view.setAmbient(ambient ?? false)
            }
            Prop("systemMediaControls") { (view: VelaPlayerView, enabled: Bool?) in
                view.setSystemMediaControls(enabled ?? true)
            }
            Prop("preroll") { (view: VelaPlayerView, enabled: Bool?) in
                view.setPreroll(enabled ?? false)
            }
            Prop("tile") { (view: VelaPlayerView, tile: Int?) in
                view.setTile(tile)
            }
            Prop("captionInsets") { (view: VelaPlayerView, insets: [String: Any]?) in
                view.setCaptionInsets(insets)
            }
            Prop("pgsWindow") { (view: VelaPlayerView, window: [String: Any]?) in
                view.setPgsWindow(window)
            }
            Prop("videoFill") { (view: VelaPlayerView, fill: Bool?) in
                view.setVideoFill(fill ?? false)
            }
            Prop("seekSteps") { (view: VelaPlayerView, steps: [String: Any]?) in
                view.setSeekSteps(steps)
            }
            Prop("metadata") { (view: VelaPlayerView, metadata: [String: Any]?) in
                view.setMetadata(metadata)
            }
            Prop("preview") { (view: VelaPlayerView, preview: [String: Any]?) in
                view.setPreview(preview)
            }
            Prop("active") { (view: VelaPlayerView, active: Bool?) in
                view.setActive(active)
            }
            Prop("plan") { (view: VelaPlayerView, plan: [String: Any]?) in
                view.setPlan(plan)
            }
            Prop("mediaAuthorization") { (view: VelaPlayerView, result: [String: Any]?) in
                view.setMediaAuthorization(result)
            }
            Prop("audioShaping") { (view: VelaPlayerView, shaping: [String: Any]?) in
                view.setAudioShaping(shaping)
            }
            Prop("sound") { (view: VelaPlayerView, sound: [String: Any]?) in
                view.setSound(sound)
            }
            Prop("recoveryRefusal") { (view: VelaPlayerView, refusal: [String: Any]?) in
                view.setRecoveryRefusal(refusal)
            }
            Prop("command") { (view: VelaPlayerView, command: [String: Any]?) in
                view.setCommand(command)
            }
            Prop("serverError") { (view: VelaPlayerView, failure: [String: Any]?) in
                view.setServerError(failure)
            }
        }
        #if os(tvOS)
        // The native ancestor of the player's picture and controls (TVPressScope). VelaPlayerView stays
        // the first view: it is the module's default one.
        View(TVPressScope.self) {
            ViewName("TVPressScope")
            // The mounted player's token: its facts carry it and its requests name it.
            Prop("scope") { (view: TVPressScope, scope: String) in
                MainActor.assumeIsolated {
                    view.scope = scope
                    TVClaimLedger.shared.retryWaiting()
                }
            }
        }
        // A frame above the page stack that takes Menu while it hosts a watch (TVMenuFrame).
        View(TVMenuFrame.self) {
            ViewName("TVMenuFrame")
            Events("onMenu")
            Prop("takesMenu") { (view: TVMenuFrame, takes: Bool) in
                MainActor.assumeIsolated { view.setTakesMenu(takes) }
            }
        }
        #endif
    }
}
