import ExpoModulesCore
import UIKit
import React

private let openingKey = "vela.guide.opening-lineup"
private let recentOpeningScopes = "vela.guide.recent-opening-scopes"

public final class VelaGuideModule: Module {
    public func definition() -> ModuleDefinition {
        Name("VelaGuide")
        Constant("supportsGuideRowDeltas") { true }
        Function("writeGuideTrace") { (line: String) in GuideNativeDiagnostics.trace(line) }
        Function("readOpeningLineup") { UserDefaults.standard.string(forKey: openingKey) }
        Function("writeOpeningLineup") { (value: String) in
            guard value.utf8.count <= 64 * 1024 else { return }
            UserDefaults.standard.set(value, forKey: openingKey)
        }
        Function("readScopedOpeningLineup") { (scope: String) -> String? in
            guard scope.utf8.count <= 512 else { return nil }
            return UserDefaults.standard.string(forKey: "\(openingKey).viewer.\(scope)")
        }
        Function("writeScopedOpeningLineup") { (scope: String, value: String) in
            guard scope.utf8.count <= 512, value.utf8.count <= 64 * 1024 else { return }
            let storage = UserDefaults.standard
            let recent = storage.stringArray(forKey: recentOpeningScopes) ?? []
            storage.set(value, forKey: "\(openingKey).viewer.\(scope)")
            guard recent.last != scope else { return }
            let scopes = recent.filter { $0 != scope } + [scope]
            for expired in scopes.dropLast(4) { storage.removeObject(forKey: "\(openingKey).viewer.\(expired)") }
            storage.set(Array(scopes.suffix(4)), forKey: recentOpeningScopes)
        }
        View(VelaGuideRowView.self) {
            Events("onFocusProgramme", "onPressProgramme")
            Prop("drawing") { (view: VelaGuideRowView, drawing: [String: Any]) in view.drawRow(drawing) }
            Prop("selected") { (view: VelaGuideRowView, id: String) in view.select(id) }
        }
        View(VelaGuideCollectionView.self) {
            Events("onWindow", "onProgramme", "onExit", "onDataApplied")
            // Keep the large, stable lineup opaque to Expo's recursive per-update prop conversion.
            Prop("lineup") { (view: VelaGuideCollectionView, json: String) in view.setLineupJSON(json) }
            Prop("data") { (view: VelaGuideCollectionView, json: String) in view.setDataJSON(json) }
            #if os(tvOS)
            Prop("panelOpen") { (view: VelaGuideCollectionView, value: Bool) in view.setPanelOpen(value) }
            #endif
            #if os(iOS)
            Prop("selection") { (view: VelaGuideCollectionView, state: [String: String]) in view.setSelection(state) }
            #endif
            Prop("command") { (view: VelaGuideCollectionView, command: [String: Any]) in view.navigate(command) }
            Prop("diagnostics") { (view: VelaGuideCollectionView, enabled: Bool) in view.diagnostics = enabled }
            Prop("active") { (view: VelaGuideCollectionView, active: Bool) in view.setActive(active) }
        }
    }
}

func guideColour(_ value: Any?) -> UIColor {
    if let number = value as? NSNumber {
        let n = UInt32(truncatingIfNeeded: number.int64Value)
        return UIColor(red: CGFloat((n >> 16) & 255) / 255, green: CGFloat((n >> 8) & 255) / 255,
                       blue: CGFloat(n & 255) / 255, alpha: CGFloat((n >> 24) & 255) / 255)
    }
    let raw = value as? String ?? ""
    if raw.hasPrefix("#") {
        var hex = String(raw.dropFirst())
        if hex.count == 3 || hex.count == 4 { hex = hex.map { "\($0)\($0)" }.joined() }
        if hex.count == 6 { hex += "ff" }
        if hex.count == 8, let n = UInt64(hex, radix: 16) {
            return UIColor(red: CGFloat((n >> 24) & 255) / 255, green: CGFloat((n >> 16) & 255) / 255,
                           blue: CGFloat((n >> 8) & 255) / 255, alpha: CGFloat(n & 255) / 255)
        }
    }
    let numbers = raw.replacingOccurrences(of: "rgba(", with: "").replacingOccurrences(of: "rgb(", with: "")
        .replacingOccurrences(of: ")", with: "").split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
    if numbers.count >= 3 { return UIColor(red: numbers[0] / 255, green: numbers[1] / 255, blue: numbers[2] / 255, alpha: numbers.count > 3 ? numbers[3] : 1) }
    return .clear
}

// Opaque until the skin palette arrives, including before the first asynchronous data decode.
let guideInitialBackground = UIColor(red: 9 / 255, green: 11 / 255, blue: 14 / 255, alpha: 1)
let guideInitialSurface = UIColor(red: 21 / 255, green: 25 / 255, blue: 30 / 255, alpha: 1)

private let fonts = NSCache<NSString, UIFont>()
func guideFont(_ family: String?, size: NSNumber, weight: String) -> UIFont {
    let key = "\(family ?? "")|\(size)|\(weight)" as NSString
    if let cached = fonts.object(forKey: key) { return cached }
    let font = RCTFont.update(nil, withFamily: family, size: size, weight: weight, style: nil, variant: nil, scaleMultiplier: 1)
        ?? UIFont.systemFont(ofSize: size.doubleValue)
    fonts.countLimit = 32; fonts.setObject(font, forKey: key)
    return font
}

private struct Cell {
    var labelInset: CGFloat { rect.width < 64 ? 5 : 12 }
    let id: String, title: String, detail: String, label: String
    let rect: CGRect, tone: UIColor, ended: Bool, airing: Bool, elapsed: CGFloat, reminder: Bool
    init(_ raw: [String: Any], height: CGFloat) {
        id = raw["id"] as? String ?? ""; title = raw["title"] as? String ?? ""; detail = raw["detail"] as? String ?? ""
        label = raw["label"] as? String ?? ""; tone = guideColour(raw["tone"])
        ended = raw["ended"] as? Bool ?? false; airing = raw["airing"] as? Bool ?? false
        elapsed = (raw["elapsed"] as? NSNumber)?.doubleValue ?? 0
        reminder = !ended && raw["reminder"] as? Bool == true
        rect = CGRect(x: (raw["x"] as? NSNumber)?.doubleValue ?? 0, y: 5,
                      width: max(2, (raw["width"] as? NSNumber)?.doubleValue ?? 2), height: max(0, height - 11))
    }
}

final class ProgrammeElement: UIAccessibilityElement {
    var focus: (() -> Void)?
    var press: (() -> Bool)?
    override func accessibilityElementDidBecomeFocused() { super.accessibilityElementDidBecomeFocused(); focus?() }
    override func accessibilityActivate() -> Bool { press?() ?? false }
}

/** One passive view per recycled row. Bitmaps are prepared away from the UI thread. */
final class VelaGuideRowView: ExpoView {
    let onFocusProgramme = EventDispatcher()
    let onPressProgramme = EventDispatcher()
    private let picture = CALayer(), ring = CALayer()
    private let lifted = CALayer(), liftedFill = CALayer(), liftedText = CALayer()
    private let focusShadow = CALayer()
    var focusFill = UIColor.white.withAlphaComponent(0.055).cgColor
    private struct ProgrammeLabel {
        let cell: Cell, clip: CALayer, text: CALayer
        let plain: CGImage?, marked: CGImage?
        var showsReminder = false

        func image(visibleWidth: CGFloat) -> CGImage? {
            visibleWidth >= 64 ? marked ?? plain : plain
        }
    }
    private var labels: [ProgrammeLabel] = []
    private var labelPool: [(clip: CALayer, text: CALayer)] = []
    private var cells: [Cell] = []
    private var generation = 0
    private var selected = "", channel = ""
    private var visibleViewport: CGRect?
    private var externalScrollX: CGFloat?
    private var originX: CGFloat = 0
    private var paintedOriginX: CGFloat = 0
    private var radius: CGFloat = 0
    private weak var scroll: UIScrollView?
    private var observation: NSKeyValueObservation?
    private var work: DispatchWorkItem?

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = guideInitialBackground
        picture.backgroundColor = guideInitialSurface.cgColor
        isAccessibilityElement = false
        clipsToBounds = false
        layer.addSublayer(picture)
        ring.backgroundColor = UIColor.clear.cgColor
        ring.borderWidth = 2
        layer.addSublayer(focusShadow)
        focusShadow.shadowColor = UIColor.black.cgColor
        focusShadow.shadowOpacity = 0.3
        focusShadow.shadowRadius = 2
        focusShadow.shadowOffset = .zero
        layer.addSublayer(lifted)
        lifted.addSublayer(liftedFill)
        lifted.addSublayer(liftedText)
        lifted.masksToBounds = true
        layer.addSublayer(ring)
    }

    deinit { work?.cancel(); observation?.invalidate() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        observeScroll()
    }

    private func observeScroll() {
        observation?.invalidate(); observation = nil; scroll = nil
        guard window != nil else { return }
        var parent = superview
        while let view = parent {
            if let candidate = view as? UIScrollView, candidate.contentSize.width > candidate.bounds.width + 1 { scroll = candidate }
            parent = view.superview
        }
        observation = scroll?.observe(\.contentOffset, options: [.initial, .new]) { [weak self] _, _ in self?.positionLabels() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if scroll == nil { observeScroll() }
        positionLabels()
    }

    func select(_ id: String, refresh: Bool = false) {
        guard refresh || selected != id else { return }
        let changed = selected != id
        selected = id
        CATransaction.begin(); CATransaction.setDisableActions(true)
        if let cell = cells.first(where: { $0.id == id }) {
            // Lift the visible time slice, not the original offscreen programme. The
            // collection owns clipping at the rail/ruler; individual rows must not clip lift.
            let viewport = visibleViewport ?? CGRect(x: (scroll?.contentOffset.x ?? originX) - originX, y: 0,
                width: scroll?.bounds.width ?? bounds.width, height: bounds.height)
            let safe = viewport.insetBy(dx: min(6, viewport.width / 4), dy: 3)
            let rect = cell.rect.intersection(safe)
            guard !rect.isNull, rect.width > 0, rect.height > 0 else {
                ring.isHidden = true; lifted.isHidden = true; focusShadow.isHidden = true; CATransaction.commit(); return
            }
            let scale: CGFloat = UIAccessibility.isReduceMotionEnabled ? 1 : 1.045
            let sy = min(scale, safe.height / rect.height)
            let halfHeight = rect.height * sy / 2
            let centreY = max(safe.minY + halfHeight, min(safe.maxY - halfHeight, rect.midY))
            // Grow into free vertical space and keep both time boundaries fixed.
            let anchorY = sy > 1 ? max(0, min(1, 0.5 - (centreY - rect.midY) / (rect.height * (sy - 1)))) : 0.5
            let anchor = CGPoint(x: 0.5, y: anchorY)
            let position = CGPoint(x: rect.minX + anchor.x * rect.width, y: rect.minY + anchor.y * rect.height)
            ring.anchorPoint = anchor; lifted.anchorPoint = anchor
            ring.bounds = CGRect(origin: .zero, size: rect.size); ring.position = position; ring.cornerRadius = radius; ring.isHidden = false
            focusShadow.anchorPoint = anchor
            focusShadow.bounds = ring.bounds
            focusShadow.position = position
            focusShadow.shadowPath = UIBezierPath(roundedRect: ring.bounds, cornerRadius: radius).cgPath
            focusShadow.isHidden = false
            lifted.bounds = CGRect(origin: .zero, size: rect.size); lifted.position = position; lifted.cornerRadius = radius
            liftedFill.frame = lifted.bounds
            liftedFill.backgroundColor = focusFill
            lifted.contents = picture.contents
            lifted.contentsRect = CGRect(x: rect.minX / max(1, picture.bounds.width), y: rect.minY / max(1, picture.bounds.height), width: rect.width / max(1, picture.bounds.width), height: rect.height / max(1, picture.bounds.height))
            lifted.isHidden = picture.contents == nil
            if let entry = labels.first(where: { $0.cell.id == id }) {
                liftedText.contents = entry.image(visibleWidth: rect.width)
                liftedText.frame = CGRect(x: 12, y: cell.rect.minY - rect.minY, width: entry.text.bounds.width, height: entry.text.bounds.height)
                liftedText.contentsScale = entry.text.contentsScale
            } else { liftedText.contents = nil }
            for surface in [ring, lifted, focusShadow] {
                let transform = CATransform3DMakeScale(1, sy, 1)
                if !changed && !CATransform3DEqualToTransform(surface.transform, transform) {
                    surface.removeAnimation(forKey: "focusLift")
                }
                surface.transform = transform
                if changed && !UIAccessibility.isReduceMotionEnabled {
                    let spring = CASpringAnimation(keyPath: "transform")
                    spring.fromValue = NSValue(caTransform3D: CATransform3DIdentity); spring.toValue = NSValue(caTransform3D: surface.transform); spring.damping = 22; spring.stiffness = 280; spring.mass = 0.8
                    spring.duration = spring.settlingDuration; surface.add(spring, forKey: "focusLift")
                }
            }
        } else { ring.isHidden = true; lifted.isHidden = true; focusShadow.isHidden = true; liftedText.contents = nil }
        CATransaction.commit()
        guard !accessibilityElementsHidden else { return }
        for case let element as ProgrammeElement in accessibilityElements ?? [] {
            element.accessibilityTraits = element.accessibilityIdentifier == id ? [.button, .selected] : .button
        }
    }

    private func refreshAccessibility() {
        guard !accessibilityElementsHidden else { return }
        accessibilityElements = cells.map { cell -> ProgrammeElement in
            let element = ProgrammeElement(accessibilityContainer: self)
            element.accessibilityIdentifier = cell.id; element.accessibilityLabel = cell.label
            element.accessibilityFrameInContainerSpace = cell.rect; element.accessibilityTraits = cell.id == selected ? [.button, .selected] : .button
            element.focus = { [weak self] in self?.onFocusProgramme(["id": cell.id]) }
            element.press = { [weak self] in
                guard let self else { return false }
                self.onPressProgramme(["id": cell.id])
                return true
            }
            return element
        }
    }

    func drawRow(_ raw: [String: Any], scale: CGFloat? = nil, showsPendingFrame: Bool = false) {
        generation += 1
        let token = generation
        work?.cancel()
        let width = max(1, (raw["width"] as? NSNumber)?.doubleValue ?? 1)
        let height = max(1, (raw["height"] as? NSNumber)?.doubleValue ?? 1)
        let nextOrigin = (raw["originX"] as? NSNumber)?.doubleValue ?? 0
        let nextChannel = raw["channelId"] as? String ?? ""
        let retainPicture = channel == nextChannel && picture.bounds.height == height && picture.contents != nil
        originX = nextOrigin
        radius = (raw["radius"] as? NSNumber)?.doubleValue ?? 0
        let r = radius
        let palette = raw["colours"] as? [String: Any] ?? [:]
        let colors = palette.mapValues(guideColour)
        let nextCells = (raw["cells"] as? [[String: Any]] ?? []).map { Cell($0, height: height) }
        let titleSize = (raw["titleSize"] as? NSNumber) ?? 18.2
        let detailSize = (raw["detailSize"] as? NSNumber) ?? 15.6
        let titleFont = guideFont(raw["font"] as? String, size: titleSize, weight: "600")
        let boldFont = guideFont(raw["boldFont"] as? String, size: titleSize, weight: "700")
        let detailFont = guideFont(raw["font"] as? String, size: detailSize, weight: "400")
        let displayScale = max(1, scale ?? window?.screen.scale ?? 2)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        backgroundColor = showsPendingFrame ? .clear : colors["background"] ?? guideInitialBackground
        lifted.backgroundColor = showsPendingFrame ? (colors["background"] ?? guideInitialBackground).cgColor : nil
        // withAlphaComponent(0.5) used to turn the skin's 4.5% white tint into
        // 50% white every time a bitmap was replaced. Placeholders are opaque surface.
        picture.backgroundColor = (showsPendingFrame ? UIColor.clear : colors["surface"] ?? guideInitialSurface).cgColor
        if retainPicture {
            // A new drawing window can have a different origin. Keep the
            // current programme pixels at their absolute time until it paints.
            let shift = paintedOriginX - nextOrigin
            picture.frame.origin.x = shift
            for entry in labels { entry.clip.frame = entry.cell.rect.offsetBy(dx: shift, dy: 0) }
        } else {
            picture.contents = nil
            picture.frame = CGRect(x: 0, y: 0, width: width, height: height)
            for entry in labelPool { entry.clip.isHidden = true; entry.text.contents = nil }
            labels.removeAll(keepingCapacity: true)
        }
        channel = nextChannel; cells = nextCells
        ring.borderColor = colors["accent"]?.cgColor
        select(selected, refresh: true)
        refreshAccessibility()
        CATransaction.commit()

        let job = DispatchWorkItem { [weak self] in
            let format = UIGraphicsImageRendererFormat(); format.scale = displayScale; format.opaque = false; format.preferredRange = .standard
            let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { ctx in
                if !showsPendingFrame {
                    (colors["background"] ?? guideInitialBackground).setFill()
                    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
                }
                (colors["edge"] ?? .clear).setFill()
                ctx.fill(CGRect(x: 0, y: height - 1, width: width, height: 1))
                for cell in nextCells {
                    ctx.cgContext.saveGState(); ctx.cgContext.setAlpha(cell.ended ? 0.46 : 1)
                    let path = UIBezierPath(roundedRect: cell.rect.insetBy(dx: 0.5, dy: 0.5), cornerRadius: r)
                    (colors[cell.airing ? "live" : "cell"] ?? .clear).setFill(); path.fill()
                    ctx.cgContext.saveGState(); path.addClip()
                    if cell.elapsed > 0 {
                        (colors["fill"] ?? .clear).setFill(); ctx.cgContext.fill(CGRect(x: cell.rect.minX, y: 5, width: cell.elapsed, height: height - 11))
                        (colors["accent"] ?? .clear).setFill(); ctx.cgContext.fill(CGRect(x: cell.rect.minX, y: height - 8, width: cell.elapsed, height: 2))
                    }
                    if cell.tone.cgColor.alpha > 0 {
                        cell.tone.withAlphaComponent(cell.ended ? 0.5 : 0.9).setFill()
                        UIBezierPath(roundedRect: CGRect(x: cell.rect.minX, y: 15, width: 3, height: max(0, height - 31)), cornerRadius: 1.5).fill()
                    }
                    ctx.cgContext.restoreGState(); ctx.cgContext.restoreGState()
                }
            }
            let paragraph = NSMutableParagraphStyle(); paragraph.lineBreakMode = .byTruncatingTail
            let bell = nextCells.contains(where: \.reminder)
                ? GuideReminderGlyph.image(raw)?.withTintColor(colors["reminder"] ?? .white, renderingMode: .alwaysOriginal) : nil
            let textures: [(Cell, CGImage?, CGImage?, CGSize)] = nextCells.filter { !$0.title.isEmpty && $0.rect.width - 2 * $0.labelInset >= 2.25 * titleFont.pointSize }.map { cell in
                let size = CGSize(width: max(1, min(width, cell.rect.width - 2 * cell.labelInset)), height: height - 11)
                let renderer = UIGraphicsImageRenderer(size: size, format: format)
                func render(_ mark: UIImage?) -> CGImage? {
                    renderer.image { _ in
                        let title = [NSAttributedString.Key.font: cell.airing ? boldFont : titleFont, .foregroundColor: colors["ink"] ?? .white, .paragraphStyle: paragraph] as [NSAttributedString.Key: Any]
                        let detail = [NSAttributedString.Key.font: detailFont, .foregroundColor: colors[cell.airing ? "accent" : "secondary"] ?? .white, .paragraphStyle: paragraph] as [NSAttributedString.Key: Any]
                        let titleHeight = titleFont.lineHeight, detailHeight = cell.detail.isEmpty ? 0 : detailFont.lineHeight + 5
                        let y = (size.height - titleHeight - detailHeight) / 2
                        let markSize = GuideReminderGlyph.size
                        let inset = mark == nil ? 0 : GuideReminderGlyph.advance
                        mark?.draw(in: CGRect(x: 0, y: y + (titleHeight - markSize) / 2, width: markSize, height: markSize))
                        (cell.title as NSString).draw(in: CGRect(x: inset, y: y, width: max(0, size.width - inset), height: titleHeight + 1), withAttributes: title)
                        if !cell.detail.isEmpty { (cell.detail as NSString).draw(in: CGRect(x: 0, y: y + titleHeight + 5, width: size.width, height: detailFont.lineHeight + 1), withAttributes: detail) }
                    }.cgImage
                }
                let marked = cell.reminder && cell.rect.width >= 64 ? bell.flatMap { render($0) } : nil
                return (cell, render(nil), marked, size)
            }
            let background = image.cgImage
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == token else { return }
                if self.scroll == nil { self.observeScroll() }
                CATransaction.begin(); CATransaction.setDisableActions(true)
                self.paintedOriginX = nextOrigin
                self.picture.frame = CGRect(x: 0, y: 0, width: width, height: height)
                self.picture.contents = background
                for entry in self.labelPool { entry.clip.isHidden = true; entry.text.contents = nil }
                self.labels.removeAll(keepingCapacity: true)
                for (index, entry) in textures.enumerated() {
                    let (cell, texture, marked, size) = entry
                    if index == self.labelPool.count {
                        let clip = CALayer(), text = CALayer()
                        clip.addSublayer(text); self.layer.insertSublayer(clip, below: self.focusShadow)
                        self.labelPool.append((clip, text))
                    }
                    let (clip, text) = self.labelPool[index]
                    clip.frame = cell.rect; clip.masksToBounds = true; clip.opacity = cell.ended ? 0.46 : 1
                    clip.isHidden = false
                    text.contents = texture; text.contentsScale = displayScale; text.frame = CGRect(origin: .zero, size: size)
                    self.labels.append(ProgrammeLabel(cell: cell, clip: clip, text: text, plain: texture, marked: marked))
                }
                self.positionLabels(); self.select(self.selected, refresh: true); CATransaction.commit()
                self.onPictureReady?()
            }
        }
        work = job
        DispatchQueue.global(qos: .userInitiated).async(execute: job)
    }

    var onPictureReady: (() -> Void)?
    var hasPicture: Bool { picture.contents != nil }

    var frameState: [String: Any] {
        ["channel": channel, "generation": generation, "ready": picture.contents != nil,
         "placeholderAlpha": picture.backgroundColor?.alpha ?? 0,
         "placeholderRGBA": picture.backgroundColor?.components ?? []]
    }

    func setVisibleOffset(_ x: CGFloat, viewport: CGRect) {
        guard externalScrollX != x || visibleViewport != viewport else { return }
        let shifted = externalScrollX != x || visibleViewport?.width != viewport.width
        externalScrollX = x; visibleViewport = viewport
        if shifted { positionLabels() }
        if !selected.isEmpty { select(selected, refresh: true) }
    }

    func hasProgrammes(in viewport: CGRect) -> Bool {
        if cells.contains(where: { $0.rect.maxX > viewport.minX && $0.rect.minX < viewport.maxX }) { return true }
        return labels.contains { $0.clip.frame.maxX > viewport.minX && $0.clip.frame.minX < viewport.maxX }
    }

    private func positionLabels() {
        let left = (externalScrollX ?? scroll?.contentOffset.x ?? originX) - paintedOriginX
        CATransaction.begin(); CATransaction.setDisableActions(true)
        let right = left + (visibleViewport?.width ?? scroll?.bounds.width ?? bounds.width)
        for i in labels.indices {
            let entry = labels[i]
            let shift = min(max(0, left - entry.cell.rect.minX), max(0, entry.cell.rect.width - 1))
            if entry.text.frame.origin.x != entry.cell.labelInset + shift { entry.text.frame.origin = CGPoint(x: entry.cell.labelInset + shift, y: 0) }
            if entry.marked != nil {
                let shown = min(right, entry.cell.rect.maxX) - max(left, entry.cell.rect.minX)
                let showsReminder = shown >= 64
                if entry.showsReminder != showsReminder {
                    entry.text.contents = entry.image(visibleWidth: shown)
                    labels[i].showsReminder = showsReminder
                }
            }
        }
        CATransaction.commit()
    }
}
