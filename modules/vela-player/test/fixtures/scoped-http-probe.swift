import AVFoundation
import Foundation


@main struct ScopedHTTPProbe {
    static func main() async {
        do {
            let args = CommandLine.arguments
            let access = try VelaMediaAuth(["origin": args[1], "pathPrefix": "/grant", "headers": [
                "Authorization": "Bearer test-authorization", "X-Plex-Token": "test-plex",
                "X-Emby-Token": "test-emby", "X-Plex-Product": "TestProduct",
            ]])
            if args.count > 3, args[3] == "redirect-cancel" {
                VelaMediaAccessStore.set(access, generation: 1)
                let task = Task { await MediaRedirects.resolve(URL(string: args[2])!) }
                try? await Task.sleep(nanoseconds: 250_000_000)
                task.cancel()
                _ = await task.value
                print("redirect_cancelled")
                return
            }
            if args.count > 3 {
                if args[3] == "audio" {
                    let url = URL(string: args[2])!
                    let asset = await ScopedAudioAsset.make(url: url, access: access)
                    async let loadedDuration = asset.load(.duration)
                    async let loadedTracks = asset.loadTracks(withMediaType: .audio)
                    let (duration, tracks) = try await (loadedDuration, loadedTracks)
                    precondition(CMTimeGetSeconds(duration) == 1 && tracks.count == 1)
                    for query in ["X-Plex-Token", "api_key", "ApiKey"] {
                        var signed = URLComponents(url: url, resolvingAgainstBaseURL: false)!
                        signed.queryItems = [URLQueryItem(name: query, value: "fixture-grant")]
                        let signedURL = signed.url!
                        let direct = await ScopedAudioAsset.make(url: signedURL, access: access)
                        precondition(direct.url == signedURL)
                    }
                    print("audio_ok")
                    return
                }
                if args[3] == "reuse" {
                    let url = URL(string: args[2])!
                    let transport = ScopedMediaHTTP()
                    for _ in 0..<3 {
                        let result = try ScopedMediaRequest(url: url, access: access, offset: 0, count: 1024).run(in: transport)
                        precondition(result.data.count == 13)
                    }
                    print("reuse_ok")
                    return
                }
                if args[3] == "auxiliary" {
                    let originAccess = VelaMediaAuth(downloadURL: URL(string: args[1]), fields: access.fields)
                    let operation = ScopedMediaRequest(url: URL(string: args[2])!, access: originAccess,
                                                       offset: nil, count: 1024, auxiliary: true)
                    do {
                        let response = try operation.run()
                        precondition(response.http.statusCode == 200 && response.data.count == 7)
                        print("auxiliary_ok")
                    } catch let error as URLError where error.code == .dataLengthExceedsMaximum {
                        print("auxiliary_oversized")
                    }
                    return
                }
                if args[3] == "avplayer-status" {
                    guard mediaHTTPStatus(code: 429, comment: nil) == 429,
                          mediaHTTPStatus(code: -16849, comment: "CoreMedia error -16849 - HTTP 503: Service Unavailable") == 503,
                          mediaHTTPStatus(code: -16845, comment: "CoreMediaErrorDomain error -16845 - HTTP 429: (unhandled)") == 429,
                          mediaHTTPStatus(code: nil, comment: "HTTP/1.1 429 Too Many Requests") == 429,
                          mediaHTTPStatus(code: -16849, comment: "Connection closed") == nil,
                          mediaHTTPStatus(code: 200, comment: "Media 429") == nil,
                          mediaRetryWait(attempt: 0, elapsed: 59, retryAfter: nil) == 1,
                          mediaRetryWait(attempt: 0, elapsed: 60, retryAfter: nil) == nil,
                          mediaRetryWait(attempt: 9, elapsed: 55, retryAfter: nil, live: true) == 2,
                          mediaRetryWait(attempt: 9, elapsed: 55, retryAfter: 5, live: true) == 5,
                          mediaRetryWait(attempt: 9, elapsed: 55, retryAfter: 6, live: true) == nil
                    else { exit(2) }
                    print("avplayer_status_ok")
                    return
                }
                if args[3] == "subtitle-window" {
                    let clock = SubtitleWindow(origin: 60.5)
                    let first = clock.cursor(mediaTime: 2.5)
                    let target = SubtitleWindow.url(URL(string: args[2])!, from: first)!
                    guard first == 63_000, clock.cursor(mediaTime: 102.5) == 163_000,
                          clock.cursor(mediaTime: 40) == 100_500,
                          target.query == "ether_window=1&ticket=demo%2Bticket&from_ms=63000" else { exit(2) }
                    let response = try ScopedMediaRequest(url: target, access: access, offset: nil, count: 1024).run()
                    let cues = try clock.cues(response.data)
                    guard response.subtitleComplete, cues.count == 1,
                          cues[0].start == -0.25, cues[0].end == 2.625,
                          cues[0].text == "Dialogue & signs" else { exit(2) }
                    print("subtitle_window_ok")
                    return
                }
                if args[3] == "original-lost" {
                    let received = ReceivedBytes()
                    let request = ScopedMediaRequest(url: URL(string: args[2])!, access: access, offset: 0, count: 1024, received: received)
                    do { _ = try request.run() } catch { }
                    guard received.originalLost else { exit(2) }
                    print("original_lost")
                    return
                }
                if args[3] == "truncated-check" {
                    guard mediaCutWait(attempt: 0, elapsed: 0) == 0, mediaCutWait(attempt: 9, elapsed: 19) == 1,
                          mediaCutWait(attempt: 1, elapsed: 20) == nil,
                          originalResponseTruncated(expectedLength: 13, receivedLength: 5),
                          !originalResponseTruncated(expectedLength: 13, receivedLength: 13),
                          !originalResponseTruncated(expectedLength: nil, receivedLength: 5)
                    else { exit(2) }
                    print("truncated_check_ok")
                    return
                }
                if args[3] == "cut" {
                    let received = ReceivedBytes()
                    let reader = ScopedMediaByteReader(url: URL(string: args[2])!, access: access, received: received)
                    var bytes = [UInt8](repeating: 0, count: 13)
                    let count = reader.read(&bytes, size: 13)
                    print("\(count) lost=\(received.originalLost) \(String(bytes: bytes, encoding: .utf8) ?? "")")
                    return
                }
                if args[3] == "refused" {
                    let received = ReceivedBytes()
                    let reader = ScopedMediaByteReader(url: URL(string: args[2])!, access: access, received: received)
                    var bytes = [UInt8](repeating: 0, count: 16)
                    guard reader.read(&bytes, size: 16) == -1, let status = received.refusedStatus,
                          !received.originalLost else { exit(2) }
                    print(status)
                    return
                }
                let reader = ScopedMediaByteReader(url: URL(string: args[2])!, access: access)
                if args[3] == "attachment" {
                    let source = URL(string: args[2])!
                    let authorized = URL(string: args[2] + "?api_key=never-log-this&X-Plex-Token=transient-secret#private")!
                    VelaMediaAccessStore.set(access, generation: 1)
                    guard VelaMediaAccessStore.attach(plan: "plan", source: source, authorized: authorized, generation: 1),
                          VelaMediaAccessStore.playbackURL(plan: "plan", source: source) == authorized,
                          VelaMediaAccessStore.playbackURL(plan: "another-plan", source: source) == nil,
                          VelaMediaAccessStore.diagnosticURL(authorized) == args[2],
                          !VelaMediaAccessStore.attach(plan: "escape", source: source, authorized: URL(string: args[1] + "/outside?api_key=never-log-this")!, generation: 1),
                          !VelaMediaAccessStore.attach(plan: "escape", source: source, authorized: URL(string: args[2].replacingOccurrences(of: "127.0.0.1", with: "localhost"))!, generation: 1)
                    else { exit(2) }
                    VelaMediaAccessStore.detach(plan: "plan", generation: 1)
                    guard VelaMediaAccessStore.playbackURL(plan: "plan", source: source) == nil,
                          VelaMediaAccessStore.attach(plan: "plan", source: source, authorized: authorized, generation: 1) else { exit(2) }
                    VelaMediaAccessStore.set(access, generation: 2)
                    guard VelaMediaAccessStore.playbackURL(plan: "plan", source: source) == nil,
                          !VelaMediaAccessStore.attach(plan: "plan", source: source, authorized: authorized, generation: 1) else { exit(2) }
                    VelaMediaAccessStore.set(nil)
                    print("attachment_ok")
                } else if args[3] == "cancel-before" {
                    reader.cancel()
                    var bytes = [UInt8](repeating: 0, count: 5)
                    guard reader.read(&bytes, size: 5) == -1 else { exit(2) }
                    print("cancelled")
                } else if args[3] == "reload" {
                    var bytes = [UInt8](repeating: 0, count: 5)
                    guard reader.read(&bytes, size: 5) == 5 else { exit(2) }
                    reader.cancel()
                    guard reader.read(&bytes, size: 5) == 5,
                          reader.seek(offset: 0, whence: 0) == 0,
                          reader.read(&bytes, size: 5) == 5,
                          String(bytes: bytes, encoding: .utf8) == "media" else { exit(2) }
                    reader.close()
                    guard reader.seek(offset: 0, whence: 0) == -1 else { exit(2) }
                    print("reload_ok")
                } else if args[3] == "cancel" {
                    DispatchQueue.global().asyncAfter(deadline: .now() + 0.05) { reader.cancel() }
                    var bytes = [UInt8](repeating: 0, count: 5)
                    guard reader.read(&bytes, size: 5) == -1 else { exit(2) }
                    print("cancelled")
                } else {
                    var bytes = [UInt8](repeating: 0, count: 5)
                    guard reader.read(&bytes, size: 5) == 5, String(bytes: bytes, encoding: .utf8) == "media",
                          reader.seek(offset: 0, whence: 65536 | 131072) == 13,
                          reader.seek(offset: 6, whence: 0) == 6 else { exit(2) }
                    var tail = [UInt8](repeating: 0, count: 7)
                    guard reader.read(&tail, size: 7) == 7, String(bytes: tail, encoding: .utf8) == "payload",
                          reader.seek(offset: Int64.max, whence: 1) == -1 else { exit(2) }
                    reader.close()
                    guard reader.read(&bytes, size: 5) == -1 else { exit(2) }
                    let sibling = reader.makeSiblingReader()
                    guard sibling.read(&bytes, size: 5) == 5 else { exit(2) }
                    sibling.close()
                    print("reader_ok")
                }
                return
            }
            let request = ScopedMediaRequest(url: URL(string: args[2])!, access: access, offset: 0, count: 1024)
            let result = try request.run()
            print("received=\(result.data.count)")
        } catch {
            print("request_failed")
            exit(1)
        }
    }
}
