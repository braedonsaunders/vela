import Foundation
#if canImport(AetherEngine)
import AetherEngine
#endif

struct SubtitleWindow {
    struct Cue {
        let start: Double
        let end: Double
        let text: String
    }

    let origin: Double

    func cursor(mediaTime: Double) -> Int64 {
        Int64(max(0, (mediaTime + origin) * 1000).rounded(.down))
    }

    static func url(_ source: URL, from: Int64) -> URL? {
        guard var target = URLComponents(url: source, resolvingAgainstBaseURL: false),
              ["http", "https"].contains(target.scheme?.lowercased() ?? ""),
              target.user == nil, target.password == nil else { return nil }
        var query = (target.percentEncodedQuery ?? "").split(separator: "&").filter {
            $0.split(separator: "=", maxSplits: 1).first?.removingPercentEncoding != "from_ms"
        }.map(String.init)
        query.append("from_ms=\(from)")
        target.percentEncodedQuery = query.joined(separator: "&")
        return target.url
    }

    func cues(_ data: Data) throws -> [Cue] {
        let document = String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: CharacterSet(charactersIn: "\u{FEFF}"))
        let blocks = document.components(separatedBy: "\n\n")
        let header = blocks.first?.components(separatedBy: "\n").first ?? ""
        guard header == "WEBVTT" || header.hasPrefix("WEBVTT ") || header.hasPrefix("WEBVTT\t") else {
            throw URLError(.cannotDecodeContentData)
        }
        return blocks.dropFirst().compactMap { block in
            let lines = block.split(separator: "\n")
            guard let first = lines.first,
                  first != "STYLE", first != "REGION", first != "NOTE", !first.hasPrefix("NOTE ") else { return nil }
            let timingIndex = first.contains("-->") ? 0 : 1
            guard lines.indices.contains(timingIndex) else { return nil }
            let timing = lines[timingIndex].components(separatedBy: "-->")
            guard timing.count == 2, let start = Self.seconds(timing[0]),
                  let endToken = timing[1].split(whereSeparator: \.isWhitespace).first,
                  let end = Self.seconds(String(endToken)), end > start else { return nil }
            var text = lines.dropFirst(timingIndex + 1).joined(separator: "\n")
                .replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
            for (entity, character) in [("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", "\u{00a0}"),
                                         ("&lrm;", "\u{200e}"), ("&rlm;", "\u{200f}"), ("&amp;", "&")] {
                text = text.replacingOccurrences(of: entity, with: character)
            }
            guard !text.isEmpty else { return nil }
            return Cue(start: start - origin, end: end - origin, text: text)
        }
    }

    private static func seconds(_ token: String) -> Double? {
        let parts = token.trimmingCharacters(in: .whitespaces).split(separator: ":")
        guard parts.count == 2 || parts.count == 3,
              let minutes = Int(parts[parts.count - 2]), minutes >= 0, minutes < 60,
              let seconds = Double(parts[parts.count - 1]), seconds >= 0, seconds < 60 else { return nil }
        let hours = parts.count == 3 ? Int(parts[0]) : 0
        guard let hours, hours >= 0 else { return nil }
        return Double(hours) * 3600 + Double(minutes) * 60 + seconds
    }
}

struct SubtitleWindowPolling {
    private static let windowLength: Int64 = 120_000
    private var windowStart: Int64?
    private var landingCursor: Int64?
    private var failures = 0
    private var nextPoll: TimeInterval = 0
    // Ether marks whole-track responses complete regardless of the requested cursor.
    private var complete = false
    private(set) var failed = false

    mutating func nextRead(at cursor: Int64, now: TimeInterval, inFlight: Bool) -> (from: Int64, replacesWindow: Bool)? {
        guard !complete else { return nil }
        // A landing can precede the first rendered frame. Give that frame its own read and budget.
        let movedAfterLanding = landingCursor.map { cursor != $0 } ?? false
        let outside = windowStart.map { cursor < $0 || cursor - $0 >= Self.windowLength } ?? false
        let replacesWindow = outside || movedAfterLanding
        if replacesWindow { resetWindow() }
        guard (!inFlight || replacesWindow), isDue(at: now) else { return nil }
        windowStart = cursor
        return (cursor, replacesWindow)
    }

    func isDue(at now: TimeInterval) -> Bool { !complete && now >= nextPoll }

    mutating func received(complete: Bool, at now: TimeInterval) {
        failures = 0
        failed = false
        nextPoll = now + 1
        self.complete = complete
    }

    mutating func refused(_ error: NSError, at now: TimeInterval) {
        if !failed, error.domain == "VelaMediaHTTP", error.code == 503, failures < 3 {
            nextPoll = now + Double(1 << failures)
            failures += 1
        } else {
            failed = true
            nextPoll = now + 30
        }
    }

    @discardableResult
    mutating func resetWindow(reload: Bool = false, landingAt cursor: Int64? = nil) -> Bool {
        guard reload || !complete else { return false }
        self = Self()
        landingCursor = cursor
        return true
    }
}

#if canImport(AetherEngine)
@MainActor
final class WindowedSubtitles {
    private let source: URL
    private let access: VelaMediaAuth?
    private let timeline: SubtitleWindow
    private var request: ScopedMediaRequest?
    private var polling = SubtitleWindowPolling()
    var failed: Bool { polling.failed }
    private(set) var cues: [SubtitleCue] = []

    init(url: URL, origin: Double, access: VelaMediaAuth?) {
        source = url
        timeline = SubtitleWindow(origin: origin)
        self.access = access
    }

    func reset(reload: Bool = false, landingAt mediaTime: Double? = nil) {
        let cursor = mediaTime.flatMap { $0.isFinite ? timeline.cursor(mediaTime: $0) : nil }
        if polling.resetWindow(reload: reload, landingAt: cursor) { discardWindow() }
    }

    private func discardWindow() {
        request?.cancel()
        request = nil
        cues = []
    }

    func poll(mediaTime: Double, changed: @escaping @MainActor () -> Void) {
        guard mediaTime.isFinite else { return }
        let cursor = timeline.cursor(mediaTime: mediaTime)
        guard let read = polling.nextRead(at: cursor, now: ProcessInfo.processInfo.systemUptime,
                                         inFlight: request != nil) else { return }
        if read.replacesWindow { discardWindow() }
        guard let url = SubtitleWindow.url(source, from: read.from) else {
            polling.refused(URLError(.badURL) as NSError, at: ProcessInfo.processInfo.systemUptime)
            changed()
            return
        }
        let operation = ScopedMediaRequest(url: url, access: access, offset: nil, count: 8 * 1024 * 1024)
        request = operation
        let timeline = timeline
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let result = Result {
                let response = try operation.run()
                return (try timeline.cues(response.data), response.subtitleComplete)
            }
            Task { @MainActor [weak self] in
                guard let self, self.request === operation else { return }
                self.request = nil
                let now = ProcessInfo.processInfo.systemUptime
                switch result {
                case .success(let (parsed, complete)):
                    self.polling.received(complete: complete, at: now)
                    self.cues = parsed.enumerated().map { index, cue in
                        SubtitleCue(id: index, startTime: cue.start, endTime: cue.end, body: .text(cue.text))
                    }
                case .failure(let error):
                    self.polling.refused(error as NSError, at: now)
                    guard self.failed else { return }
                    self.cues = []
                }
                changed()
            }
        }
    }
}
#endif
