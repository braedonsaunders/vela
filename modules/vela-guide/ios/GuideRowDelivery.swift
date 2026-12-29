import Foundation

/// The sender can skip decoded inputs. A retained row is usable only at the
/// revision acknowledged by this view, in the same lineup coordinate space.
struct GuideRowDelivery {
    private struct Row {
        let revision: Int
        let facts: [String: Any]
        let drawing: [String: Any]?
    }
    private var rows: [String: Row] = [:]
    private var latest = 0
    private var lineup = 0

    mutating func resolve(_ data: [String: Any], delivery: Int, lineup: Int) -> [String: Any]? {
        guard let delta = data["rowDelta"] as? [String: Any] else {
            rows.removeAll(keepingCapacity: true)
            latest = delivery
            self.lineup = lineup
            return data
        }
        guard let base = delta["base"] as? Int, let keep = delta["keep"] as? [String: Int] else { return nil }
        if base == 0 {
            guard keep.isEmpty else { return nil }
        } else {
            guard lineup == self.lineup, base <= latest,
                  keep.allSatisfy({ rows[$0.key]?.revision == $0.value }) else { return nil }
        }
        let facts = data["rows"] as? [[String: Any]] ?? []
        let drawings = Dictionary((data["drawings"] as? [[String: Any]] ?? []).compactMap { drawing in
            (drawing["channelId"] as? String).map { ($0, drawing) }
        }, uniquingKeysWith: { _, newest in newest })
        var next = rows.filter { keep[$0.key] != nil }
        for fact in facts {
            guard let id = fact["id"] as? String else { continue }
            var drawing = drawings[id]
            drawing?["rowRevision"] = delivery
            next[id] = Row(revision: delivery, facts: fact, drawing: drawing)
        }
        rows = next
        latest = delivery
        self.lineup = lineup
        var frame = data
        frame["rows"] = next.values.map(\.facts)
        frame["drawings"] = next.values.compactMap(\.drawing)
        return frame
    }
}
