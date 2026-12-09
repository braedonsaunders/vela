import Foundation

@main struct Probe {
    static func main() {
        var seek = LocalSeekLanding(request: UUID(), target: 50, departure: 60)
        // Old playback is still moving before the engine accepts the command.
        precondition(seek.observe(seeking: false, picture: 59, position: 59) == nil)
        precondition(seek.observe(seeking: false, picture: 60, position: 60) == nil)
        seek.dispatch()
        seek.began(ticket: 11)

        // A backward skip from 60 to 50 actually lands at 54, without a landing event.
        precondition(seek.observe(seeking: true, picture: 60.1, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54.2, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54.4, position: 54.4) == 54.4)

        // A moving clock over a held frame cannot complete a seek.
        var held = LocalSeekLanding(request: UUID(), target: 104, departure: 100)
        held.dispatch()
        held.began(ticket: 12)
        precondition(held.observe(seeking: false, picture: 100, position: 104) == nil)
        precondition(held.observe(seeking: false, picture: 100, position: 105) == nil)
        precondition(held.observe(seeking: false, picture: nil, position: 106) == nil)
        precondition(held.observe(seeking: false, picture: 107, position: 107) == nil)
        precondition(held.observe(seeking: true, picture: 108, position: 108) == nil)
        precondition(held.observe(seeking: false, picture: 109, position: 109) == nil)

        let latest = UUID()
        var pending: LocalSeekLanding? = LocalSeekLanding(request: latest, target: 40, departure: 54)
        pending?.dispatch()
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
        rejected?.dispatch()
        precondition(LocalSeekLanding.finish(&rejected, .rejected(ticket: 16, target: 73)) == nil)
        let declined = LocalSeekLanding.finish(&rejected, .rejected(ticket: 17, target: 75))
        precondition(declined?.request == latest && declined?.position == 54 && rejected == nil)
        var deferred: LocalSeekLanding? = seek
        precondition(LocalSeekLanding.finish(&deferred, .rejected(ticket: 11, target: 49))?.position == 60)
        precondition(deferred == nil)
    }
}
