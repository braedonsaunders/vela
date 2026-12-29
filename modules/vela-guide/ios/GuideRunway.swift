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

    /// Grow from the visible edge through contiguous intervals and reserve the
    /// outermost loaded cell. A gap or a missing row ends the runway immediately.
    func edge(at visible: CGFloat, forward: Bool) -> CGFloat? {
        let tolerance: CGFloat = 4
        if forward {
            guard let first = cells.firstIndex(where: { $0.upperBound >= visible - tolerance }),
                  cells[first].lowerBound <= visible + tolerance else { return nil }
            var end = cells[first].upperBound
            var safe = cells[first].lowerBound
            for cell in cells[(first + 1)...] {
                if cell.lowerBound > end + tolerance { break }
                if cell.upperBound > end { safe = cell.lowerBound; end = cell.upperBound }
            }
            return safe
        }
        guard let first = cells.lastIndex(where: { $0.lowerBound <= visible + tolerance }),
              cells[first].upperBound >= visible - tolerance else { return nil }
        var start = cells[first].lowerBound
        var safe = cells[first].upperBound
        for cell in cells[..<first].reversed() {
            if cell.upperBound < start - tolerance { break }
            if cell.lowerBound < start { start = cell.lowerBound; safe = cell.upperBound }
        }
        return safe
    }
}

/// A stalled server may leave frames pending, but a changing loaded edge keeps
/// the guide waiting for actual titles rather than overrunning a slow response.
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
