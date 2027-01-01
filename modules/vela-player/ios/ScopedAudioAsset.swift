// AVPlayer handles decoding, queueing and system audio. For authenticated progressive
// files, its public resource-loader delegate gets bytes from the same transport as video.
import AVFoundation
import Foundation
import ObjectiveC
import UniformTypeIdentifiers

final class ScopedAudioAsset: NSObject, AVAssetResourceLoaderDelegate {
    @MainActor private static var association: UInt8 = 0
    private let transport = ScopedMediaHTTP()
    private let queue = DispatchQueue(label: "app.ether.vela.audio-resource-loader")
    private let reader = DispatchQueue(label: "app.ether.vela.audio-resource-reader", qos: .userInitiated)
    private let url: URL
    private let access: VelaMediaAuth
    // Only the delegate queue reads or changes this map.
    private var active: [ObjectIdentifier: ScopedMediaRequest] = [:]

    private init(url: URL, access: VelaMediaAuth) {
        self.url = url
        self.access = access
    }

    deinit { active.values.forEach { $0.cancel() } }

    @MainActor static func make(url: URL, access: VelaMediaAuth?) -> AVURLAsset {
        guard let access, !access.headers(for: url).isEmpty,
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              !hasURLGrant(components) else {
            return AVURLAsset(url: url)
        }
        components.scheme = "vela-audio"
        guard let customURL = components.url else { return AVURLAsset(url: url) }
        let asset = AVURLAsset(url: customURL)
        let loader = ScopedAudioAsset(url: url, access: access)
        asset.resourceLoader.setDelegate(loader, queue: loader.queue)
        // AVAssetResourceLoader holds its delegate weakly.
        objc_setAssociatedObject(asset, &association, loader, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        return asset
    }

    /// The trusted audio controller also accepts adapter-minted query grants. AVPlayer can
    /// play those URLs directly, including HLS and transcodes that do not support byte ranges.
    private static func hasURLGrant(_ components: URLComponents) -> Bool {
        components.queryItems?.contains { item in
            guard item.value?.isEmpty == false else { return false }
            switch item.name.lowercased() {
            case "x-plex-token", "api_key", "apikey": return true
            default: return false
            }
        } ?? false
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader,
                        shouldWaitForLoadingOfRequestedResource loading: AVAssetResourceLoadingRequest) -> Bool {
        fetch(loading)
        return true
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel loading: AVAssetResourceLoadingRequest) {
        active.removeValue(forKey: ObjectIdentifier(loading))?.cancel()
    }

    private func fetch(_ loading: AVAssetResourceLoadingRequest, totalSize: Int64? = nil,
                       attempt: Int = 0, since: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        let id = ObjectIdentifier(loading)
        let data = loading.dataRequest
        let offset = data.map { max($0.requestedOffset, $0.currentOffset) } ?? 0
        let length: Int64
        if let data {
            let end = data.requestedOffset.addingReportingOverflow(Int64(data.requestedLength))
            guard data.requestedOffset >= 0, data.requestedLength >= 0, !end.overflow else {
                loading.finishLoading(with: URLError(.badURL))
                return
            }
            length = data.requestsAllDataToEndOfResource ? Int64.max - offset : max(0, end.partialValue - offset)
        } else {
            length = 1 // A content-information-only request needs the headers, not the whole file.
        }
        let remaining = min(length, totalSize.map { max(0, $0 - offset) } ?? length)
        guard remaining > 0 else { loading.finishLoading(); return }

        let operation = ScopedMediaRequest(url: url, access: access, offset: offset, count: Int(min(remaining, 1_048_576)))
        active[id] = operation
        let transport = transport
        reader.async { [weak self] in
            let result = Result { try operation.run(in: transport) }
            guard let self else { return }
            queue.async { [weak self] in
                guard let self, active.removeValue(forKey: id) === operation else { return }
                do {
                    let response = try result.get()
                    if let info = loading.contentInformationRequest {
                        info.contentType = response.http.mimeType.flatMap { UTType(mimeType: $0)?.identifier }
                            ?? UTType(filenameExtension: url.pathExtension)?.identifier
                        if let size = response.totalSize { info.contentLength = size }
                        info.isByteRangeAccessSupported = response.http.statusCode == 206
                    }
                    data?.respond(with: response.data)
                    if data == nil || response.data.isEmpty {
                        loading.finishLoading()
                    } else {
                        fetch(loading, totalSize: response.totalSize ?? totalSize)
                    }
                } catch {
                    guard !loading.isCancelled, transientMediaRead(error as NSError),
                          let wait = mediaCutWait(attempt: attempt, elapsed: ProcessInfo.processInfo.systemUptime - since) else {
                        loading.finishLoading(with: error)
                        return
                    }
                    queue.asyncAfter(deadline: .now() + wait) { [weak self] in
                        guard let self, !loading.isCancelled, !loading.isFinished else { return }
                        fetch(loading, totalSize: totalSize, attempt: attempt + 1, since: since)
                    }
                }
            }
        }
    }
}
