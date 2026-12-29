import UIKit

enum CollectionEffects {
    struct Shadow {
        let color: CGColor
        let x: CGFloat
        let y: CGFloat
        let blur: CGFloat
        let spread: CGFloat
        let inset: Bool
    }

    static func split(_ value: String, separator: Character = ",") -> [String] {
        var depth = 0
        var start = value.startIndex
        var result: [String] = []
        for index in value.indices {
            let character = value[index]
            if character == "(" { depth += 1 }
            if character == ")" { depth -= 1 }
            if character == separator, depth == 0 {
                result.append(String(value[start..<index]).trimmingCharacters(in: .whitespaces))
                start = value.index(after: index)
            }
        }
        result.append(String(value[start...]).trimmingCharacters(in: .whitespaces))
        return result.filter { !$0.isEmpty }
    }

    static func shadows(_ value: String) -> [Shadow] {
        split(value).compactMap { shadow in
            var parts = split(shadow, separator: " ")
            let inset = parts.first == "inset"
            if inset { parts.removeFirst() }
            guard parts.count >= 3, let ink = parts.popLast() else { return nil }
            let dimensions = parts.compactMap { Double($0.hasSuffix("px") ? String($0.dropLast(2)) : $0) }
            guard dimensions.count == parts.count, dimensions.count >= 2 else { return nil }
            return Shadow(color: CollectionPaint.color(ink), x: dimensions[0], y: dimensions[1],
                          blur: dimensions.count > 2 ? max(0, dimensions[2]) : 0,
                          spread: dimensions.count > 3 ? dimensions[3] : 0, inset: inset)
        }
    }

    static func gradient(_ value: String, in box: CGRect, _ context: CGContext) {
        guard !box.isEmpty, let start = value.firstIndex(of: "("), value.hasSuffix(")") else { return }
        let kind = value[..<start]
        guard kind == "linear-gradient" || kind == "radial-gradient" else { return }
        var arguments = split(String(value[value.index(after: start)..<value.index(before: value.endIndex)]))
        guard let first = arguments.first else { return }
        var angle: CGFloat = .pi
        var radial = [CGFloat(0.65), 0.65, 0.5, 0.5]
        if first.hasSuffix("deg"), let degrees = Double(first.dropLast(3)) {
            angle = degrees * .pi / 180
            arguments.removeFirst()
        } else if first.hasPrefix("to ") {
            let x = first.contains("right") ? 1.0 : first.contains("left") ? -1.0 : 0
            let y = first.contains("top") ? 1.0 : first.contains("bottom") ? -1.0 : 0
            angle = atan2(x, y)
            arguments.removeFirst()
        } else if kind == "radial-gradient", first.hasPrefix("ellipse") || first.hasPrefix("circle") {
            let percentages = first.split(separator: " ").filter { $0.hasSuffix("%") }.compactMap { Double($0.dropLast()) }
            if percentages.count == 4 { radial = percentages.map { $0 / 100 } }
            arguments.removeFirst()
        }
        guard arguments.count >= 2 else { return }
        var inks: [CGColor] = []
        var stops: [CGFloat?] = []
        for argument in arguments {
            let parts = split(argument, separator: " ")
            guard let color = parts.first else { return }
            inks.append(CollectionPaint.color(color))
            stops.append(parts.dropFirst().first.flatMap { $0.hasSuffix("%") ? Double($0.dropLast()).map { $0 / 100 } : nil })
        }
        stops[0] = stops[0] ?? 0
        stops[stops.count - 1] = stops.last.flatMap { $0 } ?? 1
        var locations = [CGFloat]()
        var left = 0
        while left < stops.count {
            let a = max(locations.last ?? 0, min(1, max(0, stops[left] ?? 0)))
            locations.append(a)
            guard let right = ((left + 1)..<stops.count).first(where: { stops[$0] != nil }) else { break }
            let b = max(a, min(1, max(0, stops[right] ?? 1)))
            for index in (left + 1)..<right { locations.append(a + (b - a) * CGFloat(index - left) / CGFloat(right - left)) }
            left = right
        }
        guard let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: inks as CFArray, locations: locations) else { return }
        let options: CGGradientDrawingOptions = [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        if kind == "radial-gradient" {
            guard radial[0] > 0, radial[1] > 0 else { return }
            context.saveGState()
            context.translateBy(x: box.minX + box.width * radial[2], y: box.minY + box.height * radial[3])
            context.scaleBy(x: box.width * radial[0], y: box.height * radial[1])
            context.drawRadialGradient(gradient, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: 1, options: options)
            context.restoreGState()
        } else {
            let dx = sin(angle), dy = -cos(angle)
            let reach = (abs(dx) * box.width + abs(dy) * box.height) / 2
            context.drawLinearGradient(gradient,
                start: CGPoint(x: box.midX - reach * dx, y: box.midY - reach * dy),
                end: CGPoint(x: box.midX + reach * dx, y: box.midY + reach * dy), options: options)
        }
    }

    static func rounded(_ rect: CGRect, _ style: DrawingStyle, offset: CGFloat = 0) -> CGPath {
        let limit = max(0, min(rect.width, rect.height) / 2)
        let names = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"]
        let r = names.map { name -> CGFloat in
            let value = style["border" + name + "Radius"] ?? style["borderRadius"]
            var points = value?.number ?? 0
            if let percent = value?.string, percent.hasSuffix("%"), let number = Double(percent.dropLast()) {
                points = CGFloat(number) * limit / 50
            }
            // Square edges remain square on an outsetting outline.
            return points > 0 ? max(0, min(limit, points + offset)) : 0
        }
        let path = CGMutablePath()
        path.move(to: CGPoint(x: rect.minX + r[0], y: rect.minY))
        path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.maxY), radius: r[1])
        path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.maxY), radius: r[2])
        path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.minY), radius: r[3])
        path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY), radius: r[0])
        path.closeSubpath()
        return path
    }

    static func drawShadow(_ value: Shadow, shape: CGPath, box: CGRect, style: DrawingStyle, context: CGContext) {
        guard value.color.alpha > 0 else { return }
        let spread = value.spread
        let translated = box.offsetBy(dx: value.x, dy: value.y)
        context.saveGState()
        if value.inset {
            context.addPath(shape)
            context.clip()
            let inverse = CGMutablePath()
            inverse.addRect(box.insetBy(dx: -value.blur * 3 - abs(value.x) - abs(spread) - 1,
                                        dy: -value.blur * 3 - abs(value.y) - abs(spread) - 1))
            inverse.addPath(rounded(translated.insetBy(dx: spread, dy: spread), style, offset: -spread))
            context.addPath(inverse)
            context.setFillColor(value.color)
            context.setShadow(offset: .zero, blur: value.blur, color: value.color)
            context.fillPath(using: .evenOdd)
        } else {
            let negative = CGMutablePath()
            negative.addRect(box.insetBy(dx: -320, dy: -320))
            negative.addPath(shape)
            context.addPath(negative)
            context.clip(using: .evenOdd)
            context.addPath(rounded(translated.insetBy(dx: -spread, dy: -spread), style, offset: spread))
            context.setFillColor(value.color)
            context.setShadow(offset: .zero, blur: value.blur, color: value.color)
            context.fillPath()
        }
        context.restoreGState()
    }
}
