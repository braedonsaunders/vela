import UIKit

final class CollectionCellPaint {
    struct LiftShadow {
        let path: CGPath
        let look: CollectionEffects.Shadow
    }

    struct Picture {
        let rest: CGImage?
        let selected: CGImage?
        let lift: CollectionPaint.Pose
        let shadow: LiftShadow?
        let artworkSettled: Bool
        var posterStages: [CollectionPaint.Artwork: Bool] = [:]
    }

    struct Prepared {
        let rest: CollectionPaint.Scene
        let selected: CollectionPaint.Scene?
        let lift: CollectionPaint.Pose
        let shadow: LiftShadow?

        init(_ card: CollectionCard, _ paint: CollectionPaint) {
            rest = paint.scene(card.rest, in: paint.size)
            #if os(tvOS)
            var focusScene = card.focused.map { paint.scene($0, in: paint.size) }
            var pose = CollectionPaint.Pose()
            var shadow: LiftShadow?
            if let scene = focusScene {
                for (index, item) in scene.layers.enumerated() where item.draw.kind == "box" {
                    guard rest.layers.indices.contains(index) else { continue }
                    let base = rest.layers[index]
                    guard base.draw.kind == "box", base.draw.parent == item.draw.parent else { continue }
                    let a = base.pose, b = item.pose
                    guard a.sx != 0, a.sy != 0, a.sx != b.sx || a.sy != b.sy || a.x != b.x || a.y != b.y else { continue }
                    pose.x = b.x - a.x
                    pose.y = b.y - a.y
                    pose.sx = b.sx / a.sx
                    pose.sy = b.sy / a.sy
                    focusScene?.layers[index].pose = a
                    break
                }
            }
            if let scene = focusScene {
                for (index, item) in scene.layers.enumerated() where item.draw.kind == "box" {
                    let value = item.draw.style.string("boxShadow")
                    let base = rest.layers.indices.contains(index) ? rest.layers[index].draw.style.string("boxShadow") : ""
                    guard value != base else { continue }
                    var entries = CollectionEffects.split(value)
                    guard let selected = entries.firstIndex(where: { entry in
                        let candidate = CollectionEffects.shadows(entry).first
                        return candidate.map { !$0.inset && $0.blur > 0 } ?? false
                    }), let look = CollectionEffects.shadows(entries.remove(at: selected)).first else { continue }
                    var box = item.frame
                    var parent = item.draw.parent
                    while parent >= 0, parent < index {
                        let ancestor = scene.layers[parent]
                        box = box.offsetBy(dx: ancestor.frame.minX, dy: ancestor.frame.minY)
                        parent = ancestor.draw.parent < parent ? ancestor.draw.parent : -1
                    }
                    let shape = CollectionEffects.rounded(box.insetBy(dx: -look.spread, dy: -look.spread),
                                                          item.draw.style, offset: look.spread)
                    shadow = LiftShadow(path: shape, look: look)
                    focusScene?.layers[index].draw.style["boxShadow"] = .string(entries.joined(separator: ", "))
                    break
                }
            }
            selected = focusScene
            lift = pose
            self.shadow = shadow
            #else
            selected = nil
            lift = CollectionPaint.Pose()
            shadow = nil
            #endif
        }

        func draw(_ paint: CollectionPaint, _ images: [CollectionPaint.Artwork: CGImage], artworkSettled: Bool) -> Picture {
            Picture(rest: paint.bitmap(rest, images: images),
                    selected: selected.flatMap { paint.bitmap($0, images: images) }, lift: lift, shadow: shadow,
                    artworkSettled: artworkSettled)
        }
    }

    private static let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "app.ether.vela.collection.paint"
        queue.maxConcurrentOperationCount = 2
        queue.qualityOfService = .userInitiated
        return queue
    }()

    private(set) var picture: Picture?
    var onPicture: ((Picture) -> Void)?
    private var operation: Operation?
    private var requests: [CollectionArtwork.Request] = []
    private var fullRequests: [CollectionArtwork.Request] = []
    private var updateFull: (() -> Void)?
    var canUpgrade = false {
        didSet {
            guard oldValue != canUpgrade else { return }
            if canUpgrade { updateFull?() }
            else { fullRequests.removeAll() }
        }
    }

    init(card: CollectionCard, paint: CollectionPaint, priority: Operation.QueuePriority, progressive: Bool = false, diagnostics: Bool = false) {
        let work = BlockOperation()
        work.queuePriority = priority
        work.addExecutionBlock { [weak self, weak work] in
            guard work?.isCancelled == false, self != nil else { return }
            let prepared = Prepared(card, paint)
            let sources = prepared.rest.artwork.union(prepared.selected?.artwork ?? [])
            let loader = CollectionArtwork.shared
            let full = sources.reduce(into: [CollectionPaint.Artwork: CGImage]()) { $0[$1] = loader.cached($1) }
            let missing = sources.subtracting(full.keys)
            var cached = full
            if progressive {
                for source in missing {
                    if let key = source.preview { cached[source] = loader.cached(key) }
                }
            }
            let initialAssets = cached
            if !missing.isEmpty {
                DispatchQueue.main.async { [weak self] in
                    self?.loadArtwork(missing, cached: initialAssets, prepared: prepared, paint: paint, progressive: progressive, diagnostics: diagnostics)
                }
            }
            var initial = prepared.draw(paint, initialAssets, artworkSettled: missing.isEmpty)
            if diagnostics && progressive {
                initial.posterStages = Dictionary(uniqueKeysWithValues: initialAssets.keys.map { ($0, missing.contains($0)) })
            }
            let firstPicture = initial
            DispatchQueue.main.async { [weak self] in
                guard let self, self.picture == nil else { return }
                self.deliver(firstPicture)
            }
        }
        operation = work
        Self.queue.addOperation(work)
    }

    private func loadArtwork(_ missing: Set<CollectionPaint.Artwork>, cached: [CollectionPaint.Artwork: CGImage],
                             prepared: Prepared, paint: CollectionPaint, progressive: Bool, diagnostics: Bool) {
        let loader = CollectionArtwork.shared
        var progress = CollectionArtworkProgress(pending: missing, cached: cached)
        weak var owner = self
        var revision = 0
        var drawn = 0
        var scheduled = false
        var fullPending = missing
        // Several thumbnails can arrive together. Paint the latest set once per turn.
        func repaint() {
            guard !scheduled else { return }
            scheduled = true
            DispatchQueue.main.async {
                guard let self = owner else { return }
                scheduled = false
                revision += 1
                let current = revision
                let assets = progress.images
                let settled = progress.settled
                let stages: [CollectionPaint.Artwork: Bool] = diagnostics && progressive
                    ? Dictionary(uniqueKeysWithValues: assets.keys.map { ($0, fullPending.contains($0)) }) : [:]
                let repaint = BlockOperation()
                repaint.queuePriority = self.operation?.queuePriority ?? .normal
                self.operation?.cancel()
                repaint.addExecutionBlock { [weak self, weak repaint] in
                    guard self != nil, repaint?.isCancelled == false else { return }
                    var result = prepared.draw(paint, assets, artworkSettled: settled)
                    result.posterStages = stages
                    let picture = result
                    DispatchQueue.main.async { [weak self] in
                        guard let self, current > drawn else { return }
                        drawn = current
                        self.deliver(picture)
                    }
                }
                self.operation = repaint
                Self.queue.addOperation(repaint)
            }
        }
        func upgrade() {
            guard let self = owner, self.fullRequests.isEmpty else { return }
            for source in fullPending {
                let request = loader.load(source, diagnostics: diagnostics && progressive,
                                          shareEncoded: progressive && source.preview?.uri == source.uri,
                                          deferred: progressive) { [weak self] image in
                    guard let self, !progressive || self.canUpgrade else { return }
                    fullPending.remove(source)
                    progress.finish(image, for: source)
                    if progress.settled {
                        self.fullRequests.removeAll()
                        self.requests.removeAll()
                    }
                    if progressive || progress.settled { repaint() }
                }
                if let request { self.fullRequests.append(request) }
            }
        }
        if progressive {
            for source in missing {
                let key = source.preview ?? source
                let request = loader.load(key, preview: true, diagnostics: diagnostics,
                                          shareEncoded: key != source && key.uri == source.uri) { image in
                    guard let image, progress.preview(image, for: source) else { return }
                    repaint()
                }
                if let request { requests.append(request) }
            }
            updateFull = upgrade
            if canUpgrade { upgrade() }
        } else {
            upgrade()
        }
    }

    deinit { operation?.cancel() }

    func prioritize() { operation?.queuePriority = .high }

    private func deliver(_ picture: Picture) {
        self.picture = picture
        onPicture?(picture)
    }
}

final class CollectionCell: UICollectionViewCell {
    private let display = CALayer()
    #if os(iOS)
    private let posterSurface = CALayer()
    private let posterTitle = UILabel()
    private var posterAspect: CGFloat = 0
    #endif
    private var preparation: CollectionCellPaint?
    private var picture: CollectionCellPaint.Picture?
    private var shownPosterStages: [CollectionPaint.Artwork: Bool] = [:]
    private var activeCard = false
    private var still = false
    var position: CollectionPosition?
    var activate: (() -> Bool)?
    var menu: (() -> Bool)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundConfiguration = .clear()
        automaticallyUpdatesBackgroundConfiguration = false
        clipsToBounds = false
        contentView.clipsToBounds = false
        display.contentsGravity = .resize
        #if os(iOS)
        contentView.layer.addSublayer(posterSurface)
        posterTitle.numberOfLines = 1
        posterTitle.lineBreakMode = .byTruncatingTail
        posterTitle.isAccessibilityElement = false
        contentView.addSubview(posterTitle)
        #endif
        contentView.layer.addSublayer(display)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        display.frame = contentView.bounds.insetBy(dx: -CollectionPaint.bleed, dy: -CollectionPaint.bleed)
        #if os(iOS)
        if posterAspect > 0 {
            let width = contentView.bounds.width, height = contentView.bounds.height
            let artHeight = min(max(0, height - posterTitle.font.lineHeight - 4), width / posterAspect)
            posterSurface.frame = CGRect(x: 0, y: 0, width: width, height: artHeight)
            posterTitle.frame = CGRect(x: 0, y: artHeight + 2, width: width, height: max(0, height - artHeight - 2))
        }
        #endif
        CATransaction.commit()
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        preparation?.onPicture = nil
        preparation = nil
        picture = nil
        shownPosterStages.removeAll()
        position = nil
        activate = nil
        menu = nil
        accessibilityCustomActions = nil
        #if os(iOS)
        posterAspect = 0
        posterTitle.text = nil
        #endif
        pose(false)
    }

    func bind(position: CollectionPosition?, label: String?, testId: String?, style: DrawingStyle,
              preparation: CollectionCellPaint?, still: Bool, heading: Bool = false, pressable: Bool = true) {
        if self.preparation !== preparation {
            shownPosterStages.removeAll()
            self.preparation?.onPicture = nil
            self.preparation = preparation
        }
        self.position = position
        self.still = still
        picture = preparation?.picture
        accessibilityLabel = label
        accessibilityIdentifier = testId
        isAccessibilityElement = label != nil
        accessibilityTraits = heading ? (pressable ? [.header, .button] : .header) : .button
        accessibilityCustomActions = !heading && label != nil ? [
            UIAccessibilityCustomAction(name: NSLocalizedString("More options", comment: "Card context menu")) { [weak self] _ in
                self?.menu?() ?? false
            },
        ] : nil
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        contentView.layer.backgroundColor = label == nil ? CollectionPaint.color(style.string("backgroundColor")) : nil
        contentView.layer.cornerRadius = style.number("borderRadius")
        CATransaction.commit()
        pose(activeCard)
        preparation?.onPicture = { [weak self, weak preparation] picture in
            guard let self, self.preparation === preparation else { return }
            self.picture = picture
            self.pose(self.activeCard)
        }
    }

    #if os(iOS)
    func setPosterFallback(_ card: CollectionCard?, style: DrawingStyle, fontScale: CGFloat, rtl: Bool) {
        let art = card?.rest.first(where: { $0.kind == "image" })
        let title = card?.rest.first(where: { $0.kind == "text" && $0.text == card?.label })
            ?? card?.rest.first(where: { $0.kind == "text" })
        posterAspect = max(0.1, art?.style.number("aspectRatio", 2.0 / 3.0) ?? 2.0 / 3.0)
        posterTitle.text = title?.text ?? card?.label
        posterTitle.font = .systemFont(ofSize: max(1, (title?.style.number("fontSize", 12) ?? 12) * fontScale), weight: .medium)
        posterTitle.textAlignment = rtl ? .right : .left
        posterTitle.textColor = UIColor(cgColor: CollectionPaint.color(title?.style.string("color") ?? "",
                                                                      default: UIColor.white.cgColor))
        let surface = CollectionPaint.color(style.string("backgroundColor"), default: UIColor.secondarySystemBackground.cgColor)
        let colour = CollectionPaint.color(art?.style.string("backgroundColor") ?? "", default: surface)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        posterSurface.backgroundColor = colour.alpha > 0 ? colour : surface
        posterSurface.cornerRadius = art?.style.number("borderRadius", 4) ?? 4
        CATransaction.commit()
        setNeedsLayout()
    }
    #endif

    override func accessibilityActivate() -> Bool { activate?() ?? false }

    func releaseDrawing() {
        preparation?.onPicture = nil
        preparation?.canUpgrade = false
        preparation = nil
    }

    func pose(_ active: Bool) {
        activeCard = active
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let pose = active && !still && !UIAccessibility.isReduceMotionEnabled ? picture?.lift.transform : nil
        display.contents = active ? picture?.selected ?? picture?.rest : picture?.rest
        if let picture, display.contents != nil {
            for (source, preview) in picture.posterStages where shownPosterStages[source] != preview {
                shownPosterStages[source] = preview
                CollectionArtwork.mark("shown", preview ? source.preview ?? source : source, preview: preview)
            }
        }
        #if os(iOS)
        let showFallback = posterAspect > 0 && display.contents == nil
        posterSurface.isHidden = !showFallback
        posterTitle.isHidden = !showFallback
        #endif
        let host = contentView.layer
        host.setAffineTransform(pose ?? .identity)
        if active, let shadow = picture?.shadow {
            host.shadowColor = shadow.look.color
            host.shadowOffset = CGSize(width: shadow.look.x, height: shadow.look.y)
            host.shadowRadius = shadow.look.blur / 2
            host.shadowPath = shadow.path
            host.shadowOpacity = 1
        } else {
            host.shadowOpacity = 0
            host.shadowPath = nil
        }
        layer.zPosition = active ? 1 : 0
        CATransaction.commit()
    }
}
