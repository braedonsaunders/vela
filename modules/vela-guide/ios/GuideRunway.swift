import Foundation

/// Pixel ranges actually delivered to the native drawing surface, including
/// programme cells beyond the current window that are ready for the next glide.
struct GuideLoadedSpans {
    private let cells: [Range<CGFloat>]

    init(_ drawing: [String: Any]) {
        let origin = (drawing["originX"] as? NSNumber)?.doubleValue ?? 0
        let payload = drawing["cells"] as? [[String: Any]] ?? []
        cells = payload.compactMap { cell in
            guard let x = (cell["x"] as? NSNumber)?.doubleValue,
                  let width = (cell["width"] as? NSNumber)?.doubleValue, width > 0 else { return nil }
            let left = origin + x - 2
            return CGFloat(left)..<CGFloat(left + width + 4)
        }.sorted { $0.lowerBound < $1.lowerBound }
    }

    func intersects(_ left: CGFloat, _ right: CGFloat) -> Bool {
        cells.contains { $0.lowerBound < right && $0.upperBound > left }
    }

    private init(cells: [Range<CGFloat>]) { self.cells = cells }

    func shifted(by distance: CGFloat) -> Self {
        Self(cells: cells.map { ($0.lowerBound + distance)..<($0.upperBound + distance) })
    }
}

/// Let vertical travel wait briefly for the next prepared rows.
struct GuideRunwayWait {
    private var started: TimeInterval?
    private var previous: CGFloat?

    mutating func reset() { started = nil; previous = nil }

    mutating func mayPass(edge: CGFloat?, now: TimeInterval) -> Bool {
        let changed: Bool
        if let edge, let previous { changed = abs(edge - previous) > 1 }
        else { changed = (edge == nil) != (previous == nil) }
        if started == nil || changed { started = now; previous = edge }
        return now - (started ?? now) >= 0.6
    }
}

func guideViewportOffset(_ point: CGPoint, content: CGSize, viewport: CGSize) -> CGPoint {
    CGPoint(x: min(max(0, point.x), max(0, content.width - viewport.width)),
            y: min(max(0, point.y), max(0, content.height - viewport.height)))
}


/// The viewport clamps the destination. Programme paint never changes a touch step.
func guideTouchFlingStep(distance: CGFloat, speed: CGFloat, elapsed: TimeInterval, unit: CGFloat,
                         horizontal: Bool) -> (delta: CGFloat, speed: CGFloat) {
    let interval = min(0.04, max(0, elapsed))
    let requested = horizontal ? min(unit * 180, max(unit * 55, abs(distance) * 1.8))
        : max(unit * 4, abs(distance) * 3.5)
    let next = speed + (requested - speed) * min(1, interval * 16)
    let step = min(abs(distance), next * interval)
    return (distance < 0 ? -step : step, next)
}
