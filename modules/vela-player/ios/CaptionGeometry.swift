// Where captions sit over the picture. Points on the playback surface with Y growing downward; AppKit's
// unflipped layers convert with `flip` at the boundary. No UIKit or AppKit, so the fixture test runs it.
import CoreGraphics
import Foundation

struct CaptionInsets: Equatable {
    let left: CGFloat, right: CGFloat, top: CGFloat, bottom: CGFloat

    init(_ fields: [String: Any]? = nil) {
        func points(_ name: String) -> CGFloat {
            let value = (fields?[name] as? NSNumber)?.doubleValue ?? 0
            return value.isFinite ? max(0, CGFloat(value)) : 0
        }
        left = points("left"); right = points("right")
        top = points("top"); bottom = points("bottom")
    }

    func fit(_ picture: CGRect, in bounds: CGRect, flipped: Bool = true) -> CGRect {
        let safe = CGRect(x: bounds.minX + left, y: bounds.minY + (flipped ? top : bottom),
                          width: max(0, bounds.width - left - right),
                          height: max(0, bounds.height - top - bottom))
        return picture.intersection(safe)
    }
}

enum CaptionGeometry {
    /// Where the controls' reserved band starts over the picture, or nil when none of its bottom is reserved.
    /// Side and top insets (a panel, safe areas) move nothing.
    static func reservedEdge(picture: CGRect, available: CGRect) -> CGFloat? {
        guard !available.isNull, !available.isEmpty, available.maxY < picture.maxY else { return nil }
        return available.maxY
    }

    /// How far a block from `top` to `bottom` (its lowest visible row) moves up to clear `edge`; 0 when it is clear.
    /// Never past `ceiling` (the picture's top), so nothing leaves the screen: a block too tall for the room above
    /// the band keeps its full height and its bottom stays partly under the controls.
    static func lift(top: CGFloat, bottom: CGFloat, edge: CGFloat?, ceiling: CGFloat) -> CGFloat {
        guard let edge else { return 0 }
        return max(0, min(bottom - edge, top - ceiling))
    }

    /// All three rasters use the same frame coordinates. Only move dialogue when the independent passes
    /// reproduce the original exactly and translation preserves every visible sign pixel.
    static func blockedLifts(base: [UInt32], dialogue: [UInt32], signs: [UInt32], width: Int) -> IndexSet? {
        for i in base.indices {
            guard (dialogue[i] == 0 || signs[i] == 0), base[i] == (dialogue[i] | signs[i]) else { return nil }
        }
        let height = base.count / width
        // In one column two runs touch for every offset from (dialogue top - sign bottom)
        // through (dialogue bottom - sign top). Store these distances once for the whole frame.
        func runs(_ pixels: [UInt32], x: Int) -> [ClosedRange<Int>] {
            var spans: [ClosedRange<Int>] = [], y = 0
            while y < height {
                if pixels[y * width + x] == 0 { y += 1; continue }
                let first = y
                repeat { y += 1 } while y < height && pixels[y * width + x] != 0
                spans.append(first...(y - 1))
            }
            return spans
        }
        var blocked = IndexSet()
        for x in 0..<width {
            let placed = runs(signs, x: x)
            if placed.isEmpty { continue }
            for neighbour in max(0, x - 1)...min(width - 1, x + 1) {
                for text in runs(dialogue, x: neighbour) {
                    for sign in placed {
                        let first = text.lowerBound - sign.upperBound - 1, last = text.upperBound - sign.lowerBound + 1
                        if last < 0 { continue }
                        guard first > 0 else { return nil }
                        blocked.insert(integersIn: first...last)
                    }
                }
            }
        }
        return blocked
    }

    struct BitmapStacks {
        private var frames: [CGRect] = []
        private var seeds: Set<Int> = []
        private var groups: [[Int]] = []

        mutating func lifts(_ boxes: [CGRect], edge: CGFloat?, screen: CGRect) -> [CGFloat] {
            var amounts = boxes.map { _ in CGFloat.zero }
            guard let edge else { return amounts }
            let band = CGRect(x: screen.minX, y: edge, width: screen.width, height: max(0, screen.maxY - edge))
            let touching = Set(boxes.indices.filter { !boxes[$0].intersection(band).isEmpty })
            guard !touching.isEmpty else { return amounts }
            if boxes != frames || touching != seeds {
                frames = boxes
                seeds = touching
                groups = stacks()
            }
            for group in groups {
                let amount = lift(top: group.map { boxes[$0].minY }.min()!, bottom: group.map { boxes[$0].maxY }.max()!,
                                  edge: edge, ceiling: screen.minY)
                for i in group { amounts[i] = amount }
            }
            // A veto can leave an obstacle for a second group. Repeat until every destination is clear.
            while true {
                let moved = zip(boxes, amounts).map { $0.offsetBy(dx: 0, dy: -$1) }
                let blocked = groups.filter { group in
                    amounts[group[0]] > 0 && group.contains { i in
                        boxes.indices.contains { j in !group.contains(j) && !moved[i].intersection(moved[j]).isEmpty }
                    }
                }
                if blocked.isEmpty { return amounts }
                for group in blocked { for i in group { amounts[i] = 0 } }
            }
        }

        private func stacks() -> [[Int]] {
            var result: [[Int]] = []
            // Lower lines establish a column. A wide caption spanning two columns belongs to neither.
            for i in frames.indices.sorted(by: { frames[$0].maxY > frames[$1].maxY }) {
                let box = frames[i]
                let candidates = result.indices.filter { group in
                    let members = result[group]
                    guard members.allSatisfy({ min(frames[$0].maxX, box.maxX) > max(frames[$0].minX, box.minX) }),
                          seeds.contains(i) || members.filter(seeds.contains).contains(where: { box.height <= 2 * frames[$0].height })
                    else { return false }
                    return members.contains { below in
                        let gap = frames[below].minY - box.maxY
                        return gap >= 0 && gap <= frames[below].height / 2
                    }
                }
                if candidates.count == 1, let group = candidates.first, result[group].allSatisfy({ j in
                    let other = frames[j]
                    return min(other.maxX, box.maxX) - max(other.minX, box.minX) >= min(other.width, box.width) / 2
                }) { result[group].append(i) }
                else if seeds.contains(i) { result.append([i]) }
            }
            return result
        }
    }

    /// Whether a libass event is plain bottom dialogue, the only kind lifted. Its first explicit alignment or resolved style anchors it at the
    /// bottom (alignment as libass stores it, VALIGN bits clear; MarginV within the lower third of `playResY`, or 0 while that is unknown (0); no
    /// angle; no vertical @ font), it has no margin or effect of its own, and every override tag is formatting that
    /// cannot move it: an allowlist, so anything else (\an \pos \move \org \clip \p \r \fr…, unknown or malformed
    /// tags, `{\an 8}`) counts as placed.
    static func plainDialogue(text: String, effect: String, marginV: Int,
                              style: (alignment: Int, marginV: Int, angle: Double, font: String), playResY: Int) -> Bool {
        guard marginV == 0, style.marginV >= 0, style.marginV * 3 <= playResY, style.angle == 0,
              !style.font.hasPrefix("@"), effect.allSatisfy(\.isWhitespace) else { return false }
        // Scanned by Unicode scalar, as libass reads bytes: a brace followed by a combining mark still opens a block.
        var aligned = false
        var rest = Substring(text).unicodeScalars
        while let open = rest.firstIndex(of: "{") {
            guard let close = rest[open...].firstIndex(of: "}"),
                  formatting(rest[rest.index(after: open)..<close], transform: true, aligned: &aligned) else { return false }
            rest = rest[rest.index(after: close)...]
        }
        return aligned || style.alignment & 12 == 0
    }

    /// Whether every tag in an override block (comment text before the first is ignored, as libass does) is an
    /// allowlisted formatting tag; \t(...) only when `transform`, and only with such tags inside.
    private static func formatting(_ block: Substring.UnicodeScalarView, transform: Bool, aligned: inout Bool) -> Bool {
        guard var start = block.firstIndex(of: "\\") else { return true }
        var tags: [Substring] = [], depth = 0
        for i in block.indices.dropFirst(block.distance(from: block.startIndex, to: start) + 1) {
            if block[i] == "(" { depth += 1 } else if block[i] == ")" { depth -= 1 }
            if block[i] == "\\", depth == 0 { tags.append(Substring(block[block.index(after: start)..<i])); start = i }
        }
        tags.append(Substring(block[block.index(after: start)...]))
        return tags.allSatisfy { tag in
            if transform, tag.count == 3, tag.hasPrefix("an"), let digit = tag.last, "123456789".contains(digit) {
                defer { aligned = true }
                return aligned || "123".contains(digit)
            }
            if tag.range(of: formattingTag, options: .regularExpression) != nil { return true }
            guard transform, tag.hasPrefix("t("), tag.hasSuffix(")"),
                  let inner = tag.dropFirst(2).dropLast().firstIndex(of: "\\") else { return false }
            let times = tag[tag.index(tag.startIndex, offsetBy: 2)..<inner].split(separator: ",", omittingEmptySubsequences: false)
            return times.count <= 4 && times.dropLast().allSatisfy { $0.range(of: #"^-?\d+(\.\d+)?$"#, options: .regularExpression) != nil }
                && times.last!.isEmpty && formatting(tag[inner..<tag.index(before: tag.endIndex)].unicodeScalars, transform: false, aligned: &aligned)
        }
    }
    private static let formattingTag = #"^(b\d*|[ius][01]?|[1-4]?c(&H[0-9A-Fa-f]{1,8}&?)?|([1-4]a|alpha)(&H[0-9A-Fa-f]{1,2}&?)?"#
        + #"|fad\(\d+,\d+\)|fade\((-?\d+,){6}-?\d+\)|(blur|be|[xy]?bord|[xy]?shad|fs|fscx|fscy)(\d+(\.\d+)?)?|fsp-?\d+(\.\d+)?"#
        + #"|fn( *[^@() ][^@()]*)?|q[0-3]|(k|K|kf|ko)\d+|fe\d+)$"#

    /// An image cue's frame over the picture: `position` is a fraction of its canvas, which is fitted to the
    /// picture's width and centred on it (a 1920×1080 canvas over 1920×800 video runs past it at the top and bottom).
    static func bitmapFrame(position: CGRect, canvas: CGSize, coded: CGSize, picture: CGRect) -> CGRect? {
        guard canvas.width > 0, coded.width > 0, coded.height > 0 else { return nil }
        let height = picture.height * canvas.height * coded.width / canvas.width / coded.height
        return CGRect(x: picture.minX + position.minX * picture.width, y: picture.midY - height / 2 + position.minY * height,
                      width: position.width * picture.width, height: position.height * height)
    }

    /// The same rectangle counted from the other edge of `bounds`.
    static func flip(_ box: CGRect, in bounds: CGRect) -> CGRect {
        CGRect(x: box.minX, y: bounds.minY + bounds.maxY - box.maxY, width: box.width, height: box.height)
    }
}
