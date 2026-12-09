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

    /// How far each image cue moves up. Those reaching into the lower third of the picture move together, by the
    /// deepest one's overlap with the band (capped at the picture's top), only when they form one stack wholly inside it (not in a bar below the
    /// picture) that shares a column. Cues higher up, side-by-side ones and stacks across the cut stay where they are.
    static func stackLift(_ frames: [CGRect], edge: CGFloat?, picture: CGRect) -> [CGFloat] {
        let cut = picture.maxY - picture.height / 3
        let stack = frames.filter { $0.maxY > cut }
        guard !stack.isEmpty, stack.allSatisfy({ $0.minY >= cut && $0.maxY <= picture.maxY }),
              stack.map(\.maxX).min()! > stack.map(\.minX).max()! else { return frames.map { _ in 0 } }
        let lift = lift(top: stack.map(\.minY).min()!, bottom: stack.map(\.maxY).max()!, edge: edge, ceiling: picture.minY)
        return frames.map { $0.maxY > cut ? lift : 0 }
    }

    /// Whether a libass event is plain bottom dialogue, the only kind lifted. Its resolved style anchors it at the
    /// bottom (alignment as libass stores it, VALIGN bits clear; MarginV within the lower third of `playResY`, or 0 while that is unknown (0); no
    /// angle; no vertical @ font), it has no margin or effect of its own, and every override tag is formatting that
    /// cannot move it: an allowlist, so anything else (\an \pos \move \org \clip \p \r \fr…, unknown or malformed
    /// tags, `{\an 8}`) counts as placed. An explicit {\an2} does too: one rule, no values parsed.
    static func plainDialogue(text: String, effect: String, marginV: Int,
                              style: (alignment: Int, marginV: Int, angle: Double, font: String), playResY: Int) -> Bool {
        guard style.alignment & 12 == 0, marginV == 0, style.marginV >= 0, style.marginV * 3 <= playResY, style.angle == 0,
              !style.font.hasPrefix("@"), effect.allSatisfy(\.isWhitespace) else { return false }
        // Scanned by Unicode scalar, as libass reads bytes: a brace followed by a combining mark still opens a block.
        var rest = Substring(text).unicodeScalars
        while let open = rest.firstIndex(of: "{") {
            guard let close = rest[open...].firstIndex(of: "}"),
                  formatting(rest[rest.index(after: open)..<close], transform: true) else { return false }
            rest = rest[rest.index(after: close)...]
        }
        return true
    }

    /// Whether every tag in an override block (comment text before the first is ignored, as libass does) is an
    /// allowlisted formatting tag; \t(...) only when `transform`, and only with such tags inside.
    private static func formatting(_ block: Substring.UnicodeScalarView, transform: Bool) -> Bool {
        guard var start = block.firstIndex(of: "\\") else { return true }
        var tags: [Substring] = [], depth = 0
        for i in block.indices.dropFirst(block.distance(from: block.startIndex, to: start) + 1) {
            if block[i] == "(" { depth += 1 } else if block[i] == ")" { depth -= 1 }
            if block[i] == "\\", depth == 0 { tags.append(Substring(block[block.index(after: start)..<i])); start = i }
        }
        tags.append(Substring(block[block.index(after: start)...]))
        return tags.allSatisfy { tag in
            if tag.range(of: formattingTag, options: .regularExpression) != nil { return true }
            guard transform, tag.hasPrefix("t("), tag.hasSuffix(")"),
                  let inner = tag.dropFirst(2).dropLast().firstIndex(of: "\\") else { return false }
            let times = tag[tag.index(tag.startIndex, offsetBy: 2)..<inner].split(separator: ",", omittingEmptySubsequences: false)
            return times.count <= 4 && times.dropLast().allSatisfy { $0.range(of: #"^-?\d+(\.\d+)?$"#, options: .regularExpression) != nil }
                && times.last!.isEmpty && formatting(tag[inner..<tag.index(before: tag.endIndex)].unicodeScalars, transform: false)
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
