// Compiled with ../../ios/PlaybackPlan.swift, PlayerReport.swift, PlayerState.swift and SubtitleAppearance.swift by
// subtitle-sidecar.test.ts. Output preferences need AetherEngine; the report only lists them.
import Foundation

struct PlaybackPreferences {
    static let current = PlaybackPreferences()
    static let available: [String] = []
    let values: [String: String] = [:]
}

func plan(session: String = "s", revision: Int = 1, selected: String? = "sidecar", audio: String = "english", path: String = "hls", source: Int = 1, seek: Int = 1, originalURL: String = "https://media.example/original") -> VelaPlan {
    VelaPlan.decode([
        "sessionId": session, "revision": revision, "sourceGeneration": source, "seekGeneration": seek,
        "positionSeconds": 0, "selectedPathId": path,
        "paths": [["id": "hls", "kind": "transcode", "transport": "hls", "readiness": "ready"],
                  ["id": "original", "kind": "direct", "transport": "file", "readiness": "ready", "original": true, "url": originalURL],
                  ["id": "pending", "kind": "transcode", "transport": "hls", "readiness": "preparing"]],
        "audioTracks": [["id": "english", "name": "English", "streamIndex": 1], ["id": "spanish", "name": "Spanish", "streamIndex": 2],
                        ["id": "commentary", "name": "Commentary"]],
        "selectedAudioTrackId": audio,
        "subtitleTracks": [
            ["id": "sidecar", "name": "English", "delivery": ["kind": "external", "url": "https://media.example/en.vtt"]],
            ["id": "found", "name": "Dutch", "delivery": ["kind": "external", "url": "https://media.example/nl.vtt"]],
            ["id": "embedded", "name": "French", "streamIndex": 3, "delivery": ["kind": "embedded"]],
        ],
        "selectedSubtitleTrackId": selected as Any? ?? NSNull(),
    ])!
}

let url = URL(string: "https://media.example/en.vtt")!

func sidecarSteps() {
    let p = plan()
    let sidecar = p.subtitleTrack("sidecar"), embedded = p.subtitleTrack("embedded")
    var added = SidecarSubtitle()
    // The plan's sidecar waits for the media, then is added once: later plans of the same source keep it.
    precondition(added.step(sidecar, url: url, loaded: false) == .keep)
    precondition(added.step(sidecar, url: url, loaded: true) == .add(url))
    precondition(added.added == "sidecar")
    precondition(added.step(sidecar, url: url, loaded: true) == .keep)
    // Another sidecar replaces it; a selection that moves away from sidecars turns it off, once.
    let dutch = URL(string: "https://media.example/nl.vtt")!
    precondition(added.step(p.subtitleTrack("found"), url: dutch, loaded: true) == .add(dutch))
    precondition(added.step(embedded, url: nil, loaded: true) == .clear)
    precondition(added.step(nil, url: nil, loaded: true) == .keep)
    // Off forgets it, so choosing it again adds it again; so does a new load.
    precondition(added.step(sidecar, url: url, loaded: true) == .add(url))
    added.forget()
    precondition(added.step(sidecar, url: url, loaded: true) == .add(url))
    // An external track whose file cannot be resolved adds nothing.
    var unresolved = SidecarSubtitle()
    precondition(unresolved.step(sidecar, url: nil, loaded: true) == .keep)
    // Off is the player's own for a sidecar on any path and for anything on the original file.
    precondition(SidecarSubtitle.offIsLocal(playsOriginal: false, current: sidecar))
    precondition(!SidecarSubtitle.offIsLocal(playsOriginal: false, current: embedded))
    precondition(!SidecarSubtitle.offIsLocal(playsOriginal: false, current: nil))
    precondition(SidecarSubtitle.offIsLocal(playsOriginal: true, current: embedded))
}

func adoption() {
    var snapshots: [[String: Any]] = []
    let report = PlayerReport(snapshot: { snapshots.append($0) }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    // The plan's choice (a default or remembered subtitle) is the report's until the viewer chooses.
    report.adopt(plan(), newSession: true)
    precondition(report.subtitleTrackId == "sidecar" && !report.subtitleClientOnly)
    report.adopt(plan(revision: 2, selected: nil), newSession: false)
    precondition(report.subtitleTrackId == nil)
    report.adopt(plan(revision: 3), newSession: false)
    // Off in the player: later plans of the session, which still select the sidecar, do not bring it back,
    // and the menu shows Off.
    report.chooseSubtitle(nil)
    report.adopt(plan(revision: 4), newSession: false)
    precondition(report.subtitleTrackId == nil && report.subtitleClientOnly)
    report.publish(PlayerState(), seekTarget: nil, force: true)
    precondition(snapshots.last?["subtitleTrackId"] is NSNull)
    // Chosen again, it stays chosen across a plan that selects nothing.
    report.chooseSubtitle("sidecar")
    report.adopt(plan(revision: 5, selected: nil), newSession: false)
    precondition(report.subtitleTrackId == "sidecar")
    report.publish(PlayerState(), seekTarget: nil, force: true)
    precondition(snapshots.last?["subtitleTrackId"] as? String == "sidecar")
    // Failure reports the retained selection, which keeps Off and retry available in the menu.
    var failed = PlayerState()
    failed.update("subtitle-error", "Could not load subtitles")
    report.publish(failed, seekTarget: nil, force: true)
    precondition(snapshots.last?["subtitleTrackId"] as? String == "sidecar")
    precondition(snapshots.last?["subtitleError"] as? String == "Could not load subtitles")
    report.chooseSubtitle(nil)
    failed.update("subtitle-error", nil)
    report.publish(failed, seekTarget: nil, force: true)
    precondition(snapshots.last?["subtitleTrackId"] is NSNull)
    precondition(snapshots.last?["subtitleError"] is NSNull)
    // A new session takes its plan's choice again.
    report.adopt(plan(session: "next"), newSession: true)
    precondition(report.subtitleTrackId == "sidecar" && !report.subtitleClientOnly)
    // The server deselects the sidecar in a later plan of the same source: adopted, and the sidecar goes.
    var added = SidecarSubtitle()
    _ = added.step(plan().subtitleTrack("sidecar"), url: url, loaded: true)
    report.adopt(plan(session: "next", revision: 2, selected: nil), newSession: false)
    precondition(report.subtitleTrackId == nil)
    precondition(added.step(plan().subtitleTrack(report.subtitleTrackId), url: nil, loaded: true) == .clear)
}

/// The viewer's sidecar, then a track only the server delivers (over its HLS): the sidecar goes at once, the menu
/// shows the request, and the report follows the server from then on instead of keeping the sidecar for the next source.
func embeddedAfterSidecar() {
    let report = PlayerReport(snapshot: { _ in }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    report.adopt(plan(selected: nil), newSession: true)
    var added = SidecarSubtitle()
    report.chooseSubtitle("sidecar")
    precondition(added.step(plan().subtitleTrack(report.subtitleTrackId), url: url, loaded: true) == .add(url))
    report.requestSubtitle("embedded")
    precondition(report.subtitleTrackId == "embedded" && !report.subtitleClientOnly)
    precondition(added.step(plan().subtitleTrack(report.subtitleTrackId), url: nil, loaded: true) == .clear)
    // The answer (a new source) selects it; a refusal leaves the server's own choice, which is shown instead.
    report.adopt(plan(revision: 2, selected: "embedded"), newSession: false)
    precondition(report.subtitleTrackId == "embedded")
    report.adopt(plan(revision: 3, selected: nil), newSession: false)
    precondition(report.subtitleTrackId == nil)
    // Off for a track the server delivers is the server's too, and its answer is adopted the same way.
    report.chooseSubtitle("sidecar")
    report.requestSubtitle(nil)
    report.adopt(plan(revision: 4, selected: "embedded"), newSession: false)
    precondition(report.subtitleTrackId == "embedded")
}

/// Audio the same way: after the viewer's own pick in the original file, a track the server applies hands the choice
/// back to the server, whose answer is shown, while a choice made in the player stays across plans.
func audioAfterLocalPick() {
    let report = PlayerReport(snapshot: { _ in }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    report.adopt(plan(path: "original"), newSession: true)
    precondition(report.audioTrackId == "english" && !report.audioClientOnly)
    report.chooseAudio("spanish")
    report.adopt(plan(revision: 2, path: "original"), newSession: false)
    precondition(report.audioTrackId == "spanish" && report.audioClientOnly)
    report.requestAudio("commentary")
    precondition(report.audioTrackId == "commentary" && !report.audioClientOnly)
    report.adopt(plan(revision: 3, audio: "commentary", path: "original"), newSession: false)
    precondition(report.audioTrackId == "commentary")
    // A refusal leaves the server's own choice, which is then shown.
    report.adopt(plan(revision: 4, audio: "english", path: "original"), newSession: false)
    precondition(report.audioTrackId == "english")
}

/// Choices made among the original file's own streams end when the plan moves to a server path, which plays what
/// the server selects; a sidecar choice (or Off for a sidecar) goes on, as the player draws sidecars on any path.
func localChoicesOnServerPath() {
    let report = PlayerReport(snapshot: { _ in }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    report.adopt(plan(selected: "embedded", path: "original"), newSession: true)
    report.chooseAudio("spanish")
    report.chooseSubtitle(nil)
    report.adopt(plan(revision: 2, selected: "embedded", path: "original"), newSession: false)
    precondition(report.audioTrackId == "spanish" && report.subtitleTrackId == nil)
    // The switch to the server's HLS: its audio and its embedded subtitle are what plays and what the menu shows,
    // so choosing Spanish there is a new choice again, for the server.
    report.adopt(plan(revision: 3, selected: "embedded", path: "hls"), newSession: false)
    precondition(report.audioTrackId == "english" && !report.audioClientOnly)
    precondition(report.subtitleTrackId == "embedded" && !report.subtitleClientOnly)
    // An embedded track picked in the file does not carry over either.
    let picked = PlayerReport(snapshot: { _ in }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    picked.adopt(plan(selected: nil, path: "original"), newSession: true)
    picked.chooseSubtitle("embedded")
    picked.adopt(plan(revision: 2, selected: nil, path: "hls"), newSession: false)
    precondition(picked.subtitleTrackId == nil && !picked.subtitleClientOnly)
    // The viewer's sidecar, and Off for the server's sidecar, stay theirs on the server path.
    let sidecar = PlayerReport(snapshot: { _ in }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    sidecar.adopt(plan(selected: nil, path: "original"), newSession: true)
    sidecar.chooseSubtitle("found")
    sidecar.adopt(plan(revision: 2, selected: nil, path: "hls"), newSession: false)
    precondition(sidecar.subtitleTrackId == "found" && sidecar.subtitleClientOnly)
    sidecar.chooseSubtitle(nil)
    sidecar.adopt(plan(revision: 3, selected: "sidecar", path: "hls"), newSession: false)
    precondition(sidecar.subtitleTrackId == nil && sidecar.subtitleClientOnly)
}

/// An ASS sidecar's delivery format reaches the engine as its format hint (its URL may not name it).
func assFormatHint() {
    let decoded = VelaPlan.decode([
        "sessionId": "s", "revision": 1, "sourceGeneration": 1, "seekGeneration": 1, "positionSeconds": 0, "selectedPathId": "hls",
        "paths": [["id": "hls", "kind": "transcode", "transport": "hls", "readiness": "ready"]], "audioTracks": [],
        "subtitleTracks": [
            ["id": "ass", "name": "Signs", "codec": "ass", "delivery": ["kind": "external", "format": "ass", "url": "https://media.example/library/streams/7.ass?encoding=utf-8"]],
            ["id": "vtt", "name": "English", "delivery": ["kind": "external", "format": "webvtt", "url": "https://media.example/library/streams/8?format=vtt"]],
            ["id": "embedded", "name": "French", "streamIndex": 3, "delivery": ["kind": "embedded"]],
        ],
        "selectedSubtitleTrackId": "ass",
    ])!
    precondition(decoded.subtitleTrack("ass")?.externalFormatHint == "ass")
    precondition(decoded.subtitleTrack("vtt")?.externalFormatHint == nil)
    precondition(decoded.subtitleTrack("embedded")?.externalFormatHint == nil)
    precondition((decoded.subtitleTrack("ass")?.snapshot["delivery"] as? [String: Any])?["format"] as? String == "ass")
}

func reportedHLSDimensions() {
    var snapshot: [String: Any] = [:]
    let report = PlayerReport(snapshot: { snapshot = $0 }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    let hls = plan()
    report.adopt(hls, newSession: true)
    report.bindSource(hls, path: hls.selectedPath!)
    var state = PlayerState()
    state.videoParams = ["w": Int64(1920), "h": Int64(1080)]
    state.format = ["video": ["width": 1920, "height": 1080, "codec": "h264"]]
    func sourceVideo() -> [String: Any]? { (snapshot["format"] as? [String: Any])?["video"] as? [String: Any] }
    report.publish(state, seekTarget: nil, force: true)
    precondition(snapshot["strategy"] is NSNull, "Binding a path before authorization or load must not confirm delivery")
    precondition(snapshot["video"] is NSNull, "Startup HLS reported the first variant's metadata: \(String(describing: snapshot["video"]))")
    precondition(sourceVideo()?["width"] == nil && sourceVideo()?["height"] == nil,
                 "Startup HLS exposed the first variant's dimensions in the Info video details")
    precondition(snapshot["format"] is NSNull)
    state.loaded = true
    report.publish(state, seekTarget: nil, force: true)
    precondition(snapshot["strategy"] as? String == "transcode")
    precondition(sourceVideo()?["codec"] as? String == "h264")
    precondition(snapshot["video"] is NSNull, "A loaded bypass item still needs a presented size")
    state.hlsVariant = HLSVariant(picture: nil, bitrate: 4_200_000)
    report.publish(state, seekTarget: nil, force: true)
    precondition(snapshot["video"] is NSNull && snapshot["currentBitrateBps"] as? Double == 4_200_000)
    state.hlsVariant = HLSVariant(picture: HLSVideoSize(CGSize(width: 1280, height: 720)), bitrate: 4_200_000)
    report.publish(state, seekTarget: nil, force: true)
    let presented = snapshot["video"] as? [String: Any]
    precondition(presented?["width"] as? Int64 == 1280 && presented?["height"] as? Int64 == 720)

    precondition(sourceVideo()?["width"] == nil && sourceVideo()?["height"] == nil)

    // Probe size stays in the Source block while the renderer starts and changes raster.
    precondition(HLSVideoSize(CGSize(width: 0.5, height: 0.5)) == nil, "Sub-pixel sizes must not appear as 1p")
    precondition(HLSVideoSize(CGSize(width: 2, height: 2)) == nil, "Transient tiny sizes must not appear as 2p")
    precondition(HLSVideoSize(CGSize(width: 0, height: 0)) == nil)
    precondition(HLSVideoSize(CGSize(width: 960, height: 0)) == nil)
    precondition(HLSVideoSize(CGSize(width: CGFloat.infinity, height: 540)) == nil)
    precondition(HLSVideoSize(CGSize(width: 1080, height: 15.9)) == nil)
    precondition(HLSVideoSize(CGSize(width: 16, height: 16)) != nil)
    let probe = CGSize(width: 960, height: 540)
    for route: HLSVariant.DemuxedRoute in [.software, .loopback] {
        for size in [nil, CGSize(width: 1280, height: 720), CGSize(width: 1440, height: 1080)] {
            // The other route deliberately supplies a valid, different size.
            let other = CGSize(width: 1920, height: 1080)
            let sample = HLSVariant.demuxed(route: route, display: route == .software ? size : other,
                                           presentation: route == .loopback ? size : other, probe: probe)
            let expected = size.flatMap(HLSVideoSize.init)
            precondition(sample.picture == expected && sample.source == HLSVideoSize(probe))
            state.hlsVariant = sample
            report.publish(state, seekTarget: nil, force: true)
            if let expected {
                let decoded = snapshot["video"] as? [String: Any]
                precondition(decoded?["width"] as? Int64 == expected.width && decoded?["height"] as? Int64 == expected.height)
            } else {
                precondition(snapshot["video"] is NSNull)
            }
            precondition(sourceVideo()?["width"] as? Int64 == 960 && sourceVideo()?["height"] as? Int64 == 540)
            precondition(snapshot["currentBitrateBps"] is NSNull)
        }
    }

    state.hlsVariant = HLSVariant(picture: HLSVideoSize(CGSize(width: 1440, height: 1080)), bitrate: 4_200_000)
    state.format?["videoOut"] = ["range": "hdr10"]
    state.format?["audioOut"] = ["immersive": "atmos"]
    state.hasFrame = true
    state.loaded = false
    report.publish(state, seekTarget: nil, force: true)
    let outputKeys = ["strategy", "video", "format", "currentBitrateBps"]
    for key in outputKeys {
        precondition(snapshot[key] is NSNull, "A retired load awaiting a fresh plan must clear \(key)")
    }
    precondition(snapshot["videoPresented"] as? Bool == false)
    state.loaded = true
    report.publish(state, seekTarget: nil, force: true)
    precondition(outputKeys.allSatisfy { !(snapshot[$0] is NSNull) })
    precondition(snapshot["videoPresented"] as? Bool == true)

    state.failure = "Decoder stopped"
    report.publish(state, seekTarget: nil, force: true)
    precondition(outputKeys.allSatisfy { snapshot[$0] is NSNull })
    precondition(snapshot["videoPresented"] as? Bool == false)
    state.failure = nil

    let file = plan(revision: 2, path: "original")
    report.adopt(file, newSession: false)
    report.bindSource(file, path: file.selectedPath!)
    state.hlsVariant = nil
    state.videoParams = ["w": Int64(1920), "h": Int64(1080)]
    report.publish(state, seekTarget: nil, force: true)
    let original = snapshot["video"] as? [String: Any]
    precondition(original?["width"] as? Int64 == 1920 && original?["height"] as? Int64 == 1080)
    precondition(sourceVideo()?["width"] as? Int == 1920 && sourceVideo()?["height"] as? Int == 1080)
}

func sourceChangesKeepOldFactsOutOfNewSnapshots() {
    var snapshot: [String: Any] = [:]
    let report = PlayerReport(snapshot: { snapshot = $0 }, observation: { _ in }, error: { _ in }, sessionCommand: { _ in })
    let file = plan(path: "original")
    report.adopt(file, newSession: true)
    report.bindSource(file, path: file.selectedPath!)
    var state = PlayerState()
    state.loaded = true
    state.hasFrame = true
    state.audioId = 1
    state.videoParams = ["w": Int64(1920), "h": Int64(1080)]
    state.format = ["audioOut": ["delivery": "passthrough", "immersive": "atmos"], "videoOut": ["range": "hdr10"]]
    report.publish(state, seekTarget: nil, force: true)
    precondition(snapshot["strategy"] as? String == "direct" && snapshot["audioTrackId"] as? String == "english")
    precondition(snapshot["video"] is [String: Any] && snapshot["format"] is [String: Any])

    let changedURL = plan(revision: 2, path: "original", originalURL: "https://media.example/replacement")
    report.adopt(changedURL, newSession: false)
    precondition(!report.hasSource(changedURL))
    precondition(report.hasSource(file))
    let unchangedURL = plan(revision: 3, path: "original", seek: 2)
    precondition(report.hasSource(unchangedURL), "A local seek keeps the file attached")

    report.adopt(plan(revision: 2, path: "pending", source: 2), newSession: false)
    for _ in 0..<2 {
        report.publish(state, seekTarget: nil, force: true)
        precondition(snapshot["sourceGeneration"] as? Int == 2 && snapshot["seekGeneration"] as? Int == 1)
        precondition(snapshot["format"] is NSNull, "The previous source's output was published under generation 2")
        for key in ["sourceId", "strategy", "video", "audioTrackId", "currentBitrateBps"] {
            precondition(snapshot[key] is NSNull, "The previous source's \(key) was published under generation 2")
        }
        precondition(snapshot["videoPresented"] as? Bool == false)
    }

    let replacement = plan(revision: 3, source: 2)
    report.adopt(replacement, newSession: false)
    report.bindSource(replacement, path: replacement.selectedPath!)
    var newState = PlayerState()
    newState.loaded = true
    newState.hlsVariant = HLSVariant(picture: HLSVideoSize(CGSize(width: 1280, height: 720)), bitrate: nil)
    newState.format = ["audioOut": ["delivery": "decoded"]]
    report.publish(newState, seekTarget: nil, force: true)
    precondition(snapshot["strategy"] as? String == "transcode")
    precondition((snapshot["video"] as? [String: Any])?["height"] as? Int64 == 720)
    precondition(((snapshot["format"] as? [String: Any])?["audioOut"] as? [String: String])?["delivery"] == "decoded")

    // A seek that reloads the VOD manifest also invalidates the attached media's facts.
    report.adopt(plan(revision: 4, source: 2, seek: 2), newSession: false)
    report.publish(newState, seekTarget: nil, force: true)
    precondition(snapshot["video"] is NSNull && snapshot["format"] is NSNull)
}

func oldFailuresAndBackendsStayWithTheirLoad() {
    var snapshot: [String: Any] = [:]
    var errors: [String] = []
    let report = PlayerReport(snapshot: { snapshot = $0 }, observation: { _ in },
                              error: { if let message = $0["message"] as? String { errors.append(message) } },
                              sessionCommand: { _ in })
    let file = plan(path: "original")
    report.adopt(file, newSession: true)
    report.bindSource(file, path: file.selectedPath!)
    report.backend = "aether-original"
    var state = PlayerState()
    state.failure = "Previous decoder failed"
    report.publish(state, seekTarget: nil, force: true)
    precondition(snapshot["backend"] as? String == "aether-original")
    precondition(errors == ["Previous decoder failed"])

    report.adopt(plan(revision: 2, path: "pending", source: 2), newSession: false)
    report.publish(state, seekTarget: nil, force: true)
    precondition(snapshot["state"] as? String == "loading" && snapshot["failure"] is NSNull)
    precondition(errors == ["Previous decoder failed"])

    state.failure = "Server refused the new path"
    report.publish(state, seekTarget: nil, force: true, planFailure: true)
    report.publish(state, seekTarget: nil, force: true)
    precondition(snapshot["state"] as? String == "failed")
    precondition(errors == ["Previous decoder failed", "Server refused the new path"])

    // Authorization can bind the next path before a backend is created.
    report.clearSource()
    let hls = plan(revision: 3, source: 2)
    report.adopt(hls, newSession: false)
    report.bindSource(hls, path: hls.selectedPath!)
    report.publish(PlayerState(), seekTarget: nil, force: true)
    precondition(snapshot["state"] as? String == "loading" && snapshot["backend"] is NSNull)
}

@main struct Probe {
    static func main() {
        reportedHLSDimensions()
        sourceChangesKeepOldFactsOutOfNewSnapshots()
        oldFailuresAndBackendsStayWithTheirLoad()
        assFormatHint()
        sidecarSteps()
        adoption()
        embeddedAfterSidecar()
        audioAfterLocalPick()
        localChoicesOnServerPath()
        print("subtitle sidecar passed")
    }
}
