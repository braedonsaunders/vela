import Foundation

struct GuideViewportCalendar {
    struct Day {
        let at: Double
        let offset: Int
        let label: String
        let shortLabel: String
    }
    let fallback: String
    private let days: [Day]

    init(_ data: [String: Any] = [:]) {
        fallback = data["dayLabel"] as? String ?? ""
        days = (data["days"] as? [[String: Any]] ?? []).compactMap {
            guard let at = $0["at"] as? NSNumber, let offset = $0["offset"] as? Int,
                  let label = $0["label"] as? String else { return nil }
            return Day(at: at.doubleValue, offset: offset, label: label, shortLabel: $0["shortLabel"] as? String ?? label)
        }
    }

    /// The day at the left edge. A guide standing at now is on today, although shortly after
    /// midnight its left edge is still yesterday (`guideViewportMinute` in viewport-day.ts).
    func day(startsAt: Double, left: Double, now: Double) -> Day? {
        let at = startsAt + (now >= left && now <= left + 95 ? now : left) * 60_000
        return days.last { $0.at <= at }
    }
}
