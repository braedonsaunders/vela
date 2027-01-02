/// A click on the remote moves one step, however firmly it is pressed. Only a press this long (the
/// system's own long press, and Android's first key repeat) makes the thumb run.
let remoteHoldDelay = 0.5

func remoteHoldRuns(_ held: Double) -> Bool { held >= remoteHoldDelay }

func scrubTravel(position: Double, start: Double, end: Double, step: Double, held: Double, elapsed: Double) -> Double {
    guard end > start, step != 0 else { return position }
    let acceleration = 2 + min(8, max(0, held) / 0.5)
    let speed = min(abs(step) * acceleration, (end - start) * 0.18)
    let distance = speed * min(0.040, max(0, elapsed))
    return min(end, max(start, position + (step < 0 ? -distance : distance)))
}

/// What becomes of the place the thumb was moved to. A hold moves it by itself, so it needs the finger: on a
/// channel a thumb that ran to the oldest moment stands there until Select, and a hold that did not end in
/// a release never moves the picture. The same rules as Android's ScrubTravel.kt.
struct ScrubChoice {
    enum End { case commit, wait, cancel }

    /// Seconds a thumb that ran to the oldest moment waits for Select.
    static let wait = 10.0

    /// Only Select takes the picture there: grabbed with Select, or run to the oldest moment.
    private(set) var needsSelect = false
    /// It stands there because it ran, not because the viewer grabbed it: it goes back by itself.
    private(set) var fleeting = false
    private(set) var moved = false
    private(set) var ran = false

    mutating func grab() { needsSelect = true }
    mutating func step() { moved = true }

    /// Returns whether the run ends here.
    mutating func run(to position: Double, start: Double, live: Bool) -> Bool {
        moved = true
        ran = true
        guard live, position <= start else { return false }
        fleeting = fleeting || !needsSelect
        needsSelect = true
        return true
    }

    /// Select on a thumb that was grabbed and not moved lets go of it: the picture has played on meanwhile.
    func select() -> End { needsSelect && !moved ? .cancel : .commit }
    func release() -> End { needsSelect ? .wait : .commit }
    /// The focus went elsewhere, with the key perhaps still down.
    func leave(holding: Bool) -> End { needsSelect || (holding && ran) ? .cancel : .commit }

    var reason: String { needsSelect ? "timeline-select" : ran ? "timeline-hold" : "timeline" }
}
