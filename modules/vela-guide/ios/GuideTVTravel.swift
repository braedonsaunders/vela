import Foundation

enum GuideTVDirection: String {
    case up, down, left, right

    var vertical: Bool { self == .up || self == .down }
    var step: Int { self == .up || self == .left ? -1 : 1 }

    /// Move at the same speed regardless of the number of display callbacks.
    /// Bound the catch-up after a late frame to keep it from jumping a row.
    func distance(elapsed: TimeInterval, heldFor: TimeInterval, row: CGFloat, scale: CGFloat) -> CGFloat {
        let acceleration = CGFloat(min(1, max(0, heldFor) / 0.65))
        let speed = vertical ? row * (8 + acceleration * 2) : scale * (100 + acceleration * 22)
        return CGFloat(step) * speed * CGFloat(min(0.04, max(0, elapsed)))
    }
}
