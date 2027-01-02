// The contract's events in modules/vela-player/web/engine/model.ts shapes: snapshots (at most four a second, and on
// every state change), observations (at most one a second, at least one every ten), errors and command results.
import Foundation
import Network

final class PlayerReport {
    struct DiscoveredSubtitle: Equatable {
        let id: String
        let label: String
        let language: String
        let codec: String
        let forced: Bool
        let hearingImpaired: Bool

        var snapshot: [String: Any] {
            ["id": id, "label": label, "language": language, "codec": codec]
        }
    }

    private var source: (key: String, url: String?)?
    var audioTrackId: String?
    var subtitleTrackId: String?
    var audioClientOnly = false
    var subtitleClientOnly = false
    var backend: String?
    var volume: Double = 1
    var muted = false
    /// A picture-in-picture window can be opened for the playing title (PictureInPicture.available).
    var pip = false
    var audioShapingFacts: (() -> (state: String, available: Bool)?)?
    /// The viewer's playback speed, kept across sources as the web player keeps it; live reports 1×.
    var speed: Double = 1
    /// The web player's speeds (modules/vela-player/web/engine/host/telemetry.ts): AetherEngine caps video at 2×.
    static let speeds: [Double] = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

    private let emitSnapshot: ([String: Any]) -> Void
    private let emitObservation: ([String: Any]) -> Void
    private let emitError: ([String: Any]) -> Void
    private let emitSessionCommand: ([String: Any]) -> Void
    private var plan: VelaPlan?
    private var sequence = 0
    private var lastSnapshot = Date.distantPast
    private var lastPhase = ""
    private var lastObservation = Date.distantPast
    private var endedReported = ""
    private var planFailureKey: String?
    private var failureReported = ""
    private var firstFrame = FirstFrameReport()
    /// Playback is behind live enough to tell the viewer (LiveTimeline.behind), held between snapshots.
    private var liveBehind = false

    init(
        snapshot: @escaping ([String: Any]) -> Void,
        observation: @escaping ([String: Any]) -> Void,
        error: @escaping ([String: Any]) -> Void,
        sessionCommand: @escaping ([String: Any]) -> Void
    ) {
        emitSnapshot = snapshot
        emitObservation = observation
        emitError = error
        emitSessionCommand = sessionCommand
    }

    /// Embedded subtitle streams discovered only by the engine on an original file, in the same
    /// shape and ID space (`mpv-sub-<id>`) published by snapshots and Now Playing.
    func discoveredSubtitles(_ plan: VelaPlan, _ state: PlayerState) -> [DiscoveredSubtitle] {
        state.tracks.compactMap { track -> DiscoveredSubtitle? in
            guard plan.selectedPath?.isOriginalFile == true,
                  track["type"] as? String == "sub",
                  track["external"] as? Bool != true,
                  let id = track["id"] as? Int64
            else {
                return nil
            }
            let index = (track["ff-index"] as? Int64).map(Int.init)
            if let index, plan.subtitleTracks.contains(where: { $0.streamIndex == index }) {
                return nil
            }
            return DiscoveredSubtitle(
                id: "mpv-sub-\(id)",
                label: track["title"] as? String ?? track["lang"] as? String ?? "Subtitle \(id)",
                language: track["lang"] as? String ?? "und",
                codec: track["codec"] as? String ?? "",
                forced: track["forced"] as? Bool == true,
                hearingImpaired: track["hearing-impaired"] as? Bool == true
            )
        }
    }

    /// The selected audio track ID, falling back to the engine's currently playing audio stream
    /// when the report holds no explicit selection yet.
    func effectiveAudioTrackId(_ plan: VelaPlan, _ state: PlayerState) -> String? {
        if let audioTrackId {
            return audioTrackId
        }
        return plan.audioTracks.first {
            $0.streamIndex != nil && $0.streamIndex == state.streamIndex(type: "audio", id: state.audioId)
        }?.id
    }

    /// Asks the playback controller to apply a session command (packages/protocol SessionCommand) for the
    /// current generations; it answers with a newer plan.
    func sessionCommand(_ fields: [String: Any], displayRefusal: [String: Any]? = nil, recovery: Bool = false) {
        guard let plan else {
            return
        }
        var command = fields
        command["sourceGeneration"] = plan.sourceGeneration
        command["seekGeneration"] = plan.seekGeneration
        command["idempotencyKey"] = fields["idempotencyKey"] ?? UUID().uuidString.lowercased()
        var event: [String: Any] = ["sessionId": plan.sessionId, "command": command]
        if recovery { event["recovery"] = true }
        event["displayRefusal"] = displayRefusal.map { stamped($0, plan) }
        emitSessionCommand(event)
    }

    // A preparing plan may already be current while the player still has the previous source.
    private func stamped(_ refusal: [String: Any], _ plan: VelaPlan) -> [String: Any] {
        var fact = refusal
        fact["sessionId"] = plan.sessionId
        fact["revision"] = plan.revision
        fact["pathId"] = plan.selectedPathId
        fact["sourceGeneration"] = plan.sourceGeneration
        fact["seekGeneration"] = plan.seekGeneration
        fact["hasSource"] = hasSource(plan)
        return fact
    }

    /// The engine state belongs to this load, which can outlive a plan while the next path prepares.
    func bindSource(_ plan: VelaPlan, path: VelaPlanPath) {
        source = (plan.sourceKey(path), path.url)
    }

    func clearSource() {
        source = nil
        planFailureKey = nil
        backend = nil
    }

    func hasSource(_ plan: VelaPlan) -> Bool { currentPath(plan) != nil }

    private func currentPath(_ plan: VelaPlan) -> VelaPlanPath? {
        guard let path = plan.selectedPath, source?.key == plan.sourceKey(path), source?.url == path.url else { return nil }
        return path
    }

    /// A newer plan: the server's track choices, unless the viewer made their own on the device.
    func adopt(_ plan: VelaPlan, newSession: Bool) {
        let versionChanged = plan.changesVersion(from: self.plan)
        self.plan = plan
        if newSession || versionChanged {
            audioClientOnly = false
            subtitleClientOnly = false
        }
        if newSession {
            firstFrame.reset()
            sequence = 0
            liveBehind = false
        }
        if plan.selectedPath.map({ !$0.isOriginalFile }) == true {
            // A server path plays the tracks the server selects. A choice made among the original file's own
            // streams does not carry over to it; one about a sidecar does, as the player still draws it there.
            audioClientOnly = false
            if subtitleClientOnly && !Self.sidecarChoice(subtitleTrackId, in: plan) {
                subtitleClientOnly = false
            }
        }
        if !audioClientOnly {
            audioTrackId = plan.selectedAudioTrackId
        }
        if !subtitleClientOnly {
            subtitleTrackId = plan.selectedSubtitleTrackId
        }
    }

    /// Whether a subtitle choice made in the player concerns sidecars only: one chosen, or Off while the server
    /// selects none or a sidecar (which only the player draws).
    static func sidecarChoice(_ id: String?, in plan: VelaPlan) -> Bool {
        guard let id else {
            return plan.subtitleTrack(plan.selectedSubtitleTrackId)?.isExternal != false
        }
        if id.hasPrefix("av-hls-cc-") { return plan.selectedPath?.transport == "hls" }
        return plan.subtitleTrack(id)?.isExternal == true
    }

    /// The viewer's own audio choice, applied in the player (the original file's streams): later plans keep it.
    func chooseAudio(_ id: String) {
        audioTrackId = id
        audioClientOnly = true
    }

    /// An audio choice the server applies (a track the original file does not carry, or any over its HLS): shown
    /// as chosen meanwhile, and from here on the report follows the server's selection again, not an earlier
    /// choice the viewer made on the device.
    func requestAudio(_ id: String) {
        audioTrackId = id
        audioClientOnly = false
    }

    /// The viewer's own subtitle choice, applied in the player: later plans of this session keep it.
    func chooseSubtitle(_ id: String?) {
        subtitleTrackId = id
        subtitleClientOnly = true
    }

    /// A subtitle choice the server applies (a track it delivers over its HLS, or one the file does not carry):
    /// shown as chosen meanwhile, and from here on the report follows the server's selection again, not a choice
    /// the viewer made on the device before.
    func requestSubtitle(_ id: String?) {
        subtitleTrackId = id
        subtitleClientOnly = false
    }

    func failure(kind: String, message: String, recoverable: Bool) {
        emitError(["kind": kind, "message": message, "recoverable": recoverable])
    }

    /// Reports the state: a snapshot when due or when the phase changed, an observation when due.
    func publish(_ state: PlayerState, seekTarget: Double?, force: Bool = false, planFailure: Bool = false,
                 displayRefusal: [String: Any]? = nil) {
        guard let plan else {
            return
        }
        let path = currentPath(plan)
        let failureKey = state.failure.map { "\(plan.sessionId):\(plan.sourceGeneration):\(plan.seekGeneration):\($0)" }
        if planFailure { planFailureKey = failureKey }
        let failure = path != nil || failureKey == planFailureKey ? state.failure : nil
        let phase = path == nil && failure == nil ? "loading"
            : awaitsFrame(plan, state) && (state.phase == .playing || state.phase == .paused) ? "loading"
            : reportPhase(state, seekTarget: seekTarget).rawValue
        let changed = phase != lastPhase
        if force || changed || Date().timeIntervalSince(lastSnapshot) >= 0.25 {
            lastSnapshot = Date()
            lastPhase = phase
            emitSnapshot(snapshot(plan, state, path: path, phase: phase, seekTarget: seekTarget, failure: failure))
        }
        if let failure, let failureKey, failureKey != failureReported {
            failureReported = failureKey
            var error: [String: Any] = ["kind": state.failureKind, "message": failure, "recoverable": false]
            error["displayRefusal"] = displayRefusal.map { stamped($0, plan) }
            emitError(error)
            observe(plan, state, seekTarget: seekTarget, force: true)
            return
        }
        observe(plan, state, seekTarget: seekTarget, force: false)
    }

    // MARK: Snapshot

    private func snapshot(_ plan: VelaPlan, _ state: PlayerState, path: VelaPlanPath?, phase: String, seekTarget: Double?, failure: String?) -> [String: Any] {
        let confirmedPath = state.loaded && failure == nil ? path : nil
        let nativeCaption = state.nativeLegibleSubtitle || subtitleTrackId?.hasPrefix("av-hls-cc-") == true
        var out: [String: Any] = [
            "sessionId": plan.sessionId,
            "sourceGeneration": plan.sourceGeneration,
            "seekGeneration": plan.seekGeneration,
            "state": phase,
            "videoPresented": confirmedPath != nil && state.hasFrame,
            "audioOnlyOutput": confirmedPath != nil && state.audioOnlyOutput,
            "capabilities": ["pip": pip, "fullscreen": false, "audioSwitch": true, "publishedSeek": true],
            "qualityIds": [String](),
            "renditions": [Any](),
            "audioTracks": plan.audioTracks.map(\.snapshot),
            "subtitleTracks": plan.subtitleTracks.map(\.snapshot) + (path == nil ? [] : discoveredSubtitles(plan, state).map(\.snapshot) + state.hlsCaptions),
            "audioTrackIds": plan.audioTracks.map(\.id),
            "chapters": (plan.chapters ?? []).map(\.snapshot),
            "throughputHistory": state.cacheSpeed.map { [Double($0 * 8)] } ?? [],
            // Live speed is managed by the player, as on the web: no choices, always 1×.
            "speed": plan.isLive ? 1 : speed,
            "speeds": plan.isLive ? [Double]() : Self.speeds,
            "subtitleStyleAvailable": SubtitleAppearance.honoured && !nativeCaption,
            "subtitleClientOnly": subtitleClientOnly,
            "audioClientOnly": audioClientOnly,
            "outputPreferences": PlaybackPreferences.current.values,
            "outputPreferencesAvailable": PlaybackPreferences.available + (state.aiUpscalingSupported ? ["aiUpscaling"] : []),
            "diagnostics": [
                "implementation": "vela-aether",
                "metadataDiscrepancies": [String](),
                "connection": ConnectionKind.shared.value ?? NSNull(),
            ] as [String: Any],
            "waiting": phase == "loading" || phase == "buffering",
            "volume": volume,
            "muted": muted,
            "position": state.position,
            "localSeekRanges": confirmedPath == nil ? [] : state.localSeekRanges.map {
                ["start": $0.lowerBound, "end": $0.upperBound]
            },
            "playable": playable(state).map { ["start": $0.start, "end": $0.end] },
        ]
        if confirmedPath != nil, let shaping = audioShapingFacts?() {
            out["audioShapingState"] = shaping.state
            out["audioShapingAvailable"] = shaping.available
        }
        let optional: [String: Any?] = [
            "sourceId": path?.id,
            "strategy": confirmedPath?.kind,
            "backend": path == nil ? nil : backend,
            "renditionId": nil,
            "lockedQuality": nil,
            "video": confirmedPath.flatMap { video(state, remoteHLS: $0.transport == "hls") },
            "format": reportedFormat(state, path: confirmedPath),
            "currentBitrateBps": confirmedPath == nil ? nil : state.hlsVariant?.bitrate,
            "requiredBandwidthBps": nil,
            "bufferAheadSeconds": state.cacheAhead,
            "loadProgress": state.loadProgress,
            "receivedMediaBytes": state.receivedMediaBytes,
            "pendingSubtitleTrackId": nil,
            "subtitleError": state.subtitleError,
            "subtitleStyle": nativeCaption ? nil : SubtitleAppearance.current.snapshot.merging(["offsetSeconds": state.subtitleOffset]) { $1 },
            "live": plan.isLive ? live(state, seekTarget: seekTarget) : nil,
            "seekTarget": seekTarget,
            "seekReason": seekTarget == nil ? nil : seekReason,
            "preparation": phase == "loading" ? (state.tracks.isEmpty ? "media-metadata" : "initial-buffer") : nil,
            "duration": plan.isLive ? nil : state.duration,
            "throughputBps": state.cacheSpeed.map { Double($0 * 8) },
            "droppedFrames": state.droppedFrames,
            "totalFrames": nil,
            "audioTrackId": path == nil ? nil : effectiveAudioTrackId(plan, state),
            "pendingAudioTrackId": nil,
            "subtitleTrackId": subtitleTrackId,
            "failure": failure.map { ["kind": state.failureKind, "message": $0, "recoverable": false] },
        ]
        for (key, value) in optional {
            out[key] = value ?? NSNull()
        }
        return out
    }

    /// The model.ts LiveSnapshot: the window on the axis of `position`, and how far behind live that is.
    private func live(_ state: PlayerState, seekTarget: Double?) -> [String: Any] {
        let position = seekTarget ?? state.position
        let window = state.live
        let lag = window.flatMap { LiveTimeline.lag($0, position: position) }
        liveBehind = window.map {
            LiveTimeline.behind(lag: lag, wasBehind: liveBehind, segment: $0.segment)
                && LiveTimeline.catchUpTarget($0, position: position) != nil
        } ?? false
        // Waiting for data is `waiting`, never a reconnect: a live start runs through its first pieces.
        let reconnecting = state.reconnecting
        let out: [String: Any?] = [
            "edgeSeconds": window?.edge,
            "windowStartSeconds": window?.start,
            "driftSeconds": liveBehind ? lag : 0,
            "edgeSource": window?.source,
            "reconnecting": reconnecting,
            "delivery": window?.edge != nil && !reconnecting ? "available" : "unknown",
            "canCatchUp": liveBehind,
        ]
        return out.mapValues { $0 ?? NSNull() }
    }

    private func reportedFormat(_ state: PlayerState, path: VelaPlanPath?) -> [String: Any]? {
        guard let path, var format = state.format else { return nil }
        // The first variant's raster is not reliable source metadata for an adaptive stream.
        // Playback Info gets its confirmed size from the presented picture.
        if path.transport == "hls", var sourceVideo = format["video"] as? [String: Any] {
            let demuxed = state.hlsVariant?.source
            sourceVideo["width"] = demuxed?.width
            sourceVideo["height"] = demuxed?.height
            format["video"] = sourceVideo
        }
        return format
    }

    private func video(_ state: PlayerState, remoteHLS: Bool) -> [String: Any]? {
        // The path identifies AVPlayer's HLS load before its first variant sample exists.
        let (width, height) = remoteHLS ? (state.hlsVariant?.picture?.width, state.hlsVariant?.picture?.height)
            : (state.videoParams["w"] as? Int64, state.videoParams["h"] as? Int64)
        guard let width, let height else {
            return nil
        }
        return [
            "width": width,
            "height": height,
            "codec": state.videoCodec ?? "",
            "dynamicRange": state.dynamicRange as Any? ?? NSNull(),
        ]
    }

    private func playable(_ state: PlayerState) -> [(start: Double, end: Double)] {
        guard let ahead = state.cacheAhead else {
            return []
        }
        return [(state.position, state.position + ahead)]
    }

    // MARK: Observation

    /// The longest the server goes without an observation. Ether ends a session it has not heard from in two
    /// minutes, and a paused or stalled player changes nothing that would report.
    static let heartbeatInterval: TimeInterval = 10

    /// True while a seek the server applies is awaited: the old position is not reported meanwhile.
    var holdsObservations = false
    /// Why the seek under way was made, when the command prop did not ask for it: "system" or "window".
    var seekReason: String?
    var publishedSeekTarget: Double? {
        didSet {
            if publishedSeekTarget != oldValue { lastObservation = .distantPast }
        }
    }

    /// An observation when none was sent for `heartbeatInterval`, whatever the state.
    func heartbeat(_ state: PlayerState, seekTarget: Double?) {
        guard let plan, !holdsObservations, Date().timeIntervalSince(lastObservation) >= Self.heartbeatInterval else {
            return
        }
        observe(plan, state, seekTarget: seekTarget, force: true)
    }

    private func observe(_ plan: VelaPlan, _ state: PlayerState, seekTarget: Double?, force: Bool) {
        guard let path = currentPath(plan) else {
            return
        }
        let publishedTarget = state.failure == nil ? publishedSeekTarget : nil
        let phase = publishedTarget == nil ? reportPhase(state, seekTarget: seekTarget) : .buffering
        let ended = phase == .ended
        if holdsObservations && !force && !ended {
            return
        }
        let generation = "\(plan.sessionId):\(plan.sourceGeneration):\(plan.seekGeneration)"
        if ended && endedReported == generation {
            return
        }
        let awaitingFrame = awaitsFrame(plan, state)
        let framePresented = firstFrame.presented(phase, awaitingFrame: awaitingFrame)
        let due = Date().timeIntervalSince(lastObservation) >= 1 && phase != .loading
        guard force || ended || due || framePresented else {
            return
        }
        lastObservation = Date()
        firstFrame.sent(phase, awaitingFrame: awaitingFrame)
        if ended {
            endedReported = generation
        }
        sequence += 1
        var observation: [String: Any] = [
            "idempotencyKey": "\(generation):\(sequence)",
            "sourceGeneration": plan.sourceGeneration,
            "seekGeneration": plan.seekGeneration,
            "sequence": sequence,
            "observedAt": ISO8601DateFormatter().string(from: Date()),
            "positionSeconds": publishedTarget ?? state.position,
            "state": FirstFrameReport.state(phase, awaitingFrame: awaitingFrame) ?? observedState(phase),
            "playableRanges": playable(state).map { ["startSeconds": $0.start, "endSeconds": $0.end] },
            "selectedPathId": path.id,
        ]
        observation["droppedFrames"] = state.droppedFrames
        if !audioClientOnly {
            observation["audioTrackId"] = audioTrackId
        }
        if !subtitleClientOnly {
            observation["subtitleTrackId"] = subtitleTrackId as Any? ?? NSNull()
        }
        if let failure = state.failure {
            observation["error"] = ["class": errorClass(state.failureKind), "message": failure]
        }
        emitObservation(["sessionId": plan.sessionId, "observation": observation])
    }

    /// A video load whose first frame is not presented yet (audio output excepted).
    private func awaitsFrame(_ plan: VelaPlan, _ state: PlayerState) -> Bool {
        plan.media != "audio" && !state.audioOnlyOutput && !state.hasFrame
    }

    private func reportPhase(_ state: PlayerState, seekTarget: Double?) -> PlayerState.Phase {
        guard seekTarget != nil else { return state.phase }
        switch state.phase {
        case .loading, .playing, .paused:
            return .buffering
        default:
            return state.phase
        }
    }

    private func observedState(_ phase: PlayerState.Phase) -> String {
        switch phase {
        case .playing: return "playing"
        case .paused: return "paused"
        case .ended: return "ended"
        default: return "buffering"
        }
    }

    private func errorClass(_ kind: String) -> String {
        switch kind {
        case "decoder": return "decoder"
        case "network": return "transient"
        default: return "source"
        }
    }
}

/// The external subtitle (a sidecar) handed to this load's engine, by plan track id. A sidecar exists only in the
/// player, on any path: the engine draws it once it is added (`sub-add`). Remembering which one was added keeps it
/// on across later plans of the same source; a new load, Off and any other track forget it, so choosing it again
/// adds it again.
struct SidecarSubtitle {
    enum Step: Equatable {
        case keep
        /// Add this file to the engine and select it.
        case add(URL)
        /// Turn off the sidecar this load added: the selection moved away from it.
        case clear
    }

    private(set) var added: String?

    /// What the engine does for the selected subtitle (`url`: its file, resolved), once the media is loaded.
    mutating func step(_ selected: VelaPlanTrack?, url: URL?, loaded: Bool) -> Step {
        if let selected, selected.isExternal, let url {
            guard loaded, added != selected.id else { return .keep }
            added = selected.id
            return .add(url)
        }
        guard added != nil else { return .keep }
        added = nil
        return .clear
    }

    mutating func forget() {
        added = nil
    }

    /// Whether Off for the `current` subtitle is the player's own. An original file's tracks are, and so is a
    /// sidecar on any path, which only the player draws: asking the server would only start a new source.
    static func offIsLocal(playsOriginal: Bool, current: VelaPlanTrack?) -> Bool {
        playsOriginal || current?.isExternal == true
    }
}

/// What carries the traffic (`cable`, `wifi`, `cellular`, `other`), for problem reports: a kind, never a name.
final class ConnectionKind: @unchecked Sendable {
    static let shared = ConnectionKind()
    private let monitor = NWPathMonitor()
    private let lock = NSLock()
    private var kind: String?
    var value: String? { lock.withLock { kind } }

    private init() {
        monitor.pathUpdateHandler = { [weak self] path in
            // The interfaces are listed in the order the system prefers them.
            let next: String?
            switch path.status == .satisfied ? path.availableInterfaces.first?.type : nil {
            case nil: next = nil
            case .wiredEthernet: next = "cable"
            case .wifi: next = "wifi"
            case .cellular: next = "cellular"
            default: next = "other"
            }
            guard let self else { return }
            self.lock.withLock { self.kind = next }
        }
        monitor.start(queue: DispatchQueue(label: "app.ether.vela.connection", qos: .utility))
    }
}
