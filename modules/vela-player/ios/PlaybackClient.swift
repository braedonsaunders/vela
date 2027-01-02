// Native engine seam. The property vocabulary is shared with PlayerState so the
// session/chrome/reporting code remains independent of the rendering engine.
import AetherEngine
import AVFoundation
import AVKit
import Combine
import CoreImage
import Foundation
#if os(iOS) || os(tvOS)
import UIKit
#endif

@MainActor
final class PlaybackClient {
    enum Event {
        case fileLoaded
        case endFile(reason: Int32, error: Int32, displayRefusal: [String: Any]? = nil)
        case localSeekDone(request: UUID, position: Double)
        case presentation(position: Double, waiting: Bool, seeking: Bool, rendering: Bool, landed: UUID?)
        case refused(status: Int)
        case originalLost(position: Double)
        case readRetriesExhausted
        case shutdown
    }
    var onProperty: ((String, Any?) -> Void)?
    var onEvent: ((Event) -> Void)?
    var onBackend: ((String) -> Void)?
    /// A Dolby Vision original on an Apple TV output whose HDR is unproven. The engine's software rung
    /// (taken on CoreMedia, LiveJoin and VideoConfiguration failures) would show Dolby Vision through its
    /// own renderer with no display check; declined, such a failure goes to server recovery instead.
    var declinesSoftwareEscalation = false
    var watchesDisplayRefusal = false
    private let rendering: PlaybackRendering
    private let preview: Bool
    private let isLive: Bool
    private let lowLatencySeconds: Double?
    private let remoteHLS: Bool
    private let timelineOrigin: Double
    private let prefersOpeningVariant: Bool
    private let openingHDR10FrameRate: Double?
    private let loops: Bool
    /// The picture fills the view (cropping) instead of fitting it; a full-screen watch changes it as it plays.
    private var aspectFill: Bool
    private let retainPausedPicture: Bool
    /// A multiview tile's index: its own engine beside the others, a `.secondary` shared output.
    private let tile: Int?
    private var frameOutput: AVPlayerItemVideoOutput?
    private weak var outputItem: AVPlayerItem?
    private var reportedFirstFrame = false
    private var frameReadyForCurrentLoad = false
    private static let frameContext = CIContext()
    private var failed = false
    private var reconnecting = false
    private var readRetryStarted: TimeInterval?
    private var lastRemoteHLSItem: AVPlayerItem?
    private var remoteHLSReadErrors: AnyCancellable?
    private var remoteHLSItemStatus: NSKeyValueObservation?
    private var loggedRemoteVariant: String?
    private var hlsDolbyVisionProbe: Task<Void, Never>?
    private var hlsDolbyVision: HLSDolbyVision?
    private var captionDiscovery: Task<Void, Never>?
    private var captionSelectionObservation: AnyCancellable?
    private var captionItem: AVPlayerItem?
    private var captionGroup: AVMediaSelectionGroup?
    private var captionOptions: [String: AVMediaSelectionOption] = [:]
    private var captionChoice: String?
    private var remoteHLSRetryDeadline: Task<Void, Never>?
    private var remoteHLSRetryPosition: Double?
    private var readRetryAttempt = 0
    private var engine: AetherEngine?
    /// Bytes delivered (through the scoped reader, and Aether's own pull from the source), and the
    /// furthest of Aether's startup checkpoints passed: they grow while a slow start still gets somewhere
    /// (the snapshot's loadProgress). A reload after a read failure passes the same checkpoints again,
    /// which is not progress, so only a new furthest counts; its reconnect attempts deliver no bytes.
    private let received = ReceivedBytes()
    private var startupReached: Int64 = 0
    /// Aether's source bytes (`demuxerBytesFetched`, once a second): those of earlier loads, and this one's.
    private var fetchedBefore: Int64 = 0
    private var fetched: Int64 = 0
    /// Media bytes alone, for measuring the connection: Ether's links carry no headers, so Aether reads them
    /// itself and only its own count knows them.
    var receivedMediaBytes: Int64? {
        let bytes = received.total + fetchedBefore + fetched
        return bytes > 0 ? bytes : nil
    }
    var loadProgress: Int64 { received.total + fetchedBefore + fetched + startupReached }
    /// The newest video frame the engine decoded, and whether the picture moves with the clock
    /// (PresentationProgress): `paused-for-cache` and `time-pos` report what is on screen.
    private let frames = FrameFrontier()
    private var presentation = PresentationProgress()
    private var seekCommand: UUID?
    private var localSeek: LocalSeekLanding?
    private var presentationTimer: Timer?
    /// Aether's reader is reconnecting to the source (`playbackPhase` stalled): logged, not a stall by
    /// itself while what it buffered still plays.
    private var readerStalled = false
    /// A reused engine can still publish the outgoing item's values until the new item loads.
    /// During audio correction the new item can accept a seek before setup finishes.
    private var loadPhase = LocalSeekLanding.LoadPhase.loading
    private var engineLoaded: Bool { loadPhase == .loaded }
    private var reportedStarved: Bool?
    private var subscriptions = Set<AnyCancellable>()
    private var liveRateObservation: NSKeyValueObservation?
    /// What the live clock runs at while a channel makes up time it lost; AVPlayer's own catch-up is never used.
    private var livePace: Float = 1
    /// Close to the newest place AVPlayer offers. Reaching it faster than live ends the item.
    private var atLiveEnd = false
    private var liveItemObservation: NSKeyValueObservation?
    private var displayCriteriaObservation: NSKeyValueObservation?
    private var displayObservers: [NSObjectProtocol] = []
    private var lastLiveDiagnostic = Date.distantPast
    /// The live window last emitted as `live-window`.
    private var liveWindow: LiveWindowReading?
    /// Where the loaded media ended when AVPlayer noted that the live playlist no longer grows.
    private var playlistStoppedAt: Double?
    private var lastCacheDiagnostic = Date.distantPast
    private var lastFormatDiagnostic = Date.distantPast
    #if os(iOS) || os(tvOS)
    private let upscaling = VideoUpscaling()
    private var lastUpscalingDiagnostic = Date.distantPast
    private var upscalingDiagnostics: String?
    private static let showUpscalingDiagnostics = Bundle.main.object(forInfoDictionaryKey: "VelaUpscalingDiagnostics") as? Bool == true
    #endif
    /// Halved each time the volume still ran out under the budget (storageExhausted), at most twice.
    private var cacheShrink = 1.0
    private var formatDescription: NSDictionary?
    private var audioShaping = AudioShaping()

    var audioShapingFacts: (state: String, available: Bool)? {
        guard engineLoaded, let engine else { return nil }
        let state = engine.audioShapingState
        return (state.rawValue, state != .unavailable && engine.videoRoute != .remoteBypass)
    }

    func setAudioShaping(_ value: AudioShaping) {
        guard audioShaping != value else { return }
        audioShaping = value
        if engineLoaded { engine?.setAudioShaping(value) }
    }

    private var preferences = PlaybackPreferences.current
    /// A full-screen watch: not a preview or a multiview tile. Only it takes the viewer's delivery choices.
    private var fullScreen: Bool { !preview && tile == nil }
    private var loadTask: Task<Void, Never>?
    private var headers: [String] = []
    private var properties: [String: Any] = [:]
    private var url: URL?
    private var start = 0.0
    private var dead = false
    private var paused: Bool
    private var volume: Float = 1
    private var outputVolume: Float { muted || PlaybackSilence.on ? 0 : volume }
    private var muted: Bool
    private var audio: Int?
    private var audioReload: AudioReloadCursor?
    private var windowedSubtitles: WindowedSubtitles?
    private var activePgsWindow: PgsPlaybackWindow?
    private var pgsSidecar: (track: Int, url: URL)?
    private var pgsSelected = false
    private var subtitle: Int?
    /// The viewer's subtitle delay for this title, in seconds (positive shows cues later).
    private var subtitleOffset = 0.0
    private var textSidecarOrigin: Double?
    private static let logSubtitleSeeks = ProcessInfo.processInfo.environment["VELA_SUBTITLE_SEEK_DEBUG"] == "1"
    private var subtitleSeekLogDeadline: TimeInterval?
    /// The viewer's playback speed. Pitch-preserving on every route (Aether pins TimeDomain stretching);
    /// a live stream always plays at 1×.
    private var rate: Float = 1
    /// A full-screen watch's picture in picture; previews and tiles have none.
    let pictureInPicture: PictureInPicture?
    // Idle engines are reused across titles. A mounted client leases its engine exclusively,
    // including while a paused outgoing picture overlaps the next view.
    private static var primaryEngine: AetherEngine?
    private static var previewEngine: AetherEngine?

    init(rendering: PlaybackRendering, preview: Bool = false, paused: Bool = false, muted: Bool = false,
         loops: Bool = false, aspectFill: Bool = false, isLive: Bool = false, remoteHLS: Bool = false, retainPausedPicture: Bool = false,
         tile: Int? = nil, lowLatencySeconds: Double? = nil, prefersOpeningVariant: Bool = false,
         openingHDR10FrameRate: Double? = nil, timelineOrigin: Double = 0) {
        self.prefersOpeningVariant = prefersOpeningVariant
        self.openingHDR10FrameRate = openingHDR10FrameRate
        self.lowLatencySeconds = lowLatencySeconds
        self.retainPausedPicture = retainPausedPicture
        self.tile = tile
        self.rendering = rendering
        self.preview = preview
        self.paused = paused
        self.muted = muted
        self.isLive = isLive
        self.remoteHLS = remoteHLS
        self.timelineOrigin = timelineOrigin
        self.loops = loops
        self.aspectFill = aspectFill
        rendering.setAspectFill(aspectFill)
        pictureInPicture = !preview && tile == nil && PictureInPicture.supported ? PictureInPicture(automatic: true) : nil
    }

    func layout() {
        rendering.layout()
    }

    func setCaptionInsets(_ insets: CaptionInsets) {
        rendering.setCaptionInsets(insets)
        drawCaptions()
    }

    /// Fit or fill the picture while it plays (the viewer's choice on a phone or tablet).
    func setAspectFill(_ fill: Bool) {
        guard fill != aspectFill else { return }
        aspectFill = fill
        engine?.videoGravity = fill ? .resizeAspectFill : .resizeAspect
        rendering.setAspectFill(fill)
        layout()
    }

    func value(_ name: String) -> Any? { properties[name] }

    func selectHLSCaption(_ id: String) -> Bool {
        guard captionOptions[id] != nil else { return false }
        set("sid", "no")
        captionChoice = id
        applyHLSCaption()
        return true
    }

    func clearHLSCaption() {
        captionChoice = nil
        applyHLSCaption()
    }

    private func applyHLSCaption(pinOff: Bool = false) {
        guard let item = captionItem, let group = captionGroup else { return }
        let option = captionChoice.flatMap { captionOptions[$0] }
        let selected = item.currentMediaSelection.selectedMediaOption(in: group)
        let ownsOverlay = windowedSubtitles != nil || textSidecarOrigin != nil
        if pinOff || (selected != option && (ownsOverlay || option != nil || captionOptions.values.contains { $0 == selected })) {
            item.select(option, in: group)
        }
        let active = item.currentMediaSelection.selectedMediaOption(in: group) != nil
        if active != (properties["native-legible-subtitle"] as? Bool ?? false) {
            emit("native-legible-subtitle", active)
        }
    }

    private static func nativeCaptionCodec(_ option: AVMediaSelectionOption) -> String? {
        let subtypes = option.mediaSubTypes.map(\.uint32Value)
        if subtypes.contains(kCMClosedCaptionFormatType_CEA608) { return "cea-608" }
        if subtypes.contains(kCMClosedCaptionFormatType_CEA708) { return "cea-708" }
        return option.mediaType == .closedCaption ? "closed-captions" : nil
    }

    private func observeHLSCaptions(_ item: AVPlayerItem?) {
        captionDiscovery?.cancel()
        captionSelectionObservation = nil
        captionItem = item
        captionGroup = nil
        captionOptions = [:]
        emit("hls-captions", nil)
        emit("native-legible-subtitle", false)
        guard let item, fullScreen else { return }
        captionDiscovery = Task { @MainActor [weak self, item] in
            guard let self, !Task.isCancelled, self.captionItem === item else { return }
            self.engine?.currentAVPlayer?.appliesMediaSelectionCriteriaAutomatically = false
            var discovered = try? await item.asset.loadMediaSelectionGroup(for: .legible)
            if discovered?.options.isEmpty != false, item.status == .unknown {
                for await status in item.publisher(for: \.status).values where status != .unknown { break }
                guard !Task.isCancelled else { return }
                discovered = try? await item.asset.loadMediaSelectionGroup(for: .legible)
            }
            guard let group = discovered, !group.options.isEmpty,
                  !Task.isCancelled, self.captionItem === item, !self.dead else { return }
            // AVPlayer may have selected a caption before the app discovered its group. Turn it
            // off before fetching metadata, which can take longer than the first caption cue.
            if self.captionChoice == nil, let selected = item.currentMediaSelection.selectedMediaOption(in: group),
               Self.nativeCaptionCodec(selected) != nil {
                item.select(nil, in: group)
            }
            let manifest = await self.readHLSCaptionDeclarations()
            guard !Task.isCancelled, self.captionItem === item else { return }
            var options: [String: AVMediaSelectionOption] = [:]
            var facts: [[String: Any]] = []
            for (index, option) in group.options.enumerated() where option.isPlayable {
                let title = option.commonMetadata.first { $0.commonKey == .commonKeyTitle }
                let declaredName = try? await title?.load(.stringValue)
                let declaration = manifest[declaredName ?? option.displayName]
                guard let codec = declaration?.codec ?? Self.nativeCaptionCodec(option) else { continue }
                let language = declaration?.language ?? option.extendedLanguageTag ?? "und"
                let id = declaration.map { "av-hls-cc-\($0.codec)-\($0.service)" } ?? "av-hls-cc-\(index)"
                options[id] = option
                var fact: [String: Any] = ["id": id, "label": language == "und" ? declaredName ?? option.displayName : option.displayName,
                                          "language": language, "codec": codec]
                if let declaration { fact["captionService"] = declaration.service }
                facts.append(fact)
            }
            guard !Task.isCancelled, self.captionItem === item else { return }
            self.captionGroup = group
            self.captionOptions = options
            let selected = item.currentMediaSelection.selectedMediaOption(in: group)
            self.applyHLSCaption(pinOff: selected == nil || options.values.contains { $0 == selected })
            self.captionSelectionObservation = NotificationCenter.default
                .publisher(for: AVPlayerItem.mediaSelectionDidChangeNotification, object: item)
                .sink { [weak self, weak item] _ in
                    Task { @MainActor in
                        guard let self, let item, self.captionItem === item else { return }
                        self.applyHLSCaption()
                    }
                }
            self.emit("hls-captions", facts)
        }
    }

    private func readHLSCaptionDeclarations() async -> [String: HLSCaptionDeclaration] {
        guard let url else { return [:] }
        return HLSCaptionDeclaration.parse(await Self.readHLSMaster(url))
    }

    private static func readHLSMaster(_ url: URL) async -> String {
        let request = ScopedMediaRequest(url: url, access: nil, offset: nil, count: 512 * 1024,
                                         followsCrossOriginRedirects: false)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                DispatchQueue.global(qos: .utility).async {
                    let body = (try? request.run()).flatMap { String(data: $0.data, encoding: .utf8) } ?? ""
                    continuation.resume(returning: body)
                }
            }
        } onCancel: {
            request.cancel()
        }
    }

    private func emit(_ name: String, _ value: Any?) {
        properties[name] = value
        onProperty?(name, value)
    }
    func setStringList(_ name: String, _ values: [String]) {
        if name == "http-header-fields" { headers = values }
    }
    func set(_ name: String, _ value: String) {
        switch name {
        case "aid":
            audio = Int(value)
            if let audio {
                if engineLoaded, audioReload == nil { engine?.selectAudioTrack(index: audio) }
                emit("aid", Int64(audio))
            }
        case "sid":
            clearHLSCaption()
            clearPgsWindow()
            clearWindowedSubtitles()
            textSidecarOrigin = nil
            subtitle = Int(value)
            if let subtitle { engine?.selectSubtitleTrack(index: subtitle); emit("sid", Int64(subtitle)) }
            else { engine?.clearSubtitle(); emit("sid", nil) }
        default: break
        }
    }

    /// A paused audio pick can rebuild while the engine clock still reads the outgoing item.
    /// Reopen with the watched position explicitly, including a seek that is still landing.
    func selectAudio(_ index: Int64, resumingAt position: Double) {
        guard let url, loadPhase.acceptsSeek || audioReload != nil, !failed else {
            set("aid", String(index))
            return
        }
        loadTask?.cancel()
        audio = Int(index)
        start = position
        audioReload = AudioReloadCursor(position: position)
        loadPhase = .loading
        emit("aid", index)
        reportPresentation()
        load(url)
    }
    func set(_ name: String, flag: Bool) {
        if name == "pause" { paused = flag }
        if name == "mute" { muted = flag }
        if name == "pause" {
            if flag && retainPausedPicture { freezePicture() }
            if !flag { rendering.clearFrozenPicture() }
            flag ? engine?.pause() : engine?.play()
        }
        if name == "mute" { engine?.volume = outputVolume }
    }
    func set(_ name: String, double: Double) {
        if name == "sub-delay" {
            subtitleOffset = max(-600, min(600, double))
            // Aether keeps decoded cues this far either side of the clock for the overlay's offset.
            engine?.maximumSubtitleOffsetSeconds = abs(subtitleOffset)
            emit("sub-delay", subtitleOffset)
            resetSubtitleWindow()
            drawCaptions()
        }
        if name == "live-pace" {
            livePace = Float(max(1, min(1.1, double)))
            applyLivePace()
        }
        if name == "speed" {
            rate = Float(max(0.5, min(2, double)))
            if !isLive { engine?.setRate(rate) }
            emit("speed", Double(rate))
        }
        if name == "volume" { volume = Float(double / 100) }
        if name == "volume" { engine?.volume = outputVolume }
    }
    /// Writing a rate starts a paused player, so only a playing one is changed.
    private func applyLivePace() {
        guard isLive, let player = engine?.currentAVPlayer, player.rate > 0 else { return }
        let pace = atLiveEnd ? 1 : livePace
        if abs(player.rate - pace) > 0.001 { player.rate = pace }
    }
    var bufferedSeekRanges: [Range<Double>] {
        guard remoteHLS, let item = engine?.currentAVPlayer?.currentItem else { return [] }
        return item.loadedTimeRanges.compactMap { value in
            let range = value.timeRangeValue
            let start = range.start.seconds
            let end = CMTimeRangeGetEnd(range).seconds
            guard start.isFinite, end.isFinite, start < end else { return nil }
            return start..<end
        }
    }

    func command(_ args: [String], seekRequest: UUID? = nil) {
        switch args.first {
        case "loadfile":
            guard args.count > 1, let url = URL(string: args[1]) else { return }
            let firstLoad = self.url == nil
            audioReload = nil
            self.url = url
            if let flags = args.last?.split(separator: ",") {
                for flag in flags where flag.hasPrefix("start=") { start = Double(flag.dropFirst(6)) ?? 0 }
            }
            if ["http", "https", "file"].contains(url.scheme?.lowercased() ?? "") {
                load(url, adoptingQueuedSeek: firstLoad)
            }
            else { failPath() }
        case "seek":
            let departure = localSeek?.departure ?? (properties["time-pos"] as? Double) ?? start
            guard args.count > 1, let target = Double(args[1]), target.isFinite, !dead, !failed else {
                if let seekRequest { onEvent?(.localSeekDone(request: seekRequest, position: departure)) }
                return
            }
            let command = seekRequest ?? UUID()
            seekCommand = command
            subtitleSeekLogDeadline = nil
            let exact = args.last == "absolute+exact"
            localSeek = seekRequest.map { LocalSeekLanding(request: $0, target: target, departure: departure, exact: exact) }
            resetSubtitleWindow()
            drawCaptions()
            if seekRequest != nil {
                dispatchLocalSeek()
            } else if let engine {
                Task { @MainActor [weak self] in
                    await self?.performSeek(to: target, exact: exact, command: command, engine: engine)
                }
            }
        case "live-edge":
            // A live stream without a rewind window: Aether places the playhead behind the edge itself.
            guard args.count > 1, let offset = Double(args[1]), let engine else { return }
            resetSubtitleWindow()
            drawCaptions()
            Task { @MainActor in await engine.seekToLiveEdge(offsetSeconds: offset) }
        default: break
        }
    }
    /// Keep the latest user seek in Vela until Aether can accept it. Aether can schedule
    /// a deferred replay that would otherwise run after a more recent command.
    private func dispatchLocalSeek() {
        guard loadPhase.acceptsSeek, localSeek?.queued == true, let request = localSeek?.request else { return }
        Task { @MainActor [weak self] in
            guard let self, let engine = self.engine else { return }
            let ready = self.loadPhase.acceptsSeek && engine.isSessionReady && engine.state != .loading
            guard let target = self.localSeek?.takeTarget(request: request, ready: ready) else { return }
            await self.performSeek(to: target, exact: self.localSeek?.exact == true, command: request, engine: engine)
        }
    }

    private func performSeek(to target: Double, exact: Bool, command: UUID, engine: AetherEngine) async {
        guard seekCommand == command, self.engine === engine, !dead, !failed else { return }
        audioReload = nil
        await engine.seek(to: target, exact: exact)
    }

    private func load(_ url: URL, adoptingQueuedSeek: Bool = false) {
        clearPgsWindow()
        loadPhase = .loading
        subtitleSeekLogDeadline = nil
        resetSubtitleWindow(reload: true)
        if let opening = LocalSeekLanding.openingPosition(localSeek, at: start,
                                                          adoptingQueuedSeek: adoptingQueuedSeek,
                                                          supportsInitialPosition: !isLive) {
            seekCommand = nil
            start = opening
            finishLocalSeek(.reloaded(position: opening))
        }
        loadTask = Task { @MainActor [weak self] in
            guard let self, !self.dead else { return }
            self.liveRateObservation = nil
            self.liveItemObservation = nil
            self.hlsDolbyVisionProbe?.cancel()
            self.hlsDolbyVision = nil
            self.remoteHLSReadErrors = nil
            self.remoteHLSItemStatus = nil
            self.loggedRemoteVariant = nil
            self.lastRemoteHLSItem = nil
            self.playlistStoppedAt = nil
            self.observeHLSCaptions(nil)
            self.subscriptions.removeAll()
            #if os(iOS) || os(tvOS)
            self.upscaling.stop()
            self.upscalingDiagnostics = nil
            #endif
            self.rendering.removeSurface()
            self.formatDescription = nil
            self.presentation.restart(at: self.start)
            self.reportedFirstFrame = false
            self.frameReadyForCurrentLoad = false
            self.emit("audio-only-output", false)
            self.emit("video-pts", nil)
            self.emit("hls-variant", nil)
            self.frames.clear()
            self.readerStalled = false
            do {
                // Upstream messages may contain media URLs. Keep grant URLs out of logs.
                EngineLog.handler = { _ in }
                let preview = self.preview
                // A tile never borrows the reusable engines: up to four play at once, each its own.
                let cached = self.engine ?? (self.tile != nil ? nil : preview ? Self.previewEngine : Self.primaryEngine)
                let engine = try cached ?? AetherEngine()
                if self.tile == nil { if preview { Self.previewEngine = nil } else { Self.primaryEngine = nil } }
                self.engine = engine
                engine.logTag = self.tile.map { "tile\($0)" }
                let frames = self.frames
                engine.setSoftwareVideoFrameTimeObserver { frames.note(CMTimeGetSeconds($0.presentation), generation: $0.generation) }
                engine.setNativeVideoFrameTimeObserver { frames.note(CMTimeGetSeconds($0.source), generation: $0.epoch) }
                engine.maximumSubtitleOffsetSeconds = abs(self.subtitleOffset)
                engine.videoGravity = self.aspectFill ? .resizeAspectFill : .resizeAspect
                // Only a full-screen watch plays on behind the home screen (or in its PiP window); a
                // preview or a tile releases its pipeline there, as before the app had a background mode.
                engine.backgroundPlaybackEnabled = self.fullScreen
                try self.rendering.bind(engine: engine)
                #if os(iOS) || os(tvOS)
                self.upscaling.onChange = { [weak self] in
                    guard let self, !self.dead else { return }
                    if (self.properties["ai-upscaling-supported"] as? Bool ?? false) != self.upscaling.eligible {
                        self.emit("ai-upscaling-supported", self.upscaling.eligible)
                    }
                    self.publishFormat()
                }
                #endif
                self.pictureInPicture?.attach(engine)
                self.layout()
                engine.volume = self.outputVolume
                engine.diagnostics.$sessionCacheStatus.removeDuplicates().sink { [weak self] status in
                    self?.logCacheStatus(status)
                }.store(in: &self.subscriptions)
                // Published values initially belong to the previous load on this reused
                // engine. Only subsequent transitions can fail this client's source.
                if self.remoteHLS {
                    engine.$currentAVPlayerItem.dropFirst().sink { [weak self] item in
                        guard let self else { return }
                        if let item { self.observeRemoteHLSItem(item) }
                        self.observeHLSCaptions(item)
                    }.store(in: &self.subscriptions)
                }
                engine.$state.dropFirst().sink { [weak self] state in
                    guard let self, !self.dead else { return }
                    switch state {
                    case .playing: self.emit("pause", false)
                    case .paused: self.emit("pause", true)
                    case .ended:
                        if self.received.refusedStatus != nil {
                            Task { @MainActor [weak self] in self?.failPath() }
                            return
                        }
                        // Without an end in its playlist a channel is not over. AVPlayer says so about two
                        // minutes after it opened one whose playlist stood at that moment, with 25 s still loaded.
                        if self.isLive, let item = self.lastRemoteHLSItem, item.duration.isIndefinite {
                            Task { @MainActor [weak self] in self?.failPath(liveStopped: true) }
                            return
                        }
                        if self.retainPausedPicture { self.freezePicture() }
                        if self.received.originalLost {
                            self.onEvent?(.originalLost(position: self.properties["time-pos"] as? Double ?? self.start))
                        } else {
                            self.emit("eof-reached", true)
                            self.onEvent?(.endFile(reason: 0, error: 0))
                        }
                        if self.loops { self.load(url) }
                    // @Published delivers before assigning. Stop after that setter returns,
                    // otherwise its error assignment can overwrite stop()'s idle state.
                    case .error: Task { @MainActor [weak self] in self?.failPath() }
                    default: break
                    }
                }.store(in: &self.subscriptions)
                // The replayed value is from the previous item on a reused engine.
                engine.$hasFirstFrameReadyForDisplay.dropFirst().sink { [weak self] ready in
                    guard let self, let time = self.engine?.clock.currentTime else { return }
                    self.frameReadyForCurrentLoad = ready
                    self.reportVideoFrame(at: time)
                }.store(in: &self.subscriptions)
                engine.$subtitleCues.dropFirst().sink { [weak self] _ in
                    // @Published delivers before assigning the new cues.
                    Task { @MainActor [weak self] in self?.drawCaptions() }
                }.store(in: &self.subscriptions)
                engine.clock.$currentTime.sink { [weak self] time in
                    if let self, self.remoteHLSRetryPosition == nil, self.readRetryStarted != nil, time > self.start + 10 {
                        self.readRetryStarted = nil
                        self.readRetryAttempt = 0
                    }
                    self?.prepareFrameOutput()
                    self?.reportPresentation()
                    self?.reportVideoFrame(at: time)
                    self?.drawCaptions()
                    self?.publishFormat()
                    if let self, self.isLive, !self.preview,
                       Date().timeIntervalSince(self.lastLiveDiagnostic) >= 2,
                       let player = self.engine?.currentAVPlayer {
                        self.lastLiveDiagnostic = Date()
                        let item = player.currentItem
                        let edge = item?.seekableTimeRanges.last?.timeRangeValue
                        let offset = edge.map { CMTimeGetSeconds(CMTimeRangeGetEnd($0)) - player.currentTime().seconds } ?? .nan
                        let window = self.liveWindow
                        print("[vela-live] rate=\(player.rate) position=\(player.currentTime().seconds) offset=\(offset) status=\(player.timeControlStatus.rawValue)"
                              + " route=\(self.engine?.videoRoute.rawValue ?? "none") window=\(window?.start ?? .nan)...\(window?.edge ?? .nan) latency=\(window?.latency ?? .nan)")
                        if let target = self.lowLatencySeconds, let item {
                            NSLog("%@", "[vela-live] edgeOffset=\(offset) target=\(target) recommended=\(item.recommendedTimeOffsetFromLive.seconds)"
                                  + " configured=\(item.configuredTimeOffsetFromLive.seconds) forwardBuffer=\(item.preferredForwardBufferDuration)"
                                  + " waitsToMinimizeStalling=\(player.automaticallyWaitsToMinimizeStalling)")
                            if let events = item.accessLog()?.events, let event = events.last {
                                NSLog("%@", "[vela-live] accessEvent=\(events.count) startup=\(event.startupTime)"
                                      + " indicatedBitrate=\(event.indicatedBitrate) mediaRequests=\(event.numberOfMediaRequests)")
                            }
                        }
                    }
                }.store(in: &self.subscriptions)
                engine.$audioDelivery.dropFirst().sink { [weak self] delivery in
                    if delivery == .droppedNoPipeline {
                        Task { @MainActor [weak self] in self?.failPath() }
                    }
                    Task { @MainActor [weak self] in self?.publishFormat(force: true) }
                }.store(in: &self.subscriptions)
                engine.$activeAudioTrackIndex.sink { [weak self] in self?.emit("aid", $0.map { Int64($0) }) }.store(in: &self.subscriptions)
                engine.$activeSubtitleTrackIndex.sink { [weak self] in self?.emit("sid", $0.map { Int64($0) }) }.store(in: &self.subscriptions)
                engine.$videoFormat.sink { [weak self, weak engine] format in
                    if let engine { self?.publishVideoParams(engine, format: format) }
                    Task { @MainActor [weak self] in self?.publishFormat(force: true) }
                }.store(in: &self.subscriptions)
                engine.$duration.sink { [weak self] in self?.emit("duration", $0) }.store(in: &self.subscriptions)
                engine.$playbackPhase.sink { [weak self] phase in
                    if case .stalled = phase { self?.readerStalled = true } else { self?.readerStalled = false }
                }.store(in: &self.subscriptions)
                if self.isLive, !preview {
                    // Aether publishes its live window on every clock tick, and once a second while paused;
                    // `behindLiveSeconds` is assigned last, so the edge and range are current when it fires.
                    engine.clock.$behindLiveSeconds.sink { [weak self] _ in self?.readLiveWindow() }.store(in: &self.subscriptions)
                }
                engine.seekEvents.sink { [weak self] event in
                    self?.seekEvent(event)
                }.store(in: &self.subscriptions)
                engine.$isSeeking.sink { [weak self] seeking in
                    if seeking {
                        self?.frames.clear()
                        #if os(iOS) || os(tvOS)
                        self?.upscaling.invalidateFrame()
                        #endif
                    }
                }.store(in: &self.subscriptions)
                engine.clock.$bufferedPosition.sink { [weak self, weak engine] buffered in
                    // Aether never lets the buffered end trail its clock, so over a starved picture it
                    // runs on with the clock: nothing is buffered beyond what is on screen then.
                    guard let self, let engine else { return }
                    let shown = self.properties["time-pos"] as? Double ?? buffered
                    self.emit("demuxer-cache-time", buffered - engine.clock.currentTime <= 0.05 ? min(buffered, shown) : buffered)
                }.store(in: &self.subscriptions)
                // AVPlayer plays a remote HLS itself (nativeRemoteHLS): no Aether demuxer pulls from the source then,
                // and AVPlayer's own transfer from the origin (its access log) is what arrives. On the loopback and
                // software routes that figure is the loopback's or the demuxer's, so the demuxer's count stands.
                let avPlayerFetches = self.remoteHLS && self.headers.isEmpty
                engine.diagnostics.$liveTelemetry.dropFirst().sink { [weak self] telemetry in
                    guard let self, let telemetry else { return }
                    let demuxed = telemetry.demuxerBytesFetched
                    let bytes = avPlayerFetches && demuxed == 0 ? telemetry.networkTransferredBytes ?? 0 : demuxed
                    // A new load counts from zero: what the last one fetched stays counted.
                    if bytes < self.fetched { self.fetchedBefore += self.fetched }
                    self.fetched = bytes
                }.store(in: &self.subscriptions)
                engine.$startupProgress.sink { [weak self] progress in
                    guard let self, let progress else { return }
                    self.startupReached = max(self.startupReached, Int64(progress.completed))
                }.store(in: &self.subscriptions)
                let source: MediaSource
                if self.headers.isEmpty {
                    source = .url(url)
                } else {
                    guard let access = VelaMediaAccessStore.snapshot,
                          !access.headers(for: url).isEmpty else { throw PlaybackError("Media access expired") }
                    source = .custom(ScopedAetherReader(url: url, access: access, received: self.received, live: self.isLive))
                }
                self.onBackend?("aether")
                // All grant headers stay in the scoped byte reader. Aether's own requests,
                // including HLS resources and external subtitles, receive no credentials.
                var opts = LoadOptions(httpHeaders: [:], matchContentEnabled: !preview,
                                       isLive: self.isLive, nativeRemoteHLS: self.remoteHLS && self.headers.isEmpty,
                                       initialSubtitleTrackID: self.subtitle, autoplay: !self.paused)
                if opts.nativeRemoteHLS, !self.isLive, !preview, self.tile == nil,
                   self.prefersOpeningVariant {
                    self.observeHLSOpening(on: engine)
                }
                opts.progressiveSegmentDelivery = true
                // Keep live HLS on AVPlayer: the software feeder
                // automatically re-places the playhead after a rebuffer.
                if self.isLive { opts.clampsLiveResumeToWindow = false }
                if self.isLive && opts.nativeRemoteHLS {
                    opts.nativeRemoteHLSIngestFallback = false
                    // AVPlayer picks its initial live position while mounting the item. Supply
                    // the plan's target there, before the post-load buffer tuning can run.
                    opts.liveEdgeCushionSeconds = self.lowLatencySeconds
                }
                // A guide/hero picture never owns the HDMI mode. Disabling matching alone
                // still permits criteria writes in Aether; host ownership suppresses all writes.
                if preview { opts.displayCriteriaOwner = .host }
                // Tiles share the device's outputs: none writes display criteria or owns Now Playing,
                // and the audio session stays up until the last engine stops.
                if self.tile != nil {
                    opts.sharedOutputRole = .secondary
                    opts.displayCriteriaOwner = .host
                    opts.matchContentEnabled = false
                }
                self.preferences.configure(&opts, fullScreen: self.fullScreen)
                opts.audioShaping = self.audioShaping
                if self.declinesSoftwareEscalation { opts.escalatesToSoftwarePath = false }
                self.configureCache(&opts)
                // libass draws ASS/SSA as authored from the raw events, header and container fonts.
                if ASSSubtitles.isAvailable && !preview { opts.preserveASSMarkup = true }
                self.rendering.configureLoad(options: &opts, preview: preview)
                if opts.nativeRemoteHLS, self.fullScreen, opts.matchContentEnabled,
                   let rate = self.openingHDR10FrameRate,
                   try await self.rendering.prepareOpeningHDR10(frameRate: rate) {
                    opts.displayCriteriaOwner = .host
                }
                try Task.checkCancellation()
                _ = try await engine.load(source: source, startPosition: self.start, options: opts,
                                          audioSourceStreamIndex: self.audio.map(Int32.init))
                guard !Task.isCancelled, !self.dead, !self.failed else { return }
                // A corrective audio seek must also wait for readiness. Otherwise Aether
                // can queue it and replay it after a newer user seek.
                while self.audioReload != nil, self.localSeek == nil,
                      !engine.isSessionReady || engine.state == .loading {
                    try await Task.sleep(for: .milliseconds(100))
                }
                if let reload = self.audioReload, self.localSeek == nil,
                   !self.audioReloadLanded(reload, engine: engine) {
                    // The new item can already accept a user seek while this correction awaits landing.
                    self.loadPhase = .correctingAudio
                    await engine.seek(to: reload.position, exact: true)
                    guard !Task.isCancelled, !self.dead, !self.failed else { return }
                }
                self.loadPhase = .loaded
                self.drawCaptions()
                if opts.audioShaping != self.audioShaping { engine.setAudioShaping(self.audioShaping) }
                if self.remoteHLS, let item = engine.currentAVPlayer?.currentItem, self.captionItem !== item {
                    self.observeHLSCaptions(item)
                }
                self.readHLSVariant()
                self.startPresentationTimer()
                self.reportPresentation()
                if self.isLive, let player = engine.currentAVPlayer {
                    let target = self.lowLatencySeconds
                    // Aether starts AVPlayer before its item is ready. Keep automatic stall
                    // minimization on for live HLS so a cold attach can finish prerolling.
                    self.liveItemObservation = player.observe(\.currentItem, options: [.initial, .new]) { player, _ in
                        Task { @MainActor in
                            player.currentItem?.automaticallyPreservesTimeOffsetFromLive = false
                            player.currentItem?.configuredTimeOffsetFromLive = target.map {
                                CMTime(seconds: $0, preferredTimescale: 1000)
                            } ?? .invalid
                            if let target { player.currentItem?.preferredForwardBufferDuration = target }
                        }
                    }
                    self.liveRateObservation = player.observe(\.rate, options: [.initial, .new]) { [weak self] _, _ in
                        Task { @MainActor in
                            self?.applyLivePace()
                        }
                    }
                }
                // A new source starts at 1× in Aether; the viewer's speed carries over (not on live).
                if !self.isLive, self.rate != 1 { engine.setRate(self.rate) }
                self.pictureInPicture?.rebuild()
                if self.remoteHLSRetryPosition == nil, self.properties["reconnecting"] as? Bool == true {
                    self.emit("reconnecting", false)
                }
                self.readLiveWindow()
                self.emit("track-list", engine.audioTracks.map { self.track($0, type: "audio") } + engine.subtitleTracks.map { self.track($0, type: "sub") })
                self.publishVideoParams(engine, format: engine.videoFormat)
                self.onEvent?(.fileLoaded)
                self.dispatchLocalSeek()
            } catch is CancellationError {} catch {
                guard !Task.isCancelled, !self.dead else { return }
                self.failPath()
            }
        }
    }
    /// The live window on the axis of `time-pos`, emitted as `live-window` when it changes. On AVPlayer's
    /// remote HLS route the clock is the item's own time, so the window is the item's seekable range and
    /// its latency AVPlayer's recommended offset from live. Aether's loopback and software routes publish
    /// their window on the session axis the clock uses; without a DVR window it has an edge and no start.
    private func readLiveWindow() {
        guard isLive, !preview, !dead, let engine else { return }
        var reading: LiveWindowReading?
        switch engine.videoRoute {
        case .remoteBypass:
            guard let item = engine.currentAVPlayer?.currentItem else { break }
            let ranges = item.seekableTimeRanges.map(\.timeRangeValue).filter { $0.start.isNumeric && $0.duration.isNumeric }
            guard let first = ranges.first, let last = ranges.last else { break }
            let offset = item.recommendedTimeOffsetFromLive
            let latency = offset.isNumeric && offset.seconds > 0 ? offset.seconds : 6
            let now = item.currentTime().seconds
            // To the half second, so that its noise alone is no news.
            let zero = item.currentDate().flatMap { date in
                now.isFinite ? Date(timeIntervalSince1970: ((date.timeIntervalSince1970 - now) * 2).rounded() / 2) : nil
            }
            // AVPlayer moves this end on with the clock even while nothing new is published.
            var edge = CMTimeRangeGetEnd(last).seconds
            atLiveEnd = edge - now < 1.5
            if atLiveEnd, livePace > 1 { applyLivePace() }
            if let stopped = playlistStoppedAt {
                let loaded = loadedEnd(item) ?? stopped
                if loaded > stopped + 0.5 { playlistStoppedAt = nil } else { edge = max(first.start.seconds, min(edge, loaded)) }
            }
            // AVPlayer's recommendation is three target durations.
            reading = LiveWindowReading(start: first.start.seconds, edge: edge,
                                        latency: latency, segment: max(2, latency / 3), source: "seekable", zero: zero)
        case .loopback, .software:
            guard engine.liveEdgeTime > 0 else { break }
            let target = engine.liveTargetDurationSeconds
            reading = LiveWindowReading(start: engine.seekableLiveRange?.lowerBound, edge: engine.liveEdgeTime,
                                        latency: target.map { 3 * $0 } ?? 6, segment: target ?? 2, source: "playlist")
        default:
            break
        }
        guard reading != liveWindow else { return }
        liveWindow = reading
        emit("live-window", reading)
    }

    /// Ether puts the primed variant first in this master. The usual Aether item
    /// publisher hops to the main actor after attachment. Observe the AVPlayer
    /// directly so the preference is set during the item change, before preroll.
    private func observeHLSOpening(on engine: AetherEngine) {
        engine.$currentAVPlayer
            .map { player -> AnyPublisher<AVPlayerItem?, Never> in
                guard let player else { return Empty<AVPlayerItem?, Never>().eraseToAnyPublisher() }
                return player.publisher(for: \.currentItem, options: [.new]).eraseToAnyPublisher()
            }
            .switchToLatest()
            .sink { item in item?.startsOnFirstEligibleVariant = true }
            .store(in: &subscriptions)
    }

    /// The segment cache's share of the device, from the space free now (PlaybackCacheBudget). Orphaned
    /// sessions are swept first so their bytes count as free. Previews and tiles take a quarter share.
    private func configureCache(_ options: inout LoadOptions) {
        let swept = PlaybackCacheBudget.removeStaleSessions()
        guard let free = PlaybackCacheBudget.freeBytes() else { return }
        let budget = PlaybackCacheBudget.plan(freeBytes: free, shrink: fullScreen ? cacheShrink : cacheShrink * 0.25)
        options.sessionCacheByteBudget = budget.byteBudget
        options.sessionCacheHardLimitBytes = budget.hardLimit
        options.sessionCacheFreeReserveBytes = budget.freeReserve
        #if os(macOS)
        if fullScreen, !isLive { options.forwardBufferSegments = PlaybackCacheBudget.aheadSegments(hardLimit: budget.hardLimit) }
        #endif
        print("[vela-aether-cache] budget free=\(free) swept=\(swept) limit=\(budget.hardLimit) reserve=\(budget.freeReserve) shrink=\(cacheShrink)")
    }

    /// Source → output facts for the info card, at most once a second unless a route or format changed.
    private func publishFormat(force: Bool = false) {
        guard !dead, !failed, !preview, let engine else { return }
        guard force || Date().timeIntervalSince(lastFormatDiagnostic) >= 1 else { return }
        lastFormatDiagnostic = Date()
        #if os(iOS) || os(tvOS)
        let activeUpscaling: Bool? = fullScreen && VideoUpscaling.availableOnDevice ? upscaling.active : nil
        let upscalingDiagnostics = Self.showUpscalingDiagnostics && fullScreen ? self.upscalingDiagnostics : nil
        #else
        let activeUpscaling: Bool? = nil
        let upscalingDiagnostics: String? = nil
        #endif
        let dv = engine.videoRoute == .remoteBypass ? hlsDolbyVision : nil
        let dvOutput = dv.map { supportsHLSDolbyVision($0) }
        if fullScreen, tile == nil {
            rendering.matchHLSDolbyVision(frameRate: engine.sourceVideoFrameRate ?? openingHDR10FrameRate ?? 24,
                                           compatibleBase: dv?.compatibility == 1 ? dvOutput.map { !$0 } : nil)
        }
        if let dv, let dvOutput, dvOutput || dv.compatibility == 1 {
            publishVideoParams(engine, format: dvOutput ? .dolbyVision : .hdr10)
        }
        var format = PlaybackFormat.describe(engine, preferences: preferences, display: rendering.displayMatch(),
                                             hlsDolbyVision: dv, hlsDolbyVisionOutput: dvOutput == true)
        if let activeUpscaling, format["videoOut"] is [String: Any] || engine.nativePlayerLayer != nil {
            var output = format["videoOut"] as? [String: Any] ?? [:]
            output["aiUpscalingActive"] = activeUpscaling
            output["aiUpscalingDiagnostics"] = upscalingDiagnostics
            format["videoOut"] = output
        }
        let next = format as NSDictionary
        guard next != formatDescription else { return }
        let first = formatDescription == nil
        formatDescription = next
        emit("format", next as? [String: Any])
        if first || force, let data = try? JSONSerialization.data(withJSONObject: next, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            print("[vela-format] \(text)")
        }
    }

    /// The viewer changed a delivery choice: the playing title takes it at the current position.
    func apply(preferences next: PlaybackPreferences) {
        guard next != preferences else { return }
        var previous = preferences
        preferences = next
        previous.aiUpscaling = next.aiUpscaling
        updateUpscaling()
        guard previous != next else { return }
        guard fullScreen, let engine, let url, !dead else { return }
        let fullScreen = self.fullScreen
        Task { @MainActor [weak self] in
            do {
                _ = try await engine.reloadAtCurrentPosition { next.configure(&$0, fullScreen: fullScreen) }
                self?.publishFormat(force: true)
            } catch {
                guard let self, !self.dead else { return }
                self.start = (self.properties["time-pos"] as? Double) ?? self.start
                self.load(url)
            }
        }
    }

    private func publishVideoParams(_ engine: AetherEngine, format: VideoFormat) {
        guard !dead, !failed, engine.sourceVideoWidth > 0, engine.sourceVideoHeight > 0 else { return }
        let gamma: String
        switch format {
        case .sdr: gamma = "bt.1886"
        case .hlg: gamma = "hlg"
        default: gamma = "pq"
        }
        var params: [String: Any] = ["w": Int64(engine.sourceVideoWidth), "h": Int64(engine.sourceVideoHeight), "gamma": gamma]
        if preview {
            let size = engine.softwareDisplaySize ?? engine.currentAVPlayer?.currentItem?.presentationSize
            if let size, size.width > 0, size.height > 0 {
                params["w"] = Double(size.width)
                params["h"] = Double(size.height)
            } else {
                params["w"] = Double(engine.sourceVideoWidth) * engine.sourceVideoPixelAspectRatio
            }
        }
        if format == .dolbyVision { params["dovi"] = true }
        if NSDictionary(dictionary: params) != properties["video-params"] as? NSDictionary {
            emit("video-params", params)
        }
    }

    private func logCacheStatus(_ status: SessionCacheStatus, force: Bool = false) {
        guard force || status.lastFailure != nil || Date().timeIntervalSince(lastCacheDiagnostic) >= 15 else { return }
        lastCacheDiagnostic = Date()
        func number(_ value: Int?) -> Any { value.map { $0 as Any } ?? NSNull() }
        let fields: [String: Any] = [
            "route": String(describing: status.route), "capability": String(describing: status.capability),
            "requestedBudgetBytes": number(status.requestedBudgetBytes),
            "volumeSafetyLimitBytes": number(status.volumeSafetyLimitBytes),
            "baseEffectiveBudgetBytes": status.baseEffectiveBudgetBytes,
            "playbackSafeFloorBytes": status.playbackSafeFloorBytes, "effectiveBudgetBytes": status.effectiveBudgetBytes,
            "hardLimitBytes": number(status.hardLimitBytes), "freeDiskReserveBytes": status.freeDiskReserveBytes,
            "residentBytes": status.currentResidentBytes, "forwardBytes": status.currentForwardBytes,
            "stagingBytes": status.stagingBytes, "forwardSegments": status.forwardWindowSegments,
            "backwardSegments": status.backwardWindowSegments, "producerParked": status.producerParked,
            "diskAdmissionWaiting": status.diskAdmissionWaiting, "evictionCount": status.evictionCount,
            "hardWindowFloorExceeded": status.hardWindowFloorExceeded, "rejectedWrites": status.rejectedDiskWrites,
            "lastFailure": status.lastFailure.map { String(describing: $0) } ?? "none",
            "cleanupReason": status.cleanupReason.map { String(describing: $0) } ?? "none",
            "cleanupResult": String(describing: status.cleanupResult),
        ]
        if let data = try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) { print("[vela-aether-cache] \(text)") }
    }

    private func track(_ track: TrackInfo, type: String) -> [String: Any] {
        ["id": Int64(track.id), "ff-index": Int64(track.id), "type": type, "title": track.name,
         "lang": track.language ?? "und", "codec": track.codec, "external": track.isExternal]
    }
    func selectSidecarSubtitle(_ url: URL, format: String?, origin: Double) {
        guard let engine else { return }
        set("sid", "no")
        let codec = ExternalSubtitleTrack.codecName(url: url, formatHint: format)
        // Whole text documents keep title timestamps. Aether's bitmap reader owns its source PTS.
        if !isLive, codec != "pgssub" { textSidecarOrigin = origin }
        applyHLSCaption()
        let track = engine.addExternalSubtitleTrack(ExternalSubtitleTrack(url: url, formatHint: format))
        engine.selectSubtitleTrack(index: track.id)
        drawCaptions()
    }

    func selectWindowedSubtitle(_ url: URL, origin: Double) {
        clearHLSCaption()
        set("sid", "no")
        windowedSubtitles = WindowedSubtitles(url: url, origin: origin, access: VelaMediaAccessStore.snapshot)
        applyHLSCaption()
        drawCaptions()
    }

    func setPgsWindow(_ window: PgsPlaybackWindow?, origin: Double) {
        guard engineLoaded, let engine, !pgsSelected || activePgsWindow != window else { return }
        set("sid", "no")
        pgsSelected = true
        activePgsWindow = window
        guard let data = window?.sup(origin: origin), !data.isEmpty else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).sup")
        do {
            try data.write(to: url, options: .atomic)
            let track = engine.addExternalSubtitleTrack(ExternalSubtitleTrack(url: url))
            pgsSidecar = (track.id, url)
            engine.selectSubtitleTrack(index: track.id)
        } catch {
            try? FileManager.default.removeItem(at: url)
        }
    }

    func clearPgsWindow() {
        pgsSelected = false
        activePgsWindow = nil
        guard let pgsSidecar else { return }
        self.pgsSidecar = nil
        engine?.removeExternalSubtitleTrack(id: pgsSidecar.track)
        try? FileManager.default.removeItem(at: pgsSidecar.url)
    }

    private func clearWindowedSubtitles() {
        guard windowedSubtitles != nil else { return }
        resetSubtitleWindow()
        self.windowedSubtitles = nil
        // Clear the visible cue immediately, including when the clock is paused.
        rendering.setWindowedSubtitleCues([])
        if let engine { rendering.drawCaptions(engine: engine, time: 0) }
        rendering.setWindowedSubtitleCues(nil)
    }

    private func resetSubtitleWindow(reload: Bool = false, landingAt mediaTime: Double? = nil) {
        guard let windowedSubtitles else { return }
        windowedSubtitles.reset(reload: reload, landingAt: mediaTime)
        publishSubtitleError()
    }

    private func publishSubtitleError() {
        let error = windowedSubtitles?.failed == true
            ? "Could not load subtitles. Retrying automatically." : nil
        if error != properties["subtitle-error"] as? String { emit("subtitle-error", error) }
    }

    private func drawCaptions() {
        guard let engine else { return }
        let target = localSeek?.target ?? audioReload?.position ?? (engineLoaded ? nil : start)
        // Ether's VOD windows are already rebased to item time by SubtitleWindow.
        // Both that coordinate and whole-file title time must follow the seek/display
        // clock. The decoder's source PTS is reserved for Aether's own cues.
        let origin = windowedSubtitles != nil && !isLive ? 0 : textSidecarOrigin
        let time = windowedSubtitles != nil && isLive
            ? SubtitleWindow.cueTime(sourceTime: engine.clock.sourceTime, positioningAt: target, delay: subtitleOffset)
            : SubtitleWindow.playbackCueTime(sourceTime: engine.clock.sourceTime,
            mediaTime: subtitleMediaTime(engine), positioningAt: target, delay: subtitleOffset, titleOrigin: origin)
        if let windowedSubtitles {
            windowedSubtitles.poll(mediaTime: time) { [weak self] in
                self?.drawCaptions()
            }
            publishSubtitleError()
            rendering.setWindowedSubtitleCues(windowedSubtitles.cues)
        } else {
            // Embedded/ASS/PGS cues come from Aether's current decode window. It owns
            // their source-PTS mapping and re-anchors its readers when the seek lands.
            rendering.setWindowedSubtitleCues(target == nil && time.isFinite ? nil : [])
        }
        rendering.drawCaptions(engine: engine, time: time)
        if let deadline = subtitleSeekLogDeadline, target == nil,
           windowedSubtitles?.waitingForCues != true || ProcessInfo.processInfo.systemUptime >= deadline {
            subtitleSeekLogDeadline = nil
            let cues = windowedSubtitles?.cues ?? engine.subtitleCues
            let active = cues.first { $0.startTime <= time && time < $0.endTime }
            let cueStart = active.map { String($0.startTime + (windowedSubtitles != nil ? timelineOrigin : 0)) } ?? "none"
            let from = windowedSubtitles?.requestedCursor.map { String($0) } ?? "none"
            let item = engine.currentAVPlayer?.currentTime().seconds ?? engine.clock.currentTime
            print("[vela-subtitle-seek] item=\(item) sourcePTS=\(engine.clock.sourceTime)"
                  + " followsPicture=\(engine.clock.sourceTimeFollowsPicture) origin=\(timelineOrigin)"
                  + " from_ms=\(from) cueStart=\(cueStart)")
        }
    }

    var controlsPosition: Double? { engine.map { subtitleMediaTime($0) } }
    var controlsBufferEnd: Double? { engine?.clock.bufferedPosition }
    var controlsRate: Double { Double(rate) }

    private func subtitleMediaTime(_ engine: AetherEngine) -> Double {
        if engine.videoRoute == .remoteBypass, let itemTime = engine.currentAVPlayer?.currentTime().seconds,
           itemTime.isFinite { return itemTime }
        return engine.clock.currentTime
    }
    private func supportsHLSDolbyVision(_ facts: HLSDolbyVision) -> Bool {
        #if os(iOS) || os(tvOS)
        guard preferences.dolbyVision == .auto else { return false }
        #if os(iOS)
        if facts.profile == 8 && facts.compatibility == 1 {
            guard #available(iOS 27, *) else { return false }
        }
        #endif
        return AVPlayer.eligibleForHDRPlayback && AVPlayer.availableHDRModes.contains(.dolbyVision)
        #else
        return false
        #endif
    }

    private func observeHLSDolbyVision(_ item: AVPlayerItem) {
        hlsDolbyVisionProbe?.cancel()
        hlsDolbyVision = nil
        guard !preview, tile == nil, headers.isEmpty, let url else { return }
        hlsDolbyVisionProbe = Task { @MainActor [weak self, weak item] in
            guard let item else { return }
            async let manifest = Self.readHLSMaster(url)
            if item.status == .unknown {
                for await status in item.publisher(for: \.status).values where status != .unknown { break }
            }
            guard !Task.isCancelled, item.status == .readyToPlay else { return }
            let master = await manifest
            var previousURI: String?
            var first = true
            while !Task.isCancelled {
                do {
                    guard let self, !self.dead, !self.failed, self.lastRemoteHLSItem === item else { return }
                    let uri = item.accessLog()?.events.last?.uri
                    if first || uri != previousURI {
                        var evidence: HLSDolbyVision?
                        for track in item.tracks where track.isEnabled && track.assetTrack?.mediaType == .video {
                            guard let assetTrack = track.assetTrack else { continue }
                            let descriptions = (try? await assetTrack.load(.formatDescriptions)) ?? []
                            evidence = descriptions.lazy.compactMap { HLSDolbyVision(description: $0) }.first
                            if evidence != nil { break }
                        }
                        guard !Task.isCancelled, self.lastRemoteHLSItem === item else { return }
                        self.hlsDolbyVision = evidence ?? HLSDolbyVision.declared(in: master, base: url, active: uri.flatMap { URL(string: $0) })
                        self.publishFormat(force: true)
                        previousURI = uri
                        // A remote video track can appear after readyToPlay.
                        first = !item.tracks.contains { $0.assetTrack?.mediaType == .video }
                    }
                }
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private func observeRemoteHLSItem(_ item: AVPlayerItem) {
        observeHLSDolbyVision(item)
        lastRemoteHLSItem = item
        remoteHLSReadErrors = NotificationCenter.default.publisher(for: AVPlayerItem.newErrorLogEntryNotification, object: item)
            .sink { [weak self, weak item] _ in
                Task { @MainActor in
                    guard let self, let item, item === self.lastRemoteHLSItem else { return }
                    self.noteRemoteHLSReadError(item)
                }
            }
        noteRemoteHLSReadError(item)
        #if os(tvOS)
        if watchesDisplayRefusal {
            // AVPlayer can fail before Aether reports the item. Use the same failure
            // path so grant errors, exhausted reads and local retries keep priority.
            remoteHLSItemStatus = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
                Task { @MainActor [weak self, weak item] in
                    guard let self, let item, item === self.lastRemoteHLSItem,
                          self.displayRefusal(item) != nil else { return }
                    self.failPath()
                }
            }
        }
        #endif
    }

    private func loadedEnd(_ item: AVPlayerItem) -> Double? {
        item.loadedTimeRanges.map { CMTimeRangeGetEnd($0.timeRangeValue) }.filter(\.isNumeric).map(\.seconds).max()
    }

    private func noteRemoteHLSReadError(_ item: AVPlayerItem) {
        // "Playlist File unchanged for longer than 1.5 * target duration"
        if isLive, !dead, item.errorLog()?.events.last?.errorStatusCode == -12888 { playlistStoppedAt = loadedEnd(item) }
        guard !dead, !failed, let event = item.errorLog()?.events.last,
              let status = mediaHTTPStatus(code: event.errorStatusCode, comment: event.errorComment) else { return }
        if status == 401 || status == 403 {
            // AVPlayer can keep reloading a refused live playlist without failing the item.
            Task { @MainActor [weak self, weak item] in
                guard let self, let item, item === self.lastRemoteHLSItem else { return }
                self.failPath(refusedStatus: status)
            }
            return
        }
        guard remoteHLSRetryPosition == nil, transientMediaHTTPStatus(status) else { return }
        // AVPlayer may keep fetching internally without failing the item. Count that
        // time in the same window as a host-initiated reopen.
        let now = ProcessInfo.processInfo.systemUptime
        let began = readRetryStarted ?? now
        readRetryStarted = began
        remoteHLSRetryPosition = presentation.position ?? start
        let remaining = max(0, mediaReadRetryBudget - (now - began))
        remoteHLSRetryDeadline = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(remaining * 1_000_000_000)) } catch { return }
            self?.failPath(readBudgetExpired: true)
        }
        reportPresentation()
    }

    private func clearRemoteHLSRetry() {
        remoteHLSRetryDeadline?.cancel()
        remoteHLSRetryDeadline = nil
        remoteHLSRetryPosition = nil
    }

    private func displayRefusal(_ item: AVPlayerItem?) -> [String: Any]? {
        #if os(tvOS)
        guard watchesDisplayRefusal, remoteHLS, !preview, tile == nil, !reportedFirstFrame, !frameReadyForCurrentLoad,
              let item, item.status == .failed,
              let code = TVHDRCapability.displayRejectionCode(
                item.error as NSError?, errorLogCodes: item.errorLog()?.events.map(\.errorStatusCode) ?? [])
        else { return nil }
        return ["code": code, "eligible": AVPlayer.eligibleForHDRPlayback, "switching": TVHDROutput.switchingModes]
        #else
        return nil
        #endif
    }

    private func failPath(readBudgetExpired: Bool = false, refusedStatus: Int? = nil, liveStopped: Bool = false) {
        guard !dead, !failed, !reconnecting || readBudgetExpired || refusedStatus != nil else { return }
        defer { if failed { presentationTimer?.invalidate() } }
        if received.originalLost {
            start = localSeek?.departure ?? (properties["time-pos"] as? Double) ?? start
            finishLocalSeek(.reloaded(position: start))
            failed = true
            clearRemoteHLSRetry()
            engine?.stop()
            onEvent?(.originalLost(position: start))
            return
        }
        // The volume ran out even inside the budget (other apps wrote meanwhile): play on from here with a
        // smaller cache rather than ask the server for a transcode, which needs the same disk.
        if let failure = engine?.errorInfo, failure.kind.rawValue == "storageExhausted", cacheShrink > 0.3, let url {
            cacheShrink /= 2
            start = localSeek?.departure ?? (properties["time-pos"] as? Double) ?? start
            finishLocalSeek(.reloaded(position: start))
            print("[vela-aether-cache] storage exhausted; reloading with shrink=\(cacheShrink)")
            logCacheStatus(engine!.diagnostics.sessionCacheStatus, force: true)
            engine?.stop()
            load(url)
            return
        }
        // AVPlayer's error log can expose the HTTP status, but AVFoundation does
        // not give the host the response headers for the failed HLS request.
        let failure = engine?.errorInfo
        let item = engine?.currentAVPlayerItem ?? lastRemoteHLSItem
        let event = item?.errorLog()?.events.last
        let itemError = item?.error as NSError?
        let underlyingError = itemError?.userInfo[NSUnderlyingErrorKey] as? NSError
        let typedHTTPCode = failure.flatMap {
            $0.kind == .sourceRateLimited || $0.kind == .sourceRefused ? $0.underlyingCode : nil
        }
        let httpStatus = refusedStatus ?? received.refusedStatus ??
            mediaHTTPStatus(code: event?.errorStatusCode, comment: event?.errorComment) ??
            mediaHTTPStatus(code: underlyingError?.code, comment: underlyingError?.localizedDescription) ??
            mediaHTTPStatus(code: typedHTTPCode, comment: remoteHLS ? failure?.message : nil)
        let ioCodes = [-110, -104, -1001, -1005, -1009, -1004]
        let retryRead = readBudgetExpired || liveStopped || (httpStatus.map(transientMediaHTTPStatus) ??
            (ioCodes.contains(Int(failure?.underlyingCode ?? 0)) || ioCodes.contains(Int(failure?.ffmpegErrorCode ?? 0))))
        if retryRead, !readBudgetExpired, let url {
            let now = ProcessInfo.processInfo.systemUptime
            let began = readRetryStarted ?? now
            readRetryStarted = began
            if let wait = mediaRetryWait(attempt: readRetryAttempt, elapsed: now - began, retryAfter: nil, live: isLive) {
                readRetryAttempt += 1
                loadTask?.cancel()
                start = localSeek?.departure ?? (properties["time-pos"] as? Double) ?? start
                reconnecting = true
                loadPhase = .loading
                audioReload = nil
                presentation.restart(at: start)
                finishLocalSeek(.reloaded(position: start))
                emit("reconnecting", true)
                liveRateObservation = nil
                liveItemObservation = nil
                subscriptions.removeAll()
                engine?.stop()
                reportPresentation()
                loadTask = Task { @MainActor [weak self] in
                    do { try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) } catch { return }
                    guard let self, !self.dead else { return }
                    self.reconnecting = false
                    self.load(url, adoptingQueuedSeek: true)
                }
                return
            }
        }
        let refusal = displayRefusal(item)
        failed = true
        clearRemoteHLSRetry()
        loadTask?.cancel()
        if engine?.hasFirstFrameReadyForDisplay == true {
            start = localSeek?.departure ?? (properties["time-pos"] as? Double) ?? start
        }
        finishLocalSeek(.reloaded(position: start))
        if let engine {
            logCacheStatus(engine.diagnostics.sessionCacheStatus, force: true)
            if let failure = engine.errorInfo {
                print("[vela-player] Aether failure kind=\(failure.kind) underlying=\(failure.underlyingCode ?? 0) ffmpeg=\(failure.ffmpegErrorCode ?? 0)")
            }
        }
        if retainPausedPicture { freezePicture() }
        liveRateObservation = nil
        liveItemObservation = nil
        hlsDolbyVisionProbe?.cancel()
        hlsDolbyVisionProbe = nil
        remoteHLSReadErrors = nil
        remoteHLSItemStatus = nil
        lastRemoteHLSItem = nil
        subscriptions.removeAll()
        pictureInPicture?.detach()

        engine?.stop()
        retire(engine)
        engine = nil
        #if os(iOS) || os(tvOS)
        upscaling.stop()
        #endif
        rendering.removeSurface()
        if let httpStatus, httpStatus == 401 || httpStatus == 403 {
            onEvent?(.refused(status: httpStatus))
        } else {
            print("[vela-player] AetherEngine refused path; requesting server recovery")
            onEvent?(retryRead ? .readRetriesExhausted : .endFile(reason: 4, error: -1, displayRefusal: refusal))
        }
    }

    private var subtitleWindowLandingTime: Double? {
        engine.map { (isLive ? $0.clock.sourceTime : subtitleMediaTime($0)) - subtitleOffset }
    }

    private func seekEvent(_ event: SeekEvent) {
        switch event.outcome {
        case .began:
            if event.origin == .deferred || (event.origin == .programmatic && event.departure != nil) {
                localSeek?.began(ticket: event.id, deferred: event.origin == .deferred)
            }
            if localSeek == nil {
                resetSubtitleWindow()
                drawCaptions()
            }
        case .superseded:
            if localSeek?.superseded(ticket: event.id) == true {
                finishLocalSeek(.interrupted(ticket: event.id))
            }
        case .stalled:
            if engine?.currentAVPlayer != nil {
                localSeek?.stalled(ticket: event.id)
            } else {
                finishLocalSeek(.interrupted(ticket: event.id))
            }
        case .rejected where event.origin == .deferred || (event.origin == .programmatic && event.departure != nil):
            finishLocalSeek(.rejected(ticket: event.id, target: event.target))
        case .landed:
            if localSeek != nil {
                // A late landing event can arrive before Aether lowers its seek gate.
                localSeek?.noteLanding(ticket: event.id)
                Task { @MainActor [weak self] in self?.reportPresentation() }
            } else {
                resetSubtitleWindow(landingAt: subtitleWindowLandingTime)
                drawCaptions()
            }
        default:
            break
        }
    }

    @discardableResult
    private func finishLocalSeek(_ ending: LocalSeekLanding.Ending, publish: Bool = true) -> UUID? {
        guard let result = LocalSeekLanding.finish(&localSeek, ending) else { return nil }
        seekCommand = nil
        if Self.logSubtitleSeeks {
            switch ending {
            case .landed, .presented: subtitleSeekLogDeadline = ProcessInfo.processInfo.systemUptime + 2
            default: break
            }
        }
        if engineLoaded || loadPhase == .correctingAudio {
            resetSubtitleWindow(landingAt: subtitleWindowLandingTime)
            drawCaptions()
        }
        properties["time-pos"] = result.position
        if publish { onEvent?(.localSeekDone(request: result.request, position: result.position)) }
        return result.request
    }

    /// Reports what is on screen (PresentationProgress): `paused-for-cache` while the engine waits, a
    /// reload is under way or the picture is starved, and a `time-pos` that holds
    /// where the picture stopped rather than following a clock that runs on without frames.
    private func reportPresentation() {
        guard !dead, !failed else { return }
        let starved: Bool
        let position: Double
        var seekLanding: LocalSeekLanding.Ending?
        var seeking = false
        var rendering = false
        if let reload = audioReload, let engine, engineLoaded, audioReloadLanded(reload, engine: engine) {
            audioReload = nil
        }
        if !loadPhase.acceptsSeek || audioReload != nil || engine == nil {
            // Loading, or between loads: nothing plays yet, at the start or where the last load reached.
            starved = true
            position = audioReload?.position ?? start
        } else if let engine {
            #if os(iOS) || os(tvOS)
            let backgroundAudio = fullScreen && UIApplication.shared.applicationState == .background
                && engine.nativePlayerLayer?.isReadyForDisplay != true
            #else
            let backgroundAudio = false
            #endif
            // The remote player owns its tracks, including muxed audio with no alternate rendition.
            let item = engine.videoRoute == .remoteBypass ? engine.currentAVPlayer?.currentItem : nil
            let remoteTracks = item?.status == .readyToPlay
                ? item?.tracks.filter { $0.isEnabled }.compactMap { $0.assetTrack?.mediaType } ?? [] : []
            let size = item?.presentationSize ?? .zero
            let audioOnlyOutput = PresentationOutput.audioOnly(
                audioRoute: engine.videoRoute == .audio, background: backgroundAudio, engineAudio: !engine.audioTracks.isEmpty,
                remoteAudio: remoteTracks.contains(.audio),
                remoteVideo: remoteTracks.contains(.video) || (size.width > 0 && size.height > 0))
            if properties["audio-only-output"] as? Bool != audioOnlyOutput { emit("audio-only-output", audioOnlyOutput) }
            let renderedSourceClock: Double? = !isLive && engine.videoRoute == .loopback
                && engine.clock.sourceTimeFollowsPicture
                && engine.hasFirstFrameReadyForDisplay
                && engine.nativePlayerLayer?.isReadyForDisplay != false ? engine.clock.sourceTime : nil
            let reading = PresentationProgress.Reading(
                clock: engine.clock.currentTime,
                sourceClock: engine.clock.sourceTimeFollowsPicture ? engine.clock.sourceTime : engine.clock.currentTime,
                now: ProcessInfo.processInfo.systemUptime,
                playing: engine.state == .playing,
                seeking: engine.isSeeking,
                // Aether's reader reconnecting is not a stall while frames it buffered still play.
                waiting: engine.isBuffering,
                framesExpected: !audioOnlyOutput && engine.clock.sourceTimeFollowsPicture && engine.sourceVideoWidth > 0
                    && (engine.videoRoute == .software || engine.videoRoute == .loopback),
                newestFrame: frames.newest, renderedSourceClock: renderedSourceClock,
                rendererPlaying: engine.currentAVPlayer?.timeControlStatus == .playing)
            (starved, position, rendering) = presentation.observe(reading)
            seeking = reading.seeking
            var picture: Double?
            if rendering {
                picture = renderedSourceClock ?? (engine.videoRoute == .remoteBypass ? engine.currentAVPlayer?.currentTime().seconds : nil)
            } else if renderedSourceClock == nil, reading.playing, reading.framesExpected {
                if engine.videoRoute == .loopback {
                    // AVPlayer can present cached segments without the muxer emitting new frames.
                    picture = reading.sourceClock
                } else if !starved, let frame = reading.newestFrame {
                    // The software clock can keep running over a frozen picture.
                    picture = min(frame, reading.sourceClock)
                }
            }
            if let request = localSeek?.request {
                let player = engine.currentAVPlayer
                let ready = engine.isSessionReady && !reading.seeking && !reading.waiting
                    && (reading.playing || engine.state == .paused)
                    && player?.timeControlStatus != .waitingToPlayAtSpecifiedRate
                // Remote HLS seeks and observations use item time. Subtitle polling
                // resumes from the engine's corrected source clock on completion.
                let seekPosition = engine.videoRoute == .remoteBypass ? player?.currentTime().seconds ?? position : position
                seekLanding = localSeek?.readyLanding(ready: ready, position: seekPosition, now: reading.now)
                if seekLanding == nil,
                   let landed = localSeek?.observe(seeking: !ready, picture: picture, position: position, rendering: rendering) {
                    seekLanding = .presented(request: request, position: landed)
                }
            }
        } else {
            return
        }
        let landed = seekLanding.flatMap { finishLocalSeek($0, publish: false) }
        let reportPosition = (landed == nil && (localSeek == nil || rendering))
            ? position : properties["time-pos"] as? Double ?? start
        if isLive, rendering, !starved, !seeking, !reconnecting, properties["reconnecting"] as? Bool == true {
            // A live reload can resume after replacing the item and its retry cursor.
            // Clear the published flag when the new picture actually advances.
            clearRemoteHLSRetry()
            readRetryStarted = nil
            readRetryAttempt = 0
            emit("reconnecting", false)
        }
        let changed = properties["paused-for-cache"] as? Bool != starved
            || properties["seeking"] as? Bool != seeking || properties["rendering"] as? Bool != rendering
            || properties["time-pos"] as? Double != reportPosition
        if changed || landed != nil {
            if preview && properties["paused-for-cache"] as? Bool != starved { emit("paused-for-cache", starved) }
            properties["paused-for-cache"] = starved
            properties["seeking"] = seeking
            properties["rendering"] = rendering
            properties["time-pos"] = reportPosition
            onEvent?(.presentation(position: reportPosition, waiting: starved, seeking: seeking, rendering: rendering, landed: landed))
        }
        if let retryPosition = remoteHLSRetryPosition, !reconnecting {
            if !starved, abs(position - retryPosition) > 0.25 {
                clearRemoteHLSRetry()
                readRetryStarted = nil
                readRetryAttempt = 0
                if properties["reconnecting"] as? Bool == true { emit("reconnecting", false) }
            } else if starved, properties["reconnecting"] as? Bool != true {
                emit("reconnecting", true)
            }
        }
        if starved != reportedStarved, !preview, tile == nil {
            // Without URLs: whether the picture moves, for a slow or dead start in the device log.
            print("[vela-player] presentation \(starved ? "starved" : "moving") at \(String(format: "%.2f", position))"
                  + " clock=\(String(format: "%.2f", engine?.clock.currentTime ?? .nan)) frame=\(String(format: "%.2f", frames.newest ?? .nan))"
                  + " seeking=\(seeking) rendered=\(rendering) buffering=\(engine?.isBuffering ?? false) reader=\(readerStalled) reloading=\(!engineLoaded) route=\(engine?.videoRoute.rawValue ?? "none")")
        }
        reportedStarved = starved
    }

    private func audioReloadLanded(_ reload: AudioReloadCursor, engine: AetherEngine) -> Bool {
        reload.landed(clock: engine.clock.currentTime,
                      picture: engine.clock.sourceTimeFollowsPicture ? engine.clock.sourceTime : nil,
                      seeking: engine.isSeeking)
    }

    /// Sample the active renderer. Demux probe dimensions describe only the source.
    private func readHLSVariant() {
        guard engineLoaded, !dead, !failed, remoteHLS, !preview, let engine else { return }
        let item = engine.currentAVPlayer?.currentItem
        let variant: HLSVariant?
        switch engine.videoRoute {
        case .remoteBypass:
            variant = item.map {
                let indicated = $0.accessLog()?.events.last?.indicatedBitrate ?? 0
                return HLSVariant(picture: HLSVideoSize($0.presentationSize),
                                  bitrate: indicated.isFinite && indicated > 0 ? indicated : nil)
            }
        case .software, .loopback:
            let probe = CGSize(width: Int(engine.sourceVideoWidth), height: Int(engine.sourceVideoHeight))
            variant = .demuxed(route: engine.videoRoute == .software ? .software : .loopback,
                               display: engine.softwareDisplaySize, presentation: item?.presentationSize, probe: probe)
        case .none, .audio:
            variant = nil
        }
        if variant != (properties["hls-variant"] as? HLSVariant) {
            emit("hls-variant", variant)
        }
        #if os(tvOS)
        if engine.videoRoute == .remoteBypass, let item {
            let format = "\(engine.videoFormat)", height = Int(item.presentationSize.height)
            if loggedRemoteVariant != "\(format) \(height)" {
                loggedRemoteVariant = "\(format) \(height)"
                TVHDROutput.logRemoteVariant(format: format, height: height)
            }
        }
        #endif
    }

    private func reportVideoFrame(at time: Double) {
        guard !dead, !failed, let engine, frameReadyForCurrentLoad,
              engine.nativePlayerLayer?.isReadyForDisplay ?? true else { return }
        guard !reportedFirstFrame || preview else { return }
        if !reportedFirstFrame {
            reportedFirstFrame = true
            if preview { publishVideoParams(engine, format: engine.videoFormat) }
        }
        emit("video-pts", time)
    }

    private func updateUpscaling() {
        #if os(iOS) || os(tvOS)
        guard VideoUpscaling.availableOnDevice, fullScreen, engineLoaded, !dead, !failed, let engine else { return }
        let player = engine.currentAVPlayer
        let item = player?.currentItem
        if Self.showUpscalingDiagnostics, let item, Date().timeIntervalSince(lastUpscalingDiagnostic) >= 10 {
            lastUpscalingDiagnostic = Date()
            let counts = item.accessLog()?.events.map(\.numberOfDroppedVideoFrames).filter { $0 >= 0 } ?? []
            let drops = counts.isEmpty ? "unknown" : String(counts.reduce(0, +))
            let thermal: String
            switch ProcessInfo.processInfo.thermalState {
            case .nominal: thermal = "nominal"
            case .fair: thermal = "fair"
            case .serious: thermal = "serious"
            case .critical: thermal = "critical"
            @unknown default: thermal = "unknown"
            }
            upscalingDiagnostics = "AVPlayer drops \(drops), Metal presented \(upscaling.processedFrames), "
                + "Metal misses \(upscaling.missedFrames), thermal \(thermal)"
            print("[vela-upscaling] position=\(item.currentTime().seconds) active=\(upscaling.active) \(upscalingDiagnostics ?? "")")
        }
        upscaling.update(player: player, nativeLayer: engine.nativePlayerLayer,
                         allowsSDR: engine.sourceVideoFormat == .sdr && engine.videoFormat == .sdr
                             && engine.sourceDVProfile == nil) { [weak self, weak engine, weak player, weak item] in
            guard let self, let engine, let player, let item, player.currentItem === item,
                  engine.currentAVPlayer === player, engine.sourceVideoFormat == .sdr,
                  engine.videoFormat == .sdr, engine.sourceDVProfile == nil,
                  !engine.isSeeking, self.localSeek == nil, self.pictureInPicture?.active != true,
                  !player.isExternalPlaybackActive, player.timeControlStatus == .playing,
                  !AVAudioSession.sharedInstance().currentRoute.outputs.contains(where: { $0.portType == .airPlay }),
                  UIApplication.shared.applicationState == .active,
                  self.captionGroup.map({ item.currentMediaSelection.selectedMediaOption(in: $0) == nil }) ?? true,
                  !item.tracks.contains(where: {
                      $0.isEnabled && ($0.assetTrack?.mediaType == .closedCaption || $0.assetTrack?.mediaType == .subtitle)
                  })
            else { return nil }
            return engine.nativePlayerLayer
        }
        #endif
    }

    /// A clock that stands still publishes nothing, so the picture is also checked four times a second.
    private func startPresentationTimer() {
        presentationTimer?.invalidate()
        let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.readHLSVariant()
                self?.updateUpscaling()
                self?.dispatchLocalSeek()
                self?.reportPresentation()
                if let self, let time = self.engine?.clock.currentTime {
                    self.reportVideoFrame(at: time)
                }
                if self?.windowedSubtitles != nil { self?.drawCaptions() }
            }
        }
        RunLoop.main.add(timer, forMode: .common)
        presentationTimer = timer
    }

    /// Native video layers clear on upstream failure, so the outgoing preview needs its own still.
    private func prepareFrameOutput() {
        guard retainPausedPicture, let item = engine?.currentAVPlayer?.currentItem, item !== outputItem else { return }
        if let output = frameOutput { outputItem?.remove(output) }
        let output = AVPlayerItemVideoOutput(pixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
        item.add(output)
        outputItem = item
        frameOutput = output
    }

    private func freezePicture() {
        var frame: CGImage?
        if let item = outputItem, let buffer = frameOutput?.copyPixelBuffer(forItemTime: item.currentTime(), itemTimeForDisplay: nil) {
            let image = CIImage(cvPixelBuffer: buffer)
            let scaled = image.transformed(by: CGAffineTransform(scaleX: min(1, 1280 / image.extent.width), y: min(1, 1280 / image.extent.width)))
            frame = Self.frameContext.createCGImage(scaled, from: scaled.extent)
        }
        rendering.freezePicture(frame: frame, aspectFill: aspectFill)
    }

    func destroy() {
        captionDiscovery?.cancel()
        captionDiscovery = nil
        captionSelectionObservation = nil
        captionItem = nil
        captionGroup = nil
        captionOptions = [:]
        presentationTimer?.invalidate(); presentationTimer = nil
        displayCriteriaObservation?.invalidate(); displayCriteriaObservation = nil
        displayObservers.forEach(NotificationCenter.default.removeObserver)
        displayObservers.removeAll()
        dead = true
        clearPgsWindow()
        clearWindowedSubtitles()
        rendering.clearFrozenPicture()
        if let output = frameOutput { outputItem?.remove(output) }
        frameOutput = nil
        outputItem = nil
        loadTask?.cancel()
        loadTask = nil
        liveRateObservation = nil
        liveItemObservation = nil
        hlsDolbyVisionProbe?.cancel()
        hlsDolbyVisionProbe = nil
        remoteHLSReadErrors = nil
        remoteHLSItemStatus = nil
        lastRemoteHLSItem = nil
        clearRemoteHLSRetry()
        subscriptions.removeAll()
        pictureInPicture?.detach()

        engine?.stop()
        retire(engine)
        engine = nil
        #if os(iOS) || os(tvOS)
        upscaling.stop()
        #endif
        rendering.removeSurface()
        onProperty = nil
        onEvent = nil
    }
}

extension PlaybackClient {
    /// A stopped engine goes back to its pool; a tile's is released (Aether counts it out on `stop()`).
    fileprivate func retire(_ engine: AetherEngine?) {
        engine?.setSoftwareVideoFrameTimeObserver(nil)
        engine?.setNativeVideoFrameTimeObserver(nil)
        guard tile == nil, let engine else { return }
        if preview { Self.previewEngine = engine } else { Self.primaryEngine = engine }
    }
}

struct PlaybackError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

/// The newest video frame the engine decoded in its current run, from Aether's frame-time observers
/// (called on its decode and pump threads). A new generation (a seek, a load) starts a new run.
final class FrameFrontier: @unchecked Sendable {
    private let lock = NSLock()
    private var generation: UInt64?
    private var latest: Double?

    func note(_ seconds: Double, generation next: UInt64) {
        guard seconds.isFinite else { return }
        lock.lock(); defer { lock.unlock() }
        if let generation, next < generation { return }
        if generation != next { generation = next; latest = seconds; return }
        latest = max(latest ?? seconds, seconds)
    }

    /// A seek began: frames before it say nothing about the picture after it.
    func clear() { lock.lock(); latest = nil; lock.unlock() }

    var newest: Double? { lock.lock(); defer { lock.unlock() }; return latest }
}
