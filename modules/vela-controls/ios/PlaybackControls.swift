import UIKit

/// A control which can accept the existing scoped tvOS focus hand-off.
@MainActor
public protocol PlaybackControlsFocusTarget: AnyObject {
    func requestPlaybackFocus()
}

/// A player on screen the controls read from and act on. The player module implements it, so this
/// module does not need to know the player.
@MainActor
public protocol PlaybackControlsSource: AnyObject {
    func readControls(session: String, source: Int) -> PlaybackControls.Clock?
    func performControls(session: String, source: Int, action: String, seconds: Double) -> Bool
}

/// UI-thread playback access for the controls, scoped to the watch and its source.
@MainActor
public enum PlaybackControls {
    public struct Clock {
        public let position: Double
        public let duration: Double
        public let bufferStart: Double
        public let bufferEnd: Double
        public let liveStart: Double
        public let liveEdge: Double
        public let running: Bool
        public let speed: Double

        public init(position: Double, duration: Double, bufferStart: Double, bufferEnd: Double,
                    liveStart: Double, liveEdge: Double, running: Bool, speed: Double) {
            self.position = position
            self.duration = duration
            self.bufferStart = bufferStart
            self.bufferEnd = bufferEnd
            self.liveStart = liveStart
            self.liveEdge = liveEdge
            self.running = running
            self.speed = speed
        }
    }

    private static let views = NSHashTable<AnyObject>.weakObjects()

    public static func add(_ view: PlaybackControlsSource) { views.add(view) }
    public static func remove(_ view: PlaybackControlsSource) { views.remove(view) }

    public static func read(session: String, source: Int) -> Clock? {
        for case let view as PlaybackControlsSource in views.allObjects {
            if let clock = view.readControls(session: session, source: source) { return clock }
        }
        return nil
    }

    @discardableResult
    public static func perform(session: String, source: Int, action: String, seconds: Double = 0) -> Bool {
        for case let view as PlaybackControlsSource in views.allObjects {
            if view.performControls(session: session, source: source, action: action, seconds: seconds) { return true }
        }
        return false
    }
}
