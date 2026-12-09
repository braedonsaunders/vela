import Foundation

@main struct Probe {
    static func main() {
        // Playing without a picture reports buffering; every other phase, or a presented frame, reports itself.
        precondition(FirstFrameReport.state(.playing, awaitingFrame: true) == "buffering")
        precondition(FirstFrameReport.state(.playing, awaitingFrame: false) == nil)
        precondition(FirstFrameReport.state(.paused, awaitingFrame: true) == nil)
        precondition(FirstFrameReport.state(.buffering, awaitingFrame: true) == nil)

        // Sent while playing without a frame; the picture's arrival is due at once.
        var report = FirstFrameReport()
        precondition(!report.presented(.playing, awaitingFrame: false))
        report.sent(.playing, awaitingFrame: true)
        precondition(report.presented(.playing, awaitingFrame: false))

        // A stall before the picture is not the picture, and does not lose its arrival.
        precondition(!report.presented(.buffering, awaitingFrame: true))
        report.sent(.buffering, awaitingFrame: true)
        precondition(report.presented(.playing, awaitingFrame: false))

        // A reload of the same session, still without its frame, is not the picture either.
        precondition(!report.presented(.loading, awaitingFrame: true))

        // A first observation sent while buffering still makes the picture's arrival due.
        var cold = FirstFrameReport()
        cold.sent(.buffering, awaitingFrame: true)
        precondition(!cold.presented(.paused, awaitingFrame: false))
        precondition(cold.presented(.playing, awaitingFrame: false))

        // Once the picture is reported, nothing more is due; an end or failure leaves nothing to report.
        cold.sent(.playing, awaitingFrame: false)
        precondition(!cold.presented(.playing, awaitingFrame: false))
        var ended = FirstFrameReport()
        ended.sent(.ended, awaitingFrame: true)
        precondition(!ended.sentWithoutFrame)
        var failed = FirstFrameReport()
        failed.sent(.failed, awaitingFrame: true)
        precondition(!failed.sentWithoutFrame)

        // A new session starts clean.
        var renewed = FirstFrameReport()
        renewed.sent(.playing, awaitingFrame: true)
        renewed.reset()
        precondition(!renewed.presented(.playing, awaitingFrame: false))
    }
}
