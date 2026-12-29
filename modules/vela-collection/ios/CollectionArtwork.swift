import ImageIO
import os
import SDWebImage
import SDWebImageSVGCoder
import UIKit

final class CollectionArtwork {
    static let shared = CollectionArtwork()
    private static let maxEncodedBytes = 12 * 1024 * 1024
    private final class Key: NSObject {
        let artwork: CollectionPaint.Artwork
        init(_ artwork: CollectionPaint.Artwork) { self.artwork = artwork }
        override var hash: Int { artwork.hashValue }
        override func isEqual(_ object: Any?) -> Bool { (object as? Key)?.artwork == artwork }
    }
    private let cache = NSCache<Key, CGImage>()
    private let previews = CollectionArtwork.decodeQueue("preview", workers: 3, qos: .userInitiated)
    private let fullImages = CollectionArtwork.decodeQueue("full", workers: 1, qos: .utility)
    private static let log = Logger(subsystem: "app.ether.vela", category: "collection-artwork")

    private static func decodeQueue(_ name: String, workers: Int, qos: QualityOfService) -> OperationQueue {
        let queue = OperationQueue()
        queue.name = "app.ether.vela.collection.artwork." + name
        queue.maxConcurrentOperationCount = workers
        queue.qualityOfService = qos
        return queue
    }

    static func mark(_ phase: String, _ artwork: CollectionPaint.Artwork, preview: Bool) {
        let stage = preview ? "preview" : "full"
        log.notice("Vela poster \(stage, privacy: .public) \(phase, privacy: .public) key=\(artwork.hashValue, privacy: .public) t=\(CACurrentMediaTime(), privacy: .public)")
    }

    private final class Flight {
        let id = UUID()
        var task: URLSessionDownloadTask?
        var completions: [UUID: (CGImage?) -> Void] = [:]
        let lifetime = Operation()
        let preview: Bool
        let diagnostics: Bool
        var started = false
        var speculative = false

        init(preview: Bool, diagnostics: Bool) {
            self.preview = preview
            self.diagnostics = diagnostics
        }
    }

    final class Request {
        private let cancel: () -> Void
        init(cancel: @escaping () -> Void) { self.cancel = cancel }
        deinit { cancel() }
    }

    #if os(iOS)
    /// Prepare the image keys for a grid card without rasterizing its text,
    /// borders or placeholder. The displayed card joins the same requests.
    final class Warmup {
        private static let queue: OperationQueue = {
            let queue = OperationQueue()
            queue.maxConcurrentOperationCount = 1
            queue.qualityOfService = .utility
            return queue
        }()
        private let work = BlockOperation()
        private var requests: [Request] = []

        init(card: CollectionCard, paint: CollectionPaint, diagnostics: Bool) {
            work.addExecutionBlock { [weak self] in
                guard self != nil else { return }
                let sources = paint.scene(card.rest, in: paint.size).artwork
                DispatchQueue.main.async { [weak self] in
                    self?.requests = sources.compactMap {
                        CollectionArtwork.shared.load($0.preview ?? $0, speculative: true, preview: true, diagnostics: diagnostics) { _ in }
                    }
                }
            }
            Self.queue.addOperation(work)
        }

        deinit { work.cancel() }
    }
    #endif

    private var inFlight: [CollectionPaint.Artwork: Flight] = [:]
    private var waiting: [CollectionPaint.Artwork] = []
    private var speculativeCount = 0
    private var drainQueued = false

    private init() { cache.totalCostLimit = 64 * 1024 * 1024 }

    func cached(_ artwork: CollectionPaint.Artwork) -> CGImage? { cache.object(forKey: Key(artwork)) }

    // Each visible or prefetched cell owns its subscription. A recycled cell releases
    // its requests, and the last subscriber cancels network work for that artwork.
    func load(_ artwork: CollectionPaint.Artwork, speculative: Bool = false, preview: Bool = false,
              diagnostics: Bool = false, completion: @escaping (CGImage?) -> Void) -> Request? {
        if let image = cached(artwork) { completion(image); return nil }
        guard let url = artwork.url else { completion(nil); return nil }
        let subscriber = UUID()
        let flight: Flight
        if let existing = inFlight[artwork] {
            flight = existing
        } else {
            flight = Flight(preview: preview, diagnostics: diagnostics)
            inFlight[artwork] = flight
            if speculative { waiting.append(artwork) }
        }
        flight.completions[subscriber] = completion
        if !speculative && !flight.started {
            waiting.removeAll { $0 == artwork }
            start(flight, artwork: artwork, url: url)
        } else if !speculative {
            flight.task?.priority = URLSessionTask.highPriority
        }
        drainLookahead()
        let id = flight.id
        return Request { [weak self] in
            DispatchQueue.main.async {
                guard let self, let active = self.inFlight[artwork], active.id == id else { return }
                active.completions[subscriber] = nil
                if active.completions.isEmpty {
                    self.retire(artwork, flight: active)
                    active.lifetime.cancel()
                    active.task?.cancel()
                    self.scheduleDrain()
                }
            }
        }
    }

    private func scheduleDrain() {
        guard !drainQueued else { return }
        drainQueued = true
        DispatchQueue.main.async {
            self.drainQueued = false
            self.drainLookahead()
        }
    }

    private func drainLookahead() {
        // Leave room for newly visible cards even when a fling changes direction.
        while speculativeCount < 8, !waiting.isEmpty {
            let artwork = waiting.removeFirst()
            guard let flight = inFlight[artwork], !flight.started, let url = artwork.url else { continue }
            flight.speculative = true
            speculativeCount += 1
            start(flight, artwork: artwork, url: url)
        }
    }

    private func retire(_ artwork: CollectionPaint.Artwork, flight: Flight) {
        inFlight[artwork] = nil
        if flight.speculative { speculativeCount -= 1 }
        if !flight.started { waiting.removeAll { $0 == artwork } }
    }

    private func start(_ flight: Flight, artwork: CollectionPaint.Artwork, url: URL) {
        flight.started = true
        let id = flight.id
        let finish: (CGImage?) -> Void = { image in
            if let image { self.cache.setObject(image, forKey: Key(artwork), cost: image.bytesPerRow * image.height) }
            DispatchQueue.main.async {
                guard let active = self.inFlight[artwork], active.id == id else { return }
                self.retire(artwork, flight: active)
                active.completions.values.forEach { $0(image) }
                self.scheduleDrain()
            }
        }
        let lifetime = flight.lifetime
        let preview = flight.preview
        let diagnostics = flight.diagnostics
        let queue = preview ? previews : fullImages
        let decodeImage: (@escaping () -> CGImage?, URL?) -> Void = { read, temporaryFile in
            queue.addOperation {
                defer { if let temporaryFile { try? FileManager.default.removeItem(at: temporaryFile) } }
                guard !lifetime.isCancelled else { return }
                let image = read()
                guard !lifetime.isCancelled else { return }
                if diagnostics { Self.mark(image == nil ? "decode-failed" : "decoded", artwork, preview: preview) }
                finish(image)
            }
        }
        if diagnostics { Self.mark("request", artwork, preview: preview) }
        if url.isFileURL {
            decodeImage({ Self.decodeFile(url, artwork) }, nil)
        } else if url.scheme == "data" && url.absoluteString.utf8.count <= Self.maxEncodedBytes {
            decodeImage({ (try? Data(contentsOf: url)).flatMap { Self.decode($0, artwork) } }, nil)
        } else if url.scheme == "http" || url.scheme == "https" {
            var request = URLRequest(url: url)
            artwork.headers.forEach { request.setValue($0.value, forHTTPHeaderField: $0.key) }
            let network = collectionSignposts.beginInterval("Download artwork", id: collectionSignposts.makeSignpostID())
            let task = URLSession.shared.downloadTask(with: request) { file, response, _ in
                collectionSignposts.endInterval("Download artwork", network)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard !lifetime.isCancelled, let file, (200..<300).contains(status) else { finish(nil); return }
                if diagnostics { Self.mark("bytes-complete", artwork, preview: preview) }
                // Take ownership before returning to URLSession. Never hold its callback queue while decoding.
                let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("vela-art-" + id.uuidString)
                do { try FileManager.default.moveItem(at: file, to: temporary) }
                catch { finish(nil); return }
                decodeImage({ Self.decodeFile(temporary, artwork) }, temporary)
            }
            flight.task = task
            task.priority = preview ? (flight.speculative ? URLSessionTask.defaultPriority : URLSessionTask.highPriority)
                : (flight.speculative ? URLSessionTask.lowPriority : URLSessionTask.defaultPriority)
            task.resume()
        } else {
            finish(nil)
        }
    }

    private static func decodeFile(_ file: URL, _ artwork: CollectionPaint.Artwork) -> CGImage? {
        let interval = collectionSignposts.beginInterval("Decode artwork file", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Decode artwork file", interval) }
        if let source = CGImageSourceCreateWithURL(file as CFURL, nil), let image = thumbnail(source, artwork) {
            return image
        }
        // The SVG coder takes bytes. Keep that fallback bounded even for a
        // chunked download whose size was unknown until it reached disk.
        guard let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              (1...maxEncodedBytes).contains(size),
              let data = try? Data(contentsOf: file, options: .mappedIfSafe),
              SDImageSVGCoder.shared.canDecode(from: data) else { return nil }
        return svg(data, pixels: CGSize(width: artwork.width, height: artwork.height))
    }

    static func svg(_ data: Data, pixels: CGSize) -> CGImage? {
        SDImageSVGCoder.shared.decodedImage(with: data, options: [
            .decodeThumbnailPixelSize: NSValue(cgSize: pixels),
        ])?.cgImage
    }

    private static func decode(_ data: Data, _ artwork: CollectionPaint.Artwork) -> CGImage? {
        let interval = collectionSignposts.beginInterval("Decode artwork", id: collectionSignposts.makeSignpostID())
        defer { collectionSignposts.endInterval("Decode artwork", interval) }
        let target = CGSize(width: artwork.width, height: artwork.height)
        if SDImageSVGCoder.shared.canDecode(from: data) { return svg(data, pixels: target) }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return thumbnail(source, artwork)
    }

    private static func thumbnail(_ source: CGImageSource, _ artwork: CollectionPaint.Artwork) -> CGImage? {
        let target = CGSize(width: artwork.width, height: artwork.height)
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
              width > 0, height > 0 else { return nil }
        let rotated = ((properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1) >= 5
        let targetWidth = rotated ? target.height : target.width
        let targetHeight = rotated ? target.width : target.height
        let sx = targetWidth / width, sy = targetHeight / height
        let ratio = artwork.fit == "cover" ? max(sx, sy) : min(sx, sy)
        let pixels = min(4096, max(1, ceil(max(width, height) * min(1, ratio))))
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ] as CFDictionary)
    }
}
