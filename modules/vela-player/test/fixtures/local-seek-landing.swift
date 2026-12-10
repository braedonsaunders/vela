import Foundation

@main struct Probe {
    static func main() {
        subtitleWindowPolling()
        var seek = LocalSeekLanding(request: UUID(), target: 50, departure: 60)
        // Old playback is still moving before the engine accepts the command.
        precondition(seek.observe(seeking: false, picture: 59, position: 59) == nil)
        precondition(seek.observe(seeking: false, picture: 60, position: 60) == nil)
        precondition(seek.takeTarget(request: seek.request, ready: true) == 50)
        seek.began(ticket: 11)

        // An AppKit or UIKit window follows the latest seek, even when
        // presentation settles it before the async seek call returns.
        let earlier = UUID()
        var subtitles = SubtitleSeekGate()
        subtitles.begin(earlier, target: 90, at: 10)
        subtitles.begin(seek.request, target: seek.target, at: 11)
        precondition(!subtitles.finish(earlier))
        // AVPlayer can stall and return from seek while the ticket is still open.
        seek.stalled(ticket: 11)
        precondition(subtitles.isHolding(at: 14))
        precondition(!subtitles.isHolding(at: 21))
        // A backward skip from 60 to 50 actually lands at 54, without a landing event.
        precondition(seek.observe(seeking: true, picture: 60.1, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54.2, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54.4, position: 54.4) == 54.4)
        var presentingSeek: LocalSeekLanding? = seek
        guard let seekResult = LocalSeekLanding.finish(&presentingSeek, .presented(request: seek.request, position: 54.4)) else {
            preconditionFailure("Presentation should settle the current seek")
        }
        precondition(subtitles.finish(seekResult.request))
        precondition(!subtitles.isHolding(at: 15))
        let window = SubtitleWindow(origin: 60)
        precondition(window.cursor(mediaTime: seekResult.position, previous: nil) == 114_400)
        subtitles.begin(earlier, target: 300, at: 30)
        subtitles.began(ticket: 20, request: seek.request)
        subtitles.began(ticket: 21, request: earlier)
        precondition(!subtitles.landed(ticket: 20))
        precondition(subtitles.isHolding(at: 39))
        // The landing opens the gate before the fallback deadline.
        precondition(subtitles.landed(ticket: 21))
        precondition(!subtitles.isHolding(at: 39))
        // Aether 7.78 reports landing while AVPlayer still renders the old frame.
        let landedAcquisition = subtitles.mediaTime(sourceTime: 54, at: 39)!
        precondition(window.cursor(mediaTime: landedAcquisition, previous: nil) == 360_000)
        precondition(subtitles.mediaTime(sourceTime: 54, at: 45) == 300)
        precondition(subtitles.mediaTime(sourceTime: 299.5, at: 46) == 299.5)
        precondition(subtitles.mediaTime(sourceTime: 304, at: 50) == 304)
        // A tracked seek settles via the command UUID instead of the engine ticket.
        subtitles.begin(seek.request, target: seek.target, at: 50)
        precondition(subtitles.finish(seek.request, landed: true))
        let acquisition = subtitles.mediaTime(sourceTime: 304, at: 51)!
        precondition(window.cursor(mediaTime: acquisition, previous: nil) == 110_000)
        precondition(subtitles.mediaTime(sourceTime: 50.2, at: 52) == 50.2)
        subtitles.begin(earlier, target: 20, at: 50)
        subtitles.reset()
        precondition(!subtitles.isHolding(at: 51) && !subtitles.finish(earlier))

        // A moving clock over a held frame cannot complete a seek.
        var held = LocalSeekLanding(request: UUID(), target: 104, departure: 100)
        precondition(held.takeTarget(request: held.request, ready: true) == 104)
        held.began(ticket: 12)
        precondition(held.observe(seeking: false, picture: 100, position: 104) == nil)
        precondition(held.observe(seeking: false, picture: 100, position: 105) == nil)
        precondition(held.observe(seeking: false, picture: nil, position: 106) == nil)
        precondition(held.observe(seeking: false, picture: 107, position: 107) == nil)
        precondition(held.observe(seeking: true, picture: 108, position: 108) == nil)
        precondition(held.observe(seeking: false, picture: 109, position: 109) == nil)

        let latest = UUID()
        var pending: LocalSeekLanding? = LocalSeekLanding(request: latest, target: 40, departure: 54)
        precondition(pending?.takeTarget(request: latest, ready: true) == 40)
        pending?.began(ticket: 13)
        precondition(LocalSeekLanding.finish(&pending, .landed(ticket: 11, position: 54)) == nil)
        precondition(LocalSeekLanding.finish(&pending, .interrupted(ticket: 11)) == nil)
        precondition(LocalSeekLanding.finish(&pending, .rejected(ticket: 14, target: 40)) == nil)
        let landed = LocalSeekLanding.finish(&pending, .landed(ticket: 13, position: 44))
        precondition(landed?.request == latest && landed?.position == 44 && pending == nil)

        // An audio reload consumes the old request at its restart cursor. A read retry can
        // instead reopen at the departure, including when it interrupts a queued command.
        var audioReload: LocalSeekLanding? = seek
        let resumed = LocalSeekLanding.finish(&audioReload, .reloaded(position: 50))
        precondition(resumed?.request == seek.request && resumed?.position == 50 && audioReload == nil)
        precondition(LocalSeekLanding.finish(&audioReload, .landed(ticket: 11, position: 54)) == nil)
        var readRetry: LocalSeekLanding? = LocalSeekLanding(request: latest, target: 40, departure: 54)
        let retried = LocalSeekLanding.finish(&readRetry, .reloaded(position: 54))
        precondition(retried?.request == latest && retried?.position == 54 && readRetry == nil)

        // A live rejoin supersedes the user ticket. The successor lands independently.
        var liveSeek: LocalSeekLanding? = seek
        let interrupted = LocalSeekLanding.finish(&liveSeek, .interrupted(ticket: 11))
        precondition(interrupted?.request == seek.request && interrupted?.position == 60 && liveSeek == nil)
        liveSeek?.began(ticket: 15)
        precondition(LocalSeekLanding.finish(&liveSeek, .landed(ticket: 15, position: 65)) == nil)

        // Engine rejection can arrive without a preceding .began. Only the matching target's
        // rejection clears this request, while a deferred rejection matches its ticket.
        var rejected: LocalSeekLanding? = LocalSeekLanding(request: latest, target: 75, departure: 54)
        precondition(LocalSeekLanding.finish(&rejected, .rejected(ticket: 16, target: 75)) == nil)
        precondition(rejected?.takeTarget(request: latest, ready: true) == 75)
        precondition(LocalSeekLanding.finish(&rejected, .rejected(ticket: 16, target: 73)) == nil)
        let declined = LocalSeekLanding.finish(&rejected, .rejected(ticket: 17, target: 75))
        precondition(declined?.request == latest && declined?.position == 54 && rejected == nil)
        var deferred: LocalSeekLanding? = seek
        precondition(LocalSeekLanding.finish(&deferred, .rejected(ticket: 11, target: 49))?.position == 60)
        precondition(deferred == nil)

        // Readiness can trigger multiple drain attempts. An older scheduled drain cannot
        // submit to the engine once the user has replaced the queued request.
        let first = UUID()
        var queued = LocalSeekLanding(request: first, target: 40, departure: 90)
        precondition(queued.takeTarget(request: first, ready: false) == nil && queued.queued)
        queued = LocalSeekLanding(request: latest, target: 30, departure: 90)
        precondition(queued.takeTarget(request: first, ready: true) == nil && queued.queued)
        precondition(queued.takeTarget(request: latest, ready: true) == 30)
        precondition(queued.takeTarget(request: latest, ready: true) == nil)

        // The deferred ticket is a placeholder. A paused seek can land solely via the
        // successor's explicit landing, even with no advancing frames to infer it from.
        var handoff: LocalSeekLanding? = queued
        handoff?.began(ticket: 18, deferred: true)
        precondition(handoff?.superseded(ticket: 18) == false && handoff?.request == latest)
        handoff?.began(ticket: 19)
        precondition(LocalSeekLanding.finish(&handoff, .landed(ticket: 18, position: 30)) == nil)
        precondition(LocalSeekLanding.finish(&handoff, .landed(ticket: 19, position: 33))?.position == 33)

        // A native seek can stop seeking while still recovering on the same ticket.
        // The parked clock never completes the request and a late landing still can.
        var recovering: LocalSeekLanding? = seek
        recovering?.stalled(ticket: 11)
        precondition(recovering?.request == seek.request)
        precondition(recovering?.observe(seeking: false, picture: 60, position: 50) == nil)
        precondition(recovering?.observe(seeking: false, picture: 60, position: 50) == nil)
        let late = LocalSeekLanding.finish(&recovering, .landed(ticket: 11, position: 53))
        precondition(late?.request == seek.request && late?.position == 53 && recovering == nil)

        // A read retry starts at the departure, even when the presentation tracker cached
        // the optimistic target. Waiting for the reopened source must keep the same cursor.
        var presentation = PresentationProgress()
        var reading = PresentationProgress.Reading(clock: 40, sourceClock: 90, now: 1,
                                                   playing: true, seeking: true, waiting: true,
                                                   framesExpected: true, newestFrame: nil)
        precondition(presentation.observe(reading).position == 40)
        presentation.restart(at: 90)
        reading.clock = .nan
        reading.seeking = false
        precondition(presentation.observe(reading).position == 90)
        var newest: LocalSeekLanding? = queued
        precondition(LocalSeekLanding.finish(&newest, .presented(request: first, position: 40)) == nil)
        precondition(newest?.request == latest)

        // A retry interrupts the in-flight seek. Requests received during backoff belong
        // to the replacement load, which opens at the latest target.
        var backoff: LocalSeekLanding? = seek
        precondition(LocalSeekLanding.openingPosition(backoff, at: 60, adoptingQueuedSeek: true,
                                                     supportsInitialPosition: true) == 60)
        precondition(LocalSeekLanding.finish(&backoff, .reloaded(position: 60))?.position == 60)
        backoff = LocalSeekLanding(request: first, target: 40, departure: 60)
        let loading = LocalSeekLanding.LoadPhase.loading
        precondition(backoff?.takeTarget(request: first, ready: loading.acceptsSeek) == nil)
        backoff = LocalSeekLanding(request: latest, target: 25, departure: 60)
        precondition(LocalSeekLanding.openingPosition(backoff, at: 60, adoptingQueuedSeek: false,
                                                     supportsInitialPosition: true) == 60)
        guard let retryStart = LocalSeekLanding.openingPosition(backoff, at: 60, adoptingQueuedSeek: true,
                                                               supportsInitialPosition: true) else {
            preconditionFailure("The replacement VOD load must be able to open at the latest target")
        }
        let reopened = LocalSeekLanding.finish(&backoff, .reloaded(position: retryStart))
        precondition(retryStart == 25 && reopened?.request == latest && reopened?.position == 25 && backoff == nil)

        // The first resolved URL can also carry a request accepted before the load started.
        let startup = LocalSeekLanding(request: latest, target: 35, departure: 0)
        precondition(LocalSeekLanding.openingPosition(startup, at: 80, adoptingQueuedSeek: true,
                                                     supportsInitialPosition: true) == 35)
        var liveBackoff: LocalSeekLanding? = startup
        precondition(LocalSeekLanding.openingPosition(liveBackoff, at: 80, adoptingQueuedSeek: true,
                                                     supportsInitialPosition: false) == nil)
        precondition(liveBackoff?.takeTarget(request: latest, ready: true) == 35)

        // A ready engine can take the newer seek while the older audio correction awaits
        // landing. The correction's ticket must not claim or settle the user request.
        var duringCorrection: LocalSeekLanding? = LocalSeekLanding(request: latest, target: 120, departure: 90)
        let correctingAudio = LocalSeekLanding.LoadPhase.correctingAudio
        precondition(duringCorrection?.takeTarget(request: latest, ready: correctingAudio.acceptsSeek) == 120)
        precondition(duringCorrection?.superseded(ticket: 20) == false)
        duringCorrection?.began(ticket: 21)
        precondition(LocalSeekLanding.finish(&duringCorrection, .landed(ticket: 20, position: 90)) == nil)
        let corrected = LocalSeekLanding.finish(&duringCorrection, .landed(ticket: 21, position: 123))
        precondition(corrected?.request == latest && corrected?.position == 123 && duringCorrection == nil)
    }

    static func subtitleWindowPolling() {
        let unavailable = NSError(domain: "VelaMediaHTTP", code: 503)
        var polling = SubtitleWindowPolling()
        precondition(polling.isDue(at: 10))
        for (time, delay) in [(10.0, 1.0), (11.0, 2.0), (13.0, 4.0)] {
            polling.refused(unavailable, at: time)
            precondition(!polling.failed && !polling.isDue(at: time + delay - 0.01))
            precondition(polling.isDue(at: time + delay))
        }
        // A seek during the third backoff starts a new window immediately, with its own budget.
        polling.resetWindow()
        precondition(polling.isDue(at: 14))
        for (time, delay) in [(14.0, 1.0), (15.0, 2.0), (17.0, 4.0)] {
            polling.refused(unavailable, at: time)
            precondition(!polling.failed && !polling.isDue(at: time + delay - 0.01))
            precondition(polling.isDue(at: time + delay))
        }
        polling.refused(unavailable, at: 21)
        precondition(polling.failed && !polling.isDue(at: 100))
        polling.resetWindow()
        precondition(!polling.failed && polling.isDue(at: 100))
        polling.refused(unavailable, at: 100)
        precondition(!polling.failed && !polling.isDue(at: 100.99) && polling.isDue(at: 101))

        // A success resets the response count.
        polling.received(complete: false, at: 101)
        precondition(!polling.isDue(at: 101.99) && polling.isDue(at: 102))
        polling.refused(unavailable, at: 102)
        precondition(polling.isDue(at: 103))
        polling.received(complete: true, at: 103)
        precondition(!polling.isDue(at: 200))
        polling.resetWindow()
        precondition(polling.isDue(at: 200))

        polling.refused(NSError(domain: "VelaMediaHTTP", code: 403), at: 200)
        precondition(polling.failed && !polling.isDue(at: 201))
    }
}
