import Foundation

@main
struct GuideRunwayProbe {
    static func main() {
        let drawing: [String: Any] = ["originX": 0, "cells": [
            ["x": 2, "width": 56], ["x": 62, "width": 26],
            ["x": 92, "width": 56], ["x": 212, "width": 56],
        ]]
        let spans = GuideLoadedSpans(drawing)
        precondition(spans.intersects(55, 65))
        precondition(!spans.intersects(160, 200))
        let shifted = spans.shifted(by: 1440)
        precondition(!shifted.intersects(55, 65))
        let content = CGSize(width: 1440, height: 1200)
        let viewport = CGSize(width: 180, height: 360)
        let pastListings = guideViewportOffset(CGPoint(x: 420, y: 58), content: content, viewport: viewport)
        precondition(!spans.intersects(pastListings.x, pastListings.x + viewport.width))
        precondition(pastListings.x == 420, "Unknown listings do not shorten the scrollable timeline")
        precondition(guideViewportOffset(CGPoint(x: 2000, y: 58), content: content, viewport: viewport).x == 1260,
                     "The last viewport ends at the calendar boundary")

        var waiting = GuideRunwayWait()
        precondition(!waiting.mayPass(edge: 90, now: 0))
        precondition(!waiting.mayPass(edge: 90.5, now: 0.59), "Subpixel changes do not move the loaded edge")
        precondition(!waiting.mayPass(edge: 150, now: 0.60), "Give new listings time to extend the runway")
        precondition(!waiting.mayPass(edge: 150, now: 1.19))
        precondition(waiting.mayPass(edge: 150, now: 1.21), "A dead server must not stop navigation indefinitely")
        waiting.reset()
        precondition(!waiting.mayPass(edge: nil, now: 2))
        precondition(waiting.mayPass(edge: nil, now: 2.61))
        let rowHeight: CGFloat = 54
        var y: CGFloat = 0, speed: CGFloat = 0
        let last = guideViewportOffset(CGPoint(x: 420, y: 2_000_000), content: content, viewport: viewport).y
        for _ in 0..<120 where y < last {
            let step = guideTouchFlingStep(distance: last - y, speed: speed, elapsed: 1 / 60,
                unit: rowHeight, horizontal: false)
            precondition(step.delta > 0, "Missing programme rows must not stall the fling")
            y += step.delta
            speed = step.speed
        }
        precondition(y == last, "Momentum stops at the last viewport")
        let reverse = guideTouchFlingStep(distance: -80, speed: 0, elapsed: 1 / 60,
            unit: rowHeight, horizontal: false)
        precondition(reverse.delta < 0, "A new gesture reverses travel immediately")
        televisionTravel()
        televisionSelection()
        rowDeliveries()
        listingClock()
    }

    static func televisionSelection() {
        let cursor = GuideLineupCursor(channel: "b", row: 1)
        precondition(cursor.restoredRow(in: ["b": 2, "a": 1, "c": 0], count: 3) == 2)
        precondition(cursor.restoredRow(in: ["a": 0, "c": 1], count: 2) == 1)
        precondition(cursor.restoredRow(in: ["c": 0], count: 1) == 0)
        precondition(cursor.restoredRow(in: [:], count: 0) == nil)
        precondition(cursor.restoredRow(in: ["b": 0], count: 1) == 0)
        let previous = ["a", "b", "c", "d"]
        precondition(cursor.restoredRow(in: ["a": 2, "c": 0, "d": 1], count: 3, previousCount: previous.count) { previous[$0] } == 0)
        precondition(cursor.restoredRow(in: ["d": 0, "x": 1], count: 2, previousCount: previous.count) { previous[$0] } == 0)

        let announced = GuideItem(id: "episode-a", minute: 59.5, span: 0.5)
        let adjacent = GuideItem(id: "episode-b", minute: 60, span: 30)
        let items = GuideItems([announced, adjacent], minutes: 180)
        precondition(items.accessibilityItem(announced: announced)?.id == announced.id,
                     "A fractional programme at the visible edge activates its own ID")
        let moved = GuideItem(id: announced.id, minute: 120, span: 30)
        precondition(GuideItems([adjacent, moved], minutes: 180).accessibilityItem(announced: announced)?.minute == 120)
        let replacement = GuideItem(id: "episode-c", minute: announced.minute, span: announced.span)
        precondition(GuideItems([replacement, adjacent], minutes: 180).accessibilityItem(announced: announced) == nil,
                     "A replacement at the old minute never receives the announcement's activation")
        let gap = items[0]
        precondition(gap.id.isEmpty && items.accessibilityItem(announced: gap)?.minute == 0)
        let filled = GuideItem(id: "new", minute: 0, span: 59.5)
        precondition(GuideItems([filled, announced], minutes: 180).accessibilityItem(announced: gap) == nil)
    }

    static func televisionTravel() {
        let row: CGFloat = 96, scale: CGFloat = 6
        for frames in [60, 120] {
            let elapsed = 1 / Double(frames)
            var down: CGFloat = 0, right: CGFloat = 0
            for frame in 0..<(frames * 5) {
                let heldFor = Double(frame) * elapsed
                down += GuideTVDirection.down.distance(elapsed: elapsed, heldFor: heldFor, row: row, scale: scale)
                right += GuideTVDirection.right.distance(elapsed: elapsed, heldFor: heldFor, row: row, scale: scale)
            }
            precondition(down / row >= 40, "Cover at least eight rows per second")
            precondition(right / scale >= 360, "Cover at least six hours in five seconds")
        }
        let up = GuideTVDirection.up.distance(elapsed: 1, heldFor: 1, row: row, scale: scale)
        precondition(abs(up + 38.4) < 0.001, "A delayed frame cannot advance an entire row")
        precondition(GuideTVDirection.left.step == -1 && !GuideTVDirection.right.vertical)
        let content = CGSize(width: 9600, height: 1000000)
        let viewport = CGSize(width: 1600, height: 600)
        let left: CGFloat = 2473.5
        let next = guideViewportOffset(CGPoint(x: left, y: 2000000), content: content, viewport: viewport)
        precondition(next.x == left, "Vertical motion keeps the clock position")
        precondition(next.y == 999400, "Clamp to the last full viewport")
    }

    static func rowDeliveries() {
        var receiver = GuideRowDelivery()
        let first: [String: Any] = [
            "rowDelta": ["base": 0, "keep": [:] as [String: Int]],
            "rows": [["id": "a"]], "drawings": [["channelId": "a"]],
        ]
        precondition(receiver.resolve(first, delivery: 1, lineup: 3) != nil)
        let next: [String: Any] = [
            "rowDelta": ["base": 1, "keep": ["a": 1]], "rows": [["id": "b"]],
        ]
        let accepted = receiver.resolve(next, delivery: 3, lineup: 3)
        let rows = accepted?["rows"] as? [[String: Any]] ?? []
        let drawings = accepted?["drawings"] as? [[String: Any]] ?? []
        precondition(Set(rows.compactMap { $0["id"] as? String }) == ["a", "b"])
        precondition(drawings.first?["rowRevision"] as? Int == 1)
        let invalid: [String: Any] = ["rowDelta": ["base": 3, "keep": ["a": 2]]]
        precondition(receiver.resolve(invalid, delivery: 4, lineup: 3) == nil)
        precondition(receiver.resolve(next, delivery: 5, lineup: 4) == nil)
        precondition(receiver.resolve(first, delivery: 6, lineup: 4) != nil)
    }

    static func listingClock() {
        let data: [String: Any] = [
            "androidClock": ["locale": "en-CA", "minutesLeft": "{minutes} min left", "watchChannel": "Watch {channel}"],
            "startsAt": 0, "clockAt": 900_000, "scale": 4,
        ]
        let clock = GuideListingClock(data)!
        let cell: [String: Any] = [
            "x": 2, "width": 116, "title": "Programme", "detail": "6:00–6:30",
            "clock": ["details": true, "episode": "Episode 1", "replayUntil": 3_600_000],
            "android": ["recording": "conflict"],
        ]
        let result = (clock.drawing(["originX": 0, "cells": [cell]], touch: false)["cells"] as? [[String: Any]])?.first
        precondition(result?["airing"] as? Bool == true)
        precondition((result?["elapsed"] as? NSNumber)?.doubleValue == 60)
        precondition(result?["detail"] as? String == "15 min left · Episode 1")
        precondition(result?["title"] as? String == "○ Programme")
        // Every programme on air the minute it begins, at any scale the guide is drawn at.
        for start in stride(from: 5.0, to: 1440, by: 5) {
            let scale = 1328 / 187.0, origin = 33 * scale
            var begun = data; begun["scale"] = scale; begun["clockAt"] = start * 60_000
            let cells = [start - 5, start].map { ["x": $0 * scale + 2 - origin, "width": 5 * scale - 4, "clock": [String: Any]()] as [String: Any] }
            let drawn = GuideListingClock(begun)!.drawing(["originX": origin, "cells": cells], touch: false)["cells"] as? [[String: Any]]
            precondition(drawn?.map { $0["airing"] as? Bool == true } == [false, true], "nothing is on air at minute \(start)")
        }
        // A covered guide's place is handed to the next view once, as a moment the day range can move under.
        for number in 0..<10 {
            GuidePlace.keep(GuidePlace(serial: number, topChannel: "top", inset: 12, left: GuidePlace.moment(90, startsAt: 60_000),
                channel: "cursor", minute: GuidePlace.moment(120, startsAt: 60_000)), for: "guide-\(number)")
        }
        precondition(GuidePlace.take("guide-1") == nil, "only the latest guides are remembered")
        let place = GuidePlace.take("guide-9")
        precondition(place?.serial == 9 && place?.inset == 12)
        precondition(GuidePlace.minute(place!.left, startsAt: 60_000) == 90)
        precondition(GuidePlace.minute(place!.minute, startsAt: 60_000 + 3_600_000) == 60)
        precondition(GuidePlace.take("guide-9") == nil)
        precondition(clock.touchFacts(["name": "Test", "loaded": true, "listed": true, "cells": [["at": 0, "span": 30]]])["watch"] as? String == "Watch Test")
        precondition(GuideListingClock.accessibilityLabel(channel: "Test", name: "Programme", start: "6:00", end: "7:00", legacy: "") == "Test. Programme. 6:00. 7:00")
    }
}
