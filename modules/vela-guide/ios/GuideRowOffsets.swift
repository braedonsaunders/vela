import CoreGraphics

/// A uniform lineup with sparse measured exceptions. A listing answer changes only
/// its rows, while offsets and inverse lookups remain logarithmic in the lineup size.
struct GuideRowOffsets {
    private(set) var count = 0
    private(set) var base: CGFloat = 1
    private var differences: [Int: CGFloat] = [:]
    private var tree: [Int: CGFloat] = [:]

    mutating func reset(count: Int, base: CGFloat) {
        self.count = count; self.base = base
        differences.removeAll(keepingCapacity: true)
        tree.removeAll(keepingCapacity: true)
    }

    func height(_ row: Int) -> CGFloat { base + (differences[row] ?? 0) }

    mutating func update(_ row: Int, height: CGFloat) {
        guard row >= 0, row < count else { return }
        let difference = height - base
        let change = difference - (differences[row] ?? 0)
        guard change != 0 else { return }
        differences[row] = difference == 0 ? nil : difference
        var index = row + 1
        while index <= count {
            let next = (tree[index] ?? 0) + change
            tree[index] = next == 0 ? nil : next
            index += index & -index
        }
    }

    func offset(_ row: Int) -> CGFloat {
        var index = min(count, max(0, row))
        var result = CGFloat(index) * base
        while index > 0 {
            result += tree[index] ?? 0
            index -= index & -index
        }
        return result
    }

    func row(at offset: CGFloat) -> Int {
        guard count > 0 else { return 0 }
        var bit = 1 << (Int.bitWidth - 1 - count.leadingZeroBitCount)
        var index = 0
        var remaining = max(0, offset)
        while bit > 0 {
            let next = index + bit
            if next <= count {
                let distance = CGFloat(bit) * base + (tree[next] ?? 0)
                if distance <= remaining { index = next; remaining -= distance }
            }
            bit >>= 1
        }
        return min(index, count - 1)
    }
}
