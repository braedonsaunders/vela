// Apple TV: a frame above the page stack that takes Menu as a page of its own. The guide's picture fills
// the screen in a layer over every page (phone-picture.tsx), so the watch page's own Menu recognizer never
// sees a press that begins on its controls, and the system would close the app with it. This frame has the
// recognizer and the claim's answer that the watch page has in the react-native-screens patch (RNSScreen.mm).
#if os(tvOS)
import ExpoModulesCore
import UIKit

final class TVMenuFrame: ExpoView, VelaClaimScreen, UIGestureRecognizerDelegate {
    /// A Menu press that no player owned (TVPressClaim.swift): it acts as a Back of its own.
    let onMenu = EventDispatcher()
    private var menu: UITapGestureRecognizer?
    private var claimed = false

    /// Set while the layer hosts a watch; a preview in the guide leaves Menu to the guide's page.
    func setTakesMenu(_ takes: Bool) {
        guard takes != (menu != nil) else { return }
        if let menu {
            removeGestureRecognizer(menu)
            self.menu = nil
            return
        }
        let recognizer = UITapGestureRecognizer(target: self, action: #selector(menuPressed))
        recognizer.allowedPressTypes = [NSNumber(value: UIPress.PressType.menu.rawValue)]
        recognizer.allowedTouchTypes = []
        recognizer.delegate = self
        addGestureRecognizer(recognizer)
        menu = recognizer
    }

    @objc func velaClaimsMenu() -> Bool { menu != nil }

    @objc private func menuPressed() {
        TVPressClaim.screenTapped(self, claimed: claimed)
        if !claimed { onMenu() }
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive press: UIPress) -> Bool {
        if gestureRecognizer === menu, press.type == .menu { claimed = TVPressClaim.claims(press, asker: "screen") }
        return true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        gestureRecognizer === menu
            && otherGestureRecognizer.allowedPressTypes.contains(NSNumber(value: UIPress.PressType.menu.rawValue))
    }
}
#endif
