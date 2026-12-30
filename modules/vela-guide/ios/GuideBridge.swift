import Foundation

struct GuideLineup {
    let generation: Int
    let channels: [[String: Any]]
    let indices: [String: Int]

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
    }

    deinit { lineupWork?.cancel(); dataWork?.cancel() }

    private static func parse(_ json: String) -> [String: Any]? {
        try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
    }

    func setLineup(_ json: String) {
        lineupRequest += 1
        let request = lineupRequest
        lineupWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let raw = Self.parse(json), let next = GuideLineup(raw) else { return }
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
