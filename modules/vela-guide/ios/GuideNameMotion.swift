import UIKit

/// One overflow layer per guide. Recycled rail cells retain their static, accessible captions.
final class GuideNameMotion {
    private weak var candidate: UILabel?
    private weak var original: UILabel?
    private var expectedText: String?
    private var delay: DispatchWorkItem?, finish: DispatchWorkItem?
    private var overlay: UIView?, caption: UILabel?, mask: CAGradientLayer?

    func rest(_ label: UILabel?) {
        guard let label, !label.isHidden, !UIAccessibility.isReduceMotionEnabled else { stop(); return }
        if candidate === label, expectedText == label.text,
           overlay?.superview == nil || overlay?.frame == label.frame { return }
        stop()
        candidate = label; expectedText = label.text
        let work = DispatchWorkItem { [weak self] in self?.start() }
        delay = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: work)
    }

    func stop() {
        guard candidate != nil || delay != nil || overlay?.superview != nil else { return }
        delay?.cancel(); delay = nil
        clear()
        candidate = nil; expectedText = nil
    }

    private func clear() {
        finish?.cancel(); finish = nil
        caption?.layer.removeAllAnimations()
        overlay?.removeFromSuperview()
        original?.alpha = 1
        original = nil
    }

    private func start() {
        delay = nil
        guard let label = candidate, let host = label.superview, let text = label.text, text == expectedText,
              label.window != nil, !label.isHidden, !UIAccessibility.isReduceMotionEnabled else { return }
        let frame = label.frame
        guard frame.width > 0, frame.height > 0 else { return }
        let font = label.font ?? .systemFont(ofSize: 14)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byWordWrapping
        let measuredCaption = NSAttributedString(string: text, attributes: [.font: font, .paragraphStyle: paragraph])
        if label.numberOfLines > 1 {
            let required = measuredCaption.boundingRect(with: CGSize(width: frame.width, height: .greatestFiniteMagnitude),
                                                options: [.usesLineFragmentOrigin], context: nil).height
            guard required > ceil(font.lineHeight * CGFloat(label.numberOfLines)) else { return }
        }
        let width = measuredCaption.size().width
        let overflow = width - frame.width
        guard overflow > 0 else { return }

        let window = overlay ?? UIView()
        let full = caption ?? UILabel()
        let gradient = mask ?? CAGradientLayer()
        if overlay == nil {
            window.clipsToBounds = true
            window.isUserInteractionEnabled = false
            window.accessibilityElementsHidden = true
            window.addSubview(full)
            gradient.startPoint = CGPoint(x: 0, y: 0.5)
            gradient.endPoint = CGPoint(x: 1, y: 0.5)
            gradient.colors = [UIColor.clear.cgColor, UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
            window.layer.mask = gradient
            overlay = window; caption = full; mask = gradient
        }
        window.frame = frame
        let edge = Double(min(0.25, 8 / frame.width))
        gradient.frame = window.bounds
        gradient.locations = [0, NSNumber(value: edge), NSNumber(value: 1 - edge), 1]
        full.font = label.font
        full.textColor = label.textColor
        full.text = text
        full.textAlignment = .natural
        let rtl = NSParagraphStyle.defaultWritingDirection(forLanguage: nil) == .rightToLeft
            || label.textAlignment == .right
        full.frame = CGRect(x: rtl ? -overflow : 0, y: 0, width: width, height: frame.height)
        host.addSubview(window)
        original = label
        label.alpha = 0

        let travel = max(0.75, Double(overflow / 32))
        let pause = 0.85, total = travel * 2 + pause
        let shift = rtl ? overflow : -overflow
        let animation = CAKeyframeAnimation(keyPath: "transform.translation.x")
        animation.values = [0, shift, shift, 0]
        animation.keyTimes = [0, NSNumber(value: travel / total), NSNumber(value: (travel + pause) / total), 1]
        let ease = CAMediaTimingFunction(controlPoints: 0.35, 0, 0.65, 1)
        animation.timingFunctions = [ease, CAMediaTimingFunction(name: .linear), ease]
        animation.duration = total
        full.layer.add(animation, forKey: "guideName")
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.clear()
            // The name stays chosen: show it once more after a rest (GUIDE_NAME_AGAIN).
            let again = DispatchWorkItem { [weak self] in self?.start() }
            self.delay = again
            DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: again)
        }
        finish = work
        DispatchQueue.main.asyncAfter(deadline: .now() + total, execute: work)
    }
}
