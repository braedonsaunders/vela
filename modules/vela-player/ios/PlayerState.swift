// What the engine reports about the file playing, kept from its observed properties.
import Foundation

struct PlayerState {
    enum Phase: String {
        case idle, loading, playing, paused, buffering, recovering, ended, failed
    }

    var loaded = false
    var hasFrame = false
    var audioOnlyOutput = false
    var position: Double = 0
    var duration: Double?
    var paused = true
    var pausedForCache = false
    var seeking = false
    var rendering = false
    var endReached = false
    /// Seconds of media read ahead of the position.
    var cacheAhead: Double?
    var localSeekRanges: [Range<Double>] = []
    /// Bytes per second the cache fills at.
    var cacheSpeed: Int64?
    /// Grows while loading gets somewhere (PlaybackClient.loadProgress).
    var loadProgress: Int64?
    var receivedMediaBytes: Int64?
    var droppedFrames: Int64?
    var aiUpscalingSupported = false
    var tracks: [[String: Any]] = []
    var hlsCaptions: [[String: Any]] = []
    var audioId: Int64?
    var subtitleId: Int64?
    var subtitleError: String?
    var videoParams: [String: Any] = [:]
    var hlsVariant: HLSVariant?
    var frameRate: Double?
    var videoCodec: String?
    var audioCodec: String?
    /// Source → output facts (Snapshot.format).
    var format: [String: Any]?
    var subtitleOffset = 0.0
    var nativeLegibleSubtitle = false
    /// A live stream's retained window (`live-window`), on the same axis as `position`.
    var live: LiveWindowReading?
    /// The connection to a live stream was lost and is being re-established (`reconnecting`).
    var reconnecting = false
    var failure: String?
    var failureKind = "source"

    var phase: Phase {
        if failure != nil {
            return .failed
        }
        if reconnecting { return .recovering }
        if !loaded {
            return .loading
        }
        if endReached && atEnd {
            return .ended
        }
        if rendering { return .playing }
        if pausedForCache || seeking {
            return .buffering
        }
        return paused ? .paused : .playing
    }

    /// The position is at the file's end. the engine also raises `eof-reached` for a moment while it
    /// switches tracks on a network stream; reporting that as `ended` makes Ether end the session.
    var atEnd: Bool {
        guard let duration else {
            return false
        }
        return position >= duration - 1.5
    }

    /// Applies one observed property's new value.
    mutating func update(_ name: String, _ value: Any?) {
        switch name {
        case "audio-only-output": audioOnlyOutput = value as? Bool == true
        case "video-pts": hasFrame = value is Double
        case "time-pos": position = value as? Double ?? position
        case "duration": duration = value as? Double
        case "pause": paused = value as? Bool ?? paused
        case "paused-for-cache": pausedForCache = value as? Bool ?? false
        case "seeking": seeking = value as? Bool ?? false
        case "eof-reached": endReached = value as? Bool ?? false
        case "demuxer-cache-time": cacheAhead = (value as? Double).map { max(0, $0 - position) }
        case "cache-speed": cacheSpeed = value as? Int64
        case "ai-upscaling-supported": aiUpscalingSupported = value as? Bool == true
        case "frame-drop-count": droppedFrames = value as? Int64
        case "track-list": tracks = value as? [[String: Any]] ?? []
        case "hls-captions": hlsCaptions = value as? [[String: Any]] ?? []
        case "aid": audioId = value as? Int64
        case "sid": subtitleId = value as? Int64
        case "subtitle-error": subtitleError = value as? String
        case "video-params": videoParams = value as? [String: Any] ?? [:]
        case "hls-variant": hlsVariant = value as? HLSVariant
        case "container-fps": frameRate = value as? Double
        case "video-codec-name": videoCodec = value as? String
        case "audio-codec-name": audioCodec = value as? String
        case "format": format = value as? [String: Any]
        case "native-legible-subtitle": nativeLegibleSubtitle = value as? Bool ?? false
        case "sub-delay": subtitleOffset = value as? Double ?? 0
        case "live-window": live = value as? LiveWindowReading
        case "reconnecting": reconnecting = value as? Bool ?? false
        default: break
        }
    }

    /// The the engine track id of a source stream (FFmpeg stream index), for `aid` and `sid`.
    func trackId(type: String, streamIndex: Int) -> Int64? {
        let track = tracks.first { track in
            track["type"] as? String == type && (track["ff-index"] as? Int64).map(Int.init) == streamIndex
        }
        return track?["id"] as? Int64
    }

    /// The source stream index (FFmpeg) of the selected the engine track.
    func streamIndex(type: String, id: Int64?) -> Int? {
        guard let id else {
            return nil
        }
        let track = tracks.first { $0["type"] as? String == type && $0["id"] as? Int64 == id }
        return (track?["ff-index"] as? Int64).map(Int.init)
    }

    /// sdr, hdr10, hlg or dv from the decoded video's parameters.
    var dynamicRange: String? {
        guard let gamma = videoParams["gamma"] as? String else {
            return nil
        }
        if videoParams["dovi"] != nil || (videoParams["light"] as? String) == "dolby-vision" {
            return "dv"
        }
        switch gamma {
        case "pq": return "hdr10"
        case "hlg": return "hlg"
        default: return "sdr"
        }
    }

}

struct HLSVideoSize: Equatable {
    let width: Int64
    let height: Int64

    init?(_ size: CGSize) {
        // A thumbnail-sized transient surface is not an HLS playback raster.
        guard size.width.isFinite, size.height.isFinite, size.width >= 16, size.height >= 16,
              let width = Int64(exactly: size.width.rounded()),
              let height = Int64(exactly: size.height.rounded()) else { return nil }
        self.width = width
        self.height = height
    }
}

struct HLSVariant: Equatable {
    let picture: HLSVideoSize?
    let bitrate: Double?
    var source: HLSVideoSize? = nil

    enum DemuxedRoute { case software, loopback }

    static func demuxed(route: DemuxedRoute, display: CGSize?, presentation: CGSize?, probe: CGSize) -> Self {
        let picture = route == .software ? display : presentation
        return Self(picture: picture.flatMap(HLSVideoSize.init), bitrate: nil, source: HLSVideoSize(probe))
    }
}

/// A live stream's retained window as the engine reports it, on the same axis as `time-pos`.
struct LiveWindowReading: Equatable {
    /// The oldest position that can be played; nil when the stream keeps no history (live only).
    var start: Double?
    /// The newest position that can be played: the end of the seekable range.
    var edge: Double?
    /// How far behind the edge playback normally sits (the player's live latency target).
    var latency: Double
    /// The segment duration: the edge advances by about this much at a time.
    var segment: Double
    /// LiveSnapshot.edgeSource: `seekable` (AVPlayer's seekable ranges) or `playlist` (Aether's own window).
    var source: String
    /// The broadcast's time at the engine's zero, where the playlist carries one.
    var zero: Date?
}

/// Live timeshift arithmetic for the snapshot and the commands. The same rules as the web player
/// (modules/vela-player/web/engine/live-behind.ts and host/live.ts).
enum LiveTimeline {
    /// Seconds playback trails its usual live position (the edge less the latency target), or nil when
    /// that cannot be told: no edge, or a position before the window (where the player is about to be put).
    static func lag(_ window: LiveWindowReading, position: Double) -> Double? {
        guard let edge = window.edge, position.isFinite else { return nil }
        if let start = window.start, position < start - 1 { return nil }
        return max(0, edge - window.latency - position)
    }

    /// Whether playback is behind live in a way the viewer should be told about: at least 10 s (or two
    /// segments when segments are longer), and once behind, until back within 3 s, so it cannot flicker.
    static func behind(lag: Double?, wasBehind: Bool, segment: Double) -> Bool {
        guard let lag else { return false }
        return wasBehind ? lag > 3 : lag >= max(10, 2 * segment)
    }

    /// Where catching up to live lands: the edge less the latency target, inside the window. Nil when
    /// that is not ahead of `position`, so there is nothing newer to go to.
    static func catchUpTarget(_ window: LiveWindowReading, position: Double) -> Double? {
        guard let edge = window.edge else { return nil }
        var target = edge - window.latency
        if let start = window.start {
            guard edge - start >= 0.25 else { return nil }
            target = max(start + 0.05, target)
        }
        return target > position + 0.25 ? min(target, edge - 0.1) : nil
    }

    /// A seek target held inside the window, short of the edge by a second; nil without a window to seek in.
    static func clamp(_ seconds: Double, in window: LiveWindowReading) -> Double? {
        guard seconds.isFinite, let start = window.start, let edge = window.edge, edge >= start else { return nil }
        return min(max(seconds, start), max(start, edge - 1))
    }

    /// A place older than anything the window still holds.
    static func isBefore(_ window: LiveWindowReading?, _ position: Double) -> Bool {
        window?.start.map { position < $0 } ?? false
    }

    /// Where a paused live stream resumes when the window slid past its position meanwhile: a little
    /// inside the window's start, so the next slide does not take it again at once. Nil when still inside.
    static func resumeTarget(_ window: LiveWindowReading, position: Double) -> Double? {
        guard let start = window.start, let edge = window.edge, position < start else { return nil }
        return start + min(5, max(0, edge - 1 - start))
    }
}

/// A track change can replace the item before the new item's clock is valid.
struct AudioReloadCursor {
    let position: Double

    func landed(clock: Double, picture: Double?, seeking: Bool) -> Bool {
        guard !seeking, abs(clock - position) < 2 else { return false }
        return picture.map { abs($0 - position) < 2 } ?? true
    }
}

struct PresentationOutput {
    static func audioOnly(audioRoute: Bool, background: Bool, engineAudio: Bool,
                          remoteAudio: Bool, remoteVideo: Bool) -> Bool {
        audioRoute || (remoteAudio && !remoteVideo) || (background && (engineAudio || remoteAudio))
    }
}

/// An engine ticket can finish explicitly or through resumed presentation after its seek gate falls.
struct LocalSeekLanding {
    enum LoadPhase {
        case loading
        case correctingAudio
        case loaded

        var acceptsSeek: Bool { self != .loading }
    }

    enum Ending {
        case landed(ticket: UInt64, position: Double)
        case interrupted(ticket: UInt64)
        case rejected(ticket: UInt64, target: Double)
        case reloaded(position: Double)
        case presented(request: UUID, position: Double)
    }

    let request: UUID
    let target: Double
    let exact: Bool
    private(set) var departure: Double
    private enum Submission {
        case queued
        case sent
        case deferred(UInt64)
        case active(UInt64)

        var ticket: UInt64? {
            switch self {
            case .deferred(let id), .active(let id): return id
            case .queued, .sent: return nil
            }
        }
    }

    private var submission = Submission.queued
    private var landingReported = false
    private var readySince: TimeInterval?
    private var previousPicture: Double?
    private var previousPosition: Double?

    init(request: UUID, target: Double, departure: Double, exact: Bool = false) {
        self.request = request
        self.target = target
        self.departure = departure
        self.exact = exact
    }

    func reachedTarget(_ position: Double) -> Bool {
        position.isFinite && (!exact || abs(position - target) < 1)
    }

    var queued: Bool {
        if case .queued = submission { return true }
        return false
    }

    /// A queued request accepted for an upcoming load can be built into its initial position.
    /// If the load cannot place the initial cursor, keep the request queued for dispatch after opening.
    static func openingPosition(_ pending: Self?, at start: Double, adoptingQueuedSeek: Bool,
                                supportsInitialPosition: Bool) -> Double? {
        guard adoptingQueuedSeek, let pending, pending.queued else { return start }
        return supportsInitialPosition ? pending.target : nil
    }

    mutating func takeTarget(request: UUID, ready: Bool) -> Double? {
        guard request == self.request, ready, queued else { return nil }
        submission = .sent
        return target
    }

    mutating func began(ticket: UInt64, deferred: Bool = false) {
        guard case .sent = submission else { return }
        submission = deferred ? .deferred(ticket) : .active(ticket)
    }

    /// The deferred placeholder closes just before the engine starts the same request.
    /// A superseded active ticket, in contrast, has lost ownership of that request.
    mutating func superseded(ticket: UInt64) -> Bool {
        switch submission {
        case .deferred(let id) where id == ticket:
            submission = .sent
            landingReported = false
            readySince = nil
            return false
        case .active(let id) where id == ticket:
            return true
        default:
            return false
        }
    }

    mutating func stalled(ticket: UInt64) {
        guard submission.ticket == ticket else { return }
        // AVPlayer may still settle this ticket. Require fresh presentation evidence.
        previousPicture = nil
        previousPosition = nil
        readySince = nil
    }

    mutating func noteLanding(ticket: UInt64) {
        guard submission.ticket == ticket else { return }
        landingReported = true
    }

    mutating func readyLanding(ready: Bool, position: Double, now: TimeInterval) -> Ending? {
        guard ready, position.isFinite else {
            readySince = nil
            return nil
        }
        if landingReported, let ticket = submission.ticket, reachedTarget(position) {
            return .landed(ticket: ticket, position: position)
        }
        guard case .active = submission else { return nil }
        // A clamp or a decoder landing may miss the requested time. Once the
        // engine is steadily ready, release the seek at the actual playhead.
        let since = readySince ?? now
        readySince = since
        guard now - since >= 0.75 else { return nil }
        return .presented(request: request, position: position)
    }

    /// Consumes only the request that owns the ending. The session also checks the request UUID.
    static func finish(_ pending: inout Self?, _ ending: Ending) -> (request: UUID, position: Double)? {
        guard let seek = pending else { return nil }
        let position: Double
        switch ending {
        case .landed(let ticket, let rendered):
            guard seek.submission.ticket == ticket, seek.reachedTarget(rendered) else { return nil }
            position = rendered
        case .interrupted(let ticket):
            guard seek.submission.ticket == ticket else { return nil }
            position = seek.departure
        case .rejected(let ticket, let target):
            if case .queued = seek.submission { return nil }
            guard seek.submission.ticket == ticket || (seek.submission.ticket == nil && seek.target == target) else { return nil }
            position = seek.departure
        case .reloaded(let start):
            position = start
        case .presented(let request, let rendered):
            guard seek.request == request else { return nil }
            position = rendered
        }
        pending = nil
        return (seek.request, position.isFinite ? position : seek.departure)
    }

    mutating func observe(seeking: Bool, picture: Double?, position: Double, rendering: Bool = false) -> Double? {
        if rendering, position.isFinite { departure = position }
        guard case .active = submission, !seeking, let picture,
              reachedTarget(picture), reachedTarget(position) else {
            previousPicture = nil
            previousPosition = nil
            return nil
        }
        defer {
            previousPicture = picture
            previousPosition = position
        }
        // A single jump can be a clock re-anchor. Require the picture and the reported playhead
        // to move together so a clock parked at the optimistic target cannot become a retry point.
        guard let previousPicture, let previousPosition,
              picture > previousPicture, position > previousPosition else { return nil }
        return position
    }
}

/// Whether what the engine calls playing is moving on screen, and the position to report. The engine's
/// clock is not proof: the software route's synchronizer keeps its rate through a starved queue, so the
/// clock runs on over a frozen picture (a 40 kbit/s start reported 12 s → 67 s over a picture stuck at
/// 12.25 s), and a clock can stand still while the engine still says it plays. Starved, playback is
/// reported as buffering at the picture's position, so the session's stall policy sees no movement and
/// counts only the bytes that keep arriving (loadProgress) and frames that are presented.
struct PresentationProgress {
    /// How far the clock may run past the newest decoded frame before the picture counts as frozen.
    static let frameSlack = 0.75
    /// How long a clock that claims to play may stand still before it counts as starved.
    static let stillSeconds = 1.5

    struct Reading {
        /// The engine's clock (`time-pos`, the display axis) and the same instant on the source axis.
        var clock: Double
        var sourceClock: Double
        /// Wall-clock seconds.
        var now: Double
        /// The engine is playing, not paused, ended or idle.
        var playing: Bool
        var seeking: Bool
        /// The engine itself says it is waiting (buffering, reconnecting, reloading).
        var waiting: Bool
        /// The route reports its video frames (software and loopback; not remote HLS or audio only).
        var framesExpected: Bool
        /// The newest video frame decoded for the current run (source axis), or nil before the first.
        var newestFrame: Double?
        /// The renderer's picture on the source axis. This clock can advance even while
        /// the transport clock is pinned at a seek target.
        var renderedSourceClock: Double? = nil
        var rendererPlaying = false
    }

    private var lastClock: Double?
    private var sourceToDisplay: Double?
    private var clockPair: (transport: Double, rendered: Double)?
    private var lastRendered: (position: Double, at: Double)?
    private var renderedAdvanced = false
    private var clockMovedAt: Double?
    /// Where this run's clock started, for a picture that has not shown a first frame yet.
    private var startClock: Double?
    /// The position last reported.
    private(set) var position: Double?

    /// Forget the previous source's presentation history and seed the new cursor.
    mutating func restart(at position: Double?) {
        self = Self()
        self.position = position
    }

    /// Position and wait state must come from the same sample. A transport target is never
    /// a renderer timestamp. Learn the axis offset while both clocks are settled.
    mutating func observe(_ reading: Reading) -> (starved: Bool, position: Double, rendering: Bool) {
        let pending = reading.waiting || reading.seeking
        let rendered = reading.renderedSourceClock.flatMap { $0.isFinite ? $0 : nil }
        if sourceToDisplay == nil {
            if !pending, reading.rendererPlaying, let rendered, reading.clock.isFinite {
                if let clockPair {
                    let transportAdvance = reading.clock - clockPair.transport
                    let renderedAdvance = rendered - clockPair.rendered
                    // These fields publish separately. An optimistic startup cursor paired
                    // with an outgoing frame must not set the offset for the whole load.
                    if transportAdvance > 0.01, renderedAdvance > 0.01,
                       abs(transportAdvance - renderedAdvance) < 0.125 {
                        sourceToDisplay = reading.clock - rendered
                    }
                }
                clockPair = (reading.clock, rendered)
            } else {
                clockPair = nil
            }
        }
        let realPosition = rendered.flatMap { source in sourceToDisplay.map { max(0, source + $0) } }
        var advancing = false
        if let realPosition, reading.rendererPlaying {
            if let lastRendered {
                let elapsed = reading.now - lastRendered.at
                let advance = realPosition - lastRendered.position
                // Leave the mark in place for duplicate samples, so they cannot hide a
                // running renderer. A discontinuity alone never proves playback resumed.
                advancing = elapsed > 0 && elapsed < Self.stillSeconds && advance > 0.01
                    && advance <= 0.5 + 4 * elapsed
                if abs(advance) > 0.01 {
                    self.lastRendered = (realPosition, reading.now)
                    renderedAdvanced = advancing
                } else {
                    advancing = renderedAdvanced && elapsed < 0.5
                }
            } else {
                lastRendered = (realPosition, reading.now)
            }
        } else {
            lastRendered = nil
            renderedAdvanced = false
        }
        if let realPosition, advancing {
            position = realPosition
            lastClock = realPosition
            clockMovedAt = reading.now
            return (false, realPosition, true)
        }
        // A loopback renderer can move onto a different part of the file in one step.
        // Hold the published cursor until the next sample proves movement there.
        if sourceToDisplay != nil, let position,
           pending || realPosition.map({ abs($0 - reading.clock) > Self.frameSlack }) == true {
            return (true, position, false)
        }
        let clock = reading.clock
        guard clock.isFinite else { return (reading.waiting, position ?? 0, false) }
        defer { lastClock = clock }
        if !reading.playing || reading.seeking {
            // Paused, ended or seeking: the clock is the position (a seek's target), and the next
            // run's wait starts when it plays again.
            clockMovedAt = reading.now
            startClock = nil
            position = clock
            return (reading.waiting && reading.playing, clock, false)
        }
        if lastClock == nil || abs(clock - (lastClock ?? clock)) > 0.01 || clockMovedAt == nil { clockMovedAt = reading.now }
        if startClock == nil { startClock = reading.sourceClock }
        let still = reading.now - (clockMovedAt ?? reading.now) >= Self.stillSeconds
        // On the clock's own axis: the picture shows the newest frame decoded, at most the clock.
        let shift = clock - reading.sourceClock
        var picture: Double?
        var frozen = false
        if reading.framesExpected {
            if let frame = reading.newestFrame, frame.isFinite {
                frozen = reading.sourceClock > frame + Self.frameSlack
                picture = min(clock, frame + shift)
            } else if let start = startClock {
                frozen = reading.sourceClock > start + Self.frameSlack
                picture = start + shift
            }
        }
        let starved = reading.waiting || still || frozen
        guard starved else {
            position = clock
            return (false, clock, false)
        }
        let held = position ?? picture ?? clock
        let next = max(held, min(picture ?? held, clock))
        position = next
        return (true, next, false)
    }
}

/// What the server hears about a video load whose first frame is not presented yet. A running player without a
/// picture reports buffering, so the server's start time ends at the picture, and the picture's arrival is
/// reported at once instead of at the next due observation. It follows the frame, not the phase: a startup
/// stall, or a first observation sent while buffering, still leaves the picture's arrival to report.
struct FirstFrameReport {
    /// An observation went out while the load awaited its first frame.
    private(set) var sentWithoutFrame = false

    /// The state to send instead of the phase's own: buffering while playing without a picture.
    static func state(_ phase: PlayerState.Phase, awaitingFrame: Bool) -> String? {
        phase == .playing && awaitingFrame ? "buffering" : nil
    }

    /// The picture appeared, and is playing, since an observation sent without it.
    func presented(_ phase: PlayerState.Phase, awaitingFrame: Bool) -> Bool {
        sentWithoutFrame && phase == .playing && !awaitingFrame
    }

    mutating func sent(_ phase: PlayerState.Phase, awaitingFrame: Bool) {
        sentWithoutFrame = awaitingFrame && phase != .ended && phase != .failed
    }

    /// A new session: nothing it sent concerns the previous load.
    mutating func reset() {
        sentWithoutFrame = false
    }
}
