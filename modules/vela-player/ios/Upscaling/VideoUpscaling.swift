import CoreMedia

enum UpscalingInput {
    static func scale(_ factors: [Float]) -> Float? {
        factors.filter { $0.isFinite && $0 > 1 }.min()
    }

    static func confirmedSDR(_ formats: [CMFormatDescription], width: Int, height: Int) -> Bool {
        formats.allSatisfy(isSDR) && formats.contains { format in
            let size = CMVideoFormatDescriptionGetDimensions(format)
            return Int(size.width) == width && Int(size.height) == height
        }
    }

    private static func isSDR(_ format: CMFormatDescription) -> Bool {
        let codec = CMFormatDescriptionGetMediaSubType(format)
        guard codec == kCMVideoCodecType_H264 || codec == kCMVideoCodecType_HEVC,
              let transfer = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_TransferFunction) as? String,
              transfer == kCMFormatDescriptionTransferFunction_ITU_R_709_2 as String else { return false }
        let atoms = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms)
            as? [String: Any] ?? [:]
        return ["dvcC", "dvvC", "dvwC"].allSatisfy { atoms[$0] == nil }
    }
}

#if os(iOS) || os(tvOS)
import AVFoundation
import CoreImage
import Metal
import UIKit
import VideoToolbox

/// Local presentation only. AVPlayer continues to render its original video and own the media clock.
@MainActor
final class VideoUpscaling: NSObject {
    nonisolated static let changed = Notification.Name("vela.videoUpscalingChanged")
    private static weak var current: VideoUpscaling?
    static var supported: Bool { current?.eligible == true }
    static let availableOnDevice: Bool = {
        #if !targetEnvironment(simulator)
        if #available(iOS 26, tvOS 26, *) {
            return VTLowLatencySuperResolutionScalerConfiguration.isSupported
        }
        #endif
        return false
    }()

    private(set) var eligible = false {
        didSet {
            guard oldValue != eligible else { return }
            if eligible { Self.current = self }
            else if Self.current === self { Self.current = nil }
            NotificationCenter.default.post(name: Self.changed, object: nil)
        }
    }
    private(set) var active = false
    private(set) var processedFrames = 0
    private(set) var missedFrames = 0
    var onChange: (() -> Void)?
    private weak var item: AVPlayerItem?
    private var geometry = CGSize.zero
    private var track: AVAssetTrack?
    private var frameBudget: TimeInterval = 1 / 30
    private var inspection: Task<Void, Never>?

    #if !targetEnvironment(simulator)
    private var scale: Float?
    private var layer: CAMetalLayer?
    private var clippingLayer: CALayer?
    private var output: AVPlayerItemVideoOutput?
    private var link: CADisplayLink?
    private var worker: UpscalingWorker?
    private var inFlight = false
    private var generation = 0
    private var failed = false
    private var lastFrame = TimeInterval.zero
    private var presentation: (() -> AVPlayerLayer?)?
    private var requestTime = TimeInterval.zero
    #endif

    func update(player: AVPlayer?, nativeLayer: AVPlayerLayer?, allowsSDR: Bool,
                presentation: @escaping () -> AVPlayerLayer?) {
        #if !targetEnvironment(simulator)
        guard #available(iOS 26, tvOS 26, *), Self.availableOnDevice else { return }
        guard let item = player?.currentItem, item.status == .readyToPlay,
              allowsSDR, nativeLayer != nil else {
            stop()
            return
        }
        let geometry = item.presentationSize
        let track = item.tracks.first { $0.isEnabled && $0.assetTrack?.mediaType == .video }?.assetTrack
        if item !== self.item || geometry != self.geometry || track !== self.track {
            let itemChanged = item !== self.item
            stop()
            if itemChanged {
                processedFrames = 0
                missedFrames = 0
            }
            self.item = item
            self.geometry = geometry
            self.track = track
            inspect(track, geometry: geometry)
        }
        self.presentation = presentation
        let enabled = PlaybackPreferences.current.aiUpscaling
        guard eligible, enabled, !failed, presentation() != nil,
              let scale, let nativeLayer, let parent = nativeLayer.superlayer else {
            if !enabled { failed = false }
            stopPresentation()
            return
        }
        guard link == nil, let worker = UpscalingWorker(width: Int(geometry.width), height: Int(geometry.height), scale: scale) else { return }
        let output = AVPlayerItemVideoOutput(pixelBufferAttributes: worker.sourceAttributes)
        output.suppressesPlayerRendering = false
        item.add(output)
        self.output = output
        self.worker = worker
        let layer = CAMetalLayer()
        layer.device = worker.device
        layer.pixelFormat = .bgra8Unorm
        layer.colorspace = worker.colorSpace
        layer.framebufferOnly = false
        layer.drawableSize = worker.size
        layer.maximumDrawableCount = 2
        layer.allowsNextDrawableTimeout = true
        layer.isHidden = true
        let clippingLayer = CALayer()
        clippingLayer.masksToBounds = true
        clippingLayer.zPosition = nativeLayer.zPosition
        clippingLayer.addSublayer(layer)
        parent.insertSublayer(clippingLayer, above: nativeLayer)
        self.clippingLayer = clippingLayer
        self.layer = layer
        let link = CADisplayLink(target: self, selector: #selector(tick))
        link.add(to: .main, forMode: .common)
        self.link = link
        #endif
    }

    func stop() {
        #if !targetEnvironment(simulator)
        stopPresentation()
        presentation = nil
        scale = nil
        failed = false
        #endif
        inspection?.cancel()
        inspection = nil
        item = nil
        track = nil
        geometry = .zero
        if eligible {
            eligible = false
            onChange?()
        }
    }

    func invalidateFrame() {
        #if !targetEnvironment(simulator)
        generation += 1
        hide()
        #endif
    }

    #if !targetEnvironment(simulator)
    @available(iOS 26, tvOS 26, *)
    private func inspect(_ track: AVAssetTrack?, geometry: CGSize) {
        guard let track, geometry.width > 0, geometry.height > 0,
              geometry.width < 8192, geometry.height < 8192,
              let chosen = UpscalingInput.scale(VTLowLatencySuperResolutionScalerConfiguration.supportedScaleFactors(
                  frameWidth: Int(geometry.width), frameHeight: Int(geometry.height)
              )),
              UpscalingWorker.configuration(width: Int(geometry.width), height: Int(geometry.height), scale: chosen) != nil
        else { return }
        inspection = Task { [weak self] in
            guard let (formats, characteristics, transform, frameRate) = try? await track.load(
                .formatDescriptions, .mediaCharacteristics, .preferredTransform, .nominalFrameRate
            ), !Task.isCancelled,
                  let self, self.track === track else { return }
            // Confirm the source before asking AVFoundation for converted 8-bit buffers.
            guard !characteristics.contains(.containsHDRVideo), transform.isIdentity,
                  UpscalingInput.confirmedSDR(formats, width: Int(geometry.width), height: Int(geometry.height)) else { return }
            self.frameBudget = frameRate > 0 ? 1 / Double(frameRate) : 1 / 30
            self.scale = chosen
            self.eligible = true
            self.onChange?()
        }
    }

    private func stopPresentation() {
        invalidateFrame()
        link?.invalidate()
        link = nil
        if let output { item?.remove(output) }
        output = nil
        clippingLayer?.removeFromSuperlayer()
        clippingLayer = nil
        layer = nil
        worker = nil
    }

    private func hide() {
        layer?.isHidden = true
        guard active else { return }
        active = false
        onChange?()
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard let native = presentation?(), item?.presentationSize == geometry,
              let layer, let clippingLayer, let output, let worker, eligible else {
            stopPresentation()
            return
        }
        let now = CACurrentMediaTime()
        if now - lastFrame > max(0.10, 2 * frameBudget) { hide() }
        guard !inFlight else {
            if now - requestTime > frameBudget { hide() }
            return
        }
        let time = output.itemTime(forHostTime: link.targetTimestamp)
        var displayTime = CMTime.invalid
        guard time.isNumeric, output.hasNewPixelBuffer(forItemTime: time),
              let source = output.copyPixelBuffer(forItemTime: time, itemTimeForDisplay: &displayTime),
              displayTime.isNumeric else { return }
        guard CVPixelBufferGetWidth(source) == Int(geometry.width),
              CVPixelBufferGetHeight(source) == Int(geometry.height),
              let transfer = CVBufferCopyAttachment(source, kCVImageBufferTransferFunctionKey, nil) as? String,
              transfer == kCVImageBufferTransferFunction_ITU_R_709_2 as String else {
            stopPresentation()
            eligible = false
            onChange?()
            return
        }
        let frame = native.videoRect.offsetBy(dx: -native.bounds.minX, dy: -native.bounds.minY)
        guard !frame.isEmpty else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        clippingLayer.frame = native.frame
        layer.frame = frame
        CATransaction.commit()
        inFlight = true
        requestTime = now
        let epoch = generation
        worker.process(source, time: displayTime, layer: layer) { [weak self] rendered in
            DispatchQueue.main.async {
                guard let self else { return }
                self.inFlight = false
                guard self.generation == epoch else { return }
                guard let drawable = rendered?.drawable else {
                    self.missedFrames += 1
                    self.failed = true
                    self.stopPresentation()
                    return
                }
                let finished = CACurrentMediaTime()
                guard finished - now <= self.frameBudget, self.presentation?() != nil,
                      self.item?.presentationSize == self.geometry else {
                    self.missedFrames += 1
                    self.hide()
                    return
                }
                drawable.addPresentedHandler { [weak self] presented in
                    let shown = presented.presentedTime > 0
                    DispatchQueue.main.async {
                        guard let self, self.generation == epoch else { return }
                        if shown {
                            self.processedFrames += 1
                            if !self.active, self.layer?.isHidden == false {
                                self.active = true
                                self.onChange?()
                            }
                        } else {
                            self.missedFrames += 1
                        }
                    }
                }
                drawable.present()
                self.layer?.isHidden = false
                self.lastFrame = finished
            }
        }
    }
    #endif
}

#if !targetEnvironment(simulator)
/// The completed Metal command transfers this drawable to the main thread for presentation.
private struct RenderedDrawable: @unchecked Sendable {
    let drawable: CAMetalDrawable
}

/// One worker queue and one outstanding frame. Session creation and GPU waits stay off the UI thread.
private final class UpscalingWorker: @unchecked Sendable {
    let device: MTLDevice
    let colorSpace = CGColorSpace(name: CGColorSpace.itur_709)!
    let size: CGSize
    let sourceAttributes: [String: Any]
    private let queue = DispatchQueue(label: "vela.videoUpscaling", qos: .userInitiated)
    private typealias Completion = @Sendable (RenderedDrawable?) -> Void
    private var render: ((CVPixelBuffer, CMTime, CAMetalLayer, @escaping Completion) -> Void)?

    @available(iOS 26, tvOS 26, *)
    static func configuration(width: Int, height: Int, scale: Float)
        -> (VTLowLatencySuperResolutionScalerConfiguration, OSType)? {
        let config = VTLowLatencySuperResolutionScalerConfiguration(frameWidth: width, frameHeight: height, scaleFactor: scale)
        let preferred = [kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange]
        let requested = (config.sourcePixelBufferAttributes[kCVPixelBufferPixelFormatTypeKey as String] as? NSNumber)?.uint32Value
        let candidates = (requested.map { [$0] } ?? []) + preferred
        guard let format = candidates.first(where: { preferred.contains($0) && config.supportedPixelFormats.contains($0) }) else { return nil }
        return (config, format)
    }

    @available(iOS 26, tvOS 26, *)
    init?(width: Int, height: Int, scale: Float) {
        guard let (config, format) = Self.configuration(width: width, height: height, scale: scale),
              let device = MTLCreateSystemDefaultDevice(), let commands = device.makeCommandQueue() else { return nil }
        self.device = device
        let context = CIContext(mtlDevice: device)
        let destination = config.destinationPixelBufferAttributes
        let outputWidth = (destination[kCVPixelBufferWidthKey as String] as? NSNumber)?.intValue ?? Int((Float(width) * scale).rounded())
        let outputHeight = (destination[kCVPixelBufferHeightKey as String] as? NSNumber)?.intValue ?? Int((Float(height) * scale).rounded())
        let outputFormat = (destination[kCVPixelBufferPixelFormatTypeKey as String] as? NSNumber)?.uint32Value ?? format
        size = CGSize(width: outputWidth, height: outputHeight)
        var source = config.sourcePixelBufferAttributes
        source[kCVPixelBufferPixelFormatTypeKey as String] = format
        if source[kCVPixelBufferIOSurfacePropertiesKey as String] == nil {
            source[kCVPixelBufferIOSurfacePropertiesKey as String] = [:] as [String: Int]
        }
        sourceAttributes = source

        queue.async { [queue, colorSpace] in
            var attributes = destination
            if attributes[kCVPixelBufferIOSurfacePropertiesKey as String] == nil {
                attributes[kCVPixelBufferIOSurfacePropertiesKey as String] = [:] as [String: Int]
            }
            var buffer: CVPixelBuffer?
            guard CVPixelBufferCreate(kCFAllocatorDefault, outputWidth, outputHeight,
                                      outputFormat, attributes as CFDictionary, &buffer) == kCVReturnSuccess,
                  let buffer, let session = try? UpscalingSession(config) else { return }
            self.render = { source, time, layer, completion in
                guard let input = VTFrameProcessorFrame(buffer: source, presentationTimeStamp: time),
                      let output = VTFrameProcessorFrame(buffer: buffer, presentationTimeStamp: time) else {
                    completion(nil)
                    return
                }
                let parameters = VTLowLatencySuperResolutionScalerParameters(sourceFrame: input, destinationFrame: output)
                session.processor.process(parameters: parameters) { _, error in
                    queue.async {
                        guard error == nil, session.acceptOutput(buffer),
                              let drawable = layer.nextDrawable(), let command = commands.makeCommandBuffer() else {
                            if let error { print("[vela-upscaling] frame processor error=\((error as NSError).code)") }
                            completion(nil)
                            return
                        }
                        // Clean-aperture and pixel-aspect metadata describe the input dimensions.
                        for key in [kCVImageBufferColorPrimariesKey, kCVImageBufferTransferFunctionKey, kCVImageBufferYCbCrMatrixKey] {
                            if let value = CVBufferCopyAttachment(source, key, nil) {
                                CVBufferSetAttachment(buffer, key, value, .shouldPropagate)
                            }
                        }
                        let image = CIImage(cvPixelBuffer: buffer)
                        context.render(image, to: drawable.texture, commandBuffer: command,
                                       bounds: image.extent, colorSpace: colorSpace)
                        let rendered = RenderedDrawable(drawable: drawable)
                        command.addCompletedHandler { result in
                            completion(result.status == .completed ? rendered : nil)
                        }
                        command.commit()
                    }
                }
            }
        }
    }

    func process(_ source: CVPixelBuffer, time: CMTime, layer: CAMetalLayer,
                 completion: @escaping @Sendable (RenderedDrawable?) -> Void) {
        queue.async {
            guard let render = self.render else {
                completion(nil)
                return
            }
            render(source, time, layer, completion)
        }
    }
}

@available(iOS 26, tvOS 26, *)
private final class UpscalingSession: @unchecked Sendable {
    let processor = VTFrameProcessor()
    private var verifiedOutput = false

    init(_ configuration: VTLowLatencySuperResolutionScalerConfiguration) throws {
        try processor.startSession(configuration: configuration)
    }
    deinit { processor.endSession() }

    /// An unwritten NV12 buffer displays green. Verify the first destination before exposing it.
    func acceptOutput(_ buffer: CVPixelBuffer) -> Bool {
        if verifiedOutput { return true }
        guard CVPixelBufferGetPlaneCount(buffer) == 2,
              CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return false }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let chroma = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)?.assumingMemoryBound(to: UInt8.self) else { return false }
        let stride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)
        let width = CVPixelBufferGetWidthOfPlane(buffer, 1)
        let height = CVPixelBufferGetHeightOfPlane(buffer, 1)
        verifiedOutput = [height / 4, height / 2, height * 3 / 4].contains { row in
            let middle = row * stride + (width / 2) * 2
            return chroma[middle] != 0 || chroma[middle + 1] != 0
        }
        return verifiedOutput
    }
}
#endif
#endif
