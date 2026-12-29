import Foundation

enum DrawingValue: Decodable, Equatable, Sendable {
    case number(Double), string(String), array([DrawingValue]), object([String: DrawingValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([DrawingValue].self) { self = .array(value) }
        else if let value = try? container.decode([String: DrawingValue].self) { self = .object(value) }
        else { self = .object([:]) }
    }

    var number: CGFloat? {
        if case .number(let value) = self { return CGFloat(value) }
        return nil
    }

    var string: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var object: DrawingStyle {
        if case .object(let value) = self { return value }
        return [:]
    }

    var array: [DrawingValue] {
        if case .array(let value) = self { return value }
        return []
    }
}

typealias DrawingStyle = [String: DrawingValue]

extension DrawingStyle {
    func number(_ key: String, _ fallback: CGFloat = 0) -> CGFloat { self[key]?.number ?? fallback }
    func string(_ key: String, _ fallback: String = "") -> String { self[key]?.string ?? fallback }
}

struct CollectionDraw: Decodable, Equatable, Sendable {
    let parent: Int
    let kind: String
    var style: DrawingStyle
    var text: String?
    var lines: Int?
    var uri: String?
    var headers: [String: String]?
    var fit: String?
    var inset: CGFloat?
    var fallback: [CollectionDraw]?
    var paths: [String]?
    var viewBox: String?
    var stroke: Bool?
    var fillRule: String?
}

struct CollectionCard: Decodable, Equatable, Sendable {
    let id: String
    let label: String
    let testId: String?
    let rest: [CollectionDraw]
    let focused: [CollectionDraw]?
}

struct CollectionLane: Decodable, Equatable, Sendable {
    struct Heading: Decodable, Equatable, Sendable {
        let text: String
        let style: DrawingStyle
        let height: CGFloat
        let pressable: Bool?
    }
    struct Track: Decodable, Equatable, Sendable {
        let width: CGFloat
        let height: CGFloat
    }

    let id: String
    let total: Int
    let cardWidth: CGFloat
    let cardHeight: CGFloat
    let columnGap: CGFloat
    let rowGap: CGFloat
    let columns: Int
    let leading: CGFloat?
    let trailing: CGFloat?
    let heading: Heading?
    let tracks: [Track]?
    let align: String?
}

struct CollectionLayoutModel: Decodable, Equatable, Sendable {
    let generation: Int
    let mode: String
    let horizontal: Bool?
    let pager: Bool?
    let insetTop: CGFloat?
    let insetBottom: CGFloat?
    let letterExit: Bool?
    let lanes: [CollectionLane]
    let placeholder: DrawingStyle
    let rtl: Bool
    let reduceMotion: Bool
    let fontScale: CGFloat?
}

struct CollectionPatch: Decodable, Sendable {
    struct Page: Decodable, Sendable {
        let lane: String
        let start: Int
        let cards: [CollectionCard?]
    }
    let generation: Int
    let sequence: Int
    let pages: [Page]
}

struct CollectionMove: Decodable, Sendable {
    let generation: Int
    let serial: Int
    let lane: String?
    let index: Int?
    let focus: Bool?
    let offset: CGFloat?
    let animated: Bool?
}

struct CollectionPosition: Hashable {
    let lane: String
    let index: Int
}
