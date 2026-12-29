import Foundation

struct GuideItem {
    let id: String
    let minute: CGFloat
    let span: CGFloat
}

/// Gaps expose hourly focus targets without allocating an item per hour per channel.
struct GuideItems: RandomAccessCollection {
    typealias Index = Int
    private var segments: [(index: Int, item: GuideItem, count: Int)] = []
    private(set) var endIndex = 0
    var startIndex: Int { 0 }
    func index(after i: Int) -> Int { i + 1 }
    func index(before i: Int) -> Int { i - 1 }
    init(_ programmes: [GuideItem], minutes: CGFloat) {
        var at: CGFloat = 0
        func gap(_ end: CGFloat) {
            guard end > at else { return }
            let count = Int(ceil((end - at) / 60))
            segments.append((endIndex, GuideItem(id: "", minute: at, span: end - at), count)); endIndex += count; at = end
        }
        for p in programmes { gap(p.minute); segments.append((endIndex, p, 1)); endIndex += 1; at = Swift.max(at, p.minute + p.span) }
        gap(minutes)
    }
    func overlapping(_ from: CGFloat, _ to: CGFloat) -> Range<Int> {
        var low = 0, high = endIndex
        while low < high { let mid = (low + high) / 2; let p = self[mid]; if p.minute + p.span <= from { low = mid + 1 } else { high = mid } }
        let first = low; high = endIndex
        while low < high { let mid = (low + high) / 2; if self[mid].minute < to { low = mid + 1 } else { high = mid } }
        return first..<low
    }
    func accessibilityItem(announced: GuideItem) -> GuideItem? {
        if !announced.id.isEmpty { return first { $0.id == announced.id } }
        guard let index = overlapping(announced.minute, announced.minute + 0.001).first else { return nil }
        let current = self[index]
        return current.id.isEmpty && current.minute == announced.minute ? current : nil
    }

    subscript(index: Int) -> GuideItem {
        var low = 0, high = segments.count
        while low + 1 < high {
            let mid = (low + high) / 2
            if segments[mid].index <= index { low = mid } else { high = mid }
        }
        let segment = segments[low]
        if !segment.item.id.isEmpty { return segment.item }
        let offset = CGFloat(index - segment.index) * 60
        return GuideItem(id: "", minute: segment.item.minute + offset, span: Swift.min(60, segment.item.span - offset))
    }
}

/// A surviving channel keeps its identity. Otherwise prefer its nearest neighbour in the previous lineup.
struct GuideLineupCursor {
    let channel: String?
    let row: Int

    func restoredRow(in indices: [String: Int], count: Int, previousCount: Int = 0,
                     previousChannel: (Int) -> String? = { _ in nil }) -> Int? {
        guard count > 0 else { return nil }
        if let channel, let index = indices[channel] { return index }
        if (0..<previousCount).contains(row) {
            for distance in 1..<previousCount {
                let following = row + distance
                if following < previousCount, let id = previousChannel(following), let index = indices[id] { return index }
                let preceding = row - distance
                if preceding >= 0, let id = previousChannel(preceding), let index = indices[id] { return index }
            }
        }
        return min(max(0, row), count - 1)
    }
}
