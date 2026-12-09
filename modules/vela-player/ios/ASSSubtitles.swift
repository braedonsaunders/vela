// ASS/SSA subtitles drawn as authored (positions, styles, colours, outlines, karaoke, embedded fonts) by
// libass, built by ass/build.sh. AetherEngine hands over the raw event lines (`preserveASSMarkup`), the
// track's script header and the container's fonts; this composites libass's bitmaps into one image laid
// over the picture. A build without the libass frameworks keeps drawing ASS as plain text.
import AetherEngine
import CoreGraphics
import Foundation

#if canImport(Libass)
import Libass

@MainActor
final class ASSSubtitles {
    static var isAvailable: Bool { true }

    private let library: OpaquePointer
    private let renderer: OpaquePointer
    private var track: UnsafeMutablePointer<ASS_Track>?
    private var trackKey = ""
    private var fed = Set<String>()
    private var fontsLoaded = 0
    private var size = (pixels: CGSize.zero, storage: CGSize.zero)
    private var image: (CGImage, CGRect)?
    /// Where `image`'s lowest visible row ends, in frame pixels.
    private var bottom = 0
    /// When the events that are not plain bottom dialogue show (CaptionGeometry.plainDialogue), in ms.
    private var placed: [Range<Int64>] = []
    /// The last frame's `bottom` when everything in it is plain bottom dialogue, which the renderers may lift
    /// clear of the controls as a whole; nil when something else shows, which then all stays as authored.
    private(set) var plainBottom: Int?

    init?() {
        guard let library = ass_library_init() else { return nil }
        guard let renderer = ass_renderer_init(library) else { ass_library_done(library); return nil }
        self.library = library
        self.renderer = renderer
        ass_set_extract_fonts(library, 1)
        ass_set_fonts(renderer, nil, "Helvetica Neue", Int32(ASS_FONTPROVIDER_AUTODETECT.rawValue), nil, 1)
    }

    deinit {
        if let track { ass_free_track(track) }
        ass_renderer_done(renderer)
        ass_library_done(library)
    }

    /// The image for `time` over a picture of `pixels` and where it sits there (in pixels), or nil when
    /// nothing shows. `key` names the track: a
    /// new one starts a new libass track with its own header. Cues are the engine's raw event lines; each is
    /// fed once and stays in the track, so passing the cues showing now is enough.
    func render(key: String, header: String, fonts: [FontAttachment], cues: [SubtitleCue], time: Double,
                pixels: CGSize, storage: CGSize) -> (CGImage, CGRect)? {
        if key != trackKey { reset(key: key, header: header) }
        if fonts.count > fontsLoaded {
            for font in fonts[fontsLoaded...] {
                font.data.withUnsafeBytes { bytes in
                    guard let base = bytes.baseAddress else { return }
                    ass_add_font(library, font.filename, UnsafeMutableRawPointer(mutating: base).assumingMemoryBound(to: CChar.self), Int32(bytes.count))
                }
            }
            fontsLoaded = fonts.count
            ass_set_fonts(renderer, nil, "Helvetica Neue", Int32(ASS_FONTPROVIDER_AUTODETECT.rawValue), nil, 1)
        }
        guard let track else { return nil }
        for cue in cues {
            guard case .text(let raw) = cue.body else { continue }
            let start = Int64((cue.startTime * 1000).rounded())
            let duration = max(1, Int64(((cue.endTime - cue.startTime) * 1000).rounded()))
            for line in raw.split(separator: "\n", omittingEmptySubsequences: true) {
                let fields = line.split(separator: ",", maxSplits: 8, omittingEmptySubsequences: false)
                guard fields.count == 9, Int(fields[0]) != nil else { continue }
                let id = "\(start)|\(duration)|\(line)"
                guard fed.insert(id).inserted else { continue }
                var bytes = Array(line.utf8)
                let before = Int(track.pointee.n_events)
                bytes.withUnsafeMutableBufferPointer { buffer in
                    buffer.baseAddress!.withMemoryRebound(to: CChar.self, capacity: buffer.count) {
                        ass_process_chunk(track, $0, Int32(buffer.count), start, duration)
                    }
                }
                classify(from: before)
            }
        }
        let width = Int(pixels.width.rounded()), height = Int(pixels.height.rounded())
        guard width > 0, height > 0 else { return nil }
        if pixels != size.pixels || storage != size.storage {
            size = (pixels, storage)
            image = nil
            ass_set_frame_size(renderer, Int32(width), Int32(height))
            ass_set_storage_size(renderer, Int32(storage.width), Int32(storage.height))
        }
        let now = Int64((time * 1000).rounded())
        var change: Int32 = 0
        let first = ass_render_frame(renderer, track, now, &change)
        if change != 0 || image == nil && first != nil { image = first.flatMap { composite($0, width: width, height: height) } }
        plainBottom = first != nil && image != nil && !placed.contains { $0.contains(now) } ? bottom : nil
        return first == nil ? nil : image
    }

    /// Forgets the track, so the next file starts clean even when its track has the same key.
    func clear() {
        if let track { ass_free_track(track) }
        track = nil
        trackKey = ""
        fed.removeAll()
        placed.removeAll()
        image = nil
    }

    /// Notes when the events from `first` on show, unless they are plain bottom dialogue: classified as libass
    /// parsed them, against their resolved style.
    private func classify(from first: Int) {
        guard let track = track?.pointee else { return }
        func text(_ c: UnsafeMutablePointer<CChar>?) -> String { c.map { String(cString: $0) } ?? "" }
        for event in UnsafeBufferPointer(start: track.events, count: Int(track.n_events)).dropFirst(first) {
            if (0..<Int(track.n_styles)).contains(Int(event.Style)) {
                let style = track.styles[Int(event.Style)]
                if CaptionGeometry.plainDialogue(text: text(event.Text), effect: text(event.Effect), marginV: Int(event.MarginV),
                                                 style: (Int(style.Alignment), Int(style.MarginV), style.Angle, text(style.FontName)),
                                                 playResY: max(0, Int(track.PlayResY))) { continue }
            }
            placed.append(event.Start..<(event.Start + max(1, event.Duration)))
        }
    }

    private func reset(key: String, header: String) {
        clear()
        trackKey = key
        track = ass_new_track(library)
        guard let track else { return }
        // Real files repeat ReadOrder 0 on every event; duplicates are dropped here by content instead.
        ass_set_check_readorder(track, 0)
        // Matroska CodecPrivate is often NUL-terminated, and libass stops reading at a NUL.
        var bytes = Array(header.replacingOccurrences(of: "\0", with: "").utf8)
        bytes.withUnsafeMutableBufferPointer { buffer in
            buffer.baseAddress!.withMemoryRebound(to: CChar.self, capacity: buffer.count) {
                ass_process_codec_private(track, $0, Int32(buffer.count))
            }
        }
        classify(from: 0)
    }

    /// libass's alpha masks, each tinted by its colour, blended into one premultiplied BGRA image.
    private func composite(_ first: UnsafeMutablePointer<ASS_Image>, width: Int, height: Int) -> (CGImage, CGRect)? {
        var minX = width, minY = height, maxX = 0, maxY = 0
        var node: UnsafeMutablePointer<ASS_Image>? = first
        while let image = node?.pointee {
            if image.w > 0, image.h > 0 {
                minX = min(minX, Int(image.dst_x)); minY = min(minY, Int(image.dst_y))
                maxX = max(maxX, Int(image.dst_x + image.w)); maxY = max(maxY, Int(image.dst_y + image.h))
            }
            node = image.next
        }
        minX = max(0, minX); minY = max(0, minY); maxX = min(width, maxX); maxY = min(height, maxY)
        guard maxX > minX, maxY > minY else { return nil }
        // Only the box the images cover: karaoke and fades change every frame.
        let boxWidth = maxX - minX, boxHeight = maxY - minY
        let stride = boxWidth * 4
        var pixels = [UInt8](repeating: 0, count: stride * boxHeight)
        var lowest = -1
        node = first
        while let image = node?.pointee {
            let red = UInt32((image.color >> 24) & 0xFF), green = UInt32((image.color >> 16) & 0xFF)
            let blue = UInt32((image.color >> 8) & 0xFF), opacity = 255 - UInt32(image.color & 0xFF)
            for row in 0..<Int(image.h) {
                let y = Int(image.dst_y) + row - minY
                guard y >= 0, y < boxHeight else { continue }
                for column in 0..<Int(image.w) {
                    let x = Int(image.dst_x) + column - minX
                    guard x >= 0, x < boxWidth else { continue }
                    let coverage = UInt32(image.bitmap[row * Int(image.stride) + column]) * opacity / 255
                    guard coverage > 0 else { continue }
                    lowest = max(lowest, y)
                    let o = y * stride + x * 4
                    let keep = 255 - coverage
                    pixels[o] = UInt8((blue * coverage + UInt32(pixels[o]) * keep) / 255)
                    pixels[o + 1] = UInt8((green * coverage + UInt32(pixels[o + 1]) * keep) / 255)
                    pixels[o + 2] = UInt8((red * coverage + UInt32(pixels[o + 2]) * keep) / 255)
                    pixels[o + 3] = UInt8(coverage + UInt32(pixels[o + 3]) * keep / 255)
                }
            }
            node = image.next
        }
        let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        guard let provider = CGDataProvider(data: Data(pixels) as CFData) else { return nil }
        guard let picture = CGImage(width: boxWidth, height: boxHeight, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: stride,
                                    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: info, provider: provider,
                                    decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return nil }
        bottom = minY + lowest + 1
        return (picture, CGRect(x: minX, y: minY, width: boxWidth, height: boxHeight))
    }
}
#else
@MainActor
final class ASSSubtitles {
    static var isAvailable: Bool { false }
    init?() { return nil }
    var plainBottom: Int? { nil }
    func clear() {}
    func render(key: String, header: String, fonts: [FontAttachment], cues: [SubtitleCue], time: Double,
                pixels: CGSize, storage: CGSize) -> (CGImage, CGRect)? { nil }
}
#endif
