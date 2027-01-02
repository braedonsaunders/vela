// VelaPlayerView: AetherEngine, driven by the contract's props.
//   - `plan`: the server's plan; the selected ready path plays (an original file or the server's HLS).
//     A newer plan of the same source moves the clock only when its seek generation changed.
//   - `command`: { id, type, ... } (modules/vela-player/web/engine/model.ts Command); each id is consumed once.
// On an original file (direct play) seeks and the file's own tracks change here; anything the server must
// apply (a seek on its HLS, a track the file does not carry, a path switch) is an onSessionCommand, and the
// view moves when the answering plan arrives. A live plan's seeks stay here too, inside the window its
// HLS retains (pause, rewind, catch up), whatever path plays it. A refused media request asks for a fresh
// plan (onSessionRefresh).
// Before an original's first frame, the display is asked for its dynamic range and frame rate.
import AetherEngine
import Foundation
import QuartzCore

@MainActor
final class PlaybackSession {
    private let host: PlaybackHost
    var onMediaAuthorization: ([String: Any]) -> Void = { _ in }
    var onSnapshot: ([String: Any]) -> Void = { _ in }
    var onError: ([String: Any]) -> Void = { _ in }
    var onObservation: ([String: Any]) -> Void = { _ in }
    var onCommand: ([String: Any]) -> Void = { _ in }
    var onSessionCommand: ([String: Any]) -> Void = { _ in }
    var onSessionRefresh: ([String: Any]) -> Void = { _ in }
    var onPictureInPicture: ([String: Any]) -> Void = { _ in }

    private var player: PlaybackClient?
    private var sourceTask: Task<Void, Never>?
    private var authorizedPlan: String?
    private var authorizedGeneration: Int?
    private var awaitingAuthorization = false
    private var mediaAuthorization: [String: Any]?
    private var state = PlayerState()
    private var subtitleOffset = 0.0
    private lazy var report = PlayerReport(
        snapshot: { [weak self] in self?.onSnapshot($0) },
        observation: { [weak self] in self?.onObservation($0) },
        error: { [weak self] in self?.onError($0) },
        sessionCommand: { [weak self] in self?.onSessionCommand($0) }
    )

    private var recovery = PathRecovery()
    private(set) var pathRecoveryExhausted = false
    private var recoveryPosition: Double?
    private var recoveryLimit: Timer?
    private var plan: VelaPlan?
    private var activeSource = ""
    private var loadedLiveSession: String?
    /// The loaded item's clock against the title's (a server's VOD HLS may start partway into the title):
    /// the engine is given and reports item seconds; everything else here is in title seconds.
    private var timeline = MediaTimeline()
    /// When the plan's live edge was current (system uptime).
    private var broadcastRead = 0.0
    /// Whether the engine has said where it is on a broadcast; until then the picture counts as live.
    private var broadcastPlaced = false
    private var broadcastSettled = false
    /// The external subtitle added to this load's engine and selected.
    private var sidecar = SidecarSubtitle()
    private var lastCommand = -1
    private var pendingSeek: Double? {
        didSet {
            localSeekRequest = nil
            report.publishedSeekTarget = nil
            state.rendering = false
            if pendingSeek == nil { report.seekReason = nil }
        }
    }
    private var localSeekRequest: UUID?
    private var reportedSeekTarget: Double? {
        if plan?.isLive == true, state.rendering, localSeekRequest != nil, report.publishedSeekTarget == nil {
            return nil
        }
        return pendingSeek
    }
    private var wantsPlay = true
    private var preroll = false
    private var ambient = false
    var promotePreview = false
    var previewPictureInPicture = false
    private var pictureInPictureActive = false

    private var allowsAutomaticPictureInPicture: Bool {
        !preroll && (!ambient || promotePreview && previewPictureInPicture)
    }
    private var wasAmbient = false
    private var systemMediaControls = true
    /// One tile of a multiview grid (`tile`): audible only by a mute command, never the system's media owner.
    private var tile: Int?
    private var videoFill = false
    private var captionInsets = CaptionInsets()
    private var hasMuteCommand = false
    private var loggedOutput = false
    private var heartbeat: Timer?
    /// A seek the server applies (its HLS): asked for, not yet answered by the plan with the next seek
    /// generation. Distinct from `pendingSeek`, which player is carrying out.
    private var awaitedSeek: Double?
    private var awaitedSeekLimit: Timer?
    /// A start-over plan's position, taken once its live window is known: live HLS joins at the edge.
    private var pendingLiveStart: Double?

    // A trailer preview (`preview`): it excludes the plan and plays while active and on screen.
    // Made on first use; `madePreview` is what exists, for teardown, which must never make one
    // (the new preview's weak reference to a deallocating view aborts the app).
    private var madePreview: PreviewPlayback?
    private var preview: PreviewPlayback {
        if let madePreview {
            return madePreview
        }
        let made = makePreview()
        madePreview = made
        return made
    }
    private var previewSource: PreviewPlayback.Source?
    private var previewActive = true

    // What Now Playing shows (`metadata`); the title is required by the system.
    private var nowPlayingTitle = ""
    private var nowPlayingSubtitle: String?
    private var nowPlayingArtwork: String?

    /// Direct play: the playing source is an original file, so seeks and its tracks are the view's own.
    private var playsOriginal: Bool {
        plan?.selectedPath?.isOriginalFile == true
    }

    init(host: PlaybackHost) { self.host = host }

    isolated deinit {
        stop()
        madePreview?.stop()
    }

    func hostAttachmentChanged() {
        updatePreview()
        guard previewSource == nil else {
            return
        }
        if !host.attached, player != nil, !ambient {
            // Ambient views may hold a paused outgoing frame behind full watch until unmounted.
            // Off screen (its screen popped or replaced): playback stops here, whatever else still
            // holds the view. A film never plays on, unseen, behind the page the viewer went to.
            print("[vela-player] left the window: stopping")
            stop()
            activeSource = ""
        } else if host.attached, player == nil, let plan, plan.selectedPath?.readiness == "ready" {
            // Back on screen with the same plan: start it again.
            setPlanObject(plan)
        }
    }

    func layout() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        player?.layout()
        madePreview?.layout()
        CATransaction.commit()
    }

    // MARK: Props

    private var pendingPlan: [String: Any]?
    private var hasPendingPlan = false
    private var pendingSound: [String: Any]?

    func setSound(_ sound: [String: Any]?) { pendingSound = sound }

    private var audioShaping = AudioShaping()
    private var shapingChanged = false

    func setAudioShaping(_ fields: [String: Any]?) {
        func number(_ value: Any?) -> Double? { (value as? NSNumber)?.doubleValue }
        let compressor: AudioShaping.Compressor? = (fields?["compressor"] as? [String: Any]).flatMap { value in
            guard let threshold = number(value["thresholdDB"]), let ratio = number(value["ratio"]),
                  let makeup = number(value["makeupGainDB"]), let attack = number(value["attackMilliseconds"]),
                  let release = number(value["releaseMilliseconds"]), let knee = number(value["kneeDB"]) else { return nil }
            return .init(thresholdDB: threshold, ratio: ratio, makeupGainDB: makeup,
                         attackMilliseconds: attack, releaseMilliseconds: release, kneeDB: knee)
        }
        let next = AudioShaping(dialogueGainDB: number(fields?["dialogueGainDB"]) ?? 0, compressor: compressor,
                                loudnessTargetLUFS: number(fields?["loudnessTargetLUFS"]))
        guard next != audioShaping else { return }
        audioShaping = next
        shapingChanged = true
    }

    private var pendingCommand: [String: Any]?
    var pendingRecoveryRefusal: [String: Any]?
    private var pgsWindow: PgsPlaybackWindow?
    private var pgsWindowChanged = false

    func setPgsWindow(_ fields: [String: Any]?) {
        pgsWindow = fields.flatMap(PgsPlaybackWindow.init)
        pgsWindowChanged = true
    }

    // Expo's individual prop setters have no guaranteed ordering. Settle ambient policy
    // before starting a plan, then apply commands to the player that actually owns it.
    func commitProps() {
        player?.pictureInPicture?.allowsAutomatic = allowsAutomaticPictureInPicture
        if wasAmbient != ambient {
            wasAmbient = ambient
            if promotePreview, player != nil {
                player?.setAspectFill(!ambient && videoFill)
                if ambient { host.release(self) }
                else {
                    host.activateAudio()
                    if systemMediaControls { host.claim(self) }
                    updateNowPlaying()
                }
            }
        }
        if let sound = pendingSound {
            pendingSound = nil
            if let muted = sound["muted"] as? Bool { _ = perform(["type": "mute", "muted": muted]) }
            if let volume = sound["volume"] as? NSNumber { _ = perform(["type": "volume", "value": volume]) }
            report.publish(state, seekTarget: reportedSeekTarget, force: true)
        }
        if hasPendingPlan {
            hasPendingPlan = false
            let next = pendingPlan; pendingPlan = nil
            applyPlan(next)
        }
        if shapingChanged {
            shapingChanged = false
            player?.setAudioShaping(audioShaping)
        }
        if pgsWindowChanged {
            pgsWindowChanged = false
            applySidecar()
        }
        if let command = pendingCommand { pendingCommand = nil; applyCommand(command) }
        if let refusal = pendingRecoveryRefusal {
            pendingRecoveryRefusal = nil
            if let plan {
                let preparing = recovery.preparing(plan)
                if let smaller = recovery.refuse(refusal, for: plan), preparing || !recoverPath(smaller: smaller) {
                    failPathRecovery()
                }
            }
        }
    }

    func setAmbient(_ value: Bool) {
        ambient = value
    }

    func setPreroll(_ value: Bool) {
        guard preroll != value else { return }
        preroll = value
        wantsPlay = !value
        if !value, player != nil { host.activateAudio() }
        player?.set("pause", flag: value)
    }

    func setSystemMediaControls(_ value: Bool) {
        guard systemMediaControls != value else { return }
        systemMediaControls = value
        if !value {
            host.release(self)
        } else if !ambient, tile == nil, player != nil {
            host.claim(self)
            updateNowPlaying()
        }
    }

    /// The viewer fills the screen with a full-screen watch's picture (cropping) instead of fitting it.
    func setCaptionInsets(_ fields: [String: Any]?) {
        let insets = CaptionInsets(fields)
        guard insets != captionInsets else { return }
        captionInsets = insets
        player?.setCaptionInsets(insets)
    }

    func setVideoFill(_ value: Bool) {
        videoFill = value
        if !ambient, tile == nil { player?.setAspectFill(value) }
    }

    func setTile(_ value: Int?) {
        tile = value
        if value != nil, !hasMuteCommand { report.muted = true }
    }

    private(set) var videoSeekSteps = VideoSeekSteps()

    func setSeekSteps(_ map: [String: Any]?) {
        let defaults = VideoSeekSteps()
        let steps = VideoSeekSteps(back: map?["back"] as? Double ?? defaults.back,
                                   forward: map?["forward"] as? Double ?? defaults.forward)
        guard videoSeekSteps != steps else { return }
        videoSeekSteps = steps
        updateNowPlaying()
    }

    func setMetadata(_ map: [String: Any]?) {
        nowPlayingTitle = map?["title"] as? String ?? ""
        nowPlayingSubtitle = map?["subtitle"] as? String
        nowPlayingArtwork = map?["artworkUrl"] as? String
        updateNowPlaying()
    }

    func setPreview(_ map: [String: Any]?) {
        let hadPreview = previewSource != nil
        previewSource = PreviewPlayback.Source(map)
        if previewSource != nil {
            stop()
            host.setBackground(clear: true)
        } else if hadPreview {
            madePreview?.stop()
        }
        updatePreview()
    }

    func setActive(_ value: Bool?) {
        previewActive = value ?? true
        updatePreview()
    }

    private func updatePreview() {
        guard previewSource != nil else {
            return
        }
        preview.update(previewSource, wanted: previewActive && host.attached)
    }

    private func makePreview() -> PreviewPlayback {
        let playback = PreviewPlayback(host: host)
        playback.onState = { [weak self, weak playback] state in
            var snapshot: [String: Any] = ["state": state]
            if let size = playback?.videoSize { snapshot["video"] = size }
            self?.onSnapshot(snapshot)
        }
        playback.onFailure = { [weak self] message in
            self?.onError(["kind": "source", "message": message, "recoverable": false])
        }
        return playback
    }

    func setPlan(_ object: [String: Any]?) { pendingPlan = object; hasPendingPlan = true }

    private func applyPlan(_ object: [String: Any]?) {
        guard previewSource == nil, let object, let next = VelaPlan.decode(object) else {
            return
        }
        host.setBackground(clear: false)
        let previous = plan
        if let previous, previous.sessionId == next.sessionId {
            let stale = next.revision <= previous.revision
                || next.sourceGeneration < previous.sourceGeneration
                || next.seekGeneration < previous.seekGeneration
            if stale {
                return
            }
        }
        if previous?.sessionId != next.sessionId {
            stop()
            pendingSeek = nil
            pendingLiveStart = nil
        }
        if previous?.sessionId != next.sessionId || previous?.live?.edgeAt != next.live?.edgeAt {
            broadcastRead = ProcessInfo.processInfo.systemUptime
        }
        plan = next
        report.adopt(next, newSession: previous?.sessionId != next.sessionId)
        if recovery.preparing(next), recovery.awaitsFallback(next) {
            switch next.fallback?.state {
            case "idle", "preparing": return
            case "ready":
                recovery.retire()
                if !recoverPath() { failPathRecovery() }
            default: failPathRecovery()
            }
            return
        }
        guard let path = next.selectedPath else {
            return
        }
        let source = next.sourceKey(path)
        // A server may increment the source generation for a track choice even though the
        // original file is unchanged. player can apply its streams without loading that file again.
        let sameFile = previous.map(report.hasSource) == true && path.isOriginalFile &&
            previous?.selectedPath?.isOriginalFile == true &&
            (previous?.selectedPath?.url == path.url || (path.sourceId != nil && previous?.selectedPath?.sourceId == path.sourceId && previous?.selectedPath?.timelineId == path.timelineId)) &&
            previous?.selectedPath?.id == path.id
        let tracksChanged = previous?.selectedAudioTrackId != next.selectedAudioTrackId ||
            previous?.selectedSubtitleTrackId != next.selectedSubtitleTrackId
        // A fresh media URL can carry a replacement grant for the same source.
        let sameLoad = source == activeSource && report.hasSource(next)
        if sameLoad || (!activeSource.isEmpty && sameFile && tracksChanged && previous?.seekGeneration == next.seekGeneration) {
            activeSource = source
            report.bindSource(next, path: path)
            if let previous, next.seekGeneration != previous.seekGeneration {
                seekConfirmed(next.positionSeconds)
            }
            applyTracks()
            updateNowPlaying()
            return
        }
        guard path.readiness == "ready", let text = path.url, let url = resolve(text) else {
            // Preparing or on demand: the chrome shows loading until a ready path arrives.
            report.publish(state, seekTarget: reportedSeekTarget, force: true)
            return
        }
        // Not on screen (not yet attached, or already left): keep the plan; it starts on attaching.
        guard host.attached else {
            VelaMediaAccessStore.detach(plan: next.mediaIdentity, generation: (mediaAuthorization?["generation"] as? NSNumber)?.intValue)
            return
        }
        start(next, path: path, url: url, source: source)
    }

    func setMediaAuthorization(_ result: [String: Any]?) {
        mediaAuthorization = result
        guard let plan, result?["planId"] as? String == plan.mediaIdentity else { return }
        guard host.attached else {
            VelaMediaAccessStore.detach(plan: plan.mediaIdentity, generation: (result?["generation"] as? NSNumber)?.intValue)
            return
        }
        let changedGrant = authorizedPlan != nil && authorizedGeneration != ((result?["generation"] as? NSNumber)?.intValue)
        guard awaitingAuthorization || changedGrant else { return }
        setPlanObject(plan)
    }

    func setServerError(_ failure: [String: Any]?) {
        guard let message = failure?["message"] as? String else {
            return
        }
        state.failure = message
        state.failureKind = failure?["kind"] as? String ?? "source"
        player?.set("pause", flag: true)
        report.publish(state, seekTarget: nil, force: true, planFailure: true)
    }

    func setCommand(_ command: [String: Any]?) { pendingCommand = command }

    private func applyCommand(_ command: [String: Any]?) {
        guard let command, let id = command["id"] as? Int, id > lastCommand else {
            return
        }
        lastCommand = id
        report.seekReason = nil
        let failure = previewSource == nil ? perform(command) : performOnPreview(command)
        var result: [String: Any] = ["id": id, "ok": failure == nil]
        if let failure {
            result["failure"] = ["kind": "action", "message": failure, "recoverable": true]
        }
        onCommand(result)
        report.publish(state, seekTarget: reportedSeekTarget, force: true)
        updateNowPlaying()
    }

    // MARK: System media controls

    private func updateNowPlaying() {
        guard systemMediaControls, !ambient, tile == nil, previewSource == nil, player != nil, state.loaded else {
            return
        }
        let artwork = nowPlayingArtwork.flatMap(resolve)
        let title = nowPlayingTitle.isEmpty ? "Vela" : nowPlayingTitle
        let now = NowPlayingState(
            title: title,
            subtitle: nowPlayingSubtitle,
            artworkURL: artwork,
            duration: plan?.isLive == true ? nil : state.duration,
            position: reportedSeekTarget ?? state.position,
            playing: state.phase == .playing,
            // Now Playing extrapolates the position at the video's speed (live always plays at 1).
            rate: plan?.isLive == true ? 1 : report.speed,
            languages: plan.map { NowPlayingLanguageOptions.languages(for: $0, state: state, report: report) }
        )
        host.updateNowPlaying(now, owner: self)
    }

    // MARK: Playback

    private func start(_ plan: VelaPlan, path: VelaPlanPath, url: URL, source: String, position: Double? = nil) {
        let key = plan.mediaIdentity
        if mediaAuthorization?["planId"] as? String == key, mediaAuthorization?["ok"] as? Bool == false {
            stop()
            activeSource = source
            state = PlayerState()
            report.bindSource(plan, path: path)
            event(.endFile(reason: 4, error: -1))
            return
        }
        let authorized = VelaMediaAccessStore.playbackURL(plan: key, source: url)
        if path.transport == "hls", !VelaMediaAccessStore.headers(for: url).isEmpty, authorized == nil {
            stop()
            activeSource = source
            awaitingAuthorization = true
            state = PlayerState()
            report.bindSource(plan, path: path)
            report.publish(state, seekTarget: nil, force: true)
            onMediaAuthorization([:])
            return
        }
        stop()
        activeSource = source
        authorizedPlan = authorized == nil ? nil : key
        authorizedGeneration = authorized == nil ? nil : VelaMediaAccessStore.activeGeneration
        recoveryPosition = nil
        state = PlayerState()
        state.subtitleOffset = subtitleOffset
        // A channel's zero is its oldest piece, until its window says exactly where that lies.
        timeline = BroadcastClock(plan.live).map { MediaTimeline(origin: $0.start) } ?? MediaTimeline(plan: plan, path: path)
        state.loadProgress = 0
        state.receivedMediaBytes = nil
        // Until the engine's clock arrives, the title position the item starts at (not zero).
        let startPosition = position ?? plan.positionSeconds
        broadcastPlaced = false
        broadcastSettled = false
        if let clock = BroadcastClock(plan.live) { state.position = position ?? clock.now(elapsed: broadcastElapsed) }
        else if !plan.isLive { state.position = startPosition }
        pendingSeek = nil
        pendingLiveStart = plan.explicitLiveStart(firstLoad: loadedLiveSession != plan.sessionId, recoveryPosition: position)
        if plan.isLive { loadedLiveSession = plan.sessionId }
        report.bindSource(plan, path: path)
        report.backend = path.isOriginalFile ? "aether-original" : "aether-hls"
        if !ambient, !preroll {
            host.activateAudio()
        }
        sidecar.forget()
        let client = PlaybackClient(rendering: host.makeRendering(retainPausedPicture: ambient), preview: ambient && !promotePreview, paused: !wantsPlay,
                                    muted: hasMuteCommand || tile != nil ? report.muted : ambient, aspectFill: videoFill && !ambient && tile == nil,
                                    isLive: plan.isLive, remoteHLS: path.transport == "hls", retainPausedPicture: ambient,
                                    tile: tile, lowLatencySeconds: plan.lowLatencySeconds,
                                    prefersOpeningVariant: plan.prefersOpeningVariant(path),
                                    openingHDR10FrameRate: plan.openingHDR10FrameRate(path), timelineOrigin: timeline.origin)
        player = client
        client.pictureInPicture?.allowsAutomatic = allowsAutomaticPictureInPicture
        client.setAudioShaping(audioShaping)
        report.audioShapingFacts = { [weak client] in client?.audioShapingFacts }
        #if os(tvOS)
        if !ambient, tile == nil {
            // The output state of the latest probe: what the player declares now. The plan's declaration was
            // made from an earlier probe of the same display.
            let declared = TVHDROutput.lastState
            // Dolby Vision is what an unproven output newly receives: keep a damaged DV original off the
            // engine's software rung, which shows it with no display check, and let the server recover it.
            // HDR10 originals keep the rung: it tone-maps them, and they were declared before this change.
            client.declinesSoftwareEscalation = path.isOriginalFile && path.originalVideo?.dvProfile != nil
                && declared == .hdrUnproven
            client.watchesDisplayRefusal = declared.declaresHDR && path.intendsHDRDelivery
            if path.transport == "hls", !(path.original == true) {
                TVHDROutput.logServerStart(probe: declared, ranges: path.statedRanges, intendsHDR: path.intendsHDRDelivery)
            }
        }
        #endif
        client.setCaptionInsets(captionInsets)
        client.set("volume", double: report.volume * 100)
        client.set("speed", double: plan.isLive ? 1 : report.speed)
        client.set("sub-delay", double: subtitleOffset)
        report.pip = false
        client.pictureInPicture?.onChange = { [weak self, weak client] in
            guard let self, let client, self.player === client else { return }
            self.report.pip = client.pictureInPicture?.available ?? false
            let active = client.pictureInPicture?.active == true
            if active != self.pictureInPictureActive {
                self.pictureInPictureActive = active
                if self.promotePreview && self.ambient {
                    self.onPictureInPicture(["active": active, "closed": false])
                }
            }
            self.report.publish(self.state, seekTarget: self.reportedSeekTarget, force: true)
        }
        client.onBackend = { [weak self] backend in
            guard let self else { return }
            self.report.backend = backend + (path.isOriginalFile ? "-original" : "-hls")
            print("[vela-player] backend \(backend), session \(plan.sessionId), path \(path.id)")
        }
        if systemMediaControls, !ambient, tile == nil {
            host.claim(self)
        }
        let heartbeat = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
            guard let self else {
                return
            }
            // A start that is still receiving bytes says so, though no property of the player moved.
            if let progress = self.player?.loadProgress, progress != self.state.loadProgress {
                self.state.loadProgress = progress
                self.state.receivedMediaBytes = self.player?.receivedMediaBytes
                self.report.publish(self.state, seekTarget: self.reportedSeekTarget, force: true)
            } else if self.plan?.isLive == true && !self.ambient {
                // A frozen picture may stop sending property events altogether.
                self.report.publish(self.state, seekTarget: self.reportedSeekTarget)
            }
            self.report.heartbeat(self.state, seekTarget: self.reportedSeekTarget)
        }
        RunLoop.main.add(heartbeat, forMode: .common)
        self.heartbeat = heartbeat
        client.onProperty = { [weak self, weak client] name, value in
            guard let self, let client, self.player === client else { return }
            self.propertyChanged(name, value)
        }
        client.onEvent = { [weak self, weak client] event in
            guard let self, let client, self.player === client else { return }
            self.event(event)
        }
        let subtitle = plan.subtitleTrack(report.subtitleTrackId)
        if let index = plan.audioTrack(report.audioTrackId)?.streamIndex { client.set("aid", String(index)) }
        client.set("sid", subtitle?.isExternal == false ? subtitle?.streamIndex.map(String.init) ?? "no" : "no")
        var options = ["start=\(timeline.mediaTime(startPosition))"]
        if timeline.origin > 0 {
            print("[vela-player] item starts at title \(timeline.origin)s; resuming title \(plan.positionSeconds)s")
        }
        if path.isOriginalFile {
            // Source stream indexes are FFmpeg's; player selects by its own ids, mapped once loaded (applyTracks).
            options.append(subtitle == nil || subtitle?.isExternal == true ? "sid=no" : "sid=auto")
        }
        // The display switches before the first frame; player loads meanwhile, paused.

        report.publish(state, seekTarget: nil, force: true)
        sourceTask = Task { @MainActor [weak self] in
            let media: ResolvedMedia
            if let authorized { media = ResolvedMedia(url: authorized, headers: [:]) }
            else { media = await MediaRedirects.resolve(url) }
            guard let self, self.activeSource == source, self.player === client else {
                return
            }
            self.load(media, options: options, on: client)
        }
    }

    /// Whether this player holds the screen awake: no screensaver or auto-lock while a film plays
    /// (or loads or buffers to play). Paused, ended or gone, the device sleeps as it normally would.
    private var holdsAwake = false
    private func keepAwake(_ on: Bool) {
        guard on != holdsAwake else {
            return
        }
        holdsAwake = on
        host.keepAwake(on)
    }

    /// Loads the resolved URL with its headers; with headers attached, FFmpeg follows no redirect.
    private func load(_ media: ResolvedMedia, options: [String], on client: PlaybackClient) {
        client.setStringList("http-header-fields", media.headers.map { "\($0.key): \($0.value)" })
        client.command(["loadfile", media.url.absoluteString, "replace", "-1", options.joined(separator: ",")])
    }

    // Desktop grant replacement stops the old reader before a fresh props transaction.
    func restartAfterMediaAccessChange() {
        guard player == nil, let plan else { return }
        setPlanObject(plan)
    }

    func stop() {
        pendingSeek = nil
        report.clearSource()
        state = PlayerState()
        sourceTask?.cancel()
        sourceTask = nil
        if let plan { VelaMediaAccessStore.detach(plan: plan.mediaIdentity, generation: (mediaAuthorization?["generation"] as? NSNumber)?.intValue) }
        if let authorizedPlan { VelaMediaAccessStore.detach(plan: authorizedPlan, generation: authorizedGeneration) }
        authorizedPlan = nil
        authorizedGeneration = nil
        awaitingAuthorization = false
        recoveryLimit?.invalidate()
        recoveryLimit = nil
        recovery.retire()
        pathRecoveryExhausted = false
        heartbeat?.invalidate()
        heartbeat = nil
        endAwaitedSeek()
        keepAwake(false)
        guard let client = player else {
            return
        }
        player = nil
        client.destroy()
        host.release(self)
    }

    private func resolve(_ text: String) -> URL? {
        if let url = URL(string: text), url.scheme != nil {
            return url
        }
        guard let origin = VelaMediaAccessStore.origin else {
            return nil
        }
        return URL(string: text, relativeTo: URL(string: origin))?.absoluteURL
    }

    // MARK: player

    private func propertyChanged(_ name: String, _ value: Any?) {
        let hadFrame = state.hasFrame
        if name == "live-window", let window = value as? LiveWindowReading { settleBroadcast(window) }
        if name != "time-pos" || placesBroadcast(value as? Double) { state.update(name, timeline.titleProperty(name, value)) }
        keepAwake(!ambient && (state.phase == .playing || state.phase == .buffering || state.phase == .loading))
        if name == "track-list" {
            applyTracks()
        }
        if name == "hls-captions", let id = report.subtitleTrackId, id.hasPrefix("av-hls-cc-") {
            _ = player?.selectHLSCaption(id)
        }
        if name == "video-params", !state.videoParams.isEmpty {
            logOutput()
        }
        if name == "live-window", let target = pendingLiveStart, state.live?.start != nil, state.live?.edge != nil {
            // The player joined at the edge. Apply the programme start or the authorized recovery seek.
            pendingLiveStart = nil
            if pendingSeek == nil, abs(state.position - target) > 5 { seek(to: target) }
        }
        report.publish(state, seekTarget: reportedSeekTarget,
                       force: name == "ai-upscaling-supported" || name == "hls-variant" || name == "hls-captions" || name == "subtitle-error" || name == "native-legible-subtitle" || hadFrame != state.hasFrame)
        updateNowPlaying()
    }

    private var broadcastElapsed: Double { ProcessInfo.processInfo.systemUptime - broadcastRead }

    /// Until the engine shows the broadcast, its clock reads zero or passes the oldest piece on the way to live:
    /// that is no place on it.
    private func placesBroadcast(_ seconds: Double?) -> Bool {
        guard !broadcastPlaced, let clock = BroadcastClock(plan?.live) else { return true }
        guard let seconds, seconds > 0.1, state.hasFrame || state.audioOnlyOutput else { return false }
        broadcastPlaced = true
        // It joins at the live edge: that is its place until its window says it exactly.
        if !broadcastSettled { timeline = MediaTimeline(origin: clock.now(elapsed: broadcastElapsed) - seconds) }
        return true
    }

    /// Places the engine's clock on the broadcast's. Small differences between readings leave it as it is.
    private func settleBroadcast(_ window: LiveWindowReading) {
        guard let origin = BroadcastClock(plan?.live)?.origin(of: window, elapsed: broadcastElapsed) else { return }
        broadcastSettled = true
        guard abs(origin - timeline.origin) > 5 else { return }
        let moved = origin - timeline.origin
        timeline = MediaTimeline(origin: origin)
        if broadcastPlaced { state.position += moved }
        state.localSeekRanges = state.localSeekRanges.map { ($0.lowerBound + moved)..<($0.upperBound + moved) }
    }

    private func event(_ event: PlaybackClient.Event) {
        var terminalRefusal: [String: Any]?
        switch event {
        case .fileLoaded:
            state.loaded = true
            applyTracks()
            resumeAfterDisplaySwitch()
            updateNowPlaying()
        case .endFile(let reason, _, let refusal):
            if reason == 0, plan?.streamedOriginalEndedEarly(at: state.position) == true {
                askForFreshPlan("original ended before its planned duration", originalLost: true, position: state.position)
                break
            }
            if reason == 4 {
                #if os(tvOS)
                if let refusal, let plan, report.hasSource(plan), plan.selectedPath?.intendsHDRDelivery == true,
                   refusal["eligible"] as? Bool == true, refusal["switching"] as? Bool == false,
                   let code = refusal["code"] as? Int {
                    TVHDROutput.logRefusal(code: code)
                }
                #endif
                if !recoverPath(displayRefusal: refusal) {
                    terminalRefusal = refusal
                    state.failure = "AetherEngine could not play any server path"
                    state.failureKind = "decoder"
                }
            }
        case .readRetriesExhausted:
            state.reconnecting = false
            state.failure = "The stream is temporarily unavailable. Please try again."
            state.failureKind = "network"
        case .refused(let status):
            askForFreshPlan("media request refused (\(status))")
        case .originalLost(let position):
            askForFreshPlan("original lost", originalLost: true, position: position)
        case .presentation(let position, let waiting, let seeking, let rendering, let landed):
            if placesBroadcast(position) { state.position = timeline.titleTime(position) }
            state.localSeekRanges = (player?.bufferedSeekRanges ?? []).map {
                timeline.titleTime($0.lowerBound)..<timeline.titleTime($0.upperBound)
            }
            state.pausedForCache = waiting
            state.seeking = seeking && !rendering
            if landed != nil, localSeekRequest == landed {
                pendingSeek = nil
            }
            state.rendering = rendering
            if localSeekRequest == nil, awaitedSeek == nil, !state.seeking,
               let target = pendingSeek, abs(state.position - target) < 2 {
                pendingSeek = nil
            }
            keepAwake(!ambient && (state.phase == .playing || state.phase == .buffering || state.phase == .loading))
            report.publish(state, seekTarget: reportedSeekTarget)
            updateNowPlaying()
            return
        case .localSeekDone(let request, let position):
            guard localSeekRequest == request else { return }
            state.position = timeline.titleTime(position)
            pendingSeek = nil
            state.seeking = false
            if !loggedOutput {
                loggedOutput = true
                logOutput()
            }
        case .shutdown:
            break
        }
        report.publish(state, seekTarget: reportedSeekTarget, force: true, displayRefusal: terminalRefusal)
    }

    private func recoverPath(displayRefusal: [String: Any]? = nil, smaller: [String] = []) -> Bool {
        guard let plan else { return false }
        if recovery.waiting(plan) { return true }
        let position = recoveryPosition ?? (state.loaded ? state.position : plan.positionSeconds)
        guard let command = recovery.next(plan, at: position, smaller: smaller) else { return false }
        recoveryPosition = position
        state.loaded = false
        state.pausedForCache = true
        state.reconnecting = true
        recoveryLimit?.invalidate()
        recoveryLimit = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
            self?.failPathRecovery(kind: "source")
        }
        report.sessionCommand(command, displayRefusal: displayRefusal, recovery: true)
        return true
    }

    private func failPathRecovery(kind: String = "decoder") {
        recoveryLimit?.invalidate()
        recoveryLimit = nil
        recovery.retire()
        pathRecoveryExhausted = kind == "decoder"
        state.failure = "The server did not provide a playable replacement path"
        state.failureKind = kind
        report.publish(state, seekTarget: nil, force: true, planFailure: true)
    }

    /// Retire the failed load while waiting for a newer plan.
    private func askForFreshPlan(_ reason: String, originalLost: Bool = false, position: Double? = nil) {
        guard let plan, !activeSource.isEmpty else { return }
        activeSource = ""
        state.loaded = false
        player?.set("pause", flag: true)
        keepAwake(false)
        print("[vela-player] session refresh: \(reason)")
        var event: [String: Any] = ["sessionId": plan.sessionId]
        if originalLost {
            event["reason"] = "original_lost"
            event["positionSeconds"] = position ?? state.position
            event["sourceGeneration"] = plan.sourceGeneration
        } else {
            event["refusedRevision"] = plan.revision
        }
        onSessionRefresh(event)
    }

    private func logOutput() {
        print("[vela-player] decoded video range=\(state.dynamicRange ?? "unknown")")
    }

    /// Aether load completes after its own display matching.
    private func resumeAfterDisplaySwitch() {
        player?.set("pause", flag: !wantsPlay)
    }

    /// Selects the plan's chosen audio and subtitle streams by their source stream index.
    private func applyTracks() {
        guard let plan, let path = plan.selectedPath else {
            return
        }
        if report.subtitleTrackId?.hasPrefix("av-hls-cc-") != true {
            player?.clearHLSCaption()
        }
        applySidecar()
        guard path.isOriginalFile, !state.tracks.isEmpty else {
            return
        }
        let audioIndex = plan.audioTrack(report.audioTrackId)?.streamIndex
        if let audioIndex, let id = state.trackId(type: "audio", streamIndex: audioIndex) {
            if state.audioId != id {
                player?.set("aid", String(id))
            }
        }
        let subtitle = plan.subtitleTrack(report.subtitleTrackId)
        let subtitleIndex = subtitle?.isExternal == false || subtitle?.isVobSubWindow == true ? subtitle?.streamIndex : nil
        if let subtitleIndex, let id = state.trackId(type: "sub", streamIndex: subtitleIndex) {
            if state.subtitleId != id {
                player?.set("sid", String(id))
            }
        } else if subtitle == nil && report.subtitleTrackId?.hasPrefix("mpv-sub-") != true {
            player?.set("sid", "no")
        }
    }

    /// An external subtitle (a sidecar, or one the server added mid-session) is added to the engine once per
    /// load, on any path, whether the plan selected it from the start or the viewer did; a later plan revision
    /// leaves it on, and a selection that moves away from it turns it off.
    private func applySidecar() {
        let selected = plan?.subtitleTrack(report.subtitleTrackId)
        if let plan, let selected, selected.isPgsWindow {
            player?.clearHLSCaption()
            let window = pgsWindow.flatMap {
                $0.sessionId == plan.sessionId && $0.sourceGeneration == plan.sourceGeneration && $0.trackId == selected.id ? $0 : nil
            }
            _ = sidecar.step(nil, url: nil, loaded: state.loaded)
            player?.setPgsWindow(window, origin: timeline.origin)
            return
        }
        player?.clearPgsWindow()
        let sidecarTrack = selected?.isVobSubWindow == true ? nil : selected
        switch sidecar.step(sidecarTrack, url: sidecarTrack?.externalURL.flatMap(resolve), loaded: state.loaded) {
        case .add(let url):
            if selected?.delivery?.format == "webvtt-window" {
                player?.selectWindowedSubtitle(url, origin: timeline.origin)
                return
            }
            player?.selectSidecarSubtitle(url, format: selected?.externalFormatHint, origin: timeline.origin)
        case .clear:
            player?.set("sid", "no")
        case .keep:
            break
        }
    }

    /// A plan with a new seek generation: player moves to the server's position, unless it is already going there.
    private func seekConfirmed(_ position: Double) {
        if awaitedSeek != nil {
            endAwaitedSeek()
            seek(to: position)
            return
        }
        if let target = pendingSeek, abs(target - position) < 1.5 {
            return
        }
        seek(to: position)
    }

    /// Shows `target` until the server's answer arrives; observations of the old position are held meanwhile.
    /// An answer that never comes is given up after ten seconds, and playback carries on where it is.
    private func awaitSeek(_ target: Double) {
        awaitedSeek = target
        pendingSeek = target
        report.holdsObservations = true
        awaitedSeekLimit?.invalidate()
        awaitedSeekLimit = Timer.scheduledTimer(withTimeInterval: 10, repeats: false) { [weak self] _ in
            self?.giveUpAwaitedSeek()
        }
    }

    private func endAwaitedSeek() {
        awaitedSeek = nil
        awaitedSeekLimit?.invalidate()
        awaitedSeekLimit = nil
        report.holdsObservations = false
    }

    private func giveUpAwaitedSeek() {
        guard awaitedSeek != nil else {
            return
        }
        endAwaitedSeek()
        pendingSeek = nil
        report.publish(state, seekTarget: nil, force: true)
    }

    private func seek(to seconds: Double, published: Bool = false) {
        let target: Double
        if plan?.isLive == true {
            // A live stream has no duration; it seeks inside the window its HLS retains.
            guard let window = state.live, let clamped = LiveTimeline.clamp(seconds, in: window) else { return }
            target = clamped
        } else if published {
            target = seconds
        } else {
            let end = (state.duration ?? .infinity) - 1
            target = max(0, min(seconds, end))
        }
        let request = UUID()
        pendingSeek = target
        localSeekRequest = request
        if published { report.publishedSeekTarget = target }
        let mode = plan?.isLive == true ? "absolute+keyframes" : "absolute+exact"
        player?.command(["seek", String(timeline.mediaTime(target)), mode], seekRequest: request)
    }

    // MARK: Commands

    /// A preview takes play and pause only.
    private func performOnPreview(_ command: [String: Any]) -> String? {
        switch command["type"] as? String {
        case "play":
            preview.setPaused(false)
        case "pause":
            preview.setPaused(true)
        default:
            return "A preview takes play and pause only"
        }
        return nil
    }

    private func ownsControls(session: String, source: Int) -> Bool {
        host.attached && !ambient && !preroll && tile == nil && previewSource == nil &&
            plan?.sessionId == session && plan?.sourceGeneration == source
    }

    /// What native controls draw from, read on the UI thread. The Mac app compiles this file without the controls.
    struct ControlsReading {
        let position: Double, duration: Double
        let bufferStart: Double, bufferEnd: Double
        let liveStart: Double, liveEdge: Double
        let running: Bool, speed: Double
    }

    func readControls(session: String, source: Int) -> ControlsReading? {
        guard ownsControls(session: session, source: source), let player,
              let time = player.controlsPosition, time.isFinite else { return nil }
        let broadcast = BroadcastClock(plan?.live)
        let opening = broadcast != nil && !broadcastPlaced
        let position = reportedSeekTarget ?? (opening ? state.position : timeline.titleTime(time))
        // The engine's window comes with its first pieces; the plan knows the broadcast's times before that.
        let window = opening ? nil : state.live
        return .init(position: position, duration: plan?.durationSeconds ?? state.duration ?? 0,
                     bufferStart: state.localSeekRanges.first?.lowerBound ?? position,
                     bufferEnd: player.controlsBufferEnd.map { timeline.titleTime($0) } ?? position,
                     liveStart: window?.start ?? broadcast?.start ?? 0,
                     liveEdge: window?.edge ?? broadcast?.now(elapsed: broadcastElapsed) ?? 0, running: wantsPlay, speed: player.controlsRate)
    }

    func performControls(session: String, source: Int, action: String, seconds: Double) -> Bool {
        guard ownsControls(session: session, source: source), player != nil else { return false }
        switch action {
        case "seek":
            guard seconds.isFinite else { return false }
            _ = perform(["type": "seek", "seconds": seconds, "local": true])
        case "toggle": _ = perform(["type": wantsPlay ? "pause" : "play"])
        case "play", "pause": _ = perform(["type": action])
        case "live": _ = catchUp()
        default: return false
        }
        return true
    }

    /// Performs a command; a refusal's reason, or nil when done.
    private func perform(_ command: [String: Any]) -> String? {
        let type = command["type"] as? String ?? ""
        switch type {
        case "play":
            wantsPlay = true
            // A long pause on live: the window may have slid past the position. Resume at its start then,
            // never at the edge (AVPlayer's time-offset preservation and Aether's resume clamp are off).
            if plan?.isLive == true, pendingSeek == nil, let window = state.live,
               let target = LiveTimeline.resumeTarget(window, position: state.position) {
                report.seekReason = "window"
                seek(to: target)
            }
            player?.set("pause", flag: false)
        case "pause":
            wantsPlay = false
            player?.set("pause", flag: true)
        case "seek":
            guard let seconds = number(command["seconds"]) else {
                return "seek needs seconds"
            }
            // A repair goes forward. Held inside the window, one past its edge would show the last seconds again.
            if command["liveRecovery"] as? Bool == true, plan?.isLive == true, let window = state.live,
               let target = LiveTimeline.clamp(seconds, in: window), target <= state.position {
                return "No newer live media"
            }
            if command["local"] as? Bool == true, awaitedSeek == nil, seconds.isFinite,
               player?.bufferedSeekRanges.contains(where: { $0.contains(timeline.mediaTime(seconds)) }) == true {
                seek(to: seconds)
                return nil
            }
            return requestSeek(to: seconds)
        case "seekBy":
            guard let seconds = number(command["seconds"]) else {
                return "seekBy needs seconds"
            }
            return requestSeek(to: (reportedSeekTarget ?? state.position) + seconds)
        case "seekPublished":
            guard let current = plan, let seconds = number(command["seconds"]), seconds.isFinite,
                  number(command["sourceGeneration"]) == Double(current.sourceGeneration),
                  number(command["seekGeneration"]) == Double(current.seekGeneration),
                  command["pathId"] as? String == current.selectedPathId else { return "Playback source changed" }
            endAwaitedSeek()
            seek(to: seconds, published: true)
            return nil
        case "catchUp":
            return catchUp()
        case "quality", "switchPath":
            let value = (command["renditionId"] as? String) ?? (command["pathId"] as? String) ?? ""
            // A quality is a server path. The chrome's Automatic row here is the plan's adaptive HLS path (`path:<id>`,
            // present.ts automatic), never an empty choice: AVPlayer adapts across that master itself.
            guard !value.isEmpty else {
                return "Automatic quality is the server's choice on this player"
            }
            guard let pathId = plan?.switchTarget(value) else {
                return "That quality is not available on this player"
            }
            // The quality menu can retry the active path if its decoded output differs from the offer.
            report.sessionCommand(["kind": "switch", "pathId": pathId, "atSeconds": state.position])
        case "livePace":
            guard plan?.isLive == true, let value = number(command["value"]) else { return nil }
            player?.set("live-pace", double: value)
        case "speed":
            guard plan?.isLive != true else {
                return "Live playback speed is managed automatically"
            }
            guard let value = number(command["value"]), value >= 0.5, value <= 2 else {
                return "Playback speed must be between 0.5 and 2"
            }
            report.speed = value
            player?.set("speed", double: value)
        case "pip":
            guard let pip = player?.pictureInPicture else {
                return "Picture in picture is not available on this player"
            }
            return pip.toggle()
        case "volume":
            guard let value = number(command["value"]) else {
                return "volume needs a value"
            }
            report.volume = max(0, min(1, value))
            player?.set("volume", double: report.volume * 100)
        case "mute":
            hasMuteCommand = true
            report.muted = (command["muted"] as? Bool) ?? !report.muted
            player?.set("mute", flag: report.muted)
        case "audio":
            return selectAudio(command["trackId"] as? String)
        case "subtitle":
            return selectSubtitle(command["trackId"] as? String)
        case "subtitleStyle":
            if let value = command["value"] as? String, value.hasPrefix("subtitleOffset=") {
                guard let seconds = Double(value.dropFirst("subtitleOffset=".count)), seconds.isFinite, abs(seconds) <= 600 else {
                    return "Subtitle delay is at most ten minutes"
                }
                guard !state.nativeLegibleSubtitle, report.subtitleTrackId?.hasPrefix("av-hls-cc-") != true,
                      plan?.subtitleTrack(report.subtitleTrackId)?.delivery?.kind != "burn-in" else {
                    return "Subtitle delay is unavailable for this track"
                }
                subtitleOffset = seconds
                state.subtitleOffset = seconds
                player?.set("sub-delay", double: seconds)
                return nil
            }
            var next = SubtitleAppearance.current
            guard let value = command["value"] as? String, next.apply(value) else {
                return "Unknown subtitle appearance"
            }
            SubtitleAppearance.current = next
        case "outputPreference":
            var next = PlaybackPreferences.current
            guard let value = command["value"] as? String,
                  !value.hasPrefix("aiUpscaling=") || state.aiUpscalingSupported,
                  next.apply(value) else {
                return "Unknown output preference"
            }
            PlaybackPreferences.current = next
            #if os(iOS) || os(tvOS)
            if value.hasPrefix("aiUpscaling=") {
                NotificationCenter.default.post(name: VideoUpscaling.changed, object: nil)
            }
            #endif
            player?.apply(preferences: next)
        case "retry":
            if let plan, let path = plan.selectedPath, let text = path.url, let url = resolve(text) {
                let position = number(command["position"]) ?? ((plan.isLive && state.loaded) || path.isOriginalFile ? reportedSeekTarget ?? state.position : nil)
                start(plan, path: path, url: url, source: plan.sourceKey(path), position: position)
            }
        default:
            return "\(type) is not available in this player yet"
        }
        return nil
    }

    /// A seek: local on an original file and inside a live window; on the server's HLS, a session command
    /// whose plan moves the clock.
    private func requestSeek(to seconds: Double) -> String? {
        if plan?.isLive == true {
            guard let window = state.live, LiveTimeline.clamp(seconds, in: window) != nil else {
                return state.live?.edge == nil ? "The live window is not known yet" : "This live stream keeps no history to rewind"
            }
            seek(to: seconds)
            return nil
        }
        let end = (state.duration ?? .infinity) - 1
        let target = max(0, min(seconds, end))
        if playsOriginal {
            seek(to: target)
            return nil
        }
        awaitSeek(target)
        report.sessionCommand(["kind": "seek", "positionSeconds": target])
        return nil
    }

    /// Back to live: the edge less the player's usual latency. Playing or paused stays as it was.
    private func catchUp() -> String? {
        guard plan?.isLive == true else {
            return "Only a live stream can catch up to live"
        }
        guard let window = state.live, let target = LiveTimeline.catchUpTarget(window, position: pendingSeek ?? state.position) else {
            return "No newer live media to catch up to"
        }
        if window.start == nil {
            pendingSeek = target
            player?.command(["live-edge", String(window.latency)])
        } else {
            seek(to: target)
        }
        return nil
    }

    private func selectAudio(_ id: String?) -> String? {
        if id == report.audioTrackId { return nil }
        guard let id, let track = plan?.audioTrack(id) else {
            return "No such audio track"
        }
        let index = track.streamIndex
        guard playsOriginal, let index, let trackId = state.trackId(type: "audio", streamIndex: index) else {
            // The server applies it; its answer is adopted even after an earlier choice made in the player.
            report.requestAudio(id)
            report.sessionCommand(["kind": "tracks", "audioTrackId": id])
            return nil
        }
        report.chooseAudio(id)
        sidecar.forget()
        player?.selectAudio(trackId, resumingAt: timeline.mediaTime(reportedSeekTarget ?? state.position))
        return nil
    }

    private func selectSubtitle(_ id: String?) -> String? {
        // The server may have selected a sidecar it just added before this choice of it arrives:
        // that one is still to be added to the engine.
        let unadded = id.flatMap { plan?.subtitleTrack($0) }.map { $0.isExternal && sidecar.added != $0.id } ?? false
        if id == report.subtitleTrackId && !unadded {
            guard id != nil, state.subtitleError != nil else { return nil }
            sidecar.forget()
        }
        if let id, player?.selectHLSCaption(id) == true {
            report.chooseSubtitle(id)
            sidecar.forget()
            report.publish(state, seekTarget: pendingSeek, force: true)
            return nil
        }
        if playsOriginal, let id, id.hasPrefix("mpv-sub-"), let trackId = Int64(id.dropFirst(8)),
           state.tracks.contains(where: { $0["type"] as? String == "sub" && $0["id"] as? Int64 == trackId }) {
            report.chooseSubtitle(id)
            sidecar.forget()
            player?.set("sid", String(trackId))
            report.publish(state, seekTarget: reportedSeekTarget, force: true)
            return nil
        }
        guard let id else {
            // Off for a sidecar is the player's own on any path: the server has nothing to change, and its
            // answer on its HLS would be a new source, restarting playback.
            let caption = report.subtitleTrackId?.hasPrefix("av-hls-cc-") == true
            guard caption || SidecarSubtitle.offIsLocal(playsOriginal: playsOriginal, current: plan?.subtitleTrack(report.subtitleTrackId)) else {
                report.requestSubtitle(nil)
                report.sessionCommand(["kind": "tracks", "subtitleTrackId": NSNull()])
                return nil
            }
            report.chooseSubtitle(nil)
            sidecar.forget()
            player?.set("sid", "no")
            report.publish(state, seekTarget: reportedSeekTarget, force: true)
            return nil
        }
        guard let track = plan?.subtitleTrack(id) else {
            return "No such subtitle track"
        }
        if track.isPgsWindow {
            report.chooseSubtitle(id)
            applySidecar()
            report.publish(state, seekTarget: reportedSeekTarget, force: true)
            return nil
        }
        if !track.isVobSubWindow, track.externalURL.flatMap(resolve) != nil {
            // Added now, or once the media has loaded (applyTracks).
            report.chooseSubtitle(id)
            applySidecar()
            return nil
        }
        let index = track.streamIndex
        guard playsOriginal, let index, let trackId = state.trackId(type: "sub", streamIndex: index) else {
            // The server applies it (over its HLS, with a new source). A sidecar on screen goes now, and the
            // report takes the server's answer rather than keeping the viewer's earlier sidecar choice, which
            // the new source would otherwise add again on top of the server's subtitle.
            report.requestSubtitle(id)
            player?.clearHLSCaption()
            applySidecar()
            report.sessionCommand(["kind": "tracks", "subtitleTrackId": id])
            return nil
        }
        report.chooseSubtitle(id)
        player?.clearPgsWindow()
        sidecar.forget()
        player?.set("sid", String(trackId))
        return nil
    }

    /// Replays a plan as if it had just arrived (retry).
    private func setPlanObject(_ plan: VelaPlan) {
        guard let path = plan.selectedPath, let text = path.url, let url = resolve(text) else {
            return
        }
        self.plan = plan
        guard host.attached else {
            return
        }
        start(plan, path: path, url: url, source: plan.sourceKey(path))
    }

    private func number(_ value: Any?) -> Double? {
        (value as? Double) ?? (value as? Int).map(Double.init) ?? (value as? String).flatMap(Double.init)
    }
}

extension PlaybackSession: SystemMediaOwner {
    /// The Siri Remote's or Control Center's command, through the same paths as the `command` prop.
    @discardableResult
    func systemMediaCommand(_ command: SystemMediaCommand) -> Bool {
        let failure: String?
        switch command {
        case .play:
            failure = perform(["type": "play"])
        case .pause:
            failure = perform(["type": "pause"])
        case .toggle:
            failure = perform(["type": state.phase == .playing ? "pause" : "play"])
        case .skip(let seconds):
            report.seekReason = "system"
            failure = perform(["type": "seekBy", "seconds": seconds])
        case .seek(let position):
            // A channel has no beginning to go to: a place before its window is not one the viewer saw.
            if plan?.isLive == true, LiveTimeline.isBefore(state.live, position) { return false }
            report.seekReason = "system"
            failure = perform(["type": "seek", "seconds": position])
        case .enableAudio(let trackId):
            failure = perform(["type": "audio", "trackId": trackId])
        case .enableSubtitle(let trackId):
            failure = perform(["type": "subtitle", "trackId": trackId])
        case .disableSubtitle:
            failure = perform(["type": "subtitle", "trackId": NSNull()])
        case .next, .previous:
            // A video takes no next or previous; its style never registers them.
            return false
        }
        guard failure == nil else {
            report.seekReason = nil
            return false
        }
        report.publish(state, seekTarget: reportedSeekTarget, force: true)
        updateNowPlaying()
        return true
    }
}
