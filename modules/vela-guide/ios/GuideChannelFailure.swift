import UIKit

struct GuideChannelFailure {
    let label: String, sign: String
    let fill: UIColor, ink: UIColor
    let size: CGFloat, inset: CGFloat

    static func decode(_ value: Any?) -> [String: Self] {
        (value as? [String: [String: Any]] ?? [:]).compactMapValues { raw in
            guard let label = raw["label"] as? String, let sign = raw["sign"] as? String else { return nil }
            return Self(label: label, sign: sign, fill: guideColour(raw["fill"]), ink: guideColour(raw["ink"]),
                        size: CGFloat((raw["size"] as? NSNumber)?.doubleValue ?? 12),
                        inset: CGFloat((raw["inset"] as? NSNumber)?.doubleValue ?? 3))
        }
    }
}

final class GuideFailureBadge: UILabel {
    func show(_ status: GuideChannelFailure?, in bounds: CGRect) {
        configure(status, words: false, font: .systemFont(ofSize: 9, weight: .heavy))
        guard let status else { return }
        frame = CGRect(x: bounds.minX + status.inset, y: bounds.minY + status.inset,
                       width: status.size, height: status.size)
    }

    func configure(_ status: GuideChannelFailure?, words: Bool, font: UIFont) {
        isHidden = status == nil
        guard let status else { return }
        isAccessibilityElement = false
        text = words ? "\(status.sign) \(status.label)" : status.sign
        self.font = font
        textAlignment = .center
        backgroundColor = status.fill
        textColor = status.ink
        layer.borderColor = status.ink.cgColor
        layer.borderWidth = words ? 0 : 1
        layer.cornerRadius = words ? 5 : status.size / 2
        clipsToBounds = true
    }
}
