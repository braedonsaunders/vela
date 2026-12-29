import UIKit
import os

final class GuideNativeDiagnostics {
    private static let log = Logger(subsystem: "app.ether.vela", category: "native-guide")
    private let surface: String
    private var link: CADisplayLink?
    private var keys: [TimeInterval] = []
    private var deadline: CFTimeInterval = 0, start: CFTimeInterval = 0, previous: CFTimeInterval = 0
    private var frames = 0, worst: CFTimeInterval = 0
    private var firstRows: Int?
    private lazy var target = Target(self)

    private final class Target: NSObject {
        weak var probe: GuideNativeDiagnostics?
        init(_ probe: GuideNativeDiagnostics) { self.probe = probe }
        @objc func frame(_ link: CADisplayLink) { probe?.frame(link) }
    }

    init(surface: String) { self.surface = surface }
    deinit { link?.invalidate() }

    static func trace(_ line: String) {
        log.notice("\(line, privacy: .public)")
    }
    func firstDraw(rows: Int) {
        firstRows = rows
        sample()
    }
    func key(_ timestamp: TimeInterval) {
        keys.append(timestamp)
        sample()
    }
    func sample() {
        let time = CACurrentMediaTime()
        deadline = time + 1.1
        guard link == nil else { return }
        start = time; previous = 0; frames = 0; worst = 0
        let display = CADisplayLink(target: target, selector: #selector(Target.frame(_:)))
        display.add(to: .main, forMode: .common)
        link = display
    }
    func stop() {
        link?.invalidate(); link = nil
        keys.removeAll(keepingCapacity: true)
        firstRows = nil
    }
    private func frame(_ display: CADisplayLink) {
        let time = display.timestamp
        if let firstRows {
            Self.trace("Vela native \(surface) opening first cells drawn rows=\(firstRows) target=\(display.targetTimestamp)")
            self.firstRows = nil
        }
        for key in keys {
            Self.log.notice("Vela native \(self.surface, privacy: .public) key \(key * 1000, privacy: .public) drawn \(display.targetTimestamp * 1000, privacy: .public)")
        }
        keys.removeAll(keepingCapacity: true)
        frames += 1
        if previous > 0 { worst = max(worst, time - previous) }
        previous = time
        if time - start >= 1 {
            Self.log.notice("Vela native \(self.surface, privacy: .public) frames \(self.frames, privacy: .public) worst \(self.worst * 1000, privacy: .public)ms")
            start = time; frames = 0; worst = 0
        }
        if time >= deadline { stop() }
    }
}
