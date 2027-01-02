import CoreText
import React
import SDWebImage
import SDWebImageSVGCoder
import UIKit

private func listColour(_ value: Int64) -> UIColor {
    let n = UInt32(truncatingIfNeeded: value)
    return UIColor(red: CGFloat((n >> 16) & 255) / 255, green: CGFloat((n >> 8) & 255) / 255,
                   blue: CGFloat(n & 255) / 255, alpha: CGFloat(n >> 24) / 255)
}

struct ListPalette {
    let raw: [String: Any]
    private let colours: [String: CGColor]
    let logoStar: ListLogoStar?
    init(_ raw: [String: Any]) {
        self.raw = raw
        let resolved: [String: CGColor] = ["ink", "secondary", "accent", "warning", "focus", "focusInk", "focusEdge", "selected",
                   "background", "separator", "imageBackground"].reduce(into: [:]) { result, key in
            guard let number = raw[key] as? NSNumber else { return }
            result[key] = listColour(number.int64Value).cgColor
        }
        colours = resolved
        logoStar = ListLogoStar(raw["logoStar"] as? [String: Any], accent: resolved["accent"])
    }
    func size(_ key: String, _ fallback: CGFloat = 0) -> CGFloat { CGFloat((raw[key] as? NSNumber)?.doubleValue ?? Double(fallback)) }
    func colour(_ key: String) -> CGColor? { colours[key] }
    var centred: Bool { raw["centred"] as? Bool == true }
    var height: CGFloat { size("height", 44) }
    var checkLeading: Bool { raw["check"] as? String == "leading" }
}

struct ListLogoStar {
    let side: CGFloat, inset: CGFloat
    let image: CGImage?

    init?(_ spec: [String: Any]?, accent: CGColor?) {
        guard let spec, let accent, let size = spec["size"] as? NSNumber,
              let inset = spec["inset"] as? NSNumber, let stroke = spec["stroke"] as? NSNumber,
              let edge = spec["edge"] as? NSNumber, let points = spec["points"] as? [NSNumber],
              size.doubleValue > 0, points.count >= 6, points.count.isMultiple(of: 2) else { return nil }
        let side = CGFloat(size.doubleValue)
        self.side = side
        self.inset = CGFloat(inset.doubleValue)
        let path = CGMutablePath()
        path.move(to: CGPoint(x: points[0].doubleValue, y: points[1].doubleValue))
        for i in stride(from: 2, to: points.count, by: 2) {
            path.addLine(to: CGPoint(x: points[i].doubleValue, y: points[i + 1].doubleValue))
        }
        path.closeSubpath()
        let colour = UInt32(truncatingIfNeeded: edge.int64Value)
        let outline = UIColor(red: CGFloat((colour >> 16) & 255) / 255, green: CGFloat((colour >> 8) & 255) / 255,
                              blue: CGFloat(colour & 255) / 255, alpha: CGFloat(colour >> 24) / 255)
        image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { renderer in
            let context = renderer.cgContext
            context.setStrokeColor(outline.cgColor)
            context.setLineWidth(CGFloat(stroke.doubleValue))
            context.setLineJoin(.round)
            context.addPath(path)
            context.strokePath()
            context.setFillColor(accent)
            context.addPath(path)
            context.fillPath()
        }.cgImage
    }
}

// The cell composes Core Animation layers. Text/layout and image requests are set on binding
// or geometry changes. The focus update paints the existing layers in place.
final class DrawnCell: UICollectionViewCell, UIGestureRecognizerDelegate {
    private let fill = CALayer(), imageSurface = CALayer(), picture = CALayer()
    private let iconSurface = CALayer(), iconMask = CALayer(), star = CALayer()
    private let statusBadge = UILabel(), statusSign = UILabel()
    private let progress = CALayer(), elapsed = CALayer(), separator = CALayer()
    private let labels = (0..<11).map { _ in CATextLayer() }
    private var inks: [CGColor?] = Array(repeating: nil, count: 11)
    private var count = 0
    private var row: ListRow?
    enum Accessory: String, CaseIterable { case menu, album, favorite }
    private var accessories: [Accessory: CGRect] = [:]
    var activateAccessory: ((Accessory) -> Void)?
    #if os(iOS)
    private lazy var accessoryTap = UITapGestureRecognizer(target: self, action: #selector(tapAccessory))
    #endif
    private var palette = ListPalette([:])
    private var loading: SDWebImageCombinedOperation?
    private var imageKey: String?
    private var pictureURL: String?
    private var iconKey: String?
    private var visible = false
    private(set) var selectedRow = false
    private(set) var rtl = false
    private(set) var fontScale: CGFloat = 1
    private var lit = false
    private var nameLayer: CATextLayer?
    private var nameFont: UIFont?
    private var nameWork: DispatchWorkItem?
    private let nameClip = CALayer()
    private let nameMoving = CATextLayer()
    private var pendingLayout = true
    private var lastSize = CGSize.zero
    private final class Face {
        let ui: UIFont
        let core: CTFont
        init(_ font: UIFont) {
            ui = font
            // Asking for the system font by name gives Times.
            core = font as CTFont
        }
    }
    private static let fonts = NSCache<NSString, Face>()
    private static let icons = NSCache<NSString, CGImage>()
    private static let iconDecoder = DispatchQueue(label: "app.ether.vela.list.icons", qos: .userInitiated)
    private static let registerSVG: Void = { SDImageCodersManager.shared.addCoder(SDImageSVGCoder.shared) }()

    override init(frame: CGRect) {
        super.init(frame: frame)
        _ = Self.registerSVG
        backgroundConfiguration = .clear()
        automaticallyUpdatesBackgroundConfiguration = false
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        [fill, imageSurface, iconSurface, separator, progress, elapsed].forEach(contentView.layer.addSublayer)
        imageSurface.addSublayer(picture)
        iconSurface.mask = iconMask
        imageSurface.masksToBounds = true
        picture.contentsGravity = .resizeAspect
        for layer in labels {
            layer.contentsScale = traitCollection.displayScale
            layer.truncationMode = .end
            contentView.layer.addSublayer(layer)
        }
        contentView.layer.addSublayer(star)
        for badge in [statusBadge, statusSign] {
            badge.textAlignment = .center
            badge.clipsToBounds = true
            badge.isAccessibilityElement = false
            contentView.addSubview(badge)
        }
        isAccessibilityElement = true
        #if os(iOS)
        accessoryTap.delegate = self
        addGestureRecognizer(accessoryTap)
        #endif
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func prepareForReuse() {
        super.prepareForReuse()
        cancelImage()
        stopName()
        row = nil
        iconKey = nil
        iconMask.contents = nil
        lit = false
    }

    func bind(row: ListRow, palette: ListPalette, selected: Bool, rtl: Bool, fontScale: CGFloat) {
        if pictureURL != row.image { clearPicture() }
        pictureURL = row.image
        self.row = row
        self.palette = palette
        self.selectedRow = selected
        self.rtl = rtl
        self.fontScale = fontScale
        lit = isFocused
        accessibilityIdentifier = row.testID
        accessibilityLabel = row.label ?? [row.leading, row.title, row.detail, row.extra, row.trailing]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
        accessibilityTraits = row.kind == "heading" ? .header : .button
        if row.disabled == true { accessibilityTraits.insert(.notEnabled) }
        if selected || row.checked == true { accessibilityTraits.insert(.selected) }
        accessibilityCustomActions = Accessory.allCases.compactMap { action in
            let label: String?
            switch action {
            case .menu: label = row.accessory
            case .album: label = row.album
            case .favorite: label = row.favoriteAction
            }
            guard let label, !label.isEmpty else { return nil }
            return UIAccessibilityCustomAction(name: label) { [weak self] _ in
                self?.activateAccessory?(action)
                return self != nil
            }
        }
        pendingLayout = true
        setNeedsLayout()
    }

    #if os(iOS)
    private func accessory(at point: CGPoint) -> Accessory? {
        accessories.first { $0.value.contains(point) }?.key
    }
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        accessory(at: touch.location(in: self)) != nil
    }
    @objc private func tapAccessory() {
        if let action = accessory(at: accessoryTap.location(in: self)) { activateAccessory?(action) }
    }
    #endif

    private func font(size: CGFloat, weight: String) -> Face {
        let family = palette.raw["font"] as? String
        let key = "\(family ?? "")|\(size)|\(weight)" as NSString
        if let cached = Self.fonts.object(forKey: key) { return cached }
        let value = RCTFont.update(nil, withFamily: family, size: NSNumber(value: Double(size)),
                                   weight: weight, style: nil, variant: nil, scaleMultiplier: 1) ?? .systemFont(ofSize: size)
        Self.fonts.countLimit = 48
        let face = Face(value)
        Self.fonts.setObject(face, forKey: key)
        return face
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let row, pendingLayout || lastSize != bounds.size else { return }
        pendingLayout = false
        lastSize = bounds.size
        let width = bounds.width, height = bounds.height
        let inset = palette.size("inset"), gap = palette.size("gap", 10)
        let padding = palette.size("padding", 14)
        var start = padding, end = width - padding
        let titleSize = palette.size("titleSize", 14) * fontScale
        let detailSize = palette.size("detailSize", 12) * fontScale
        let titleFont = font(size: titleSize, weight: palette.raw["titleWeight"] as? String ?? "400")
        let detailFont = font(size: detailSize, weight: "400")
        let chosen = selectedRow || row.checked == true
        count = 0
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fill.frame = bounds.insetBy(dx: 0, dy: inset)
        // A fully round skin asks for a radius far above half the row, and a layer draws nothing at all then.
        fill.cornerRadius = min(palette.size("radius"), max(0, min(fill.frame.width, fill.frame.height)) / 2)
        separator.backgroundColor = palette.colour("separator")
        separator.frame = CGRect(x: 0, y: height - 1, width: width, height: 1)

        func x(_ leading: CGFloat, _ w: CGFloat) -> CGFloat { rtl ? width - leading - w : leading }
        func text(_ string: String?, _ start: CGFloat, _ w: CGFloat, _ mid: CGFloat, _ face: Face, _ ink: String, lines: CGFloat = 1) {
            guard let string, !string.isEmpty, w >= 1, count < labels.count else { return }
            let label = labels[count]
            label.isHidden = false
            label.zPosition = 0
            label.alignmentMode = palette.centred ? .center : rtl ? .right : .left
            label.isWrapped = lines > 1
            label.font = face.core
            label.fontSize = face.ui.pointSize
            label.string = string
            inks[count] = palette.colour(ink)
            let lineHeight = ceil(face.ui.lineHeight)
            let textHeight = lines > 1
                ? min(lines * lineHeight, ceil((string as NSString).boundingRect(with: CGSize(width: w, height: lines * lineHeight),
                    options: [.usesLineFragmentOrigin], attributes: [.font: face.ui], context: nil).height))
                : lineHeight
            label.frame = CGRect(x: x(start, w), y: mid - textHeight / 2, width: w, height: textHeight)
            count += 1
        }

        accessories.removeAll(keepingCapacity: true)
        if row.accessory != nil {
            end -= 36
            accessories[.menu] = CGRect(x: x(end, 36), y: 0, width: 36, height: height)
            text("⋯", end + 9, 27, height / 2, titleFont, "secondary")
            end -= gap
        }
        if palette.checkLeading && row.kind != "heading" {
            let w = max(14, titleSize)
            if chosen || row.pending == true { text(row.pending == true ? "◌" : "✓", start, w, height / 2, titleFont, "accent") }
            start += w + gap
        }
        let logoMarked = row.kind == "channel" && palette.logoStar != nil
        let tail: String? = !palette.checkLeading && row.pending == true ? "◌"
            : chosen && !palette.checkLeading && row.kind != "track" ? "✓" : row.trailing ?? (row.marked == true && !logoMarked ? "★" : nil)
        if row.marked == true, !logoMarked, row.trailing != nil, row.favoriteAction == nil {
            end -= 14
            text(row.kind == "track" ? "♥" : "★", end, 14, height / 2, detailFont, "accent")
            end -= gap
        }
        if let tail, !tail.isEmpty, !palette.centred {
            let w = row.trailing == nil ? max(16, titleSize) : 54
            end -= w
            text(tail, end, w, height / 2, detailFont, row.trailing == nil ? "accent" : "secondary")
            end -= gap
        }
        if row.favoriteAction != nil {
            end -= 32
            accessories[.favorite] = CGRect(x: x(end, 32), y: 0, width: 32, height: height)
            text(row.marked == true ? "♥" : "♡", end + 8, 24, height / 2, titleFont, row.marked == true ? "accent" : "secondary")
            end -= gap
        }
        if let album = row.album, !album.isEmpty {
            let w = max(0, (end - start) * 0.34)
            end -= w
            accessories[.album] = CGRect(x: x(end, w), y: 0, width: w, height: height)
            text(album, end, w, height / 2, detailFont, "secondary")
            end -= gap
        }
        if let icon = row.icon, !icon.paths.isEmpty {
            iconSurface.isHidden = false
            let side: CGFloat = 18
            iconSurface.frame = CGRect(x: x(start, 22) + 2, y: (height - side) / 2, width: side, height: side)
            iconMask.frame = iconSurface.bounds
            setIcon(icon, side: side)
            start += 22 + gap
        } else { iconSurface.isHidden = true }
        if let leading = row.leading, !leading.isEmpty, row.kind != "channel" {
            let w: CGFloat = row.kind == "track" ? 28 : 24
            text(leading, start, w, height / 2, detailFont, "secondary")
            start += w + gap
        }
        let imageWidth = palette.size("imageWidth")
        if imageWidth > 0 && (row.kind == "channel" || row.image != nil) {
            let h = min(height, palette.size("imageHeight"))
            imageSurface.frame = CGRect(x: x(start, imageWidth), y: (height - h) / 2, width: imageWidth, height: h)
            imageSurface.cornerRadius = min(palette.size("imageRadius"), min(imageWidth, h) / 2)
            imageSurface.backgroundColor = palette.colour("imageBackground")
            picture.frame = imageSurface.bounds
            imageSurface.isHidden = false
            let initials = row.title.split(separator: " ", maxSplits: 2).prefix(2).compactMap(\.first).map { $0.uppercased() }.joined()
            let placeholder = count
            text(initials, start + imageWidth * 0.27, imageWidth * 0.7, height / 2, detailFont, "secondary")
            // The image sits above the placeholder once it has arrived.
            if count > placeholder { labels[placeholder].isHidden = picture.contents != nil }
            start += imageWidth + gap
        } else {
            imageSurface.isHidden = true
        }

        if logoMarked, row.marked == true, !imageSurface.isHidden, let artwork = palette.logoStar {
            let tile = imageSurface.frame
            star.contents = artwork.image
            star.frame = CGRect(x: tile.maxX - artwork.inset - artwork.side, y: tile.minY + artwork.inset,
                                width: artwork.side, height: artwork.side)
        } else {
            star.contents = nil
        }

        statusBadge.isHidden = row.status == nil
        statusSign.isHidden = row.status == nil || imageSurface.isHidden
        if let status = row.status {
            let ink = listColour(status.ink ?? 0), fill = listColour(status.fill ?? 0)
            let size = (status.pill?.size ?? 9) * fontScale
            statusBadge.text = status.text ?? "\(status.sign) \(status.label)"
            statusBadge.font = font(size: size, weight: String(status.pill?.weight ?? 750)).ui
            statusBadge.textColor = ink
            statusBadge.backgroundColor = fill
            let w = min(max(0, (end - start) * 0.58 + gap), ceil(statusBadge.intrinsicContentSize.width) + (status.pill?.paddingX ?? 7) * 2)
            let h = ceil(statusBadge.font.lineHeight) + (status.pill?.paddingY ?? 2) * 2
            statusBadge.layer.cornerRadius = min(status.pill?.radius ?? 6, h / 2)
            end -= w
            statusBadge.frame = CGRect(x: x(end, w), y: (height - h) / 2, width: w, height: h)
            end -= 6
            if !statusSign.isHidden {
                let tile = imageSurface.frame, inset = status.inset ?? 3
                let side = max(status.minSize ?? 12, tile.height * (status.tileFraction ?? 1.0 / 3))
                statusSign.frame = CGRect(x: tile.minX + inset, y: tile.minY + inset, width: side, height: side)
                statusSign.text = status.sign
                statusSign.font = .systemFont(ofSize: side * 0.75, weight: .heavy)
                statusSign.textColor = ink
                statusSign.backgroundColor = fill
                statusSign.layer.cornerRadius = side / 2
                statusSign.layer.borderColor = ink.cgColor
                statusSign.layer.borderWidth = 1
            }
        }
        let name = row.kind == "channel" ? row.leading.map { "\($0) · \(row.title)" } ?? row.title : row.title
        let lines = 1 + (row.detail?.isEmpty == false ? 1 : 0) + (row.extra?.isEmpty == false ? 1 : 0)
        let step = max(titleFont.ui.lineHeight, detailFont.ui.lineHeight)
        let y = height / 2 - CGFloat(lines - 1) * step / 2
        let available = end - start
        let nameIndex = count
        text(name, start, available, y, titleFont, row.warning == true ? "warning" : row.kind == "heading" ? "secondary" : "ink", lines: palette.size("titleLines", 1))
        nameLayer = count > nameIndex ? labels[nameIndex] : nil
        nameFont = titleFont.ui
        text(row.detail, start, available, y + step, detailFont, "secondary")
        text(row.extra, start, available, y + CGFloat(lines - 1) * step, detailFont, "secondary")
        for i in count..<labels.count { labels[i].isHidden = true }
        if let fraction = row.progress {
            progress.isHidden = false; elapsed.isHidden = false
            let w = max(0, width - start - padding), filled = w * min(1, max(0, fraction))
            progress.backgroundColor = palette.colour("separator")
            elapsed.backgroundColor = palette.colour("accent")
            progress.frame = CGRect(x: x(start, w), y: height - inset - 5, width: w, height: 2)
            elapsed.frame = CGRect(x: x(start, filled), y: height - inset - 5, width: filled, height: 2)
        } else {
            progress.isHidden = true; elapsed.isHidden = true
        }
        paintFocus()
        CATransaction.commit()
        restName()
        if visible { loadImage() }
    }

    private func setIcon(_ icon: ListIcon, side: CGFloat) {
        let pixels = side * traitCollection.displayScale
        let key = "\(pixels)|\(icon.stroke == true)|\(icon.paths.joined(separator: "|"))"
        guard key != iconKey else { return }
        iconKey = key
        if let cached = Self.icons.object(forKey: key as NSString) {
            iconMask.contents = cached
            return
        }
        iconMask.contents = nil
        Self.iconDecoder.async { [weak self] in
            let paint = icon.stroke == true ? "fill='none' stroke='white' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'" : "fill='white'"
            let paths = icon.paths.map { "<path d='\($0)' \(paint)/>" }.joined()
            let svg = "<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>\(paths)</svg>"
            let options: [SDImageCoderOption: Any] = [.decodeThumbnailPixelSize: NSValue(cgSize: CGSize(width: pixels, height: pixels))]
            guard let bitmap = SDImageSVGCoder.shared.decodedImage(with: Data(svg.utf8), options: options)?.cgImage else { return }
            Self.icons.countLimit = 64
            Self.icons.setObject(bitmap, forKey: key as NSString)
            DispatchQueue.main.async {
                guard let self, self.iconKey == key else { return }
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.iconMask.contents = bitmap
                CATransaction.commit()
            }
        }
    }

    func highlight(_ value: Bool) {
        let changed = lit != value
        lit = value
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        paintFocus()
        CATransaction.commit()
        if changed { if value { restName() } else { stopName() } }
    }

    private func stopName() {
        nameWork?.cancel(); nameWork = nil
        nameMoving.removeAllAnimations()
        nameClip.removeFromSuperlayer()
        nameLayer?.isHidden = false
    }

    private func restName() {
        stopName()
        guard lit, !UIAccessibility.isReduceMotionEnabled,
              let motion = palette.raw["nameMotion"] as? [String: NSNumber],
              let rest = motion["rest"]?.doubleValue else { return }
        let work = DispatchWorkItem { [weak self] in self?.animateName(motion) }
        nameWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + rest / 1000, execute: work)
    }

    private func animateName(_ motion: [String: NSNumber]) {
        guard lit, window != nil, !UIAccessibility.isReduceMotionEnabled, let source = nameLayer,
              let text = source.string as? String, let font = nameFont,
              let speed = motion["speed"]?.doubleValue, speed > 0 else { return }
        let width = ceil((text as NSString).size(withAttributes: [.font: font]).width)
        let overflow = width - source.frame.width
        guard overflow > 0 else { return }
        let travel = max((motion["minimum"]?.doubleValue ?? 0) / 1000, Double(overflow) / speed)
        let pause = (motion["pause"]?.doubleValue ?? 0) / 1000
        let total = travel * 2 + pause
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        nameClip.frame = source.frame
        nameClip.masksToBounds = true
        nameMoving.frame = CGRect(x: rtl ? -overflow : 0, y: 0, width: width, height: source.frame.height)
        nameMoving.string = text
        nameMoving.font = source.font
        nameMoving.fontSize = source.fontSize
        nameMoving.contentsScale = source.contentsScale
        nameMoving.alignmentMode = source.alignmentMode
        nameMoving.foregroundColor = source.foregroundColor
        nameClip.addSublayer(nameMoving)
        contentView.layer.addSublayer(nameClip)
        source.isHidden = true
        CATransaction.commit()
        let shift = rtl ? overflow : -overflow
        let animation = CAKeyframeAnimation(keyPath: "transform.translation.x")
        animation.values = [0, shift, shift, 0]
        animation.keyTimes = [0, NSNumber(value: travel / total), NSNumber(value: (travel + pause) / total), 1]
        let ease = CAMediaTimingFunction(controlPoints: 0.35, 0, 0.65, 1)
        animation.timingFunctions = [ease, CAMediaTimingFunction(name: .linear), ease]
        animation.duration = total
        nameMoving.add(animation, forKey: "listName")
        let finish = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.stopName()
            let again = DispatchWorkItem { [weak self] in self?.animateName(motion) }
            self.nameWork = again
            DispatchQueue.main.asyncAfter(deadline: .now() + (motion["again"]?.doubleValue ?? 3000) / 1000, execute: again)
        }
        nameWork = finish
        DispatchQueue.main.asyncAfter(deadline: .now() + total, execute: finish)
    }

    private func paintFocus() {
        fill.backgroundColor = palette.colour(lit ? "focus" : selectedRow ? "selected" : "background")
        fill.borderWidth = lit && palette.colour("focusEdge") != nil ? 2 : 0
        fill.borderColor = palette.colour("focusEdge")
        let contrast = lit ? palette.colour("focusInk") : nil
        iconSurface.backgroundColor = row?.warning == true ? palette.colour("warning") : contrast ?? palette.colour("ink")
        for i in 0..<count {
            labels[i].foregroundColor = contrast ?? inks[i]
            labels[i].opacity = row?.disabled == true ? 0.53 : 1
        }
    }

    func loadImage() {
        visible = true
        guard !imageSurface.isHidden, let path = pictureURL, let url = URL(string: path),
              url.scheme == "https" || url.scheme == "http" else { return }
        let scale = traitCollection.displayScale
        let size = CGSize(width: imageSurface.bounds.width * scale, height: imageSurface.bounds.height * scale)
        guard size.width > 0, size.height > 0 else { return }
        let key = "\(path)|\(size.width)|\(size.height)"
        guard key != imageKey else { return }
        clearPicture()
        imageKey = key
        let context: [SDWebImageContextOption: Any] = [.imageThumbnailPixelSize: NSValue(cgSize: size)]
        loading = SDWebImageManager.shared.loadImage(with: url, options: [.scaleDownLargeImages], context: context, progress: nil) { [weak self] image, _, _, _, finished, _ in
            guard finished, let image else { return }
            DispatchQueue.main.async {
                guard let self, self.imageKey == key else { return }
                self.picture.contents = image.cgImage
                self.pendingLayout = true
                self.setNeedsLayout()
            }
        }
    }

    func cancelImage() {
        visible = false
        clearPicture()
    }

    private func clearPicture() {
        loading?.cancel()
        loading = nil
        imageKey = nil
        picture.contents = nil
    }
}
