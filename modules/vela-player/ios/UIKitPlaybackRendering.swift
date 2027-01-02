import UIKit
import AVKit
import AetherEngine
import CoreMedia
import CoreVideo

extension PlaybackClient {
    convenience init(host: UIView, preview: Bool = false, paused: Bool = false, muted: Bool = false,
                     loops: Bool = false, aspectFill: Bool = false, isLive: Bool = false,
                     remoteHLS: Bool = false, retainPausedPicture: Bool = false) {
        self.init(rendering: UIKitPlaybackRendering(host: host, retainPausedPicture: retainPausedPicture),
                  preview: preview, paused: paused, muted: muted, loops: loops, aspectFill: aspectFill,
                  isLive: isLive, remoteHLS: remoteHLS, retainPausedPicture: retainPausedPicture)
    }
}

@MainActor
final class UIKitPlaybackRendering: PlaybackRendering {
    private weak var host: UIView?
    private var surface: AetherPlayerView?
    private var frozenPicture: UIView?
    private let captions = UILabel()
    private var bitmapCaptions: [Int: UIImageView] = [:]
    /// ASS/SSA as authored, where the libass frameworks are built in.
    private lazy var styled = ASSSubtitles()
    private let styledCaption = UIImageView()
    private let placedCaption = UIImageView()
    private var textKey = ""
    private var styledTrack: Int?
    private let retainPausedPicture: Bool
    private var aspectFill = false
    private var captionInsets = CaptionInsets()
    func setCaptionInsets(_ insets: CaptionInsets) { captionInsets = insets }
    private var displayCriteriaObservation: NSKeyValueObservation?
    private var displayObservers: [NSObjectProtocol] = []
    #if os(tvOS)
    private weak var openingDisplayManager: AVDisplayManager?
    private var openingDisplayCriteria: AVDisplayCriteria?
    private var hlsDolbyVisionCriteria: AVDisplayCriteria?
    private var hlsUsesCompatibleBase: Bool?
    #endif
    init(host: UIView, retainPausedPicture: Bool) {
        self.host = host
        self.retainPausedPicture = retainPausedPicture
    }
    func bind(engine: AetherEngine) throws {
        guard let host else { throw PlaybackError("Missing native video host") }
        let view = AetherPlayerView(frame: host.bounds)
        view.isUserInteractionEnabled = false
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.addSubview(view)
        surface = view
        engine.bind(view: view)
        captions.textColor = .white
        captions.font = .boldSystemFont(ofSize: 30)
        captions.textAlignment = .center
        captions.numberOfLines = 0
        captions.layer.shadowColor = UIColor.black.cgColor
        captions.layer.shadowOpacity = 1
        captions.layer.shadowRadius = 3
        // Aether attaches its video CALayer after load, above existing
        // subviews. Captions must remain above it even inside the picture.
        captions.layer.zPosition = 2
        view.addSubview(captions)
    }
    func layout() {
        guard let host else { return }
        frozenPicture?.frame = host.bounds
        surface?.frame = host.bounds
        surface?.setNeedsLayout()
    }
    func configureLoad(options opts: inout LoadOptions, preview: Bool) {
        guard let host else { return }
        #if os(tvOS)
        let manager = host.window?.avDisplayManager
        displayCriteriaObservation = manager?.observe(\.preferredDisplayCriteria, options: [.new]) { manager, _ in
            print("[vela-display] criteriaChanged preview=\(preview) present=\(manager.preferredDisplayCriteria != nil)")
        }
        displayObservers.forEach(NotificationCenter.default.removeObserver)
        displayObservers = [NSNotification.Name.AVDisplayManagerModeSwitchStart, NSNotification.Name.AVDisplayManagerModeSwitchEnd].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                print("[vela-display] event=\(name.rawValue) preview=\(preview)")
            }
        }
        print("[vela-display] load preview=\(preview) match=\(opts.matchContentEnabled) owner=\(preview ? "host" : "engine") matching=\(manager?.isDisplayCriteriaMatchingEnabled ?? false) criteria=\(manager?.preferredDisplayCriteria != nil) switching=\(manager?.isDisplayModeSwitchInProgress ?? false)")
        #endif
    }
    func displayMatch() -> DisplayMatch? {
        #if os(tvOS)
        guard let manager = host?.window?.avDisplayManager else { return nil }
        return DisplayMatch(enabled: manager.isDisplayCriteriaMatchingEnabled, requested: manager.preferredDisplayCriteria != nil,
                            switching: manager.isDisplayModeSwitchInProgress)
        #else
        return nil
        #endif
    }

    func matchHLSDolbyVision(frameRate: Double, compatibleBase: Bool?) {
        #if os(tvOS)
        guard let manager = host?.window?.avDisplayManager else { return }
        guard let compatibleBase, manager.isDisplayCriteriaMatchingEnabled else {
            if let criteria = hlsDolbyVisionCriteria, manager.preferredDisplayCriteria === criteria {
                manager.preferredDisplayCriteria = nil
            }
            hlsDolbyVisionCriteria = nil
            hlsUsesCompatibleBase = nil
            return
        }
        if hlsUsesCompatibleBase == compatibleBase, let criteria = hlsDolbyVisionCriteria,
           manager.preferredDisplayCriteria === criteria { return }
        guard let description = Self.pqDescription(dolbyVision: !compatibleBase) else { return }
        let criteria = AVDisplayCriteria(refreshRate: Float(frameRate), formatDescription: description)
        manager.preferredDisplayCriteria = criteria
        hlsDolbyVisionCriteria = manager.preferredDisplayCriteria
        hlsUsesCompatibleBase = compatibleBase
        #endif
    }

    #if os(tvOS)
    private static func pqDescription(dolbyVision: Bool) -> CMVideoFormatDescription? {
        let color: NSDictionary = [
            kCMFormatDescriptionExtension_ColorPrimaries: kCVImageBufferColorPrimaries_ITU_R_2020,
            kCMFormatDescriptionExtension_TransferFunction: kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ,
            kCMFormatDescriptionExtension_YCbCrMatrix: kCVImageBufferYCbCrMatrix_ITU_R_2020,
        ]
        var description: CMVideoFormatDescription?
        let codec = dolbyVision ? kCMVideoCodecType_DolbyVisionHEVC : kCMVideoCodecType_HEVC
        guard CMVideoFormatDescriptionCreate(allocator: kCFAllocatorDefault, codecType: codec,
                                             width: 3840, height: 2160, extensions: color, formatDescriptionOut: &description) == noErr else { return nil }
        return description
    }
    #endif

    func prepareOpeningHDR10(frameRate: Double) async throws -> Bool {
        #if os(tvOS)
        guard let window = host?.window else { return false }
        let manager = window.avDisplayManager
        guard manager.isDisplayCriteriaMatchingEnabled, AVPlayer.eligibleForHDRPlayback,
              AVPlayer.availableHDRModes.contains(.hdr10),
              let description = Self.pqDescription(dolbyVision: false) else { return false }
        let criteria = AVDisplayCriteria(refreshRate: Float(frameRate), formatDescription: description)
        manager.preferredDisplayCriteria = criteria
        openingDisplayManager = manager
        openingDisplayCriteria = manager.preferredDisplayCriteria
        // The switch can announce itself after the criteria write. Keep the item
        // detached until the panel settles, with a bound for unobservable switches.
        let clock = ContinuousClock()
        let startGrace = clock.now + .seconds(2)
        let deadline = clock.now + .seconds(6)
        var switchingSeen = false
        while clock.now < deadline {
            let switching = manager.isDisplayModeSwitchInProgress
            if switching { switchingSeen = true }
            else if switchingSeen || window.screen.currentEDRHeadroom > 1 || clock.now >= startGrace { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        return true
        #else
        return false
        #endif
    }
    private var windowedSubtitleCues: [SubtitleCue]?
    func setWindowedSubtitleCues(_ cues: [SubtitleCue]?) {
        if windowedSubtitleCues != nil, cues == nil {
            captions.attributedText = nil
            captions.isHidden = true
            textKey = ""
        }
        windowedSubtitleCues = cues
    }

    func drawCaptions(engine: AetherEngine, time: Double) {
        guard let surface else { return }
        let cues = (windowedSubtitleCues ?? engine.subtitleCues).filter { $0.startTime <= time && time < $0.endTime }
        let imageIDs = Set(cues.compactMap { cue -> Int? in
            if case .image = cue.body { return cue.id }; return nil
        })
        for id in Array(bitmapCaptions.keys) where !imageIDs.contains(id) {
            bitmapCaptions.removeValue(forKey: id)?.removeFromSuperview()
        }
        let coded = CGSize(width: Int(engine.sourceVideoWidth), height: Int(engine.sourceVideoHeight))
        let display = engine.softwareDisplaySize ?? coded
        let picture = Self.captionRect(picture: engine.nativePlayerLayer?.videoRect, display: display, bounds: surface.bounds, fill: aspectFill)
        let rect = captionInsets.fit(picture, in: surface.bounds)
        let empty = rect.isNull || rect.width <= 1 || rect.height <= 1
        for view in bitmapCaptions.values { view.isHidden = empty }
        if empty {
            captions.isHidden = true
            placedCaption.isHidden = true
            styledCaption.isHidden = true
            textKey = ""
            return
        }
        let authored = captionInsets.authoredPicture(in: picture)
        if windowedSubtitleCues == nil, drawStyled(engine: engine, cues: cues, time: time, picture: authored, available: rect, coded: coded, surface: surface) {
            captions.attributedText = nil
            textKey = ""
            return
        }
        placedCaption.isHidden = true
        styledCaption.isHidden = true
        // Mapped against the whole picture, so the controls never change their size. Only band-intersecting images move.
        let frames = cues.compactMap { cue -> (Int, CGImage, CGRect, Bool)? in
            guard case .image(let image) = cue.body else { return nil }
            let canvas = image.canvasSize == .zero ? coded : image.canvasSize
            return CaptionGeometry.bitmapFrame(position: image.position, canvas: canvas, coded: coded, picture: authored).map { (cue.id, image.cgImage, $0, image.isForced) }
        }
        let bitmapEdge = captionInsets.bottom > 0 ? surface.bounds.maxY - captionInsets.bottom : nil
        let bitmapTop = captionInsets.top > 0 ? surface.bounds.minY + captionInsets.top : nil
        let pixel = 1 / (surface.window?.screen.nativeScale ?? 1)
        let forced = IndexSet(frames.indices.filter { frames[$0].3 })
        let lifts = CaptionGeometry.bitmapOffsets(frames.map(\.2), forced: forced, top: bitmapTop, bottom: bitmapEdge, screen: surface.bounds, pixel: pixel)
        for ((id, image, frame, _), lift) in zip(frames, lifts) {
            let view = bitmapCaptions[id] ?? UIImageView()
            if bitmapCaptions[id] == nil {
                view.layer.zPosition = 1
                surface.addSubview(view)
                bitmapCaptions[id] = view
            }
            view.image = UIImage(cgImage: image)
            view.frame = frame.offsetBy(dx: 0, dy: lift)
        }
        let textHeight = captionInsets.textHeight > 0 ? captionInsets.textHeight : picture.height
        drawText(cues.filter { if case .image = $0.body { return false }; return true },
                 rect: rect, picture: picture, textHeight: textHeight)
    }

    /// Text cues in the viewer's appearance, sized and placed against the picture, keeping the runs'
    /// bold, italic, underline, strike-through and colour, and an ASS `\an` top or middle placement.
    private func drawText(_ cues: [SubtitleCue], rect: CGRect, picture: CGRect, textHeight: CGFloat) {
        let look = SubtitleAppearance.current
        // Drawn on every clock tick: only a change of cues, look or picture rebuilds the text.
        let key = "\(cues.map(\.id))|\(look)|\(rect)|\(picture)|\(textHeight)|\(captionInsets.textMinimum)"
        guard key != textKey else { return }
        textKey = key
        let height = CaptionGeometry.textHeight(picture: textHeight, available: rect.height, fraction: look.heightFraction,
                                               minimum: captionInsets.textMinimum * look.sizeFactor)
        let ink: UIColor = look.color == "yellow" ? UIColor(red: 1, green: 0.92, blue: 0.23, alpha: 1) : .white
        let base = UIFont.systemFont(ofSize: height, weight: .semibold)
        let shadow = NSShadow()
        shadow.shadowColor = UIColor.black.withAlphaComponent(0.9)
        shadow.shadowBlurRadius = height * 0.12
        shadow.shadowOffset = CGSize(width: 0, height: height * 0.04)
        let text = NSMutableAttributedString()
        for cue in cues {
            if text.length > 0 { text.append(NSAttributedString(string: "\n")) }
            let runs: [SubtitleTextRun]
            switch cue.body {
            case .text(let plain): runs = [SubtitleTextRun(text: plain, color: nil)]
            case .richText(let styled): runs = styled
            case .image: runs = []
            }
            for run in runs {
                var traits: UIFontDescriptor.SymbolicTraits = []
                if run.isBold { traits.insert(.traitBold) }
                if run.isItalic { traits.insert(.traitItalic) }
                let font = base.fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: height) } ?? base
                var attributes: [NSAttributedString.Key: Any] = [
                    .font: font,
                    .foregroundColor: run.color.map { UIColor(red: CGFloat($0.r) / 255, green: CGFloat($0.g) / 255, blue: CGFloat($0.b) / 255, alpha: 1) } ?? ink,
                ]
                if look.background == "shadow" {
                    attributes[.shadow] = shadow
                    attributes[.strokeColor] = UIColor.black
                    attributes[.strokeWidth] = -2.5
                }
                if run.isUnderlined { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
                if run.isStruckThrough { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                text.append(NSAttributedString(string: run.text, attributes: attributes))
            }
        }
        captions.attributedText = text
        captions.isHidden = text.length == 0
        guard text.length > 0 else { return }
        captions.backgroundColor = look.background == "box" ? UIColor.black.withAlphaComponent(0.65) : .clear
        captions.layer.cornerRadius = look.background == "box" ? height * 0.2 : 0
        captions.clipsToBounds = look.background == "box"
        let inset = look.background == "box" ? height * 0.35 : 0
        let width = rect.width * 0.9
        let fitted = captions.sizeThatFits(CGSize(width: max(1, width - inset * 2), height: .greatestFiniteMagnitude))
        let box = CGSize(width: min(width, fitted.width + inset * 2), height: min(rect.height, fitted.height + inset))
        let placement = cues.lazy.compactMap(\.placement).first
        let y = CaptionGeometry.textY(height: box.height, alignment: placement?.alignment,
                                      position: placement?.position?.y, raised: look.position == "raised",
                                      picture: picture, available: rect)
        var x = rect.midX - box.width / 2
        if let point = placement?.position, (0...1).contains(point.x), (0...1).contains(point.y) {
            x = min(max(rect.minX, picture.minX + point.x * picture.width - box.width / 2), rect.maxX - box.width)
        }
        captions.frame = CGRect(x: x, y: y, width: box.width, height: box.height)
    }

    /// Draws the active ASS/SSA track through libass; false when it is not one or libass is not built in.
    private func drawStyled(engine: AetherEngine, cues: [SubtitleCue], time: Double, picture: CGRect, available: CGRect,
                            coded: CGSize, surface: UIView) -> Bool {
        guard ASSSubtitles.isAvailable, let index = engine.activeSubtitleTrackIndex,
              let track = engine.subtitleTracks.first(where: { $0.id == index }),
              ["ass", "ssa"].contains(track.codec),
              let header = track.isExternal ? engine.sidecarASSHeader : track.assHeader,
              let styled, picture.width > 0 else { return false }
        if styledTrack != track.id {
            styledTrack = track.id
            print("[vela-captions] libass track=\(track.id) codec=\(track.codec) header=\(header.count) fonts=\(engine.fontAttachments.count)")
        }
        if styledCaption.superview !== surface {
            styledCaption.layer.zPosition = 2
            surface.addSubview(styledCaption)
            placedCaption.layer.zPosition = 2
            surface.addSubview(placedCaption)
        }
        // Rendered at the whole picture's pixel size, at most 1920 wide (libass's cost grows with the area), so the
        // controls never change its proportions; the band they reserve is rounded inward.
        let scale = min(surface.window?.screen.scale ?? 1, 1920 / picture.width)
        let pixels = CGSize(width: picture.width * scale, height: picture.height * scale)
        let edge = CaptionGeometry.reservedEdge(picture: picture, available: available).map { ($0 - picture.minY) * scale }
        guard let (image, box) = styled.render(key: "\(track.id)|\(track.isExternal)", header: header, fonts: engine.fontAttachments,
                                                cues: cues, time: time, pixels: pixels, storage: coded, edge: edge,
                                                topEdge: available.minY > picture.minY ? (available.minY - picture.minY) * scale : nil,
                                                minimumTextPixels: captionInsets.textMinimum * SubtitleAppearance.current.sizeFactor * scale) else {
            placedCaption.isHidden = true
            styledCaption.isHidden = true
            return true
        }
        func show(_ layer: UIImageView, image: CGImage, box: CGRect) {
            if layer.image?.cgImage !== image { layer.image = UIImage(cgImage: image) }
            let frame = CGRect(x: picture.minX + box.minX / scale, y: picture.minY + box.minY / scale,
                               width: box.width / scale, height: box.height / scale)
            if layer.frame != frame { layer.frame = frame }
        }
        show(styledCaption, image: image, box: box)
        if let (sign, position) = styled.placedImage { show(placedCaption, image: sign, box: position) }
        placedCaption.isHidden = styled.placedImage == nil
        styledCaption.isHidden = false
        return true
    }
    func setAspectFill(_ fill: Bool) {
        aspectFill = fill
        frozenPicture?.contentMode = fill ? .scaleAspectFill : .scaleAspectFit
        textKey = ""
    }

    /// Where captions are laid out: the picture as shown, kept to the view. A filled picture runs past
    /// the view's edges, so captions keep to the part that shows rather than falling off screen.
    nonisolated static func captionRect(picture: CGRect?, display: CGSize, bounds: CGRect, fill: Bool) -> CGRect {
        let fitted = AVMakeRect(aspectRatio: display, insideRect: bounds)
        var shown = picture ?? fitted
        if picture == nil, fill, fitted.width > 0, fitted.height > 0 {
            let scale = max(bounds.width / fitted.width, bounds.height / fitted.height)
            shown = CGRect(x: bounds.midX - fitted.width * scale / 2, y: bounds.midY - fitted.height * scale / 2,
                           width: fitted.width * scale, height: fitted.height * scale)
        }
        let visible = shown.intersection(bounds)
        return visible.isNull || visible.isEmpty ? fitted : visible
    }

    func freezePicture(frame: CGImage?, aspectFill: Bool) {
        guard frozenPicture == nil, let host else { return }
        if let frame {
                let still = UIImageView(image: UIImage(cgImage: frame))
                still.contentMode = aspectFill ? .scaleAspectFill : .scaleAspectFit
                still.backgroundColor = .black
                still.clipsToBounds = true
                frozenPicture = still
        }
        let decoded = frozenPicture != nil
        if frozenPicture == nil { frozenPicture = surface?.snapshotView(afterScreenUpdates: false) }
        guard let still = frozenPicture else { return }
        print("[vela-preview] retained decoded=\(decoded)")
        still.frame = host.bounds
        still.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.addSubview(still)
    }

    func clearFrozenPicture() {
        frozenPicture?.removeFromSuperview()
        frozenPicture = nil
    }
    func removeSurface() {
        #if os(tvOS)
        if let criteria = openingDisplayCriteria, openingDisplayManager?.preferredDisplayCriteria === criteria {
            openingDisplayManager?.preferredDisplayCriteria = nil
        }
        matchHLSDolbyVision(frameRate: 24, compatibleBase: nil)
        openingDisplayCriteria = nil
        openingDisplayManager = nil
        #endif
        displayCriteriaObservation = nil
        displayObservers.forEach(NotificationCenter.default.removeObserver)
        displayObservers.removeAll()
        bitmapCaptions.values.forEach { $0.removeFromSuperview() }
        bitmapCaptions.removeAll()
        styledCaption.image = nil
        placedCaption.image = nil
        placedCaption.removeFromSuperview()
        styledCaption.removeFromSuperview()
        if styledTrack != nil { styled?.clear() }
        styledTrack = nil
        surface?.removeFromSuperview()
        surface = nil
    }
}
