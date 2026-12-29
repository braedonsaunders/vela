import UIKit

/// One transparent image per guide appearance, shared by the recycled logo tiles.
final class GuideLogoStar {
    private static var cached: (spec: NSDictionary, accent: UIColor, star: GuideLogoStar)?
    let side: CGFloat, inset: CGFloat
    let image: CGImage?

    static func artwork(_ value: Any?, accent: UIColor) -> GuideLogoStar? {
        guard let spec = value as? NSDictionary else { return nil }
        if let cached, cached.spec == spec, cached.accent == accent { return cached.star }
        guard let star = GuideLogoStar(spec, accent: accent) else { return nil }
        cached = (spec, accent, star)
        return star
    }

    private init?(_ spec: NSDictionary, accent: UIColor) {
        guard let size = spec["size"] as? NSNumber, let inset = spec["inset"] as? NSNumber,
              let stroke = spec["stroke"] as? NSNumber, let points = spec["points"] as? [NSNumber],
              size.doubleValue > 0, points.count >= 6, points.count.isMultiple(of: 2) else { return nil }
        let side = CGFloat(size.doubleValue)
        self.side = side
        self.inset = CGFloat(inset.doubleValue)
        let path = CGMutablePath()
        path.move(to: CGPoint(x: points[0].doubleValue, y: points[1].doubleValue))
        for index in stride(from: 2, to: points.count, by: 2) {
            path.addLine(to: CGPoint(x: points[index].doubleValue, y: points[index + 1].doubleValue))
        }
        path.closeSubpath()
        image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { renderer in
            let context = renderer.cgContext
            context.setStrokeColor(guideColour(spec["edge"]).cgColor)
            context.setLineWidth(CGFloat(stroke.doubleValue))
            context.setLineJoin(.round)
            context.addPath(path)
            context.strokePath()
            context.setFillColor(accent.cgColor)
            context.addPath(path)
            context.fillPath()
        }.cgImage
    }
}

final class GuideLogoStarLayer: CALayer {
    private var artwork: GuideLogoStar?

    override func action(forKey event: String) -> CAAction? { nil }

    func show(_ star: GuideLogoStar?, in bounds: CGRect) {
        if artwork !== star {
            artwork = star
            contents = star?.image
        }
        guard let star else { return }
        let box = CGRect(x: bounds.maxX - star.inset - star.side, y: bounds.minY + star.inset,
                         width: star.side, height: star.side)
        if frame != box { frame = box }
    }
}
