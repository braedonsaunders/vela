import SDWebImage
import SDWebImageSVGCoder
import UIKit

enum GuideReminderGlyph {
    static let size: CGFloat = 12
    static let advance: CGFloat = 17
    private static let images = NSCache<NSString, UIImage>()

    static func image(_ drawing: [String: Any]) -> UIImage? {
        guard let path = drawing["reminderIcon"] as? String, !path.isEmpty else { return nil }
        let key = path as NSString
        if let cached = images.object(forKey: key) { return cached }
        let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24">
          <path d="\(path)" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        """
        guard let decoded = SDImageSVGCoder.shared.decodedImage(with: Data(svg.utf8), options: nil) else { return nil }
        let template = decoded.withRenderingMode(.alwaysTemplate)
        images.setObject(template, forKey: key)
        return template
    }
}
