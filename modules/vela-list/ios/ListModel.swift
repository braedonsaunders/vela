import Foundation

struct ListRow: Decodable, Equatable {
    let id: String
    let title: String
    let kind: String?
    let detail: String?
    let extra: String?
    let leading: String?
    let icon: ListIcon?
    let trailing: String?
    let image: String?
    let checked: Bool?
    let marked: Bool?
    let warning: Bool?
    let pending: Bool?
    let disabled: Bool?
    let progress: Double?
    let label: String?
    let testID: String?
    let accessory: String?
    let album: String?
    let favoriteAction: String?
    let status: ListRowStatus?

    var selectable: Bool { kind != "heading" && disabled != true }
}

struct ListRowStatus: Decodable, Equatable {
    let label: String, sign: String
    let fill: Int64?, ink: Int64?
}

struct ListIcon: Decodable, Equatable, Hashable {
    let paths: [String]
    let stroke: Bool?
}

struct ListSnapshot: Decodable {
    let generation: Int
    let rows: [ListRow]
}


struct ListPatch: Decodable {
    struct Update: Decodable {
        let index: Int
        let row: ListRow
    }
    let base: Int
    let generation: Int
    let updates: [Update]
}
