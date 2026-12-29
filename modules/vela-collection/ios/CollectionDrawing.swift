import CoreText
import ImageIO
import os
import UIKit
import yoga

let collectionSignposts = OSSignposter(subsystem: "app.ether.vela", category: "Collection")

struct CollectionPaint: Equatable {
    struct Pose {
        var x: CGFloat = 0
        var y: CGFloat = 0
        var sx: CGFloat = 1
        var sy: CGFloat = 1
        var angle: CGFloat = 0

        init(_ style: DrawingStyle = [:]) {
            for operation in style["transform"]?.array ?? [] {
                let value = operation.object
                sx *= value.number("scaleX", value.number("scale", 1))
                sy *= value.number("scaleY", value.number("scale", 1))
                x += value.number("translateX")
                y += value.number("translateY")
                let rotation = value.string("rotate")
                if rotation.hasSuffix("rad") { angle += Double(rotation.dropLast(3)) ?? 0 }
                else if rotation.hasSuffix("turn") { angle += (Double(rotation.dropLast(4)) ?? 0) * 2 * .pi }
                else { angle += (Double(rotation.replacingOccurrences(of: "deg", with: "")) ?? 0) * .pi / 180 }
            }
        }

        var transform: CGAffineTransform {
            CGAffineTransform(translationX: x, y: y).rotated(by: angle).scaledBy(x: sx, y: sy)
        }
    }

    struct Artwork: Hashable {
        let uri: String
        let headers: [String: String]
        let width: Int
        let height: Int
        let fit: String

        var preview: Artwork? {
            guard let pixels = collectionPreviewSize(width: width, height: height) else { return nil }
            return Artwork(uri: collectionPreviewURI(uri, width: pixels.width), headers: headers,
                           width: pixels.width, height: pixels.height, fit: fit)
        }

        var url: URL? {
            if uri.hasPrefix("/") { return URL(fileURLWithPath: uri) }
            guard let url = URL(string: uri) else { return nil }
            return url.scheme == nil ? Bundle.main.url(forResource: uri, withExtension: nil) : url
        }
    }

    struct Scene {
        var layers: [Layer]
        var artwork: Set<Artwork> {
            var result: Set<Artwork> = []
            for layer in layers {
                if let source = layer.source { result.insert(source) }
                if let fallback = layer.fallback { result.formUnion(fallback.artwork) }
            }
            return result
        }
    }

    struct Layer {
        var draw: CollectionDraw
        let frame: CGRect
        let children: [Int]
        let source: Artwork?
        let fallback: Scene?
        var pose: Pose
    }

    let size: CGSize
    let scale: CGFloat
    let fontScale: CGFloat
    let rtl: Bool
    var missingPosterColor: CGColor? = nil
    static let bleed: CGFloat = 20
    private static let rgb = CGColorSpaceCreateDeviceRGB()

    static func color(_ input: String, default fallback: CGColor = UIColor.clear.cgColor) -> CGColor {
        let value = input.lowercased().trimmingCharacters(in: .whitespaces)
        if value.hasPrefix("#") {
            var code = String(value.dropFirst())
            if code.count == 3 || code.count == 4 { code = code.map { "\($0)\($0)" }.joined() }
            if code.count == 6 { code += "ff" }
            if code.count == 8, let n = UInt32(code, radix: 16) {
                return CGColor(red: CGFloat((n >> 24) & 255) / 255, green: CGFloat((n >> 16) & 255) / 255,
                               blue: CGFloat((n >> 8) & 255) / 255, alpha: CGFloat(n & 255) / 255)
            }
        }
        if value.hasPrefix("rgb"), let start = value.firstIndex(of: "("), value.hasSuffix(")") {
            let parts = value[value.index(after: start)..<value.index(before: value.endIndex)]
                .split(whereSeparator: { $0 == "," || $0 == "/" || $0.isWhitespace })
            let values = parts.enumerated().compactMap { index, part -> CGFloat? in
                if part.hasSuffix("%"), let number = Double(part.dropLast()) { return number / 100 }
                return Double(part).map { CGFloat($0) / (index == 3 ? 1 : 255) }
            }
            if values.count == 3 || values.count == 4 {
                return CGColor(red: values[0], green: values[1], blue: values[2], alpha: values.count == 4 ? values[3] : 1)
            }
        }
        switch value {
        case "white": return UIColor.white.cgColor
        case "black": return UIColor.black.cgColor
        case "transparent": return UIColor.clear.cgColor
        default: return fallback
        }
    }

    func text(_ draw: CollectionDraw) -> NSAttributedString {
        let style = draw.style
        let size = max(1, style.number("fontSize", 16) * fontScale)
        let faces = style.string("fontFamily").split(separator: ",").map {
            $0.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: #""'"#)))
        }
        let weight = style.string("fontWeight")
        let heavy = weight == "bold" ? 700 : Int(weight) ?? 400
        let systemWeight: UIFont.Weight
        switch heavy {
        case ..<250: systemWeight = .ultraLight
        case ..<350: systemWeight = .light
        case ..<450: systemWeight = .regular
        case ..<550: systemWeight = .medium
        case ..<650: systemWeight = .semibold
        case ..<750: systemWeight = .bold
        case ..<850: systemWeight = .heavy
        default: systemWeight = .black
        }
        var font = faces.lazy.compactMap { UIFont(name: $0, size: size) }.first
            ?? UIFont.systemFont(ofSize: size, weight: systemWeight)
        var traits = font.fontDescriptor.symbolicTraits
        if style.string("fontStyle") == "italic" { traits.insert(.traitItalic) }
        if font.familyName != UIFont.systemFont(ofSize: size).familyName, heavy >= 650 { traits.insert(.traitBold) }
        if traits != font.fontDescriptor.symbolicTraits, let descriptor = font.fontDescriptor.withSymbolicTraits(traits) {
            font = UIFont(descriptor: descriptor, size: size)
        }
        if style["fontVariant"]?.array.contains(.string("tabular-nums")) == true {
            font = UIFont(descriptor: font.fontDescriptor.addingAttributes([
                .featureSettings: [[UIFontDescriptor.FeatureKey.type: kNumberSpacingType,
                                    UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector]],
            ]), size: size)
        }
        var value = draw.text ?? ""
        switch style.string("textTransform") {
        case "uppercase": value = value.uppercased()
        case "lowercase": value = value.lowercased()
        case "capitalize": value = value.capitalized
        default: break
        }
        return NSAttributedString(string: value, attributes: [
            .font: font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): Self.color(style.string("color"), default: UIColor.white.cgColor),
            NSAttributedString.Key(kCTKernAttributeName as String): style.number("letterSpacing"),
        ])
    }

    private final class Measure {
        let paint: CollectionPaint
        let draw: CollectionDraw
        let text: NSAttributedString
        init(_ paint: CollectionPaint, _ draw: CollectionDraw) {
            self.paint = paint
            self.draw = draw
            text = paint.text(draw)
        }
    }

    private func typeset(_ draw: CollectionDraw, _ text: NSAttributedString, width: CGFloat) -> [CTLine] {
        guard text.length > 0, width > 0 else { return [] }
        let setter = CTTypesetterCreateWithAttributedString(text)
        var lines: [CTLine] = []
        // A native lane reserves one line for commands without an explicit limit.
        let limit = max(1, draw.lines ?? 1)
        var start = 0
        while start < text.length, lines.count < limit {
            let count = max(1, CTTypesetterSuggestLineBreak(setter, start, Double(width)))
            if lines.count == limit - 1 && start + count < text.length {
                let line = CTTypesetterCreateLine(setter, CFRange(location: start, length: text.length - start))
                let token = CTLineCreateWithAttributedString(NSAttributedString(string: "…", attributes: text.attributes(at: start, effectiveRange: nil)))
                lines.append(CTLineCreateTruncatedLine(line, Double(width), .end, token) ?? token)
                break
            }
            lines.append(CTTypesetterCreateLine(setter, CFRange(location: start, length: count)))
            start += count
        }
        return lines
    }

    private func lineHeight(_ draw: CollectionDraw, line: CTLine) -> CGFloat {
        if let height = draw.style["lineHeight"]?.number { return height * fontScale }
        var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
        CTLineGetTypographicBounds(line, &ascent, &descent, &leading)
        return ceil(ascent + descent + leading)
    }

    func scene(_ list: [CollectionDraw], in size: CGSize) -> Scene {
        guard let root = YGNodeNew() else { return Scene(layers: []) }
        var measures: [Measure] = []
        defer { YGNodeFreeRecursive(root); withExtendedLifetime(measures) {} }
        YGNodeStyleSetWidth(root, Float(size.width))
        YGNodeStyleSetHeight(root, Float(size.height))
        var nodes: [YGNodeRef] = []
        var children = [[Int]](repeating: [], count: list.count + 1)
        for (index, draw) in list.enumerated() {
            guard let node = YGNodeNew() else { return Scene(layers: []) }
            let parent = draw.parent >= 0 && draw.parent < index ? draw.parent : -1
            let owner = parent < 0 ? root : nodes[parent]
            YGNodeInsertChild(owner, node, YGNodeGetChildCount(owner))
            nodes.append(node)
            children[parent + 1].append(index)
            Self.setStyle(draw.style, node)
            if draw.kind == "text" {
                let measure = Measure(self, draw)
                measures.append(measure)
                YGNodeSetContext(node, Unmanaged.passUnretained(measure).toOpaque())
                YGNodeSetMeasureFunc(node) { node, width, mode, _, _ in
                    guard let pointer = YGNodeGetContext(node) else { return YGSize(width: 0, height: 0) }
                    let measure = Unmanaged<Measure>.fromOpaque(pointer).takeUnretainedValue()
                    let bound = mode == YGMeasureMode.undefined || !width.isFinite ? CGFloat(16_384) : CGFloat(width)
                    let lines = measure.paint.typeset(measure.draw, measure.text, width: bound)
                    let measured = lines.map { CGFloat(CTLineGetTypographicBounds($0, nil, nil, nil)) }.max() ?? 0
                    let height = lines.reduce(CGFloat(0)) { $0 + measure.paint.lineHeight(measure.draw, line: $1) }
                    return YGSize(width: mode == YGMeasureMode.exactly ? width : Float(min(bound, ceil(measured))), height: Float(height))
                }
            }
        }
        YGNodeCalculateLayout(root, Float(size.width), Float(size.height), rtl ? YGDirection.RTL : YGDirection.LTR)
        for index in children.indices {
            children[index].sort {
                let a = list[$0].style.number("zIndex"), b = list[$1].style.number("zIndex")
                return a == b ? $0 < $1 : a < b
            }
        }
        let layers = nodes.enumerated().map { index, node -> Layer in
            let draw = list[index]
            let frame = CGRect(x: CGFloat(YGNodeLayoutGetLeft(node)), y: CGFloat(YGNodeLayoutGetTop(node)),
                               width: CGFloat(YGNodeLayoutGetWidth(node)), height: CGFloat(YGNodeLayoutGetHeight(node)))
            let inset = draw.inset ?? 0
            var source: Artwork?
            if let uri = draw.uri, !uri.isEmpty, frame.width > 2 * inset, frame.height > 2 * inset {
                source = Artwork(uri: uri, headers: draw.headers ?? [:],
                                 width: max(1, Int(ceil((frame.width - 2 * inset) * scale))),
                                 height: max(1, Int(ceil((frame.height - 2 * inset) * scale))), fit: draw.fit ?? "cover")
            }
            return Layer(draw: draw, frame: frame, children: children[index + 1], source: source,
                         fallback: draw.fallback.map { scene($0, in: frame.size) }, pose: Pose(draw.style))
        }
        return Scene(layers: layers)
    }

    private static func setStyle(_ style: DrawingStyle, _ node: YGNodeRef) {
        func length(_ key: String, _ point: (Float) -> Void, _ percent: (Float) -> Void) {
            if let value = style[key]?.number { point(Float(value)) }
            else if let value = style[key]?.string, value.hasSuffix("%"), let ratio = Float(value.dropLast()) { percent(ratio) }
        }
        length("width", { YGNodeStyleSetWidth(node, $0) }, { YGNodeStyleSetWidthPercent(node, $0) })
        length("height", { YGNodeStyleSetHeight(node, $0) }, { YGNodeStyleSetHeightPercent(node, $0) })
        length("minWidth", { YGNodeStyleSetMinWidth(node, $0) }, { YGNodeStyleSetMinWidthPercent(node, $0) })
        length("maxWidth", { YGNodeStyleSetMaxWidth(node, $0) }, { YGNodeStyleSetMaxWidthPercent(node, $0) })
        length("minHeight", { YGNodeStyleSetMinHeight(node, $0) }, { YGNodeStyleSetMinHeightPercent(node, $0) })
        length("maxHeight", { YGNodeStyleSetMaxHeight(node, $0) }, { YGNodeStyleSetMaxHeightPercent(node, $0) })
        length("flexBasis", { YGNodeStyleSetFlexBasis(node, $0) }, { YGNodeStyleSetFlexBasisPercent(node, $0) })
        length("rowGap", { YGNodeStyleSetGap(node, YGGutter.row, $0) }, { YGNodeStyleSetGapPercent(node, YGGutter.row, $0) })
        length("columnGap", { YGNodeStyleSetGap(node, YGGutter.column, $0) }, { YGNodeStyleSetGapPercent(node, YGGutter.column, $0) })
        let directions = ["row": YGFlexDirection.row, "row-reverse": YGFlexDirection.rowReverse,
                          "column-reverse": YGFlexDirection.columnReverse]
        let justify = ["center": YGJustify.center, "flex-end": YGJustify.flexEnd, "space-between": YGJustify.spaceBetween,
                       "space-around": YGJustify.spaceAround, "space-evenly": YGJustify.spaceEvenly]
        let align = ["center": YGAlign.center, "flex-start": YGAlign.flexStart, "flex-end": YGAlign.flexEnd,
                     "stretch": YGAlign.stretch, "baseline": YGAlign.baseline, "space-between": YGAlign.spaceBetween,
                     "space-around": YGAlign.spaceAround, "space-evenly": YGAlign.spaceEvenly]
        YGNodeStyleSetFlexDirection(node, directions[style.string("flexDirection")] ?? YGFlexDirection.column)
        YGNodeStyleSetJustifyContent(node, justify[style.string("justifyContent")] ?? YGJustify.flexStart)
        YGNodeStyleSetAlignItems(node, align[style.string("alignItems")] ?? YGAlign.stretch)
        YGNodeStyleSetAlignSelf(node, align[style.string("alignSelf")] ?? YGAlign.auto)
        YGNodeStyleSetAlignContent(node, align[style.string("alignContent")] ?? YGAlign.flexStart)
        if let wrap = ["wrap": YGWrap.wrap, "wrap-reverse": YGWrap.wrapReverse][style.string("flexWrap")] { YGNodeStyleSetFlexWrap(node, wrap) }
        if style.string("position") == "absolute" { YGNodeStyleSetPositionType(node, YGPositionType.absolute) }
        YGNodeStyleSetFlexGrow(node, Float(style.number("flexGrow")))
        YGNodeStyleSetFlexShrink(node, Float(style.number("flexShrink")))
        if let ratio = style["aspectRatio"]?.number { YGNodeStyleSetAspectRatio(node, Float(ratio)) }
        for (side, edge) in [("Top", YGEdge.top), ("Left", YGEdge.left), ("Bottom", YGEdge.bottom), ("Right", YGEdge.right)] {
            length(side.lowercased(), { YGNodeStyleSetPosition(node, edge, $0) }, { YGNodeStyleSetPositionPercent(node, edge, $0) })
            length("padding" + side, { YGNodeStyleSetPadding(node, edge, $0) }, { YGNodeStyleSetPaddingPercent(node, edge, $0) })
            if style.string("margin" + side) == "auto" { YGNodeStyleSetMarginAuto(node, edge) }
            else { length("margin" + side, { YGNodeStyleSetMargin(node, edge, $0) }, { YGNodeStyleSetMarginPercent(node, edge, $0) }) }
            YGNodeStyleSetBorder(node, edge, Float(style.number("border" + side + "Width", style.number("borderWidth"))))
        }
    }

    func bitmap(_ scene: Scene, images: [Artwork: CGImage]) -> CGImage? {
        let interval = collectionSignposts.beginInterval("Paint card", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Paint card", interval) }
        let bleed = Self.bleed
        guard let context = CGContext(data: nil, width: Int(ceil((size.width + 2 * bleed) * scale)),
                                      height: Int(ceil((size.height + 2 * bleed) * scale)), bitsPerComponent: 8,
                                      bytesPerRow: 0, space: Self.rgb,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.translateBy(x: bleed * scale, y: CGFloat(context.height) - bleed * scale)
        context.scaleBy(x: scale, y: -scale)
        paint(scene, context, images)
        return context.makeImage()
    }

    private func paint(_ scene: Scene, _ context: CGContext, _ images: [Artwork: CGImage]) {
        func layer(_ index: Int) {
            let item = scene.layers[index]
            let draw = item.draw, style = draw.style
            let box = CGRect(origin: .zero, size: item.frame.size)
            let shape = CollectionEffects.rounded(box, style)
            let shadows = CollectionEffects.shadows(style.string("boxShadow"))
            let filters = CollectionEffects.split(style.string("filter"), separator: " ")
            func filter(_ name: String) -> CGFloat {
                guard let value = filters.first(where: { $0.hasPrefix(name + "(") }) else { return 1 }
                let number = value.dropFirst(name.count + 1).dropLast()
                if number.hasSuffix("%") { return (Double(number.dropLast()) ?? 100) / 100 }
                return Double(number) ?? 1
            }
            context.saveGState()
            context.translateBy(x: item.frame.minX + box.midX, y: item.frame.minY + box.midY)
            context.concatenate(item.pose.transform)
            context.translateBy(x: -box.midX, y: -box.midY)
            let alpha = min(1, max(0, style.number("opacity", 1) * filter("opacity")))
            if alpha < 1 {
                context.setAlpha(alpha)
                context.beginTransparencyLayer(auxiliaryInfo: nil)
            }
            for shadow in shadows.reversed() where !shadow.inset {
                CollectionEffects.drawShadow(shadow, shape: shape, box: box, style: style, context: context)
            }
            context.saveGState()
            context.addPath(shape)
            context.clip()
            let fill = style.string("backgroundColor")
            let gradient = style.string("backgroundImage")
            context.setFillColor(Self.color(fill))
            context.fill(box)
            for layer in CollectionEffects.split(gradient).reversed() { CollectionEffects.gradient(layer, in: box, context) }
            context.restoreGState()
            if style.string("overflow") == "hidden" {
                context.saveGState()
                context.addPath(shape)
                context.clip()
            }
            switch draw.kind {
            case "image":
                if let source = item.source, let image = images[source] {
                    let bound = box.insetBy(dx: draw.inset ?? 0, dy: draw.inset ?? 0)
                    context.saveGState()
                    context.addPath(shape)
                    context.clip()
                    drawImage(image, in: bound, fit: source.fit, context)
                    context.restoreGState()
                    let brightness = filter("brightness")
                    if brightness != 1 {
                        context.saveGState()
                        context.addPath(shape)
                        context.clip()
                        context.setBlendMode(brightness < 1 ? .multiply : .screen)
                        let value = brightness < 1 ? max(0, brightness) : min(1, brightness - 1)
                        context.setFillColor(CGColor(gray: value, alpha: 1))
                        context.fill(bound)
                        context.restoreGState()
                    }
                } else if let fallback = item.fallback {
                    paint(fallback, context, images)
                } else if let color = missingPosterColor, Self.color(fill).alpha == 0, gradient.isEmpty {
                    context.setFillColor(color)
                    context.addPath(shape)
                    context.fillPath()
                }
            case "text": drawText(draw, box, context)
            case "icon": drawIcon(draw, box, context)
            default: break
            }
            item.children.forEach(layer)
            if style.string("overflow") == "hidden" { context.restoreGState() }
            for shadow in shadows.reversed() where shadow.inset {
                CollectionEffects.drawShadow(shadow, shape: shape, box: box, style: style, context: context)
            }
            for (prefix, fallback) in [("border", CGFloat(0)), ("outline", -style.number("outlineOffset"))] {
                let width = style.number(prefix + "Width")
                if width > 0 {
                    let inset = prefix == "border" ? width / 2 : fallback - width / 2
                    let rect = box.insetBy(dx: inset, dy: inset)
                    context.addPath(CollectionEffects.rounded(rect, style, offset: -inset))
                    context.setStrokeColor(Self.color(style.string(prefix + "Color")))
                    context.setLineWidth(width)
                    context.strokePath()
                }
            }
            context.saveGState()
            context.addPath(shape)
            context.clip()
            for side in ["Top", "Right", "Bottom", "Left"] {
                let width = style.number("border" + side + "Width")
                guard width > 0 else { continue }
                let edge: CGRect
                switch side {
                case "Top": edge = CGRect(x: 0, y: 0, width: box.width, height: width)
                case "Right": edge = CGRect(x: box.maxX - width, y: 0, width: width, height: box.height)
                case "Bottom": edge = CGRect(x: 0, y: box.maxY - width, width: box.width, height: width)
                default: edge = CGRect(x: 0, y: 0, width: width, height: box.height)
                }
                context.setFillColor(Self.color(style.string("border" + side + "Color", style.string("borderColor"))))
                context.fill(edge)
            }
            context.restoreGState()
            if alpha < 1 { context.endTransparencyLayer() }
            context.restoreGState()
        }
        let roots = scene.layers.indices.filter { scene.layers[$0].draw.parent < 0 }.sorted {
            let a = scene.layers[$0].draw.style.number("zIndex"), b = scene.layers[$1].draw.style.number("zIndex")
            return a == b ? $0 < $1 : a < b
        }
        roots.forEach(layer)
    }

    private func drawText(_ draw: CollectionDraw, _ box: CGRect, _ context: CGContext) {
        let style = draw.style
        let lines = typeset(draw, text(draw), width: box.width)
        var y = box.minY
        context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        let alignment = style.string("textAlign")
        let flush: CGFloat = alignment == "center" ? 0.5 : alignment == "right" || (alignment.isEmpty && rtl) ? 1 : 0
        if let shadow = style["textShadowOffset"]?.object {
            context.setShadow(offset: CGSize(width: shadow.number("width"), height: shadow.number("height")),
                              blur: style.number("textShadowRadius"), color: Self.color(style.string("textShadowColor")))
        }
        for line in lines {
            var ascent: CGFloat = 0, descent: CGFloat = 0
            CTLineGetTypographicBounds(line, &ascent, &descent, nil)
            let step = lineHeight(draw, line: line)
            context.textPosition = CGPoint(x: box.minX + CTLineGetPenOffsetForFlush(line, flush, Double(box.width)),
                                           y: y + (step + ascent - descent) / 2)
            CTLineDraw(line, context)
            y += step
        }
    }

    private func drawIcon(_ draw: CollectionDraw, _ box: CGRect, _ context: CGContext) {
        guard box.width > 0, box.height > 0, let paths = draw.paths, !paths.isEmpty else { return }
        let viewBox = draw.viewBox ?? "0 0 24 24"
        guard viewBox.allSatisfy({ "0123456789., -+eE".contains($0) }),
              paths.allSatisfy({ $0.allSatisfy { "0123456789., -+eEMmLlHhVvCcSsQqTtAaZz\n\t\r".contains($0) } }) else { return }
        let fill = draw.stroke == true
            ? "fill='none' stroke='white' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'"
            : "fill='white' fill-rule='\(draw.fillRule == "evenodd" ? "evenodd" : "nonzero")'"
        let svgPaths = paths.map { "<path d='\($0)' \(fill)/>" }.joined()
        let svg = "<svg xmlns='http://www.w3.org/2000/svg' width='\(box.width)' height='\(box.height)' viewBox='\(viewBox)'>\(svgPaths)</svg>"
        guard let image = CollectionArtwork.svg(Data(svg.utf8), pixels: CGSize(width: box.width * scale, height: box.height * scale)) else { return }
        context.saveGState()
        context.translateBy(x: 0, y: box.height)
        context.scaleBy(x: 1, y: -1)
        context.clip(to: box, mask: image)
        context.setFillColor(Self.color(draw.style.string("color"), default: UIColor.white.cgColor))
        context.fill(box)
        context.restoreGState()
    }

    private func drawImage(_ image: CGImage, in box: CGRect, fit: String, _ context: CGContext) {
        guard box.width > 0, box.height > 0 else { return }
        let iw = CGFloat(image.width) / scale, ih = CGFloat(image.height) / scale
        let contain = min(box.width / iw, box.height / ih)
        let ratio: CGFloat
        switch fit {
        case "contain": ratio = contain
        case "scale-down": ratio = min(1, contain)
        case "none": ratio = 1
        default: ratio = max(box.width / iw, box.height / ih)
        }
        let dest = fit == "fill" ? box : CGRect(x: box.midX - iw * ratio / 2, y: box.midY - ih * ratio / 2,
                                               width: iw * ratio, height: ih * ratio)
        context.clip(to: box)
        context.translateBy(x: 0, y: dest.minY + dest.maxY)
        context.scaleBy(x: 1, y: -1)
        context.draw(image, in: dest)
    }
}
