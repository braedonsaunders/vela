import CoreGraphics

func collectionRangeLead(distance: CGFloat, pitch: CGFloat, cardsPerStep: Int, elapsed: Double) -> Int {
    let distanceInCards = distance / max(1, pitch) * CGFloat(cardsPerStep)
    let lookahead = distanceInCards * 0.32 / max(1.0 / 120, elapsed)
    return Int(max(-72, min(72, lookahead)).rounded())
}

func collectionGlideOffset(from origin: CGFloat, through ready: CGFloat, at speed: CGFloat, elapsed: Double) -> CGFloat {
    let remaining = max(0, ready - origin)
    let step = speed * elapsed
    guard step > 0 else { return origin }
    if remaining < 1 { return origin + min(remaining, step) }
    let pace = min(1, remaining / max(1, speed * 0.35))
    return origin + min(remaining, step * pace)
}

enum HomeGlideVisibility: Int {
    case hidden, partial, full

    init(frame: CGRect, in viewport: CGRect) {
        guard !frame.isEmpty, !viewport.intersection(frame).isEmpty else { self = .hidden; return }
        self = viewport.contains(frame) ? .full : .partial
    }
}

func homeGlideVisibleBounds(_ bounds: CGRect, coveredFromTop: CGFloat) -> CGRect {
    let top = min(bounds.height, max(0, coveredFromTop))
    guard top < bounds.height else { return .null }
    return CGRect(x: bounds.minX - 0.5, y: bounds.minY + top - 0.5,
                  width: bounds.width + 1, height: bounds.height - top + 1)
}

struct HomeGlideFocusChoice<T> {
    private(set) var target: T?
    private var visibility = HomeGlideVisibility.hidden
    private var distance = CGFloat.infinity

    mutating func consider(_ item: T, frame: CGRect, in viewport: CGRect, distance: CGFloat) {
        let candidate = HomeGlideVisibility(frame: frame, in: viewport)
        guard candidate != .hidden,
              candidate.rawValue > visibility.rawValue || (candidate == visibility && distance < self.distance) else { return }
        target = item
        visibility = candidate
        self.distance = distance
    }

    func handoff(outlined: T?, frame: CGRect?, in viewport: CGRect) -> T? {
        if let outlined, let frame, HomeGlideVisibility(frame: frame, in: viewport) != .hidden { return outlined }
        return target
    }
}
