import UIKit

struct GuideChannelFailure: Equatable {
    let label: String, text: String, sign: String
    let fill: UIColor, ink: UIColor, railInk: UIColor, railOnInk: UIColor
    let minSize: CGFloat, tileFraction: CGFloat, inset: CGFloat
    let pillSize: CGFloat, pillWeight: Int, pillPaddingX: CGFloat, pillPaddingY: CGFloat, pillRadius: CGFloat

    static func decode(_ value: Any?) -> [String: Self] {
        func dimension(_ value: Any?, _ fallback: CGFloat) -> CGFloat {
            guard let number = (value as? NSNumber)?.doubleValue, number.isFinite else { return fallback }
            return CGFloat(number)
        }
        return (value as? [String: [String: Any]] ?? [:]).compactMapValues { raw in
            guard let label = raw["label"] as? String, let sign = raw["sign"] as? String else { return nil }
            let pill = raw["pill"] as? [String: Any] ?? [:]
            return Self(label: label, text: raw["text"] as? String ?? "\(sign) \(label)", sign: sign,
                        fill: guideColour(raw["fill"]), ink: guideColour(raw["ink"]),
                        railInk: guideColour(raw["railInk"] ?? raw["fill"]), railOnInk: guideColour(raw["railOnInk"] ?? raw["fill"]),
                        minSize: dimension(raw["minSize"], 12), tileFraction: dimension(raw["tileFraction"], 1.0 / 3),
                        inset: dimension(raw["inset"], 3), pillSize: dimension(pill["size"], 9),
                        pillWeight: (pill["weight"] as? NSNumber)?.intValue ?? 750,
                        pillPaddingX: dimension(pill["paddingX"], 7), pillPaddingY: dimension(pill["paddingY"], 2),
                        pillRadius: dimension(pill["radius"], 6))
        }
    }
}

final class GuideFailureBadge: UILabel {
    private var shownSign: GuideChannelFailure?
    private var signSize: CGFloat = 0

    func show(_ status: GuideChannelFailure?, in bounds: CGRect) {
        if isHidden != (status == nil) { isHidden = status == nil }
        guard let status else { return }
        let size = max(status.minSize, bounds.height * status.tileFraction)
        if shownSign != status || signSize != size {
            shownSign = status; signSize = size
            configure(status, words: false, font: .systemFont(ofSize: size * 0.75, weight: .heavy))
            layer.cornerRadius = size / 2
        }
        frame = CGRect(x: bounds.minX + status.inset, y: bounds.minY + status.inset,
                       width: size, height: size)
    }

    func configure(_ status: GuideChannelFailure?, words: Bool, font: UIFont) {
        isHidden = status == nil
        guard let status else { return }
        isAccessibilityElement = false
        text = words ? status.text : status.sign
        self.font = font
        textAlignment = .center
        backgroundColor = status.fill
        textColor = status.ink
        layer.borderColor = status.ink.cgColor
        layer.borderWidth = words ? 0 : 1
        if words { layer.cornerRadius = status.pillRadius }
        clipsToBounds = true
    }
}
