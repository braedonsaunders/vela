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

    init(card: CollectionCard, paint: CollectionPaint, priority: Operation.QueuePriority) {
        let work = BlockOperation()
        work.queuePriority = priority
        work.addExecutionBlock { [weak self, weak work] in
            guard work?.isCancelled == false, self != nil else { return }
            let prepared = Prepared(card, paint)
            let sources = prepared.rest.artwork.union(prepared.selected?.artwork ?? [])
            let loader = CollectionArtwork.shared
            let cached = sources.reduce(into: [CollectionPaint.Artwork: CGImage]()) { $0[$1] = loader.cached($1) }
            let missing = sources.subtracting(cached.keys)
            if !missing.isEmpty {
                DispatchQueue.main.async { [weak self] in
                    self?.loadArtwork(missing, cached: cached, prepared: prepared, paint: paint, priority: priority)
                }
            }
            let initial = prepared.draw(paint, cached, artworkSettled: missing.isEmpty)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.picture == nil else { return }
                self.deliver(initial)
            }
        }
        operation = work
        Self.queue.addOperation(work)
    }

    private func loadArtwork(_ missing: Set<CollectionPaint.Artwork>, cached: [CollectionPaint.Artwork: CGImage],
                             prepared: Prepared, paint: CollectionPaint, priority: Operation.QueuePriority) {
        let loader = CollectionArtwork.shared
        var images = cached
        var pending = missing.count
        for source in missing {
            let request = loader.load(source) { [weak self] image in
                guard let self else { return }
                images[source] = image
                pending -= 1
                guard pending == 0 else { return }
                self.requests.removeAll()
                let assets = images
                let repaint = BlockOperation { [weak self] in
                    guard self != nil else { return }
                    let picture = prepared.draw(paint, assets, artworkSettled: true)
                    DispatchQueue.main.async { [weak self] in self?.deliver(picture) }
                }
                repaint.queuePriority = self.operation?.queuePriority ?? priority
                self.operation = repaint
                Self.queue.addOperation(repaint)
            }
            if let request { requests.append(request) }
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
    private var preparation: CollectionCellPaint?
    private var picture: CollectionCellPaint.Picture?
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
        contentView.layer.addSublayer(display)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        display.frame = contentView.bounds.insetBy(dx: -CollectionPaint.bleed, dy: -CollectionPaint.bleed)
        CATransaction.commit()
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        preparation?.onPicture = nil
        preparation = nil
        picture = nil
        position = nil
        activate = nil
        menu = nil
        accessibilityCustomActions = nil
        pose(false)
    }

    func bind(position: CollectionPosition?, label: String?, testId: String?, style: DrawingStyle,
              preparation: CollectionCellPaint?, still: Bool, heading: Bool = false, pressable: Bool = true) {
        if self.preparation !== preparation {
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

    override func accessibilityActivate() -> Bool { activate?() ?? false }

    func releaseDrawing() {
        preparation?.onPicture = nil
        preparation = nil
    }

    func pose(_ active: Bool) {
        activeCard = active
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let pose = active && !still && !UIAccessibility.isReduceMotionEnabled ? picture?.lift.transform : nil
        display.contents = active ? picture?.selected ?? picture?.rest : picture?.rest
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
