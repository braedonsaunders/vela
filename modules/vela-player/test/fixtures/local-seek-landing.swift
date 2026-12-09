import Foundation

@main struct Probe {
    static func main() {
        var seek = LocalSeekLanding(request: UUID())
        // Old playback is still moving before the engine accepts the command.
        precondition(seek.observe(seeking: false, picture: 59, position: 59) == nil)
        precondition(seek.observe(seeking: false, picture: 60, position: 60) == nil)
        seek.began(ticket: 11)

        // A backward skip from 60 to 50 actually lands at 54, without a landing event.
        precondition(seek.observe(seeking: true, picture: 60.1, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54.2, position: 50) == nil)
        precondition(seek.observe(seeking: false, picture: 54.4, position: 54.4) == 54.4)

        // A moving clock over a held frame cannot complete a seek.
        var held = LocalSeekLanding(request: UUID())
        held.began(ticket: 12)
        precondition(held.observe(seeking: false, picture: 100, position: 104) == nil)
        precondition(held.observe(seeking: false, picture: 100, position: 105) == nil)
        precondition(held.observe(seeking: false, picture: nil, position: 106) == nil)
        precondition(held.observe(seeking: false, picture: 107, position: 107) == nil)
        precondition(held.observe(seeking: true, picture: 108, position: 108) == nil)
        precondition(held.observe(seeking: false, picture: 109, position: 109) == nil)

        // Only the latest command's ticket is accepted, including when playback is paused.
        var newer = LocalSeekLanding(request: UUID())
        precondition(newer.request != seek.request)
        precondition(newer.landed(ticket: 11, position: 54) == nil)
        newer.began(ticket: 13)
        precondition(newer.landed(ticket: 11, position: 54) == nil)
        precondition(newer.landed(ticket: 13, position: 44) == 44)
        newer.superseded(ticket: 13)
        newer.began(ticket: 14)
        precondition(newer.landed(ticket: 13, position: 44) == nil)
        precondition(newer.landed(ticket: 14, position: 34) == nil)
        precondition(newer.observe(seeking: false, picture: 34, position: 34) == nil)
        precondition(newer.observe(seeking: false, picture: 35, position: 35) == nil)
    }
}
