import AppKit
import AVFoundation
import AetherEngine
import Combine

// Flipped coordinates match Electron's DIP rectangles and the Apple caption layout.
final class VideoContainer: NSView {
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor
final class AppKitPlaybackRendering: PlaybackRendering {
    private weak var host: NSView?
    private var surface: AetherPlayerView?
    private weak var engine: AetherEngine?
    private let captions = NSTextField(wrappingLabelWithString: "")
    private var subscriptions = Set<AnyCancellable>()
    private var images: [Int: CALayer] = [:]
    /// ASS/SSA as authored through libass (built in by mac/build.mjs), as on tvOS and iOS.
    private lazy var styled = ASSSubtitles()
    private let styledCaption = CALayer()
    private let placedCaption = CALayer()
    private var textKey = ""
    private var styledTrack: Int?
    private var windowedSubtitleCues: [SubtitleCue]?
    private var captionInsets = CaptionInsets()
    func setCaptionInsets(_ insets: CaptionInsets) { captionInsets = insets }
    init(host: NSView) { self.host = host }
    func bind(engine: AetherEngine) throws {
        guard let host else { throw PlaybackError("Missing video surface") }
        self.engine = engine
        let view = AetherPlayerView(frame: host.bounds)
        view.autoresizingMask = [.width, .height]
        view.wantsLayer = true
        view.layer?.wantsExtendedDynamicRangeContent = true
        host.addSubview(view)
        surface = view
        engine.bind(view: view)
        captions.textColor = .white
        captions.alignment = .center
        captions.isSelectable = false
        captions.wantsLayer = true
        captions.layer?.zPosition = 2
        view.addSubview(captions)
        engine.$videoFormat.sink { [weak self, weak engine] format in
            if let engine { self?.configureDynamicRange(engine: engine, format: format) }
        }.store(in: &subscriptions)
    }
    private func configureDynamicRange(engine: AetherEngine, format: VideoFormat? = nil) {
        let hdr = (format ?? engine.videoFormat) != .sdr
        // Container flags do not propagate to the receiving video layer.
        // Reapply after attachment and reset both properties when a pooled layer plays SDR.
        for layer in [surface?.layer, engine.nativePlayerLayer].compactMap({ $0 }) {
            if layer.wantsExtendedDynamicRangeContent != hdr { layer.wantsExtendedDynamicRangeContent = hdr }
            if #available(macOS 26.0, *) {
                let range: CALayer.DynamicRange = hdr ? .high : .standard
                if layer.preferredDynamicRange != range { layer.preferredDynamicRange = range }
            }
        }
    }
    var diagnostics: [String: Any] {
        let preferred: String
        if #available(macOS 26.0, *), let layer = engine?.nativePlayerLayer {
            preferred = layer.preferredDynamicRange.rawValue
        } else { preferred = "unavailable" }
        return ["preferredDynamicRange": preferred,
"surfaceEDR": surface?.layer?.wantsExtendedDynamicRangeContent ?? false,
         "playerLayerEDR": engine?.nativePlayerLayer?.wantsExtendedDynamicRangeContent ?? false,
         "route": engine.map { String(describing: $0.videoRoute) } ?? "none",
         "videoFormat": engine.map { String(describing: $0.videoFormat) } ?? "none",
         "firstFrameReady": engine?.hasFirstFrameReadyForDisplay ?? false,
         "rate": engine?.currentAVPlayer?.rate ?? 0]
    }
    func layout() {
        if let host { surface?.frame = host.bounds }
        if let engine { configureDynamicRange(engine: engine) }
    }
    func configureLoad(options: inout LoadOptions, preview: Bool) {
        let fullscreen = host?.window?.styleMask.contains(.fullScreen) == true
        options.matchContentEnabled = fullscreen && !preview
        if !fullscreen || preview { options.displayCriteriaOwner = .host }
    }
    func setWindowedSubtitleCues(_ cues: [SubtitleCue]?) { windowedSubtitleCues = cues }

    func drawCaptions(engine: AetherEngine, time: Double) {
        configureDynamicRange(engine: engine)
        guard let surface else { return }
        let cues = (windowedSubtitleCues ?? engine.subtitleCues).filter { $0.startTime <= time && time < $0.endTime }
        let ids = Set(cues.map(\.id))
        for id in Array(images.keys) where !ids.contains(id) { images.removeValue(forKey: id)?.removeFromSuperlayer() }
        let coded = CGSize(width: Int(engine.sourceVideoWidth), height: Int(engine.sourceVideoHeight))
        let display = engine.softwareDisplaySize ?? coded
        let picture = engine.nativePlayerLayer?.videoRect ?? AVMakeRect(aspectRatio: display, insideRect: surface.bounds)
        let rect = captionInsets.fit(picture, in: surface.bounds, flipped: surface.isFlipped)
        // Layers are placed directly: implicit animations would trail karaoke and moving signs.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        let empty = rect.isNull || rect.isEmpty
        captions.isHidden = empty
        for layer in images.values { layer.isHidden = empty }
        if empty {
            placedCaption.isHidden = true
            styledCaption.isHidden = true
            textKey = ""
            return
        }
        // Styled and image cues are placed from the picture's top; the surface's layers may count from their bottom
        // (the flip is its own inverse; sublayers inherit the surface's orientation).
        let down = { (box: CGRect, bounds: CGRect) in surface.isFlipped ? box : CaptionGeometry.flip(box, in: bounds) }
        let top = down(picture, surface.bounds), available = down(rect, surface.bounds)
        let edge = CaptionGeometry.reservedEdge(picture: top, available: available)
        if windowedSubtitleCues == nil, drawStyled(engine: engine, cues: cues, time: time, picture: top, edge: edge, topEdge: available.minY, coded: coded, surface: surface, down: down) {
            captions.attributedStringValue = NSAttributedString(string: "")
            captions.isHidden = true
            textKey = ""
            return
        }
        placedCaption.isHidden = true
        styledCaption.isHidden = true
        // Mapped against the whole picture, so the controls never change their size. Only band-intersecting images move.
        let frames = cues.compactMap { cue -> (Int, CGImage, CGRect, Bool)? in
            guard case .image(let image) = cue.body else { return nil }
            let canvas = image.canvasSize == .zero ? coded : image.canvasSize
            return CaptionGeometry.bitmapFrame(position: image.position, canvas: canvas, coded: coded, picture: top).map { (cue.id, image.cgImage, $0, image.isForced) }
        }
        let bitmapEdge = captionInsets.bottom > 0 ? surface.bounds.maxY - captionInsets.bottom : nil
        let bitmapTop = captionInsets.top > 0 ? surface.bounds.minY + captionInsets.top : nil
        let pixel = 1 / (surface.window?.backingScaleFactor ?? 1)
        let forced = IndexSet(frames.indices.filter { frames[$0].3 })
        let lifts = CaptionGeometry.bitmapOffsets(frames.map(\.2), forced: forced, top: bitmapTop, bottom: bitmapEdge, screen: surface.bounds, pixel: pixel)
        for ((id, image, frame, _), lift) in zip(frames, lifts) {
            let layer = images[id] ?? CALayer()
            if images[id] == nil { layer.zPosition = 1; surface.layer?.addSublayer(layer); images[id] = layer }
            let placed = down(frame.offsetBy(dx: 0, dy: lift), surface.bounds)
            guard Self.isFinite(placed) else { layer.isHidden = true; continue }
            layer.isHidden = false
            layer.contents = image
            layer.frame = placed
        }
        drawText(cues, picture: top, available: available, surface: surface, down: down)
    }
    /// Text cues in the viewer's appearance, scaled to the picture and keeping the runs' bold, italic,
    /// underline, strike-through and colour; only a change of cues, look or picture rebuilds the text.
    private func drawText(_ cues: [SubtitleCue], picture: CGRect, available: CGRect, surface: NSView,
                          down: (CGRect, CGRect) -> CGRect) {
        let textCues = cues.filter { if case .image = $0.body { return false }; return true }
        let look = SubtitleAppearance.current
        // Called on every clock tick: only a change of cues, look or picture rebuilds the text.
        let key = "\(textCues.map(\.id))|\(look.size)|\(look.background)|\(look.color)|\(look.position)|\(picture)|\(available)"
        guard key != textKey else { return }
        let height = CaptionGeometry.textHeight(picture: picture.height, available: available.height, fraction: look.heightFraction)
        // AppKit can trap on a non-finite font size, as it does on a non-finite view frame.
        guard height.isFinite else { captions.isHidden = true; textKey = ""; return }
        let ink: NSColor = look.color == "yellow" ? NSColor(srgbRed: 1, green: 0.92, blue: 0.23, alpha: 1) : .white
        let base = NSFont.systemFont(ofSize: height, weight: .semibold)
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.9)
        shadow.shadowBlurRadius = height * 0.12
        shadow.shadowOffset = CGSize(width: 0, height: height * 0.04)
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byWordWrapping
        let text = NSMutableAttributedString()
        for cue in textCues {
            if text.length > 0 { text.append(NSAttributedString(string: "\n")) }
            let runs: [SubtitleTextRun]
            switch cue.body {
            case .text(let plain): runs = [SubtitleTextRun(text: plain, color: nil)]
            case .richText(let styled): runs = styled
            case .image: runs = []
            }
            for run in runs {
                var traits: NSFontDescriptor.SymbolicTraits = []
                if run.isBold { traits.insert(.bold) }
                if run.isItalic { traits.insert(.italic) }
                let font = base.fontDescriptor.withSymbolicTraits(traits).flatMap { NSFont(descriptor: $0, size: height) } ?? base
                var attributes: [NSAttributedString.Key: Any] = [
                    .font: font,
                    .foregroundColor: run.color.map { NSColor(srgbRed: CGFloat($0.r) / 255, green: CGFloat($0.g) / 255, blue: CGFloat($0.b) / 255, alpha: 1) } ?? ink,
                    .paragraphStyle: paragraph,
                ]
                if look.background == "shadow" {
                    attributes[.shadow] = shadow
                    attributes[.strokeColor] = NSColor.black
                    attributes[.strokeWidth] = -2.5
                }
                if run.isUnderlined { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
                if run.isStruckThrough { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                text.append(NSAttributedString(string: run.text, attributes: attributes))
            }
        }
        captions.attributedStringValue = text
        captions.isHidden = text.length == 0
        guard text.length > 0 else { textKey = key; return }
        let boxed = look.background == "box"
        captions.drawsBackground = false
        captions.layer?.backgroundColor = boxed ? NSColor.black.withAlphaComponent(0.65).cgColor : nil
        captions.layer?.cornerRadius = boxed ? height * 0.2 : 0
        captions.layer?.masksToBounds = boxed
        let inset = boxed ? height * 0.35 : 0
        let width = available.width * 0.9
        let fitted = captions.cell?.cellSize(forBounds: CGRect(x: 0, y: 0, width: max(1, width - inset * 2), height: available.height)) ?? .zero
        let box = CGSize(width: min(width, fitted.width + inset * 2), height: min(available.height, fitted.height + inset))
        let placement = textCues.lazy.compactMap(\.placement).first
        let y = CaptionGeometry.textY(height: box.height, alignment: placement?.alignment,
                                      position: placement?.position?.y, raised: look.position == "raised",
                                      picture: picture, available: available)
        var x = available.midX - box.width / 2
        if let point = placement?.position, (0...1).contains(point.x), (0...1).contains(point.y) {
            x = min(max(available.minX, picture.minX + point.x * picture.width - box.width / 2), available.maxX - box.width)
        }
        let frame = down(CGRect(x: x, y: y, width: box.width, height: box.height), surface.bounds)
        // Before the first decoded frame the picture can measure as empty, and its geometry as NaN.
        // AppKit traps on a non-finite view frame, so keep the caption hidden until the picture is known.
        guard Self.isFinite(frame) else { captions.isHidden = true; textKey = ""; return }
        captions.frame = frame
        textKey = key
    }
    private static func isFinite(_ rect: CGRect) -> Bool {
        rect.origin.x.isFinite && rect.origin.y.isFinite && rect.width.isFinite && rect.height.isFinite
    }
    /// Draws the active ASS/SSA track through libass; false when it is not one or libass is not built in.
    /// `picture` and `edge` count from the picture's top; `down` converts to the surface's layer.
    private func drawStyled(engine: AetherEngine, cues: [SubtitleCue], time: Double, picture: CGRect, edge: CGFloat?, topEdge: CGFloat,
                            coded: CGSize, surface: NSView, down: (CGRect, CGRect) -> CGRect) -> Bool {
        guard ASSSubtitles.isAvailable, let index = engine.activeSubtitleTrackIndex,
              let track = engine.subtitleTracks.first(where: { $0.id == index }),
              ["ass", "ssa"].contains(track.codec),
              let header = track.isExternal ? engine.sidecarASSHeader : track.assHeader,
              let styled, picture.width > 0, let layer = surface.layer else { return false }
        if styledTrack != track.id {
            styledTrack = track.id
            print("[vela-captions] libass track=\(track.id) codec=\(track.codec) header=\(header.count) fonts=\(engine.fontAttachments.count)")
        }
        if styledCaption.superlayer !== layer {
            styledCaption.zPosition = 2
            layer.addSublayer(styledCaption)
            placedCaption.zPosition = 2
            layer.addSublayer(placedCaption)
        }
        // Rendered at the whole picture's pixel size, at most 1920 wide (libass's cost grows with the area), so the
        // controls never change its proportions; the band they reserve is rounded inward.
        let scale = min(surface.window?.backingScaleFactor ?? 2, 1920 / picture.width)
        let pixels = CGSize(width: picture.width * scale, height: picture.height * scale)
        let reserved = edge.map { ($0 - picture.minY) * scale }
        guard let (image, box) = styled.render(key: "\(track.id)|\(track.isExternal)", header: header, fonts: engine.fontAttachments,
                                                cues: cues, time: time, pixels: pixels, storage: coded, edge: reserved,
                                                topEdge: topEdge > picture.minY ? (topEdge - picture.minY) * scale : nil) else {
            placedCaption.isHidden = true
            styledCaption.isHidden = true
            return true
        }
        func show(_ layer: CALayer, image: CGImage, box: CGRect) {
            if (layer.contents as AnyObject?) !== image { layer.contents = image }
            let frame = CGRect(x: picture.minX + box.minX / scale, y: picture.minY + box.minY / scale,
                               width: box.width / scale, height: box.height / scale)
            let position = down(frame, surface.bounds)
            if layer.frame != position { layer.frame = position }
        }
        show(styledCaption, image: image, box: box)
        if let (sign, position) = styled.placedImage { show(placedCaption, image: sign, box: position) }
        placedCaption.isHidden = styled.placedImage == nil
        styledCaption.isHidden = false
        return true
    }
    func freezePicture(frame: CGImage?, aspectFill: Bool) {}
    func clearFrozenPicture() {}
    func removeSurface() {
        subscriptions.removeAll()
        images.values.forEach { $0.removeFromSuperlayer() }; images.removeAll()
        styledCaption.contents = nil
        placedCaption.contents = nil
        placedCaption.removeFromSuperlayer()
        styledCaption.removeFromSuperlayer(); if styledTrack != nil { styled?.clear() }; styledTrack = nil
        textKey = ""
        surface?.removeFromSuperview(); surface = nil; engine = nil
    }
}
