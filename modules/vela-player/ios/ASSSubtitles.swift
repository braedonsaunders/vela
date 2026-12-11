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
    private struct Packet: Equatable {
        let line: String
        let interval: Range<Int64>
        let plain: Bool
        let index: Int
    }
    private var fed = Set<String>()
    private var packets: [Packet] = []
    // Decompose half-open millisecond intervals into aligned power-of-two blocks. A point query
    // reads one bucket per occupied level and yields each active event exactly once, even after seeks.
    private var blocks: [Int: [Int64: [Int]]] = [:]
    private var splitRenderer: OpaquePointer?
    private var scratch: UnsafeMutablePointer<ASS_Track>?
    private typealias Frame = (CGImage, CGRect)
    private struct MixedFrame {
        let dialogue: Frame
        let sign: Frame?
        let top: CGFloat
        let bottom: Int
        var blocked: IndexSet?
    }
    private struct RoleRun {
        let packets: [Packet]
        let boxes: [CGRect]
        let sourceIndices: [Int]?
    }
    private struct Layout {
        let active: [Packet]
        let boxes: [CGRect]
        let runs: [RoleRun]
        let distinct: [(Int, Int)]
        let dialogue: IndexSet
        let blocked: IndexSet
    }
    private var layout: Layout?
    private var buffer = [UInt8]()
    private var mixedCache: (packets: [Packet], time: Int64, frame: MixedFrame?)?
    private var fontsLoaded = 0
    private var size = (pixels: CGSize.zero, storage: CGSize.zero)
    private var image: (CGImage, CGRect)?
    /// Where `image`'s lowest visible row ends, in frame pixels.
    private var bottom = 0
    private(set) var placedImage: (CGImage, CGRect)?

    init?() {
        guard let library = ass_library_init() else { return nil }
        guard let renderer = ass_renderer_init(library) else { ass_library_done(library); return nil }
        self.library = library
        self.renderer = renderer
        ass_set_extract_fonts(library, 1)
        setFonts(renderer)
    }

    deinit {
        if let track { ass_free_track(track) }
        if let scratch { ass_free_track(scratch) }
        if let splitRenderer { ass_renderer_done(splitRenderer) }
        ass_renderer_done(renderer)
        ass_library_done(library)
    }

    /// The image for `time` over a picture of `pixels` and where it sits there (in pixels), or nil when
    /// nothing shows. `key` names the track: a
    /// new one starts a new libass track with its own header. Cues are the engine's raw event lines; the caller
    /// supplies the active cues again after a seek.
    func render(key: String, header: String, fonts: [FontAttachment], cues: [SubtitleCue], time: Double,
                pixels: CGSize, storage: CGSize, edge: CGFloat? = nil) -> (CGImage, CGRect)? {
        let now = Int64((time * 1000).rounded())
        if key != trackKey { reset(key: key, header: header) }
        if fonts.count > fontsLoaded {
            for font in fonts[fontsLoaded...] {
                font.data.withUnsafeBytes { bytes in
                    guard let base = bytes.baseAddress else { return }
                    ass_add_font(library, font.filename, UnsafeMutableRawPointer(mutating: base).assumingMemoryBound(to: CChar.self), Int32(bytes.count))
                }
            }
            layout = nil
            mixedCache = nil
            image = nil
            fontsLoaded = fonts.count
            if let splitRenderer { setFonts(splitRenderer) }
            setFonts(renderer)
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
                if Int(track.pointee.n_events) > before {
                    record(index: before, line: String(line))
                }
            }
        }
        let width = Int(pixels.width.rounded()), height = Int(pixels.height.rounded())
        guard width > 0, height > 0 else { return nil }
        if pixels != size.pixels || storage != size.storage {
            layout = nil
            mixedCache = nil
            size = (pixels, storage)
            image = nil
            ass_set_frame_size(renderer, Int32(width), Int32(height))
            ass_set_storage_size(renderer, Int32(storage.width), Int32(storage.height))
        }
        var change: Int32 = 0
        let first = ass_render_frame(renderer, track, now, &change)
        if change != 0 {
            mixedCache = nil
            image = nil
        }
        placedImage = nil
        guard let first else { return nil }
        func original() -> Frame? {
            if image == nil { image = composite(first, width: width, height: height) }
            return image
        }
        guard let edge = edge?.rounded(.down) else { return original() }
        let nodes = sequence(first: first) { $0.pointee.next }.map { $0.pointee }
        let boxes = nodes.map(rect)
        let bounds = boxes.filter { !$0.isEmpty }.reduce(CGRect.null) { $0.union($1) }.intersection(CGRect(x: 0, y: 0, width: width, height: height))
        guard !bounds.isNull, bounds.maxY > edge, image == nil || CGFloat(bottom) > edge else { return original() }
        let active = blocks.flatMap { level, buckets in buckets[now >> level] ?? [] }.sorted().map { packets[$0] }
        guard active.contains(where: { !$0.plain }) else {
            guard let image = original() else { return nil }
            let lift = CaptionGeometry.lift(top: image.1.minY, bottom: CGFloat(bottom), edge: edge, ceiling: 0)
            return (image.0, image.1.offsetBy(dx: 0, dy: -lift))
        }
        guard active.contains(where: { $0.plain }) else { return original() }
        if mixedCache?.packets != active || mixedCache?.time != now {
            let verified = verify(active, now: now, authored: nodes, boxes: boxes)
            if mixedCache?.packets == active, verified != nil {
                mixedCache?.time = now
            } else {
                mixedCache = (active, now, layers(active, header: header, now: now, authored: nodes,
                                                  boxes: boxes, bounds: bounds, verified: verified))
            }
        }
        guard let cache = mixedCache?.frame, let blocked = cache.blocked else { return original() }
        let lift = CaptionGeometry.lift(top: cache.top, bottom: CGFloat(cache.bottom), edge: edge, ceiling: 0)
        guard lift > 0, !blocked.contains(Int(lift)) else { return original() }
        placedImage = cache.sign
        return (cache.dialogue.0, cache.dialogue.1.offsetBy(dx: 0, dy: -lift))
    }

    /// Forgets the track, so the next file starts clean even when its track has the same key.
    func clear() {
        if let track { ass_free_track(track) }
        track = nil
        trackKey = ""
        placedImage = nil
        layout = nil
        buffer.removeAll()
        packets.removeAll()
        if let scratch { ass_free_track(scratch) }
        scratch = nil
        mixedCache = nil
        fed.removeAll()
        blocks.removeAll()
        image = nil
    }

    private func plain(_ event: ASS_Event) -> Bool {
        guard let track = track?.pointee, (0..<track.n_styles).contains(event.Style) else { return false }
        let style = track.styles[Int(event.Style)]
        return CaptionGeometry.plainDialogue(text: string(event.Text), effect: string(event.Effect), marginV: Int(event.MarginV),
                                             style: (Int(style.Alignment), Int(style.MarginV), style.Angle, string(style.FontName)),
                                             playResY: max(0, Int(track.PlayResY)))
    }

    private func string(_ c: UnsafeMutablePointer<CChar>?) -> String { c.map { String(cString: $0) } ?? "" }

    private func feed(_ line: String, _ interval: Range<Int64>, into track: UnsafeMutablePointer<ASS_Track>) {
        line.withCString { ass_process_chunk(track, $0, Int32(line.utf8.count), interval.lowerBound, interval.upperBound - interval.lowerBound) }
    }

    private func reset(key: String, header: String) {
        clear()
        trackKey = key
        track = newTrack(header)
        guard let track else { return }
        let tail = string(track.pointee.event_format).split(separator: ",").dropFirst(3).map {
            $0.trimmingCharacters(in: .whitespaces).lowercased()
        }
        for i in 0..<Int(track.pointee.n_events) {
            let event = track.pointee.events[i]
            // ass_process_chunk reads ReadOrder and Layer, then skips the first three header format fields.
            var fields = [String(event.ReadOrder), String(event.Layer)]
            for field in tail {
                switch field {
                case "style":
                    fields.append((0..<track.pointee.n_styles).contains(event.Style) ? string(track.pointee.styles[Int(event.Style)].Name) : "Default")
                case "actor", "name": fields.append(string(event.Name))
                case "marginl": fields.append(String(event.MarginL))
                case "marginr": fields.append(String(event.MarginR))
                case "marginv": fields.append(String(event.MarginV))
                case "effect": fields.append(string(event.Effect))
                case "text": fields.append(string(event.Text))
                default: fields.append("")
                }
            }
            record(index: i, line: fields.joined(separator: ","))
        }
    }

    private func record(index: Int, line: String) {
        guard let event = track?.pointee.events[index], event.Duration > 0 else { return }
        let (end, overflow) = event.Start.addingReportingOverflow(event.Duration)
        guard !overflow else { return }
        let interval = event.Start..<end
        let id = packets.count
        packets.append(Packet(line: line, interval: interval, plain: plain(event), index: index))
        var start = interval.lowerBound
        while start < interval.upperBound {
            let remaining = interval.upperBound - start
            let level = min(start.trailingZeroBitCount, 63 - remaining.leadingZeroBitCount)
            blocks[level, default: [:]][start >> level, default: []].append(id)
            start += Int64(1) << level
        }
    }

    private func newTrack(_ header: String) -> UnsafeMutablePointer<ASS_Track>? {
        guard let track = ass_new_track(library) else { return nil }
        // Real files repeat ReadOrder 0 on every event; duplicates are dropped here by content instead.
        ass_set_check_readorder(track, 0)
        // Matroska CodecPrivate is often NUL-terminated, and libass stops reading at a NUL.
        var bytes = Array(header.replacingOccurrences(of: "\0", with: "").utf8)
        bytes.withUnsafeMutableBufferPointer { buffer in
            buffer.baseAddress!.withMemoryRebound(to: CChar.self, capacity: buffer.count) {
                ass_process_codec_private(track, $0, Int32(buffer.count))
            }
        }
        return track
    }

    private func setFonts(_ target: OpaquePointer) {
        ass_set_fonts(target, nil, "Helvetica Neue", Int32(ASS_FONTPROVIDER_AUTODETECT.rawValue), nil, 1)
    }

    private func rect(_ node: ASS_Image) -> CGRect {
        CGRect(x: Int(node.dst_x), y: Int(node.dst_y), width: Int(node.w), height: Int(node.h))
    }

    private func isolated(_ group: [Packet], now: Int64) -> [ASS_Image]? {
        guard let scratch, let splitRenderer, let track else { return nil }
        ass_flush_events(scratch)
        for packet in group { feed(packet.line, packet.interval, into: scratch) }
        guard Int(scratch.pointee.n_events) == group.count else { return nil }
        for (i, packet) in group.enumerated() {
            let source = track.pointee.events[packet.index], copy = scratch.pointee.events[i]
            guard source.Style == copy.Style, source.Layer == copy.Layer, source.ReadOrder == copy.ReadOrder,
                  source.MarginL == copy.MarginL, source.MarginR == copy.MarginR, source.MarginV == copy.MarginV,
                  string(source.Text) == string(copy.Text), string(source.Effect) == string(copy.Effect) else { return nil }
        }
        let head = ass_render_frame(splitRenderer, scratch, now, nil)
        return head.map { sequence(first: $0) { $0.pointee.next }.map { $0.pointee } } ?? []
    }

    private func verify(_ active: [Packet], now: Int64, authored: [ASS_Image], boxes: [CGRect]) -> Layout? {
        guard let layout, layout.active == active, layout.boxes == boxes,
              layout.distinct.allSatisfy({ i, j in !sameMask(authored[i], authored[j]) }),
              layout.runs.allSatisfy({ run in
                  guard let masks = isolated(run.packets, now: now), masks.map(rect) == run.boxes else { return false }
                  guard let indices = run.sourceIndices else { return true }
                  return zip(masks, indices).allSatisfy { sameMask($0, authored[$1]) }
              }) else { return nil }
        return layout
    }

    private func layers(_ active: [Packet], header: String, now: Int64, authored: [ASS_Image],
                        boxes: [CGRect], bounds: CGRect, verified: Layout?) -> MixedFrame? {
        if splitRenderer == nil {
            splitRenderer = ass_renderer_init(library)
            if let splitRenderer { setFonts(splitRenderer) }
        }
        if scratch == nil {
            ass_set_extract_fonts(library, 0)
            scratch = newTrack(header)
            ass_set_extract_fonts(library, 1)
        }
        guard scratch != nil, let splitRenderer, let track else { return nil }
        let width = Int(size.pixels.width.rounded()), height = Int(size.pixels.height.rounded())
        ass_set_frame_size(splitRenderer, Int32(width), Int32(height))
        ass_set_storage_size(splitRenderer, Int32(size.storage.width), Int32(size.storage.height))
        let originalBottom = bottom
        defer { bottom = originalBottom }

        // Render current authored nodes, including changes to colour, coverage and karaoke fill.
        // Pad both crops for interpolation, clamped to the original composite's texture boundary.
        func split(_ dialogue: IndexSet, blocked: IndexSet?, sharedCanvas: Bool = false) -> MixedFrame? {
            let text = dialogue.map { authored[$0] }
            let signs = authored.indices.compactMap { dialogue.contains($0) ? nil : authored[$0] }
            func paint(_ masks: [ASS_Image]) -> Frame? {
                let box = masks.map(rect).filter { !$0.isEmpty }.reduce(CGRect.null) { $0.union($1) }
                guard !box.isNull else { return nil }
                let canvas = sharedCanvas ? bounds : box.insetBy(dx: -2, dy: -2).intersection(bounds)
                return composite(masks, width: width, height: height, canvas: canvas)
            }
            guard let dialogueImage = paint(text), let top = text.filter({ $0.w > 0 && $0.h > 0 }).map({ $0.dst_y }).min() else { return nil }
            let dialogueBottom = bottom
            return MixedFrame(dialogue: dialogueImage, sign: paint(signs), top: CGFloat(max(0, top)), bottom: dialogueBottom, blocked: blocked)
        }

        // Initial validation and cache hits use exactly the same coverage rule.
        func present(_ layout: Layout, prepared: MixedFrame? = nil) -> MixedFrame? {
            guard !layout.blocked.contains(0) else { return nil }
            if var prepared {
                prepared.blocked = layout.blocked
                return prepared
            }
            return split(layout.dialogue, blocked: layout.blocked)
        }

        func inkGuard(_ frame: MixedFrame) -> IndexSet? {
            func raster(_ layer: Frame) -> [UInt32] {
                var pixels = [UInt32](repeating: 0, count: layer.0.width * layer.0.height)
                _ = pixels.withUnsafeMutableBytes { (layer.0.dataProvider!.data! as Data).copyBytes(to: $0) }
                return pixels
            }
            let pixels = raster(frame.dialogue)
            return CaptionGeometry.blockedLifts(base: image.map(raster), dialogue: pixels,
                                                signs: frame.sign.map(raster) ?? Array(repeating: 0, count: pixels.count), width: frame.dialogue.0.width)
        }

        if let verified { return present(verified) }
        layout = nil
        // Validate ownership against the actual authored paint list before caching a layout.
        // In libass 0.17.5 collision handling translates/clips nodes without changing their count.
        // ass_render_frame concatenates events by (Layer, ReadOrder). Isolate contiguous single-role
        // runs together to preserve their internal collisions, and check mixed-role ties separately.
        func order(_ packet: Packet) -> (Int32, Int32) {
            let event = track.pointee.events[packet.index]
            return (event.Layer, event.ReadOrder)
        }
        let sorted = active.sorted { order($0) < order($1) }
        var slices: [[Packet]] = []
        var remaining = sorted[...], previousRole: Bool?
        while let first = remaining.first {
            let tied = remaining.prefix { order($0) == order(first) }
            let role = tied.allSatisfy { $0.plain == first.plain } ? first.plain : nil
            if let role, role == previousRole { slices[slices.count - 1].append(contentsOf: tied) }
            else { slices.append(Array(tied)) }
            previousRole = role
            remaining = remaining.dropFirst(tied.count)
        }
        let groups = slices.map { Dictionary(grouping: $0, by: \.plain) }
        var runs: [RoleRun] = [], distinct: [(Int, Int)] = [], complexTie = false
        var cursor = 0
        var dialogue = IndexSet()
        for roles in groups {
            var owners: [Int: Bool] = [:]
            for (plain, group) in roles {
                guard let masks = isolated(group, now: now) else { return nil }
                var indices: [Int] = []
                // For a mixed tie the per-event node counts must be known to reuse its paint order.
                if roles.count > 1 && (active.count != 2 || masks.isEmpty) { complexTie = true }
                for mask in masks {
                    // Tied events have no specified relative order. Match exact positioned nodes;
                    // indistinguishable masks across roles could exchange places in a collision.
                    func matches(_ i: Int) -> Bool {
                        let a = authored[i]
                        return mask.dst_x == a.dst_x && mask.dst_y == a.dst_y && sameMask(mask, a)
                    }
                    let i: Int
                    if roles.count > 1 {
                        guard let match = (cursor..<authored.count).first(where: { owners[$0] == nil && matches($0) }) else { return nil }
                        i = match
                        // Equal-sized masks across roles can become identical as alpha or fill changes.
                        // Check those pairs on reuse even if all rectangles stay fixed.
                        for (index, role) in owners where role != plain {
                            let other = authored[index]
                            if mask.w == other.w && mask.h == other.h {
                                guard !sameMask(mask, other) else { return nil }
                                distinct.append((i, index))
                            }
                        }
                    } else {
                        i = cursor + owners.count
                        guard i < authored.count, matches(i) else { return nil }
                    }
                    owners[i] = plain
                    indices.append(i)
                }
                runs.append(RoleRun(packets: group, boxes: masks.map(rect), sourceIndices: indices))
            }
            // A tied slice must consume precisely its contiguous segment of the authored list.
            for i in cursor..<(cursor + owners.count) {
                guard let plain = owners[i] else { return nil }
                if plain { dialogue.insert(i) }
            }
            cursor += owners.count
        }
        guard cursor == authored.count else { return nil }
        // Disjoint node rectangles prove exact reconstruction for every possible mask inside
        // them, even pixels that are fully transparent on this frame and become opaque later.
        var blocked = IndexSet()
        for i in dialogue where !boxes[i].isEmpty {
            let text = boxes[i]
            for j in boxes.indices where !dialogue.contains(j) && !boxes[j].isEmpty {
                let sign = boxes[j]
                guard text.maxX >= sign.minX && sign.maxX >= text.minX else { continue }
                let low = Int(text.minY - sign.maxY), high = Int(text.maxY - sign.minY)
                if high >= 0 { blocked.insert(integersIn: max(0, low)...high) }
            }
        }
        // With more events in a mixed tie, certify each event's contribution as well.
        // Fixed contributing events and node counts preserve the pinned sort's paint order.
        if complexTie {
            let singletons = Set(runs.filter { $0.packets.count == 1 }.map { $0.packets[0].index })
            for packet in active where !singletons.contains(packet.index) {
                guard let masks = isolated([packet], now: now) else { return nil }
                // An empty list is a contribution too: a newly visible node invalidates this key.
                runs.append(RoleRun(packets: [packet], boxes: masks.map(rect), sourceIndices: nil))
            }
        }
        var prepared: MixedFrame?
        // Static masks can fit through transparent padding (e.g. a three-line caption).
        // Allow only literal text and these time-independent escapes. Exclude full-height nodes:
        // an integer collision shift could change their clipped rows without changing their box.
        if complexTie && !blocked.isEmpty && !blocked.contains(0) && boxes.allSatisfy({ $0.height < CGFloat(height) }),
           active.allSatisfy({ packet in
               let event = track.pointee.events[packet.index]
               return string(event.Effect).isEmpty &&
                   string(event.Text).range(of: #"\\(?![Nnh]|an[1-9]|[1-4]?c&H[0-9A-Fa-f]+&|pos\([-0-9., ]+\))"#, options: .regularExpression) == nil
           }) {
            guard let frame = split(dialogue, blocked: nil, sharedCanvas: true) else { return nil }
            prepared = frame
            blocked = inkGuard(frame) ?? IndexSet(integer: 0)
        }
        let validated = Layout(active: active, boxes: boxes, runs: runs, distinct: distinct, dialogue: dialogue, blocked: blocked)
        layout = validated
        return present(validated, prepared: prepared)
    }

    private func sameMask(_ a: ASS_Image, _ b: ASS_Image) -> Bool {
        guard a.w == b.w, a.h == b.h, a.color == b.color else { return false }
        for row in 0..<Int(a.h) where a.w > 0 {
            if memcmp(a.bitmap + row * Int(a.stride), b.bitmap + row * Int(b.stride), Int(a.w)) != 0 { return false }
        }
        return true
    }

    /// libass's alpha masks, each tinted by its colour, blended into one premultiplied BGRA image.
    private func composite(_ first: UnsafeMutablePointer<ASS_Image>, width: Int, height: Int) -> (CGImage, CGRect)? {
        let nodes = sequence(first: first) { $0.pointee.next }.lazy.map { $0.pointee }
        return composite(nodes, width: width, height: height)
    }

    private func composite<S: Sequence>(_ nodes: S, width: Int, height: Int, canvas: CGRect? = nil) -> Frame? where S.Element == ASS_Image {
        var minX = width, minY = height, maxX = 0, maxY = 0
        for image in nodes {
            if image.w > 0, image.h > 0 {
                minX = min(minX, Int(image.dst_x)); minY = min(minY, Int(image.dst_y))
                maxX = max(maxX, Int(image.dst_x + image.w)); maxY = max(maxY, Int(image.dst_y + image.h))
            }
        }
        minX = max(0, minX); minY = max(0, minY); maxX = min(width, maxX); maxY = min(height, maxY)
        guard maxX > minX, maxY > minY else { return nil }
        // The caller supplies the padded crop or shared validation canvas for split layers.
        if let canvas {
            minX = Int(canvas.minX); maxX = Int(canvas.maxX)
            minY = Int(canvas.minY); maxY = Int(canvas.maxY)
        }
        let boxWidth = maxX - minX, boxHeight = maxY - minY
        let stride = boxWidth * 4
        let count = stride * boxHeight
        if buffer.count < count { buffer = [UInt8](repeating: 0, count: count) }
        else { _ = buffer.withUnsafeMutableBytes { memset($0.baseAddress!, 0, count) } }
        var lowest = -1
        buffer.withUnsafeMutableBufferPointer { pixels in
            for image in nodes {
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
            }
        }
        let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        guard let provider = CGDataProvider(data: Data(buffer.prefix(count)) as CFData) else { return nil }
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
    var placedImage: (CGImage, CGRect)? { nil }
    func clear() {}
    func render(key: String, header: String, fonts: [FontAttachment], cues: [SubtitleCue], time: Double,
                pixels: CGSize, storage: CGSize, edge: CGFloat? = nil) -> (CGImage, CGRect)? { nil }
}
#endif
