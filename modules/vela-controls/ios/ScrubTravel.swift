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
