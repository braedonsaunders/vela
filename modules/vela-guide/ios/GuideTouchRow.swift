#if os(iOS)
import UIKit

func guideNumber(_ value: Any?, _ fallback: CGFloat) -> CGFloat {
    guard let number = (value as? NSNumber)?.doubleValue, number.isFinite else { return fallback }
    return CGFloat(number)
}

func guideX(_ x: CGFloat, _ width: CGFloat, _ container: CGFloat, _ rtl: Bool) -> CGFloat {
    rtl ? container - x - width : x
}

struct GuideChannelIdentity {
    let logoWidth: CGFloat, logoHeight: CGFloat, inset: CGFloat, gap: CGFloat

    init(_ raw: [String: Any]) {
        logoWidth = guideNumber(raw["logoWidth"], 58); logoHeight = guideNumber(raw["logoHeight"], 36)
        inset = guideNumber(raw["inset"], 12); gap = guideNumber(raw["gap"], 8)
    }

}

struct GuideTouchStyle {
    let appearance: NSDictionary
    private let colours: [String: UIColor]
    private let fonts: [String: String], labels: [String: String]
    private let fontScale: CGFloat
    let nowList: Bool, small: Bool, phone: Bool, reduceMotion: Bool
    let ruler: CGFloat, bottom: CGFloat, controlRadius: CGFloat, leading: CGFloat, trailing: CGFloat, reserve: CGFloat
    let groupSwipe: Bool, fixedPreview: Bool, compactRows: Bool, landscapeRows: Bool, topInToolbar: Bool, compactHeader: Bool
    let landscapeCell: [String: Any]?
    let tapLabels: [String: String]
    let identity: GuideChannelIdentity?
    let logoStar: GuideLogoStar?
    let favouriteLabel: String
    let channelFailures: [String: GuideChannelFailure]

    init(_ raw: [String: Any] = [:], chrome: [String: Any] = [:], star: Any? = nil, favouriteLabel: String = "", failures: Any? = nil) {
        let palette = chrome.merging(raw["colours"] as? [String: Any] ?? [:], uniquingKeysWith: { _, touch in touch })
        let skinColours = palette.mapValues(guideColour)
        colours = skinColours
        logoStar = GuideLogoStar.artwork(star, accent: skinColours["accent"] ?? .clear)
        self.favouriteLabel = favouriteLabel
        channelFailures = GuideChannelFailure.decode(failures)
        fonts = raw["fonts"] as? [String: String] ?? [:]
        labels = raw["labels"] as? [String: String] ?? [:]
        fontScale = guideNumber(raw["fontScale"], 1)
        nowList = raw["nowList"] as? Bool ?? false
        small = raw["small"] as? Bool ?? false; phone = raw["phone"] as? Bool ?? false
        reduceMotion = raw["reduceMotion"] as? Bool ?? false
        ruler = guideNumber(raw["ruler"], 44); bottom = guideNumber(raw["bottom"], 0)
        leading = guideNumber(raw["leading"], 0); trailing = guideNumber(raw["trailing"], 0)
        reserve = guideNumber(raw["reserve"], 0)
        groupSwipe = raw["groupSwipe"] as? Bool == true
        fixedPreview = raw["fixedPreview"] as? Bool == true
        compactRows = raw["compactRows"] as? Bool == true
        landscapeRows = raw["landscapeRows"] as? Bool == true
        landscapeCell = raw["landscapeCell"] as? [String: Any]
        topInToolbar = raw["topInToolbar"] as? Bool == true
        compactHeader = raw["compactHeader"] as? Bool == true
        let identityData = raw["identity"] as? [String: Any]
        identity = identityData.map(GuideChannelIdentity.init)
        tapLabels = raw["activation"] as? [String: String] ?? [:]
        controlRadius = guideNumber(raw["controlRadius"], 12)
        appearance = ["colours": palette, "fonts": fonts, "scale": fontScale, "now": nowList, "small": small, "phone": phone, "compactRows": compactRows, "landscapeRows": landscapeRows, "landscapeCell": landscapeCell ?? [:], "identity": identityData ?? [:], "logoStar": star ?? NSNull(), "favouriteLabel": favouriteLabel, "channelFailures": failures ?? NSNull()]
    }

    func tapAction(_ channel: String) -> String? {
        tapLabels[tapLabels["playing"] == channel ? "watch" : "preview"]
    }

    func nowHeight(_ facts: [String: Any]) -> CGFloat {
        let header = font(12, 600).lineHeight
        let title = font(16, 640).lineHeight
        let remaining = (facts["remaining"] as? String)?.isEmpty == false ? header + 4 : 0
        let next = (facts["next"] as? String)?.isEmpty == false ? header + 4 : 0
        return ceil(24 + max(48, header + title + 4 + remaining + next))
    }

    func colour(_ key: String) -> UIColor { colours[key] ?? .clear }
    func label(_ key: String) -> String { labels[key] ?? "" }
    func font(_ size: CGFloat, _ weight: Int = 400) -> UIFont {
        guideFont(fonts[String(weight)], size: NSNumber(value: Double(size * fontScale)), weight: String(Int((Double(weight) / 100).rounded()) * 100))
    }
}

final class GuideTouchTick: UIView {
    let label = UILabel()
    private let mark = UIView()
    private var styleVersion = -1, hour = false
    override init(frame: CGRect) {
        super.init(frame: frame)
        addSubview(mark); addSubview(label)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

    func update(_ text: String?, hour: Bool, style: GuideTouchStyle, version: Int, rtl: Bool) {
        if label.text != text { label.text = text }
        if styleVersion != version || self.hour != hour {
            styleVersion = version; self.hour = hour
            label.font = style.font(12, hour ? 650 : 500)
            label.textColor = style.colour(hour ? "ink" : "quiet")
            mark.backgroundColor = style.colour(hour ? "edgeStrong" : "edge")
        }
        label.textAlignment = rtl ? .right : .left
        let markerHeight: CGFloat = hour ? 10 : 6
        mark.frame = CGRect(x: guideX(0, 1, bounds.width, rtl), y: bounds.height - markerHeight, width: 1, height: markerHeight)
        label.frame = CGRect(x: guideX(10, 82, bounds.width, rtl), y: 0, width: 82, height: bounds.height)
    }
}

private final class GuideTouchLogo: UIView {
    let image = UIImageView(), initials = UILabel()
    private let star = GuideLogoStarLayer(), failure = GuideFailureBadge()
    private lazy var request = GuideLogoRequest(image)
    private var name = ""

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        layer.borderWidth = 1
        image.contentMode = .scaleAspectFit
        initials.textAlignment = .center
        addSubview(image); addSubview(initials)
        star.zPosition = 1
        layer.addSublayer(star)
        addSubview(failure)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }
    func cancel() { request.cancel() }

    func showFailure(_ status: GuideChannelFailure?) { failure.show(status, in: bounds) }

    func show(_ channel: [String: Any], style: GuideTouchStyle, now: Bool, starred: Bool) {
        star.show(starred ? style.logoStar : nil, in: bounds)
        showFailure(style.channelFailures[channel["failing"] as? String ?? ""])
        let uri = channel["logo"] as? String ?? ""
        backgroundColor = style.colour("logo"); layer.borderColor = style.colour("separator").cgColor
        layer.cornerRadius = now ? 10 : 8
        initials.font = style.font(now ? 15 : 13, 750); initials.textColor = style.colour("secondary")
        image.frame = bounds.insetBy(dx: 6, dy: 6); initials.frame = bounds.insetBy(dx: 6, dy: 6)
        let nextName = uri.isEmpty ? (channel["name"] as? String ?? "") : ""
        if name != nextName { name = nextName; initials.text = String(name.prefix(2)).uppercased() }
        request.show(channel, size: image.bounds.size, scale: window?.screen.scale ?? traitCollection.displayScale)
    }
}

private class GuideTouchButton: UIView {
    var activate: (() -> Void)?
    override func accessibilityActivate() -> Bool {
        guard let activate else { return false }
        activate()
        return true
    }
}

private final class GuideTouchChannel: GuideTouchButton {
    private let logo = GuideTouchLogo(), number = UILabel()
    private var starred = false
    let name = UILabel()
    private let subtitle = UILabel(), remaining = UILabel(), upcoming = UILabel(), failure = GuideFailureBadge()
    private let track = UIView(), fill = UIView(), separator = UIView()
    private var style = GuideTouchStyle()
    private var channel: [String: Any] = [:]
    private var status: GuideChannelFailure?
    private var progress: CGFloat = 0
    private var now = false, rtl = false, active = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        [logo, number, name, subtitle, remaining, upcoming, track, separator, failure].forEach(addSubview)
        track.addSubview(fill); track.clipsToBounds = true; track.layer.cornerRadius = 1
        clipsToBounds = true; isAccessibilityElement = true; accessibilityTraits = .button
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

    func cancel() { logo.cancel() }

    func configure(_ channel: [String: Any], facts: [String: Any]?, style: GuideTouchStyle, now: Bool, rtl: Bool, watch: @escaping () -> Void) {
        self.channel = channel; self.style = style; self.now = now; self.rtl = rtl
        activate = watch
        let channelName = channel["name"] as? String
        let channelNumber = channel["number"] as? String ?? ""
        let spokenChannel = channelNumber.isEmpty ? channelName : [channelNumber, channelName ?? ""].joined(separator: ", ")
        let action = (channel["id"] as? String).flatMap(style.tapAction)
        starred = (facts?["favourite"] as? Bool ?? channel["favourite"] as? Bool) == true
        let status = style.channelFailures[channel["failing"] as? String ?? ""]
        self.status = status
        if now, let status {
            failure.configure(status, words: true, font: style.font(status.pillSize, status.pillWeight))
        } else { failure.isHidden = true }
        accessibilityLabel = [spokenChannel, action, starred ? style.favouriteLabel : nil, status?.label]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
        accessibilityIdentifier = channel["id"].map { "guide-rail-\($0)" }
        accessibilityValue = now ? [facts?["now"], facts?["remaining"], facts?["next"]]
            .compactMap { $0 as? String }.filter { !$0.isEmpty }.joined(separator: ", ") : nil
        number.text = channel["number"] as? String
        number.font = style.font(now ? 12 : style.phone ? 11 : 12, style.phone ? 650 : style.small && !now ? 700 : 400)
        number.textColor = style.colour(style.phone ? "secondary" : style.small && !now ? "ink" : "quiet")
        number.textAlignment = style.phone && !now ? .center : (now != rtl ? .left : .right)
        name.text = channel["name"] as? String
        name.font = style.font(now && style.compactRows && style.identity != nil ? 11 : now ? 12 : 14, now ? 600 : 620); name.textColor = style.colour(now ? "secondary" : "ink")
        name.numberOfLines = style.landscapeRows || now && !style.compactRows ? 1 : 2; name.textAlignment = rtl ? .right : .left
        subtitle.text = (now ? nil : status?.label) ?? facts?[now ? "now" : "group"] as? String
        subtitle.adjustsFontSizeToFitWidth = !now && status != nil; subtitle.minimumScaleFactor = 0.75
        let airing = facts?["airing"] as? Bool == true
        subtitle.font = style.font(now && style.compactRows && style.identity != nil ? 13 : now ? 16 : 12, now ? (airing ? 640 : 500) : 400)
        subtitle.textColor = style.colour(now && airing ? "ink" : "quiet"); subtitle.textAlignment = name.textAlignment
        remaining.text = facts?["remaining"] as? String
        upcoming.text = facts?["next"] as? String
        for label in [remaining, upcoming] { label.font = style.font(12); label.textColor = style.colour("quiet"); label.textAlignment = name.textAlignment }
        remaining.isHidden = !now || remaining.text?.isEmpty != false
        upcoming.isHidden = !now || upcoming.text?.isEmpty != false
        let supportingLine = (!style.small || style.identity != nil) && !style.landscapeRows
        track.isHidden = remaining.text?.isEmpty != false || (!now && (!supportingLine || status != nil))
        track.backgroundColor = style.colour("track"); fill.backgroundColor = style.colour("accent")
        progress = min(100, max(0, guideNumber(facts?["progress"], 0))) / 100
        subtitle.isHidden = !now && (!supportingLine || !track.isHidden)
        if now && style.identity != nil && !channelNumber.isEmpty {
            name.text = channelNumber + " · " + (channelName ?? "")
        }
        name.isHidden = false
        separator.backgroundColor = style.colour("separator")
        setNeedsLayout()
    }

    func highlighted(_ highlighted: Bool, pointer: Bool) {
        if active != highlighted { active = highlighted; accessibilityTraits = highlighted ? [.button, .selected] : .button }
        let colour = style.colour(now ? (highlighted || pointer ? "cell" : "background") : (highlighted || pointer ? "railOn" : "rail"))
        if backgroundColor != colour { backgroundColor = colour }
        if !now, let status {
            let ink = highlighted || pointer ? status.railOnInk : status.railInk
            if subtitle.textColor != ink { subtitle.textColor = ink }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let w = bounds.width, h = bounds.height
        func box(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
            let width = max(0, width)
            return CGRect(x: guideX(x, width, w, rtl), y: y, width: width, height: height)
        }
        separator.frame = CGRect(x: 0, y: h - 1, width: w, height: 1)
        if let identity = style.identity {
            logo.frame = box(identity.inset, (h - identity.logoHeight) / 2, identity.logoWidth, identity.logoHeight)
            number.frame = .zero
            let x = identity.inset + identity.logoWidth + identity.gap
            let width = max(0, w - x - identity.inset)
            if style.landscapeRows {
                let nameHeight = ceil(name.font.lineHeight)
                name.frame = box(x, (h - nameHeight) / 2, width, nameHeight)
                subtitle.frame = .zero
                track.frame = .zero
                logo.show(channel, style: style, now: now, starred: starred)
                return
            }
            if !now, let first = name.text?.split(whereSeparator: \.isWhitespace).first {
                name.numberOfLines = (String(first) as NSString).size(withAttributes: [.font: name.font as Any]).width > width ? 1 : 2
            }
            let nameHeight = min(2 * name.font.lineHeight, name.sizeThatFits(CGSize(width: width, height: h)).height)
            if now {
                let title = subtitle.font.lineHeight
                let tail = remaining.isHidden || style.compactRows ? 0 : remaining.font.lineHeight + 4
                let upNext = upcoming.isHidden || style.compactRows ? 0 : upcoming.font.lineHeight + 4
                let header = min(nameHeight, max(name.font.lineHeight, h - title - 4))
                let y = max(0, (h - header - title - tail - upNext - 3) / 2)
                name.frame = box(x, y, width, header)
                subtitle.frame = box(x, name.frame.maxY + 3, width, title)
                let remainingWidth = min(width / 2, remaining.intrinsicContentSize.width)
                remaining.frame = box(x + width - remainingWidth, subtitle.frame.maxY + 4, remainingWidth, max(0, tail - 4))
                track.frame = tail > 0 ? box(x, subtitle.frame.maxY + 3 + tail / 2, width - remainingWidth - 8, 2) : .zero
                upcoming.frame = box(x, subtitle.frame.maxY + tail + 4, width, max(0, upNext - 4))
            } else {
                let y = max(0, (h - nameHeight - (track.isHidden ? 24 : 9)) / 2)
                name.frame = box(x, y, width, nameHeight)
                subtitle.frame = box(x, name.frame.maxY + 4, width, 20)
                track.frame = box(x, name.frame.maxY + 7, width, 2)
            }
        } else if now && style.compactRows {
            logo.frame = box(8, (h - 28) / 2, 48, 28)
            subtitle.frame = box(64, 0, w - 72, h)
            for view in [name, number, remaining, upcoming, track] { view.frame = .zero }
        } else if now {
            logo.frame = box(16, (h - 48) / 2, 76, 48)
            let x: CGFloat = 106, width = max(0, w - x - 16)
            let header = max(number.font.lineHeight, name.font.lineHeight)
            let title = subtitle.font.lineHeight
            let tail = remaining.isHidden ? 0 : remaining.font.lineHeight + 4
            let upNext = upcoming.isHidden ? 0 : upcoming.font.lineHeight + 4
            let y = max(4, (h - header - title - tail - upNext - 4) / 2)
            let numberWidth = min(width / 3, number.intrinsicContentSize.width)
            let nameWidth = max(0, width - numberWidth - 6)
            number.frame = box(x, y, numberWidth, header)
            name.frame = box(x + numberWidth + 6, y, nameWidth, header)
            subtitle.frame = box(x, y + header + 4, width, title)
            let remainingWidth = min(width / 2, remaining.intrinsicContentSize.width)
            remaining.frame = box(x + width - remainingWidth, subtitle.frame.maxY + 4, remainingWidth, max(0, tail - 4))
            track.frame = box(x, subtitle.frame.maxY + 3 + tail / 2, width - remainingWidth - 8, 2)
            upcoming.frame = box(x, subtitle.frame.maxY + tail + 4, width, max(0, upNext - 4))
        } else if style.small {
            let logoHeight = min(25, h * 0.42)
            number.frame = .zero
            let nameWidth = max(0, w - 10)
            name.numberOfLines = h - logoHeight - 2 >= 2 * name.font.lineHeight ? 2 : 1
            name.textAlignment = .center
            let nameHeight = min(CGFloat(name.numberOfLines) * name.font.lineHeight,
                                 name.sizeThatFits(CGSize(width: nameWidth, height: h)).height)
            let top = max(0, (h - logoHeight - 2 - nameHeight) / 2)
            logo.frame = box((w - 64) / 2, top, 64, logoHeight)
            name.frame = box(5, top + logoHeight + 2, nameWidth, nameHeight)
        } else {
            logo.frame = box(70, (h - 36) / 2, 58, 36)
            number.frame = box(16, 0, 42, h)
            let x: CGFloat = 140, width = max(0, w - x - 14)
            let nameHeight = min(2 * name.font.lineHeight, name.sizeThatFits(CGSize(width: width, height: h)).height)
            let y = max(0, (h - nameHeight - (track.isHidden ? 24 : 9)) / 2)
            name.frame = box(x, y, width, nameHeight)
            subtitle.frame = box(x, name.frame.maxY + 4, width, 20)
            track.frame = box(x, name.frame.maxY + 7, width, 2)
        }
        if now, let status, !failure.isHidden {
            let title = subtitle.frame
            let width = min(ceil(failure.intrinsicContentSize.width) + status.pillPaddingX * 2, title.width * 0.58)
            let height = ceil(failure.font.lineHeight) + status.pillPaddingY * 2
            let titleWidth = max(0, title.width - width - 6)
            failure.frame = CGRect(x: rtl ? title.minX : title.maxX - width,
                                   y: title.midY - height / 2, width: width, height: height)
            subtitle.frame = CGRect(x: rtl ? title.maxX - titleWidth : title.minX,
                                    y: title.minY, width: titleWidth, height: title.height)
        }
        let width = track.bounds.width * progress
        fill.frame = CGRect(x: guideX(0, width, track.bounds.width, rtl), y: 0, width: width, height: 2)
        logo.show(channel, style: style, now: now, starred: starred)
    }
}

struct GuideTouchCell {
    let id: String, x: CGFloat, width: CGFloat, elapsed: CGFloat
    let title: String, detail: String, label: String, tone: UIColor
    let name: String, startLabel: String, endLabel: String
    let airing: Bool, ended: Bool, replay: Bool, recording: String?, reminder: Bool

    init(_ raw: [String: Any]) {
        id = raw["id"] as? String ?? ""; x = guideNumber(raw["x"], 0); width = guideNumber(raw["width"], 2)
        elapsed = guideNumber(raw["elapsed"], 0)
        title = raw["title"] as? String ?? ""; detail = raw["detail"] as? String ?? ""
        label = raw["label"] as? String ?? ""; tone = guideColour(raw["tone"])
        let clock = raw["clock"] as? [String: Any]
        name = clock?["name"] as? String ?? ""; startLabel = clock?["startLabel"] as? String ?? ""
        endLabel = clock?["endLabel"] as? String ?? ""
        airing = raw["airing"] as? Bool ?? false; ended = raw["ended"] as? Bool ?? false
        replay = raw["replay"] as? Bool ?? false; recording = raw["recording"] as? String
        reminder = !ended && raw["reminder"] as? Bool == true
    }
}

private final class GuideTouchProgramme: GuideTouchButton {
    private let fill = UIView(), underline = UIView(), tone = UIView()
    private let title = UILabel(), detail = UILabel(), replay = UIImageView(), record = UIView(), bell = UIImageView()
    private(set) var cell = GuideTouchCell([:])
    private var channelName = ""
    private var reminderLabel: String?
    var tapAction: String?
    override var accessibilityLabel: String? {
        get {
            let label = GuideListingClock.accessibilityLabel(channel: channelName, name: cell.name,
                start: cell.startLabel, end: cell.endLabel, legacy: cell.label, reminder: reminderLabel)
            return tapAction.map { label + ", " + $0 } ?? label
        }
        set { super.accessibilityLabel = newValue }
    }
    private var normal = UIColor.clear, hover = UIColor.clear
    private var landscapeRows = false
    private var titleHeight: CGFloat = 0, detailHeight: CGFloat = 0, titleGap: CGFloat = 0, copyEdge: CGFloat = 0
    private struct Interior: Equatable {
        let size: CGSize
        let leading: CGFloat
        let readableWidth: CGFloat
        let inset: CGFloat
        let fillInset: CGFloat
        let rtl: Bool
    }
    private var interior: Interior?

    override init(frame: CGRect) {
        super.init(frame: frame)
        [fill, tone, title, detail, replay, record, bell].forEach(addSubview)
        fill.addSubview(underline); clipsToBounds = true
        isAccessibilityElement = true
        replay.image = UIImage(systemName: "arrow.counterclockwise"); replay.contentMode = .scaleAspectFit
        bell.contentMode = .scaleAspectFit
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

    func configure(_ cell: GuideTouchCell, channelName: String, drawing: [String: Any], palette: [String: UIColor], style: GuideTouchStyle,
                   rtl: Bool, activate: @escaping () -> Void) {
        self.cell = cell
        self.channelName = channelName
        interior = nil
        self.activate = activate
        title.text = cell.title; detail.text = cell.detail
        reminderLabel = cell.reminder ? drawing["reminderLabel"] as? String : nil
        bell.image = cell.reminder ? GuideReminderGlyph.image(drawing) : nil
        bell.tintColor = style.colour("accent")
        title.font = style.font(guideNumber(drawing["titleSize"], 13), cell.airing ? 680 : 600)
        detail.font = style.font(guideNumber(drawing["detailSize"], 12))
        title.textColor = palette["ink"]; detail.textColor = palette[cell.airing ? "accent" : "secondary"]
        title.textAlignment = rtl ? .right : .left; detail.textAlignment = title.textAlignment
        landscapeRows = style.landscapeRows
        let copy = style.landscapeCell
        titleHeight = landscapeRows ? max(ceil(title.font.lineHeight), guideNumber(copy?["title"], 0)) : title.font.lineHeight
        detailHeight = cell.detail.isEmpty ? 0 : landscapeRows
            ? max(ceil(detail.font.lineHeight), guideNumber(copy?["detail"], 0)) : max(20, detail.font.lineHeight)
        titleGap = detailHeight == 0 ? 0 : landscapeRows ? guideNumber(copy?["gap"], 2) : style.small ? 3 : 4
        copyEdge = guideNumber(copy?["edge"], 0)
        normal = palette[cell.airing ? "live" : "cell"] ?? .clear
        hover = style.colour("cellHover")
        fill.backgroundColor = palette["fill"]; underline.backgroundColor = style.colour("accent")
        tone.backgroundColor = cell.tone; tone.alpha = cell.ended ? 0.5 : 0.9; tone.layer.cornerRadius = 2
        replay.tintColor = style.colour("accent")
        record.layer.cornerRadius = 4
        record.backgroundColor = cell.recording == "conflict" ? .clear : style.colour("now")
        record.layer.borderWidth = cell.recording == "conflict" ? 1 : 0
        record.layer.borderColor = style.colour("now").cgColor
        layer.borderColor = style.colour("accent").cgColor
        layer.cornerRadius = guideNumber(drawing["radius"], 8)
    }

    func place(_ rect: CGRect, logicalLeft: CGFloat, viewportWidth: CGFloat, rtl: Bool, selected: Bool, hovered: Bool) {
        if frame != rect { frame = rect }
        let leading = max(0, -logicalLeft)
        let width = min(rect.width - leading, viewportWidth - max(0, logicalLeft))
        let inset: CGFloat = width < 64 ? 5 : 12
        let readableWidth = max(0, width - 2 * inset)
        let next = Interior(size: rect.size, leading: leading, readableWidth: readableWidth, inset: inset,
                            fillInset: cell.elapsed > 0 ? max(0, 6 - logicalLeft) : 0, rtl: rtl)
        if interior != next {
            interior = next
            placeContents(next)
        }
        let colour = selected || hovered ? hover : normal
        if backgroundColor != colour { backgroundColor = colour }
        let traits: UIAccessibilityTraits = selected ? [.button, .selected] : .button
        if accessibilityTraits != traits { accessibilityTraits = traits }
        let border: CGFloat = selected ? 2 : 0
        if layer.borderWidth != border { layer.borderWidth = border }
    }

    private func placeContents(_ layout: Interior) {
        let width = layout.size.width, height = layout.size.height
        let leading = layout.leading, readableWidth = layout.readableWidth, rtl = layout.rtl
        let minimum = 2.25 * title.font.pointSize
        title.isHidden = readableWidth < minimum
        let compact = layout.inset == 5
        title.lineBreakMode = .byTruncatingTail
        replay.isHidden = compact || !cell.replay || readableWidth - 17 < minimum
        record.isHidden = compact || cell.recording == nil || readableWidth - (replay.isHidden ? 13 : 30) < minimum
        bell.isHidden = compact || title.isHidden || cell.title.isEmpty || bell.image == nil
        let otherBadges: CGFloat = (replay.isHidden ? 0 : 17) + (record.isHidden ? 0 : 13)
        let badgeWidth = otherBadges + (bell.isHidden ? 0 : GuideReminderGlyph.advance)
        detail.isHidden = compact || title.isHidden ||
            (landscapeRows && (detailHeight == 0 || titleHeight + titleGap + detailHeight + 2 * copyEdge > height))
        let detailSpace = detail.isHidden ? 0 : detailHeight + titleGap
        let titleY = (height - titleHeight - detailSpace) / 2
        func inside(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect {
            let w = max(0, w)
            return CGRect(x: guideX(x, w, width, rtl), y: y, width: w, height: h)
        }
        title.frame = inside(leading + layout.inset + badgeWidth, titleY, readableWidth - badgeWidth, titleHeight)
        detail.frame = inside(leading + layout.inset, titleY + titleHeight + titleGap, readableWidth, detailHeight)
        replay.frame = inside(leading + layout.inset, titleY + (titleHeight - 12) / 2, 12, 12)
        record.frame = inside(leading + layout.inset + (replay.isHidden ? 0 : 17), titleY + (titleHeight - 8) / 2, 8, 8)
        if !bell.isHidden {
            let size = GuideReminderGlyph.size
            bell.frame = inside(leading + layout.inset + otherBadges, titleY + (titleHeight - size) / 2, size, size)
        }
        tone.frame = inside(0, 10, 3, max(0, height - 20))
        let elapsed = min(width, cell.elapsed), fillStart = min(elapsed, layout.fillInset)
        fill.frame = inside(fillStart, 0, elapsed - fillStart, height)
        underline.frame = CGRect(x: 0, y: height - 2, width: fill.bounds.width, height: 2)
    }
}

/// Recycled interval cells and a rail cell. The scroll path only places these existing views.
final class GuideTouchRow {
    let programmes = UIView()
    private let gutter = GuideTouchChannel(), nowRow = GuideTouchChannel()
    var rail: UIView { gutter }
    var nameLabel: UILabel { gutter.name }
    private let separator = UIView(), placeholder = GuideTouchButton()
    private let placeholderLabel = UILabel()
    private let dashed = CAShapeLayer()
    private let programmeStrip = UIView()
    private var cells: [GuideTouchProgramme] = []
    private var cellBox: (top: CGFloat, height: CGFloat) = (0, 0)

    private func programmeBox(_ row: CGFloat, style: GuideTouchStyle) -> (top: CGFloat, height: CGFloat) {
        let top = min(5, floor((row - 40) / 2))
        return (guideNumber(style.landscapeCell?["top"], top),
                guideNumber(style.landscapeCell?["height"], max(0, row - 2 * top - 1)))
    }
    private var used = 0, version = -1, revision = -1, rtl = false
    private var clockTime: Double?
    private(set) var index = -1
    private(set) var origin: CGFloat = 0
    private var lastFacts: NSDictionary?, lastDrawing: NSDictionary?
    private var loading = false, empty = false
    private var spans = GuideLoadedSpans([:])
    private var placeholderRadius: CGFloat = -1

    private let activateProgramme: (Int, GuideTouchCell, CGFloat) -> Void
    private let watchChannel: (Int) -> Void
    private lazy var watch: () -> Void = { [weak self] in
        guard let self else { return }
        self.watchChannel(self.index)
    }

    init(activate: @escaping (Int, GuideTouchCell, CGFloat) -> Void, watch: @escaping (Int) -> Void) {
        activateProgramme = activate; watchChannel = watch
        programmes.clipsToBounds = true
        programmes.addSubview(nowRow); programmes.addSubview(separator); programmes.addSubview(placeholder)
        programmes.addSubview(programmeStrip)
        placeholder.clipsToBounds = true; placeholder.layer.addSublayer(dashed); placeholder.addSubview(placeholderLabel)
        dashed.fillColor = UIColor.clear.cgColor; dashed.lineDashPattern = [4, 3]; dashed.lineWidth = 1
    }

    func appendAccessibility(to list: inout [Any], now: Bool) {
        guard !programmes.isHidden else { return }
        if now {
            list.append(nowRow)
        } else {
            list.append(gutter)
            if placeholder.isAccessibilityElement && !placeholder.isHidden { list.append(placeholder) }
            for i in 0..<used where !cells[i].isHidden { list.append(cells[i]) }
        }
    }

    func menuSource(programme: String, inRail: Bool, now: Bool) -> UIView? {
        if now { return nowRow }
        if inRail { return gutter }
        if programme.isEmpty { return placeholder.isHidden ? nil : placeholder }
        return cells.prefix(used).first { !$0.isHidden && $0.cell.id == programme }
    }

    func hide() {
        guard !programmes.isHidden else { return }
        gutter.cancel(); nowRow.cancel()
        programmes.isHidden = true; gutter.isHidden = true
        invalidate()
    }

    func invalidate() { index = -1; lastFacts = nil; lastDrawing = nil }

    private func changed(index: Int, facts: [String: Any]?, drawing: [String: Any]?, version: Int, revision: Int, rtl: Bool) -> Bool {
        guard self.index != index || self.version != version || self.revision != revision || self.rtl != rtl else { return false }
        let nextFacts = facts.map { $0 as NSDictionary }, nextDrawing = drawing.map { $0 as NSDictionary }
        let changed = self.index != index || self.version != version || self.rtl != rtl ||
            lastFacts != nextFacts || lastDrawing != nextDrawing
        self.index = index; self.version = version; self.revision = revision; self.rtl = rtl
        lastFacts = nextFacts; lastDrawing = nextDrawing
        return changed
    }

    func showNow(index: Int, channel: [String: Any], facts: [String: Any]?, style: GuideTouchStyle, version: Int,
                 revision: Int, frame: CGRect, rtl: Bool, highlighted: Bool) {
        programmes.isHidden = false; gutter.isHidden = true; nowRow.isHidden = false
        programmeStrip.isHidden = true
        programmes.frame = frame; nowRow.frame = programmes.bounds
        if changed(index: index, facts: facts, drawing: nil, version: version, revision: revision, rtl: rtl) {
            for cell in cells { cell.isHidden = true }
            separator.isHidden = true; placeholder.isHidden = true
            nowRow.configure(channel, facts: facts, style: style, now: true, rtl: rtl, watch: watch)
        }
        nowRow.highlighted(highlighted, pointer: false)
    }

    func showGrid(index: Int, channel: [String: Any], facts: [String: Any]?, drawing: [String: Any]?,
                  style: GuideTouchStyle, version: Int, revision: Int, railFrame: CGRect, frame: CGRect, clock: GuideListingClock?,
                  offset: CGFloat, rtl: Bool,
                  selected: String, channelSelected: Bool, hovered: String?) {
        programmes.isHidden = false; gutter.isHidden = false; nowRow.isHidden = true; separator.isHidden = false
        programmes.frame = frame; gutter.frame = railFrame
        if changed(index: index, facts: facts, drawing: drawing, version: version, revision: revision, rtl: rtl) || clockTime != clock?.time {
            gutter.configure(channel, facts: facts, style: style, now: false, rtl: rtl, watch: watch)
            let painting = drawing.map { clock?.drawing($0, touch: true) ?? $0 }
            configure(painting, channelId: channel["id"] as? String ?? "", channelName: channel["name"] as? String ?? "", facts: facts, style: style, rtl: rtl)
            clockTime = clock?.time
        }
        gutter.highlighted(channelSelected, pointer: hovered == "")
        separator.frame = CGRect(x: 0, y: max(0, frame.height - 1), width: frame.width, height: 1)
        cellBox = programmeBox(frame.height, style: style)
        let (top, height) = cellBox
        positionProgrammes(offset: offset, selected: selected, hovered: hovered)
        let placeholderFrame = CGRect(x: empty ? 6 : 0, y: empty ? 6 : top,
            width: max(0, frame.width - (empty ? 12 : 0)), height: empty ? max(0, frame.height - 13) : height)
        if placeholder.frame != placeholderFrame || placeholderRadius != placeholder.layer.cornerRadius {
            placeholderRadius = placeholder.layer.cornerRadius
            placeholder.frame = placeholderFrame
            dashed.frame = placeholder.bounds
            dashed.path = UIBezierPath(roundedRect: placeholder.bounds.insetBy(dx: 0.5, dy: 0.5),
                cornerRadius: placeholder.layer.cornerRadius).cgPath
            placeholderLabel.frame = placeholder.bounds.insetBy(dx: 16, dy: 0)
        }
    }

    func positionProgrammes(offset: CGFloat, selected: String, hovered: String?) {
        let bounds = programmes.bounds
        let (top, height) = cellBox
        // Cells keep their scheduled positions. Only the clipped row moves.
        // The label still gets the visible width for sticky text at either edge.
        placeholder.isHidden = !loading && !empty && spans.intersects(offset, offset + bounds.width)
        programmeStrip.isHidden = used == 0
        if programmeStrip.frame != bounds { programmeStrip.frame = bounds }
        let left = rtl ? -offset : offset
        if programmeStrip.bounds.minX != left { programmeStrip.bounds.origin.x = left }
        for i in 0..<used {
            let view = cells[i]
            let start = origin + view.cell.x
            let x = start - offset, width = view.cell.width
            let hidden = x + width <= 0 || x >= bounds.width
            if view.isHidden != hidden { view.isHidden = hidden }
            if !hidden {
                view.place(CGRect(x: guideX(start, width, bounds.width, rtl), y: top, width: width, height: height),
                    logicalLeft: x, viewportWidth: bounds.width, rtl: rtl,
                    selected: selected == view.cell.id, hovered: hovered == view.cell.id)
            }
        }
    }

    private func configure(_ drawing: [String: Any]?, channelId: String, channelName: String, facts: [String: Any]?, style: GuideTouchStyle, rtl: Bool) {
        let raw = drawing ?? [:]
        origin = guideNumber(raw["originX"], 0)
        spans = GuideLoadedSpans(raw)
        let palette = (raw["colours"] as? [String: Any] ?? [:]).mapValues(guideColour)
        let next = raw["cells"] as? [[String: Any]] ?? []
        while cells.count < next.count {
            let view = GuideTouchProgramme()
            programmeStrip.addSubview(view)
            cells.append(view)
        }
        used = next.count
        for i in next.indices {
            let cell = GuideTouchCell(next[i])
            cells[i].tapAction = cell.airing ? style.tapAction(channelId) : nil
            cells[i].configure(cell, channelName: channelName, drawing: raw, palette: palette, style: style, rtl: rtl, activate: { [weak self] in
                guard let self else { return }
                self.activateProgramme(self.index, cell, self.origin)
            })
        }
        for i in used..<cells.count { cells[i].isHidden = true; cells[i].activate = nil }
        separator.backgroundColor = style.colour("separator")
        loading = facts == nil || facts?["loading"] as? Bool == true
        empty = facts?["empty"] as? Bool == true && used == 0
        placeholder.isAccessibilityElement = empty; placeholder.accessibilityTraits = .button
        placeholder.accessibilityLabel = facts?["watch"] as? String; placeholder.activate = watch
        placeholder.accessibilityHint = style.tapAction(channelId)
        placeholder.layer.cornerRadius = guideNumber(raw["radius"], 8)
        placeholder.backgroundColor = empty ? .clear : style.colour("cell")
        let emptyText = facts?["unavailable"] as? Bool == true ? "" : style.label("empty") + "  ·  "
        placeholderLabel.text = empty ? emptyText + style.label("watch") : nil
        placeholderLabel.font = style.font(13, 600); placeholderLabel.textColor = style.colour("secondary")
        placeholderLabel.textAlignment = rtl ? .right : .left
        dashed.strokeColor = style.colour("edge").cgColor; dashed.isHidden = !empty
    }
}
#endif
