import Foundation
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

public struct BrowseHoldClock {
    private var last: Double
    private var release: Double?

    public init(start: Double) { last = start }

    public mutating func end(at now: Double) {
        if release == nil { release = now }
    }

    public mutating func tick(at now: Double) -> (interval: Double, elapsed: Double, ended: Bool)? {
        let interval = now - last
        guard interval > 0 else { return nil }
        last = now
        let throttle = release.map { 1 - min(1, max(0, now - $0) / 0.12) } ?? 1
        return (interval, min(0.04, interval) * throttle, throttle == 0)
    }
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

public struct BrowseFocusChoice<T> {
    public init() {}
    public private(set) var target: T?
    private var visibility = HomeGlideVisibility.hidden
    private var distance = CGFloat.infinity

    public mutating func consider(_ item: T, frame: CGRect, in viewport: CGRect, distance: CGFloat) {
        let candidate = HomeGlideVisibility(frame: frame, in: viewport)
        guard candidate != .hidden,
              candidate.rawValue > visibility.rawValue || (candidate == visibility && distance < self.distance) else { return }
        target = item
        visibility = candidate
        self.distance = distance
    }

    public func handoff(outlined: T?, frame: CGRect?, in viewport: CGRect) -> T? {
        if let outlined, let frame, HomeGlideVisibility(frame: frame, in: viewport) != .hidden { return outlined }
        return target
    }
}
/// Speculative posters occupy full rows ahead of the viewport. Treat the
/// reported travel lead as cards, so narrow and wide grids warm similar rows.
func collectionPosterRange(first: Int, end: Int, columns: Int, total: Int, lead: Int) -> Range<Int> {
    let rows = min(8, max(3, (abs(lead) + columns - 1) / columns))
    if lead < 0 {
        let edge = min(total, max(0, first) / columns * columns)
        return max(0, edge - columns * rows)..<edge
    }
    let edge = min(total, (max(0, end) + columns - 1) / columns * columns)
    return edge..<min(total, edge + columns * rows)
}

/// Keep a cheap, separately cached thumbnail without upscaling small sources.
func collectionPreviewSize(width: Int, height: Int) -> (width: Int, height: Int)? {
    let edge = max(width, height)
    guard min(width, height) > 0, edge > 96 else { return nil }
    let scale = 96.0 / Double(edge)
    return (max(1, Int((Double(width) * scale).rounded())),
            max(1, Int((Double(height) * scale).rounded())))
}


struct CollectionArtworkProgress<Key: Hashable, Image> {
    private(set) var images: [Key: Image]
    private var pending: Set<Key>

    init(pending: Set<Key>, cached: [Key: Image]) {
        self.pending = pending
        images = cached
    }

    var settled: Bool { pending.isEmpty }

    @discardableResult
    mutating func preview(_ image: Image, for key: Key) -> Bool {
        guard pending.contains(key), images[key] == nil else { return false }
        images[key] = image
        return true
    }

    mutating func finish(_ image: Image?, for key: Key) {
        guard pending.remove(key) != nil else { return }
        if let image { images[key] = image }
    }
}


/// Only rewrite image proxy sizes that the server advertises in its artwork URL.
func collectionPreviewURI(_ uri: String, width: Int) -> String {
    guard width > 0, var url = URLComponents(string: uri), ["http", "https"].contains(url.scheme ?? "") else { return uri }
    let parameter: String
    if url.path.hasPrefix("/vela/v0/images/") { parameter = "w" }
    else if url.path.hasPrefix("/vela/v0/artwork/") { parameter = "width" }
    else { return uri }
    // Preserve the escaping of the other parameters, including artwork keys.
    guard var query = url.percentEncodedQuery?.components(separatedBy: "&") else { return uri }
    let prefix = parameter + "="
    let matches = query.indices.filter { query[$0].hasPrefix(prefix) }
    guard matches.count == 1, let index = matches.first,
          let original = Int(query[index].dropFirst(prefix.count)), width < original else { return uri }
    query[index] = prefix + String(width)
    url.percentEncodedQuery = query.joined(separator: "&")
    return url.string ?? uri
}
