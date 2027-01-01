import CoreGraphics

/// Where a covered page's cards stood. React takes the native view away with a hidden page and
/// builds a new one on return, so the old view leaves its place to the next one of its generation.
struct CollectionPlace {
    let serial: Int
    let offsets: [String: CGFloat], remembered: [String: Int]
    let top: CGFloat

    private static var kept: [(generation: Int, place: CollectionPlace)] = []

    static func keep(_ place: CollectionPlace, for generation: Int) {
        kept.removeAll { $0.generation == generation }
        kept.append((generation, place))
        // A Home page holds a surface for every shelf.
        if kept.count > 96 { kept.removeFirst() }
    }

    static func take(_ generation: Int) -> CollectionPlace? {
        guard let index = kept.firstIndex(where: { $0.generation == generation }) else { return nil }
        return kept.remove(at: index).place
    }

    /// A reloaded bundle counts its generations from the start again.
    static func forget() { kept.removeAll() }
}
