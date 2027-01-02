// Compiled with ../../ios/CaptionGeometry.swift and ../../ios/SubtitleAppearance.swift by
// subtitle-appearance.test.ts. Checks the text caption size and that Apple reports the look as available.
import Foundation

func check(_ condition: Bool, _ message: String) {
    if !condition { FileHandle.standardError.write((message + "\n").data(using: .utf8)!); exit(1) }
}
func near(_ a: CGFloat, _ b: CGFloat) -> Bool { abs(a - b) < 0.0001 }

@main
enum SubtitleAppearanceProbe {
    static func main() {
        // Text height follows the picture and the viewer's size, with a 12-point floor and a ceiling at
        // 42% of the room left outside the controls.
        let look = SubtitleAppearance()
        check(near(look.heightFraction, 0.052), "medium fraction")
        var chosen = look
        chosen.size = "small"
        check(near(chosen.heightFraction, 0.042), "small fraction")
        chosen.size = "large"
        check(near(chosen.heightFraction, 0.062), "large fraction")
        chosen.size = "xl"
        check(near(chosen.heightFraction, 0.074), "xl fraction")

        check(near(CaptionGeometry.textHeight(picture: 360, available: 360, fraction: look.heightFraction), 18.72), "medium over 360")
        check(near(CaptionGeometry.textHeight(picture: 720, available: 720, fraction: look.heightFraction), 37.44), "scales with picture")
        check(near(CaptionGeometry.textHeight(picture: 360, available: 360, fraction: 0.074), 26.64), "xl over 360")
        check(CaptionGeometry.textHeight(picture: 100, available: 100, fraction: 0.042) == 12, "floor")
        check(near(CaptionGeometry.textHeight(picture: 360, available: 40, fraction: 0.074), 16.8), "ceiling over the controls")
        check(CaptionGeometry.textHeight(picture: 100, available: 100, fraction: 0.042, minimum: 16) == 16, "portrait minimum")
        check(near(CaptionGeometry.textHeight(picture: 360, available: 40, fraction: 0.074, minimum: 30), 16.8), "minimum under the ceiling")

        // The Mac target draws the menu's appearance choices, so the player offers them.
        check(SubtitleAppearance.honoured, "AppKit honours the subtitle appearance")
        check(SubtitleAppearance.choices["subtitleSize"] == ["small", "medium", "large", "xl"], "size choices")
        var applied = SubtitleAppearance()
        check(applied.apply("subtitleSize=xl") && applied.size == "xl", "applies size")
        check(applied.apply("subtitleBackground=box") && applied.background == "box", "applies background")
        check(applied.apply("subtitleColor=yellow") && applied.color == "yellow", "applies colour")
        check(applied.apply("subtitlePosition=raised") && applied.position == "raised", "applies position")
    }
}
