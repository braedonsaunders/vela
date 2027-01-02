import Foundation

func plan(seek: Int = 3, origin: Double? = 90, transport: String = "hls", original: Bool = false,
          live: Bool = false, position: Double = 95, lowDelayEdge: Double? = nil, edge: Double? = nil,
          url: String = "/v1/media/one/index.m3u8", ranges: [String] = [], rate: Double? = nil, liveMode: String = "adaptive", source: Int = 2) -> VelaPlan {
    var path: [String: Any] = ["id": "converted", "kind": original ? "direct" : "transcode", "transport": transport,
                               "readiness": "ready", "url": url, "original": original]
    if let origin { path["timelineOriginSeconds"] = origin }
    if let rate { path["originalVideo"] = ["frameRate": rate] }
    if !ranges.isEmpty { path["qualities"] = ranges.map { ["dynamicRange": $0] } }
    var plan: [String: Any] = [
        "sessionId": "session", "revision": 1, "sourceGeneration": source, "seekGeneration": seek,
        "positionSeconds": position, "selectedPathId": "converted", "paths": [path],
        "audioTracks": [], "subtitleTracks": [],
    ]
    if live { plan["live"] = edge.map { ["mode": liveMode, "liveEdgeSeconds": $0] } ?? ["mode": liveMode] }
    if let lowDelayEdge {
        plan["live"] = ["mode": "low-delay", "liveEdgeSeconds": lowDelayEdge]
        plan["livePolicy"] = ["latencyProfile": "low", "targetLatencySeconds": 0.5]
    }
    return VelaPlan.decode(plan)!
}

func key(_ plan: VelaPlan) -> String { plan.sourceKey(plan.selectedPath!) }

@main struct Probe {
    static func main() {
        let opening = plan(url: "/sessions/media/session/grant/master.m3u8?start=opening&maxBitrate=10000000")
        precondition(opening.prefersOpeningVariant(opening.selectedPath!))
        precondition(opening.openingHDR10FrameRate(opening.selectedPath!) == nil)
        let pq = plan(url: opening.selectedPath!.url!, ranges: ["hdr10", "hdr10"], rate: 23.976)
        precondition(pq.openingHDR10FrameRate(pq.selectedPath!) == 23.976)
        let mixed = plan(url: opening.selectedPath!.url!, ranges: ["hdr10", "sdr"])
        precondition(mixed.openingHDR10FrameRate(mixed.selectedPath!) == nil)
        for unchanged in [plan(), plan(live: true, url: opening.selectedPath!.url!),
                          plan(transport: "file", url: opening.selectedPath!.url!),
                          plan(url: "/master.m3u8?start=low&start=opening")] {
            precondition(!unchanged.prefersOpeningVariant(unchanged.selectedPath!))
        }

        // A resume at title second 95 on a playlist that starts at 90: the item starts at 5.
        let timeline = MediaTimeline(plan: plan())
        precondition(timeline.origin == 90)
        precondition(timeline.mediaTime(95) == 5)
        precondition(timeline.mediaTime(90) == 0)
        precondition(timeline.mediaTime(30) == 0) // never before the item's start
        precondition(timeline.titleTime(5) == 95)
        precondition(timeline.titleTime(-1) == 90)
        // The engine's clock, the item's duration and its buffered end are reported on the title's axis.
        precondition(timeline.titleProperty("time-pos", 5.0) as? Double == 95)
        precondition(timeline.titleProperty("duration", 6353.0) as? Double == 6443) // the title's duration
        precondition(timeline.titleProperty("demuxer-cache-time", 35.0) as? Double == 125)
        precondition(timeline.titleProperty("video-pts", 5.0) as? Double == 5)
        precondition(timeline.titleProperty("duration", nil) == nil)
        var state = PlayerState()
        for (name, value) in [("time-pos", 5.0), ("duration", 6353.0), ("demuxer-cache-time", 35.0)] {
            state.update(name, timeline.titleProperty(name, value))
        }
        precondition(state.position == 95 && state.duration == 6443 && state.cacheAhead == 30)
        precondition(!state.atEnd)

        // No origin: live windows, original files, other transports and plans without one.
        precondition(MediaTimeline(plan: plan(live: true)).origin == 0)
        precondition(MediaTimeline(plan: plan(transport: "file", original: true)).origin == 0)
        precondition(MediaTimeline(plan: plan(transport: "file")).origin == 0)
        precondition(MediaTimeline(plan: plan(origin: nil)).origin == 0)
        precondition(MediaTimeline(origin: .nan).origin == 0)
        precondition(MediaTimeline(origin: -4).origin == 0)
        precondition(MediaTimeline().mediaTime(95) == 95)
        precondition(MediaTimeline().titleProperty("time-pos", 95.0) as? Double == 95)

        // A seek that restarts the server's encoder keeps the URL and source generation: the item is new.
        let before = plan(seek: 3, origin: 90)
        let restarted = plan(seek: 4, origin: 2000, position: 2000)
        precondition(key(before) != key(restarted))
        precondition(MediaTimeline(plan: restarted).mediaTime(restarted.positionSeconds) == 0)
        // A newer revision of the same item (no seek) plays on.
        precondition(key(before) == key(plan(seek: 3, origin: 90, position: 300)))
        // A measured origin arriving in a same-generation plan is a different clock: loaded again.
        precondition(key(before) != key(plan(seek: 3, origin: 88)))
        // An original file and a live window keep their item across seeks.
        let file = plan(seek: 3, transport: "file", original: true)
        precondition(key(file) == key(plan(seek: 4, transport: "file", original: true)))
        precondition(key(file) == "session:converted:2")
        let live = plan(seek: 3, live: true)
        precondition(key(live) == key(plan(seek: 4, live: true)))

        let edge = plan(position: 120, lowDelayEdge: 120)
        precondition(edge.explicitLiveStart(firstLoad: true) == nil)
        let explicitSeek = plan(position: 100, lowDelayEdge: 120)
        precondition(explicitSeek.explicitLiveStart(firstLoad: true) == 100)
        precondition(live.explicitLiveStart(firstLoad: true) == nil)
        precondition(plan(seek: 1, live: true, position: 0, edge: 120, liveMode: "startOver").explicitLiveStart(firstLoad: true) == 0)
        // A fresh tune is generation 1 at the edge: the live player picks its own start.
        precondition(plan(seek: 1, live: true, position: 120, edge: 120).explicitLiveStart(firstLoad: true) == nil)
        precondition(plan(seek: 1, live: true, position: 100, edge: 120, source: 1).explicitLiveStart(firstLoad: true) == nil)
        precondition(plan(seek: 2, live: true, position: 121, edge: 120).explicitLiveStart(firstLoad: true) == nil)
        precondition(plan(seek: 4, live: true, position: 100, edge: 120).explicitLiveStart(firstLoad: true) == 100)
        precondition(before.explicitLiveStart(firstLoad: true) == nil)
        let paused = plan(seek: 1, live: true, position: 120, edge: 240, source: 1)
        precondition(paused.explicitLiveStart(firstLoad: false) == 120)
        precondition(paused.explicitLiveStart(firstLoad: true, recoveryPosition: 120) == 120)
        precondition(paused.explicitLiveStart(firstLoad: false, recoveryPosition: 360) == 360)
        precondition(plan(seek: 1, live: true, position: 120, edge: 240).explicitLiveStart(firstLoad: true) == 120)

        // A channel the server has run for two hours, with an hour to rewind: the engine joins at its zero.
        let running = VelaPlanLive(mode: "adaptive", liveEdgeSeconds: 7200, windowStartSeconds: 3600,
                                   edgeAt: "2026-12-31T09:00:00.000Z", timeshift: .init())
        let clock = BroadcastClock(running)!
        var window = LiveWindowReading(start: 0, edge: 3604, latency: 12, segment: 4, source: "seekable",
                                       zero: clock.edgeAt.addingTimeInterval(-3600))
        precondition(clock.origin(of: window, elapsed: 60) == 3600)
        let shown = MediaTimeline(origin: 3600).titleProperty("live-window", window) as! LiveWindowReading
        precondition(shown.start == 3600 && shown.edge == 7204)
        // Without the playlist's own time: the newest piece is as old as the plan plus the time since.
        window.zero = nil
        precondition(clock.origin(of: window, elapsed: 8) == 3604)
        // The system's controls may not send a channel to a place before what it still holds.
        precondition(LiveTimeline.isBefore(shown, 0) && !LiveTimeline.isBefore(shown, 3600) && !LiveTimeline.isBefore(nil, 0))
        window.edge = nil
        precondition(clock.origin(of: window, elapsed: 8) == nil)
        precondition(clock.now(elapsed: 8) == 7208)
        // A programme from its start and a channel without rewind keep the engine's own count.
        for other in [VelaPlanLive(mode: "startOver", liveEdgeSeconds: 7200, windowStartSeconds: 0, edgeAt: running.edgeAt, timeshift: .init()),
                      VelaPlanLive(mode: "adaptive", liveEdgeSeconds: 7200, windowStartSeconds: 3600, edgeAt: running.edgeAt, timeshift: nil),
                      VelaPlanLive(mode: "adaptive", liveEdgeSeconds: 7200, windowStartSeconds: 3600, edgeAt: nil, timeshift: .init())] {
            precondition(BroadcastClock(other) == nil)
        }
        precondition(BroadcastClock(VelaPlanLive(mode: "adaptive", liveEdgeSeconds: 1, windowStartSeconds: 0,
                                                 edgeAt: "2026-12-31T04:00:00.123456789-05:00", timeshift: .init())) != nil)
        print("media timeline passed")
    }
}
