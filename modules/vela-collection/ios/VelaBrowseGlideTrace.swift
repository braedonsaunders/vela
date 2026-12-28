#if os(tvOS)
import ExpoModulesCore
import os
import UIKit

final class BrowseGlideTrace {
    static let enabled = ProcessInfo.processInfo.environment["VELA_APPLE_GLIDE_TRACE"] == "1"
    private static let log = Logger(subsystem: "app.ether.vela", category: "BrowseGlide")
    private let surface: String
    private var rows: [(Double, CGFloat, String)] = []

    init(_ surface: String) { self.surface = surface }

    func append(_ dt: Double, _ distance: CGFloat, _ reason: String) {
        if rows.count < 720 { rows.append((dt, distance, reason)) }
    }

    func finish() {
        guard !rows.isEmpty else { return }
        let trace = rows
        let surface = surface
        rows.removeAll(keepingCapacity: true)
        DispatchQueue.global(qos: .utility).async {
            Self.log.notice("Browse glide begin surface=\(surface, privacy: .public) ticks=\(trace.count)")
            for (dt, distance, reason) in trace {
                let ms = Int((dt * 1000).rounded())
                let tenthPt = Int((distance * 10).rounded())
                Self.log.notice("Browse glide tick surface=\(surface, privacy: .public) dtMs=\(ms) moveTenthPt=\(tenthPt) reason=\(reason, privacy: .public)")
            }
            Self.log.notice("Browse glide end surface=\(surface, privacy: .public)")
        }
    }
}

#endif
