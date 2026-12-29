import UIKit

/// Fixed grids and shelves use arithmetic lookup. Mixed shelves and the outer rows
/// index prefix offsets once, then binary search for the first intersecting track.
final class CollectionGeometry: UICollectionViewLayout {
    var lane: CollectionLane?
    var shelves: [CollectionLane] = []
    var rail = false
    var rtl = false
    var top: CGFloat = 0
    var bottom: CGFloat = 0
    var starts: [CGFloat] = []
    private var extent: CGSize = .zero

    override var collectionViewContentSize: CGSize { extent }
    private var count: Int { lane.map { max(0, $0.total) } ?? shelves.count }

    override func prepare() {
        super.prepare()
        guard let view = collectionView else { return }
        starts.removeAll(keepingCapacity: true)
        let width = view.bounds.width
        if let lane, rail {
            var end = lane.leading ?? 0
            if let tracks = lane.tracks, tracks.count == count {
                for track in tracks {
                    starts.append(end)
                    end += track.width + lane.columnGap
                }
            } else {
                end += CGFloat(count) * (lane.cardWidth + lane.columnGap)
            }
            if count > 0 { end -= lane.columnGap }
            extent = CGSize(width: max(width, end + (lane.trailing ?? 0)), height: view.bounds.height)
        } else if let lane {
            let columns = max(1, lane.columns)
            let rows = (count + columns - 1) / columns
            let height = CGFloat(rows) * (lane.cardHeight + lane.rowGap) - (rows > 0 ? lane.rowGap : 0)
            extent = CGSize(width: width, height: max(0, top + height + bottom))
        } else {
            var end = top
            for shelf in shelves {
                starts.append(end)
                end += (shelf.heading?.height ?? 0) + shelf.cardHeight + shelf.rowGap
            }
            extent = CGSize(width: width, height: max(0, end + bottom))
        }
    }

    private func frame(_ index: Int) -> CGRect {
        guard let lane else {
            let shelf = shelves[index]
            return CGRect(x: 0, y: starts[index], width: extent.width,
                          height: (shelf.heading?.height ?? 0) + shelf.cardHeight)
        }
        let leading = lane.leading ?? 0
        if rail {
            let mixed = !starts.isEmpty
            let track = mixed ? lane.tracks?[index] : nil
            let width = track?.width ?? lane.cardWidth
            let x = mixed ? starts[index] : leading + CGFloat(index) * (lane.cardWidth + lane.columnGap)
            let height = track?.height ?? lane.cardHeight
            let room = max(0, lane.cardHeight - height)
            let y = top + (lane.align == "center" ? room / 2 : lane.align == "end" ? room : 0)
            return CGRect(x: rtl ? extent.width - x - width : x, y: y, width: width, height: height)
        }
        let columns = max(1, lane.columns)
        let x = leading + CGFloat(index % columns) * (lane.cardWidth + lane.columnGap)
        return CGRect(x: rtl ? extent.width - x - lane.cardWidth : x,
                      y: top + CGFloat(index / columns) * (lane.cardHeight + lane.rowGap),
                      width: lane.cardWidth, height: lane.cardHeight)
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard indexPath.section == 0, indexPath.item >= 0, indexPath.item < count else { return nil }
        let attributes = UICollectionViewLayoutAttributes(forCellWith: indexPath)
        attributes.frame = frame(indexPath.item)
        return attributes
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes] {
        let logicalStart = rail ? (rtl ? extent.width - rect.maxX : rect.minX) : rect.minY
        let logicalEnd = rail ? (rtl ? extent.width - rect.minX : rect.maxX) : rect.maxY
        var first = 0
        var end = count
        if !starts.isEmpty {
            var low = 0
            var high = starts.count
            while low < high {
                let middle = low + (high - low) / 2
                if starts[middle] < logicalStart { low = middle + 1 } else { high = middle }
            }
            first = max(0, low - 1)
        } else if let lane {
            let stride = max(1, rail ? lane.cardWidth + lane.columnGap : lane.cardHeight + lane.rowGap)
            let origin = rail ? lane.leading ?? 0 : top
            let columns = rail ? 1 : max(1, lane.columns)
            first = max(0, Int(floor((logicalStart - origin) / stride))) * columns
            end = min(count, (max(0, Int(floor((logicalEnd - origin) / stride))) + 1) * columns)
        }
        guard first < end else { return [] }
        var result: [UICollectionViewLayoutAttributes] = []
        for index in first..<end {
            if !starts.isEmpty && starts[index] > logicalEnd { break }
            let path = IndexPath(item: index, section: 0)
            if let attributes = layoutAttributesForItem(at: path), attributes.frame.intersects(rect) {
                result.append(attributes)
            }
        }
        return result
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        collectionView?.bounds.size != newBounds.size
    }
}
