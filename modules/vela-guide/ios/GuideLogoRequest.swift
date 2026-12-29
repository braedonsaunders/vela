import UIKit
import SDWebImage
import SDWebImageSVGCoder

/// Keep one size-specific request per recycled image view. Expo Image and the
/// guide both use SDWebImage decoders, including the SVG coder.
final class GuideLogoRequest {
    private weak var image: UIImageView?
    private var task: SDWebImageCombinedOperation?
    private var identity: String?
    private static let registerSVG: Void = { SDImageCodersManager.shared.addCoder(SDImageSVGCoder.shared) }()

    init(_ image: UIImageView) {
        _ = Self.registerSVG
        self.image = image
    }

    deinit { task?.cancel() }

    func cancel() {
        task?.cancel()
        task = nil
        if image?.image == nil { identity = nil }
    }

    func show(_ channel: [String: Any], size: CGSize, scale: CGFloat) {
        let id = channel["id"] as? String ?? "", uri = channel["logo"] as? String ?? ""
        let width = max(1, ceil(size.width * scale)), height = max(1, ceil(size.height * scale))
        let source = channel["logoKey"] as? String ?? "\(id.utf8.count):\(id)\(uri)"
        let key = "\(source)|\(width)x\(height)"
        guard key != identity else { return }
        cancel()
        identity = key
        image?.image = nil
        guard !uri.isEmpty, let url = URL(string: uri) else { return }
        task = SDWebImageManager.shared.loadImage(with: url, options: [.scaleDownLargeImages], context: [
            .imageThumbnailPixelSize: NSValue(cgSize: CGSize(width: width, height: height))
        ], progress: nil) { [weak self] picture, _, _, _, finished, _ in
            guard finished, let picture else { return }
            DispatchQueue.main.async {
                guard let self, self.identity == key else { return }
                self.image?.image = picture
            }
        }
    }
}
