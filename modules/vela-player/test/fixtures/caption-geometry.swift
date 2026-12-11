// Compiled with ../../ios/CaptionGeometry.swift by caption-geometry.test.ts. Points, Y growing downward.
import Darwin
import Foundation

func check(_ condition: Bool, _ message: String) {
    if !condition { FileHandle.standardError.write((message + "\n").data(using: .utf8)!); exit(1) }
}
func rect(_ y0: CGFloat, _ y1: CGFloat, x0: CGFloat = 100, x1: CGFloat = 540) -> CGRect {
    CGRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
}
let picture = CGRect(x: 0, y: 0, width: 640, height: 360), bounds = picture
func edge(_ insets: [String: Any], in frame: CGRect = picture, bounds: CGRect = bounds) -> CGFloat? {
    CaptionGeometry.reservedEdge(picture: frame, available: CaptionInsets(insets).fit(frame, in: bounds))
}
func lifts(_ frames: [CGRect], _ edge: CGFloat? = 300, screen: CGRect = bounds, pixel: CGFloat = 1, forced: [Bool] = []) -> [CGFloat] {
    let amounts = CaptionGeometry.bitmapLifts(frames, forced: IndexSet(forced.indices.filter { forced[$0] }), edge: edge, screen: screen, pixel: pixel)
    let moved = zip(frames, amounts).map { $0.offsetBy(dx: 0, dy: -$1) }
    for i in moved.indices {
        for j in moved.indices where j < i {
            check(moved[i].intersection(moved[j]).isEmpty, "bitmap collision: \(frames) lifts \(amounts)")
        }
    }
    return amounts
}

@main
enum CaptionGeometryProbe {
    static func main() {
        // Only a bottom reservation over the picture counts, however thin; side or top insets and controls in a
        // letterbox bar move nothing.
        check(edge([:]) == nil && edge(["left": 62, "right": 62]) == nil && edge(["top": 40]) == nil, "no band")
        let tall = CGRect(x: 0, y: 75, width: 800, height: 450)
        check(edge(["bottom": 60], in: tall, bounds: CGRect(x: 0, y: 0, width: 800, height: 600)) == nil, "controls in the bar")
        check(edge(["bottom": 0.4]) == 359.6 && edge(["bottom": 60, "left": 62]) == 300, "thin band, bottom with side")

        // Styled dialogue moves by exactly its visible overlap, and not at all when clear; a block too tall for the
        // room stops at the picture's top with its full height, its bottom still under the band.
        func lift(_ top: CGFloat, _ bottom: CGFloat, _ edge: CGFloat?) -> CGFloat { CaptionGeometry.lift(top: top, bottom: bottom, edge: edge, ceiling: 0) }
        check(lift(250, 346, 300) == 46 && lift(250, 290, 300) == 0 && lift(250, 346, nil) == 0, "overlap")
        check(lift(20, 346, 300) == 20 && lift(0, 346, 300) == 0, "capped at the top")

        let sign: [UInt32] = [10, 0, 0, 0], dialogue: [UInt32] = [0, 0, 0, 20]
        let base: [UInt32] = [10, 0, 0, 20]
        check(CaptionGeometry.blockedLifts(base: base, dialogue: dialogue, signs: sign, width: 1) == IndexSet(integersIn: 2...4), "only the colliding lift is blocked")
        check(CaptionGeometry.blockedLifts(base: [0, 10, 0, 20], dialogue: dialogue, signs: sign, width: 1) == nil, "sign relaid out")

        check(CaptionGeometry.blockedLifts(base: [1,0,0,2], dialogue: [0,0,0,2], signs: [1,0,0,0], width: 2) == nil, "diagonal source neighbours")
        check(CaptionGeometry.blockedLifts(base: [1,0,0,0,0,0,0,2], dialogue: [0,0,0,0,0,0,0,2], signs: [1,0,0,0,0,0,0,0], width: 2)
              == IndexSet(integersIn: 2...4), "diagonal destination guard")
        // Two-pixel runs separated by a clear row, with a sign in the neighbouring column.
        let columns: [UInt32] = [1, 1, 1, 0, 0, 0, 2, 0, 2, 0]
        check(CaptionGeometry.blockedLifts(base: columns, dialogue: columns.map { $0 == 2 ? $0 : 0 },
                                          signs: columns.map { $0 == 1 ? $0 : 0 }, width: 2)
              == IndexSet(integersIn: 1...5), "column run collision distances")

        let mixed = [rect(295, 312), rect(320, 340)]
        check(lifts(mixed, forced: [true, false]) == [0, 7], "forced sign inside band")
        check(lifts(mixed, forced: [true, true]) == [0, 0], "all-forced display set stays stationary")
        check(lifts(mixed) == [0, 7], "unforced display set lifts the bottom row")
        check(lifts([rect(320, 340)], forced: [true]) == [0], "sole forced bitmap stays stationary")
        check(lifts(mixed, forced: [false, true]) == [0, 0], "forced anchor keeps both bitmaps stationary")
        check(lifts([rect(295, 305), rect(312, 320), rect(330, 350)], forced: [false, false, true]) == [0, 0, 0], "forced anchor keeps upper rows stationary")
        check(lifts([rect(296, 312, x0: 0, x1: 80), rect(312, 335, x0: 100, x1: 200), rect(325, 340, x0: 210, x1: 300)])
              == [0, 40, 40], "side-by-side pieces sharing the lowest rows")
        check(lifts([rect(293, 316, x0: 0, x1: 80), rect(312, 335, x0: 100, x1: 200), rect(325, 340, x0: 210, x1: 300)])
              == [0, 40, 40], "row membership is direct")
        let anchor = rect(312, 340, x0: 0, x1: 100)
        check(lifts([anchor, rect(306, 330, x0: 110, x1: 200)], forced: [false, true]) == [40, 0], "forced row piece stays put")
        check(lifts([anchor, rect(306, 330, x0: 100, x1: 200)], forced: [false, true]) == [0, 0], "abutting forced row piece blocks the lift")
        let tiedPiece = rect(312, 340, x0: 110, x1: 200)
        check(lifts([anchor, tiedPiece], forced: [false, true]) == [40, 0] &&
              lifts([tiedPiece, anchor], forced: [true, false]) == [0, 40], "equal-bottom anchor is independent of cue order")
        let adjacent = [rect(275, 290, x0: 0, x1: 100), rect(300, 340, x0: 100, x1: 200)]
        check(lifts(adjacent) == [0, 9], "abutting bitmap columns")
        check(abs(lifts(adjacent, pixel: 1/2.88)[1] - (10 - 1/2.88)) < 1e-10, "physical clearance at native scale")
        // Only the anchored row can move. A stationary line limits its travel.
        check(lifts([rect(252, 272), rect(280, 310)]) == [0, 7], "eight-point sign gap")
        check(lifts([rect(276, 286), rect(290, 305)], pixel: 0.5) == [0, 3.5], "eight-pixel sign gap at double scale")
        check(lifts([rect(270, 295), rect(305, 340)]) == [0, 9], "two-line gap")
        check(lifts([rect(20, 60), rect(150, 190), rect(305, 340)]) == [0, 0, 40], "sign and middle stay")
        check(lifts([rect(305, 340, x0: 20, x1: 200), rect(305, 340, x0: 400, x1: 600)]) == [40, 40], "disjoint columns")
        check(lifts([rect(200, 260), rect(270, 340)]) == [0, 9] && lifts([rect(230, 300)]) == [0], "across the cut")
        check(lifts([rect(180, 280, x0: 0, x1: 101), rect(300, 350, x0: 100, x1: 500)]) == [0, 19], "one-pixel column overlap")
        check(lifts([rect(50, 270), rect(270, 340)]) == [0, 0], "tall sign blocks lift")
        check(lifts([rect(200, 270), rect(270, 340)]) == [0, 0], "touching line-sized bitmaps")
        check(lifts([rect(250, 290)]) == [0] && lifts([rect(305, 340)], nil) == [0], "clear, no band")
        check(lifts([rect(250, 280, x0: 100, x1: 500), rect(300, 340, x0: 20, x1: 150), rect(300, 340, x0: 400, x1: 550)]) == [0, 19, 19],
              "no shared column")
        let screen = CGRect(x: 0, y: 0, width: 1920, height: 1080)
        check(lifts([rect(930, 971), rect(972, 1026)], screen.maxY - 80, screen: screen) == [0, 0], "stack in the bar below")
        check(lifts([rect(365, 390)]) == [0], "below the screen")
        check(lifts([rect(240, 340)], 60) == [240] && lifts([rect(250, 280), rect(290, 340)], 200) == [0, 9], "screen top and gap caps")

        // Only plain bottom dialogue is lifted: formatting tags from an allowlist, nothing that places it.
        func plain(_ text: String, effect: String = "", marginV: Int = 0, alignment: Int = 2, styleMargin: Int = 10,
                   angle: Double = 0, font: String = "Arial", playResY: Int = 360) -> Bool {
            CaptionGeometry.plainDialogue(text: text, effect: effect, marginV: marginV,
                                          style: (alignment, styleMargin, angle, font), playResY: playResY)
        }
        for text in ["{\\an2\\an8}First bottom", "{\\an1}Left", "{\\an2}Centre", "{\\an3}Right", "Plain line\\Nsecond", "{\\fad(200,300)\\i1}Fading{\\i0}", "{\\alpha&H80&\\b1\\u1\\s0}x", "{\\c&H0000FF&\\3c&H000000&\\1a&HFF&}x",
                     "{\\blur2\\be1\\bord3\\xshad2\\fs40\\fsp-1\\fscx90\\q2}x", "{\\fnArial Black}x", "{\\fn}x", "{\\k20}ka{\\kf30}ra{\\K10\\ko5}ke",
                     "{\\fade(255,0,255,0,100,900,1000)}x", "{\\t(0,500,\\c&HFF&\\fs30)}x", "{\\t(\\alpha&HFF&)}x", "{a comment}x",
                     "\\pos is text outside a block"] {
            check(plain(text), "plain: \(text)")
        }
        for text in ["{\\an8\\an2}First top", "{\\t(\\an2)}Transformed", "{\\an8}Top", "{\\an2\\pos(0,0)}Placed", "{\\an 8}Spaced", "{\\an+8}Signed", "{\\a6}Legacy", "{\\a 6}x",
                     "{\\pos(320,50)}Sign", "{\\posgarbage(320,100)}x", "{\\i1}a{\\pos(1,1)}b", "{\\k10\\pos(1,1)}x", "{\\move(0,0,9,9)}x",
                     "{\\org(1,1)}x", "{\\clip(0,0,9,9)}x", "{\\t(\\clip(0,0,9,9))}x", "{\\t(\\an8)}x", "{\\t(0,500,\\frz45)}x",
                     "{\\p1}m 0 0 l 9 9{\\p0}", "{\\p 1}m 0 0", "{\\pbo5}x", "{\\r}x", "{\\rSign}x", "{\\frz90}x", "{\\fr10}x", "{\\fax0.2}x",
                     "{\\fn@Vertical}x", "{\\fn(@Noto Sans CJK JP)}x", "{\\fnArial@x}x", "{\\fn\t@Vertical}x", "{\\fn\\t@Vertical}x", "{\u{0301}\\an8}Combining", "{\\i1\\\u{0301}an8}x", "{\\i1 comment}x", "{\\unknown1}x", "{\\i1"] {
            check(!plain(text), "placed: \(text)")
        }
        check(!plain("Top style", alignment: 6) && !plain("Middle style", alignment: 10) && !plain("Ticker", effect: "Banner;5"), "style, effect")
        check(plain("{\\an2}Bottom", alignment: 6) && plain("{\\an1}Bottom", alignment: 10), "bottom override on top and middle styles")
        check(!plain("Raised", marginV: 170) && !plain("High style", styleMargin: 170) && plain("Usual", styleMargin: 120), "margins")
        // libass only works out a missing PlayResY when it first renders: until then any style margin counts as placed.
        check(!plain("Unknown height", playResY: 0) && plain("No margin", styleMargin: 0, playResY: 0) && !plain("Below", styleMargin: -5), "unknown PlayResY")
        check(!plain("Turned", angle: 90) && !plain("Vertical", font: "@MS Gothic"), "angle, vertical font")

        // Image cues map against the whole picture: 220×32 on a 640×360 canvas over a 2× picture is 440×64.
        let position = CGRect(x: 210.0 / 640, y: 300.0 / 360, width: 220.0 / 640, height: 32.0 / 360)
        let frame = CaptionGeometry.bitmapFrame(position: position, canvas: CGSize(width: 640, height: 360),
                                                coded: CGSize(width: 640, height: 360), picture: CGRect(x: 0, y: 0, width: 1280, height: 720))!
        check(abs(frame.width - 440) < 1e-9 && abs(frame.height - 64) < 1e-9 && abs(frame.minY - 600) < 1e-9, "bitmap: \(frame)")
        let topSign = CGRect(x: 250, y: 42, width: 340, height: 24)
        let authored = [topSign, frame]
        let amounts = lifts(authored, 608, screen: CGRect(x: 0, y: 0, width: 1280, height: 720))
        let shown = zip(authored, amounts).map { $0.offsetBy(dx: 0, dy: -$1) }
        check(shown[0] == topSign && shown[1].size == frame.size && abs(shown[1].maxY - 608) < 1e-9,
              "an opening scrubber lifts the lower cue at authored size and leaves a top sign in place")
        check(lifts(authored, nil) == [0, 0], "closing the scrubber restores authored positions")
        // A full-height canvas over cropped video: a cue authored in the bar stays there.
        let cropped = CGRect(x: 0, y: 140, width: 1920, height: 800)
        let low = CaptionGeometry.bitmapFrame(position: CGRect(x: 0.3, y: 0.9, width: 0.4, height: 0.05),
                                              canvas: CGSize(width: 1920, height: 1080), coded: CGSize(width: 1920, height: 800), picture: cropped)!
        check(abs(low.minY - 972) < 1e-9 && abs(low.height - 54) < 1e-9, "bar cue: \(low)")

        let scope = CGRect(x: 0, y: (1080 - 1920 / CGFloat(2.39)) / 2, width: 1920, height: 1920 / CGFloat(2.39))
        let bar = CaptionGeometry.bitmapFrame(position: CGRect(x: 0.3, y: 0.9, width: 0.4, height: 0.05),
                                              canvas: screen.size, coded: scope.size, picture: scope)!
        check(abs(lifts([bar], 1000, screen: screen)[0] - 26) < 1e-9, "scope film with controls wholly in bar")

        // Unflipped AppKit: the bottom inset counts from the bottom edge; flipped once it gives the same band.
        let up = CaptionInsets(["bottom": 60]).fit(picture, in: bounds, flipped: false)
        let down = CaptionGeometry.flip(up, in: bounds)
        check(up == rect(60, 360, x0: 0, x1: 640) && down == rect(0, 300, x0: 0, x1: 640) && CaptionGeometry.flip(down, in: bounds) == up, "flip")
        check(CaptionGeometry.reservedEdge(picture: picture, available: down) == 300, "unflipped band")
    }
}
