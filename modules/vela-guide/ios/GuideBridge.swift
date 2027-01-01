import Foundation

struct GuideLineup {
    let generation: Int
    let channels: [[String: Any]]
    let indices: [String: Int]

    init(generation: Int, reusing rail: GuideLineup) {
        self.generation = generation
        channels = rail.channels
        indices = rail.indices
    }

    init?(_ raw: [String: Any]) {
        guard let generation = raw["generation"] as? Int, let channels = raw["channels"] as? [[String: Any]] else { return nil }
        self.generation = generation
        self.channels = channels
        var indices: [String: Int] = [:]
        indices.reserveCapacity(channels.count)
        for (index, channel) in channels.enumerated() {
            if let id = channel["id"] as? String { indices[id] = index }
        }
        self.indices = indices
    }
}

/// Expo submits opaque strings. The decode queues never touch view state, and the main
/// thread publishes matching lineup/data generations together before UIKit can lay out.
final class GuideBridge {
    private let lineupQueue = DispatchQueue(label: "vela.guide.lineup", qos: .userInitiated)
    private final class CachedRail: NSObject {
        let lineup: GuideLineup
        init(_ lineup: GuideLineup) { self.lineup = lineup }
    }
    private let largeRails = NSCache<NSNumber, CachedRail>()
    private let smallRails = NSCache<NSNumber, CachedRail>()
    private let dataQueue = DispatchQueue(label: "vela.guide.data", qos: .userInitiated)
    private let applyLineup: (GuideLineup) -> Void
    private let applyData: ([String: Any]) -> Void
    private let acknowledge: (Int, Bool) -> Void
    private let canReplace: () -> Bool
    private var lineupRequest = 0, dataRequest = 0
    private var lineupWork: DispatchWorkItem?, dataWork: DispatchWorkItem?
    private var lineup: GuideLineup?, data: [String: Any]?
    private var appliedLineup = 0, appliedData = 0
    private var rowDelivery = GuideRowDelivery()

    init(lineup: @escaping (GuideLineup) -> Void, data: @escaping ([String: Any]) -> Void,
         acknowledge: @escaping (Int, Bool) -> Void, canReplace: @escaping () -> Bool = { true }) {
        applyLineup = lineup
        applyData = data
        self.acknowledge = acknowledge
        self.canReplace = canReplace
        largeRails.countLimit = 4
        smallRails.countLimit = 16
    }

    deinit { lineupWork?.cancel(); dataWork?.cancel() }

    private static func parse(_ json: String) -> [String: Any]? {
        try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
    }

    private func decodeLineup(_ wire: String) -> GuideLineup? {
        if wire.first == "{" {
            return Self.parse(wire).flatMap(GuideLineup.init)
        }
        guard let first = wire.firstIndex(of: ":"),
              let second = wire[wire.index(after: first)...].firstIndex(of: ":"),
              let generation = Int(wire[..<first]),
              let id = Int(wire[wire.index(after: first)..<second]) else { return nil }
        let key = NSNumber(value: id)
        if let existing = largeRails.object(forKey: key) ?? smallRails.object(forKey: key) {
            return GuideLineup(generation: generation, reusing: existing.lineup)
        }
        guard let channels = try? JSONSerialization.jsonObject(with: Data(wire[wire.index(after: second)...].utf8)) as? [[String: Any]],
              let next = GuideLineup(["channels": channels, "generation": generation]) else { return nil }
        let cache = channels.count > 1000 ? largeRails : smallRails
        cache.setObject(CachedRail(next), forKey: key)
        return next
    }

    func setLineup(_ json: String) {
        lineupRequest += 1
        let request = lineupRequest
        lineupWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let next = self?.decodeLineup(json) else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, request == self.lineupRequest,
                      next.generation > (self.lineup?.generation ?? 0) else { return }
                self.lineup = next
                self.publish()
            }
        }
        lineupWork = work
        lineupQueue.async(execute: work)
    }

    func setData(_ json: String) {
        dataRequest += 1
        let request = dataRequest
        dataWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let next = Self.parse(json), let generation = next["generation"] as? Int else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, request == self.dataRequest,
                      generation > (self.data?["generation"] as? Int ?? 0) else { return }
                self.data = next
                self.publish()
            }
        }
        dataWork = work
        dataQueue.async(execute: work)
    }

    func publish() {
        guard let lineup, let data, data["lineup"] as? Int == lineup.generation,
              let generation = data["generation"] as? Int, generation > appliedData else { return }
        guard lineup.generation == appliedLineup || canReplace() else { return }
        appliedData = generation
        let delivery = data["delivery"] as? Int ?? generation
        guard let frame = rowDelivery.resolve(data, delivery: delivery, lineup: lineup.generation) else {
            acknowledge(delivery, true)
            return
        }
        if lineup.generation != appliedLineup {
            appliedLineup = lineup.generation
            applyLineup(lineup)
        }
        applyData(frame)
        acknowledge(delivery, false)
    }
}
