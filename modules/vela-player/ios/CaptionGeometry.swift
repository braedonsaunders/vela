// Where captions sit over the picture. Points on the playback surface with Y growing downward; AppKit's
// unflipped layers convert with `flip` at the boundary. No UIKit or AppKit, so the fixture test runs it.
import CoreGraphics
import Foundation
// The app target imports VelaPlayer without the caption implementation's module search path.
@_implementationOnly import VelaCaptionLift

struct CaptionInsets: Equatable {
    let left: CGFloat, right: CGFloat, top: CGFloat, bottom: CGFloat, textHeight: CGFloat
    let textMinimum: CGFloat
    let authoredWidth: CGFloat, authoredHeight: CGFloat

    init(_ fields: [String: Any]? = nil) {
        func points(_ name: String) -> CGFloat {
            let value = (fields?[name] as? NSNumber)?.doubleValue ?? 0
            return value.isFinite ? max(0, CGFloat(value)) : 0
        }
        left = points("left"); right = points("right")
        top = points("top"); bottom = points("bottom")
        textHeight = points("textHeight")
        textMinimum = points("textMinimum")
        authoredWidth = points("authoredWidth"); authoredHeight = points("authoredHeight")
    }

    func authoredPicture(in visible: CGRect) -> CGRect {
        guard authoredWidth > 0, authoredHeight > 0 else { return visible }
        let scale = min(1, visible.width / authoredWidth, visible.height / authoredHeight)
        let width = authoredWidth * scale, height = authoredHeight * scale
        return CGRect(x: visible.midX - width / 2, y: visible.midY - height / 2, width: width, height: height)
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

    /// Text cue height: it follows the picture height and the viewer's size, with a floor and a ceiling
    /// over the room left outside the controls.
    static func textHeight(picture: CGFloat, available: CGFloat, fraction: CGFloat, minimum: CGFloat = 0) -> CGFloat {
        min(max(12, max(picture * fraction, minimum)), available * 0.42)
    }

    /// Place the line box in the authored picture and translate its affected edge into the safe area.
    static func textY(height: CGFloat, alignment: Int?, position: CGFloat?, raised: Bool,
                      picture: CGRect, available: CGRect) -> CGFloat {
        let edge: Edge?
        let desired: CGFloat
        if let position, (0...1).contains(position) {
            edge = position <= 0.5 ? .top : .bottom
            desired = picture.minY + position * picture.height - height
        } else if let alignment, alignment >= 7 {
            edge = .top
            desired = picture.minY + picture.height * 0.06
        } else if let alignment, alignment >= 4 {
            edge = nil
            desired = picture.midY - height / 2
        } else {
            edge = .bottom
            desired = picture.maxY - picture.height * (raised ? 0.16 : 0.06) - height
        }
        let y = max(picture.minY, min(picture.maxY - height, desired))
        switch edge {
        case .top where available.minY > picture.minY:
            return y + lift(top: picture.maxY - y - height, bottom: picture.maxY - y,
                            edge: picture.maxY - available.minY, ceiling: 0)
        case .bottom:
            return y - lift(top: y, bottom: y + height, edge: reservedEdge(picture: picture, available: available),
                            ceiling: picture.minY)
        default:
            return y
        }
    }

    /// All three rasters use the same frame coordinates. Only move dialogue when the independent passes
    /// reproduce the original exactly and translation preserves every visible sign pixel.
    static func blockedLifts(base: [UInt32]?, dialogue: [UInt32], signs: [UInt32], width: Int) -> IndexSet? {
        for i in dialogue.indices {
            guard dialogue[i] == 0 || signs[i] == 0 else { return nil }
            if let base, base[i] != dialogue[i] | signs[i] { return nil }
        }
        let height = dialogue.count / width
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

    /// Reuse the bottom-band rule in reflected coordinates for the top band.
    static func bitmapOffsets(_ boxes: [CGRect], forced: IndexSet, top: CGFloat?, bottom: CGFloat?,
                              screen: CGRect, pixel: CGFloat) -> [CGFloat] {
        let bounds = VelaCaptionBox(left: screen.minX, top: screen.minY, right: screen.maxX, bottom: screen.maxY, forced: false)
        let frames = boxes.enumerated().map { index, box in
            VelaCaptionBox(left: box.minX, top: box.minY, right: box.maxX, bottom: box.maxY, forced: forced.contains(index))
        }
        var offsets = Array(repeating: 0.0, count: frames.count)
        velaCaptionBitmapOffsets(frames, frames.count, bounds, top ?? screen.minY, bottom ?? screen.maxY, pixel, &offsets)
        return offsets.map { CGFloat($0) }
    }

    /// Anchor the lift to the lowest bitmap intersecting the band, with a pixel of clearance.
    static func bitmapLifts(_ boxes: [CGRect], forced: IndexSet, edge: CGFloat?, screen: CGRect, pixel: CGFloat) -> [CGFloat] {
        var amounts = Array(repeating: 0.0, count: boxes.count)
        guard let edge else { return amounts.map { CGFloat($0) } }
        let band = VelaCaptionBox(left: screen.minX, top: edge, right: screen.maxX, bottom: screen.maxY, forced: false)
        let frames = boxes.enumerated().map { index, box in
            VelaCaptionBox(left: box.minX, top: box.minY, right: box.maxX, bottom: box.maxY, forced: forced.contains(index))
        }
        velaCaptionBitmapLifts(frames, frames.count, band, screen.minY, pixel, &amounts)
        return amounts.map { CGFloat($0) }
    }

    enum Edge: Hashable { case top, bottom }

    /// A dialogue event is anchored by its first alignment override or its resolved style.
    /// Only allowlisted formatting may accompany it. Position, motion, clips, drawing and
    /// unknown overrides preserve their authored geometry. Keep the bottom margin guard for
    /// dialogue with a sign-like vertical placement.
    static func plainDialogue(text: String, effect: String, marginV: Int,
                              style: (alignment: Int, marginV: Int, angle: Double, font: String), playResY: Int,
                              edge: Edge = .bottom) -> Bool {
        if edge == .top {
            return velaCaptionAssTopDialogue(text, effect, Int32(clamping: style.alignment), style.angle, style.font)
        }
        guard marginV == 0, style.marginV >= 0, style.marginV * 3 <= playResY, style.angle == 0,
              !style.font.hasPrefix("@"), effect.allSatisfy(\.isWhitespace) else { return false }
        // Scanned by Unicode scalar, as libass reads bytes: a brace followed by a combining mark still opens a block.
        var alignment: Int?
        var rest = Substring(text).unicodeScalars
        while let open = rest.firstIndex(of: "{") {
            guard let close = rest[open...].firstIndex(of: "}"),
                  formatting(rest[rest.index(after: open)..<close], transform: true, alignment: &alignment) else { return false }
            rest = rest[rest.index(after: close)...]
        }
        if let alignment { return alignment <= 3 }
        return style.alignment & 12 == 0
    }

    /// Whether every tag in an override block (comment text before the first is ignored, as libass does) is an
    /// allowlisted formatting tag; \t(...) only when `transform`, and only with such tags inside.
    private static func formatting(_ block: Substring.UnicodeScalarView, transform: Bool, alignment: inout Int?) -> Bool {
        guard var start = block.firstIndex(of: "\\") else { return true }
        var tags: [Substring] = [], depth = 0
        for i in block.indices.dropFirst(block.distance(from: block.startIndex, to: start) + 1) {
            if block[i] == "(" { depth += 1 } else if block[i] == ")" { depth -= 1 }
            if block[i] == "\\", depth == 0 { tags.append(Substring(block[block.index(after: start)..<i])); start = i }
        }
        tags.append(Substring(block[block.index(after: start)...]))
        return tags.allSatisfy { tag in
            if transform, tag.count == 3, tag.hasPrefix("an"), let digit = tag.last, "123456789".contains(digit) {
                if alignment == nil { alignment = Int(String(digit)) }
                return true
            }
            if tag.range(of: formattingTag, options: .regularExpression) != nil { return true }
            guard transform, tag.hasPrefix("t("), tag.hasSuffix(")"),
                  let inner = tag.dropFirst(2).dropLast().firstIndex(of: "\\") else { return false }
            let times = tag[tag.index(tag.startIndex, offsetBy: 2)..<inner].split(separator: ",", omittingEmptySubsequences: false)
            return times.count <= 4 && times.dropLast().allSatisfy { $0.range(of: #"^-?\d+(\.\d+)?$"#, options: .regularExpression) != nil }
                && times.last!.isEmpty && formatting(tag[inner..<tag.index(before: tag.endIndex)].unicodeScalars, transform: false, alignment: &alignment)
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
