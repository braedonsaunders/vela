import Foundation

/// Where a guide stood when its page was covered. React takes the native view away with a
/// hidden page and builds a new one from the last command, which still names the place the
/// guide first opened at. The new view starts here instead.
struct GuidePlace {
    var serial: Int
    /// The top row by channel, with how far it was scrolled past.
    var topChannel: String, inset: CGFloat
    /// The left edge and the cursor, as moments: the day range may have moved on meanwhile.
    var left: Double
    var channel: String?, minute: Double, programme = ""
    var nowList = false, folded = false

    private static var kept: [(id: String, place: GuidePlace)] = []

    static func keep(_ place: GuidePlace, for id: String) {
        kept.removeAll { $0.id == id }
        kept.append((id, place))
        if kept.count > 8 { kept.removeFirst() }
    }

    static func take(_ id: String) -> GuidePlace? {
        guard let index = kept.firstIndex(where: { $0.id == id }) else { return nil }
        return kept.remove(at: index).place
    }

    static func moment(_ minute: CGFloat, startsAt: Double) -> Double { startsAt + Double(minute) * 60_000 }
    static func minute(_ moment: Double, startsAt: Double) -> CGFloat { CGFloat((moment - startsAt) / 60_000) }
}
