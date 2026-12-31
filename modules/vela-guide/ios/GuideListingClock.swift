import Foundation

/// Clock-dependent paint belongs to the frame rather than the delivered row.
struct GuideListingClock {
    let time: Double
    private let minute: CGFloat
    private let scale: CGFloat
    private let locale: Locale
    private let minutesLeft: String
    private let watchChannel: String

    init?(_ data: [String: Any]) {
        guard let copy = data["androidClock"] as? [String: Any],
              let startsAt = (data["startsAt"] as? NSNumber)?.doubleValue,
              let scale = (data["scale"] as? NSNumber)?.doubleValue, scale > 0 else { return nil }
        let now = (data["now"] as? NSNumber)?.doubleValue ?? 0
        time = (data["clockAt"] as? NSNumber)?.doubleValue ?? startsAt + now * 60_000
        minute = CGFloat((time - startsAt) / 60_000)
        self.scale = scale
        locale = Locale(identifier: copy["locale"] as? String ?? "")
        minutesLeft = copy["minutesLeft"] as? String ?? "{minutes} min left"
        watchChannel = copy["watchChannel"] as? String ?? "{channel}"
    }

    func drawing(_ raw: [String: Any], touch: Bool) -> [String: Any] {
        let origin = (raw["originX"] as? NSNumber)?.doubleValue ?? 0
        var drawing = raw
        drawing["cells"] = (raw["cells"] as? [[String: Any]] ?? []).map { rawCell -> [String: Any] in
            guard let parts = rawCell["clock"] as? [String: Any],
                  let x = (rawCell["x"] as? NSNumber)?.doubleValue,
                  let width = (rawCell["width"] as? NSNumber)?.doubleValue else { return rawCell }
            // A programme's minutes come back from its pixels: without the rounding, one that begins this very
            // minute begins a hair later, and nothing is on air until the next.
            let start = ((origin + x - 2) / scale * 1000).rounded() / 1000
            let end = ((origin + x + width + 2) / scale * 1000).rounded() / 1000
            let airing = start <= minute && minute < end
            let ended = end <= minute
            let replay = ended && time <= ((parts["replayUntil"] as? NSNumber)?.doubleValue ?? -.infinity)
            let marks = rawCell["android"] as? [String: Any]
            let recording = ended ? nil : marks?["recording"] as? String
            var cell = rawCell
            cell["airing"] = airing
            cell["elapsed"] = airing ? max(0, min(width, (minute - start) * scale)) : 0
            cell["ended"] = touch && ended && !replay
            cell["replay"] = replay
            cell["recording"] = recording
            cell["reminder"] = !ended && rawCell["reminder"] as? Bool == true
            if airing && parts["details"] as? Bool == true {
                let number = Int(ceil(end - minute)).formatted(.number.locale(locale))
                let remaining = minutesLeft.replacingOccurrences(of: "{minutes}", with: number)
                cell["detail"] = [remaining, parts["episode"] as? String ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
            }
            if !touch, width >= 64, let title = rawCell["title"] as? String, !title.isEmpty {
                let mark = recording.map { $0 == "conflict" ? "○ " : "● " } ?? ""
                cell["title"] = mark + (replay ? "↺ " : "") + title
            }
            return cell
        }
        return drawing
    }

    func touchFacts(_ row: [String: Any]) -> [String: Any] {
        var facts = row["android"] as? [String: Any] ?? [:]
        let loaded = row["loaded"] as? Bool == true
        let unavailable = row["unavailable"] as? Bool == true
        facts["id"] = row["id"]
        facts["unavailable"] = unavailable
        facts["empty"] = unavailable || (loaded && row["listed"] as? Bool != true)
        facts["loading"] = !loaded && !unavailable
        facts["watch"] = watchChannel.replacingOccurrences(of: "{channel}", with: row["name"] as? String ?? "")
        for cell in row["cells"] as? [[String: Any]] ?? [] {
            guard let start = (cell["at"] as? NSNumber)?.doubleValue,
                  let span = (cell["span"] as? NSNumber)?.doubleValue, span > 0,
                  start <= minute, minute < start + span else { continue }
            let left = Int(ceil(start + span - minute)).formatted(.number.locale(locale))
            facts["progress"] = (minute - start) / span
            facts["remaining"] = minutesLeft.replacingOccurrences(of: "{minutes}", with: left)
            break
        }
        return facts
    }

    static func accessibilityLabel(channel: String, name: String, start: String, end: String, legacy: String,
                                   reminder: String? = nil) -> String {
        guard !name.isEmpty else { return legacy.isEmpty ? channel : legacy }
        return [channel, name, start, end, reminder ?? ""].filter { !$0.isEmpty }.joined(separator: ". ")
    }
}
