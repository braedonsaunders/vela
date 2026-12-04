// VelaEmbedView (iPhone and iPad): one embedded web player, a trailer in YouTube's privacy-enhanced embed,
// in a WKWebView. The app hands it a host page (packages/core/src/trailer-embed.ts nativeEmbedPage), the
// origin that page loads under, and the one player frame it frames. Nothing else loads: the main frame
// never navigates after the host page, a subframe loads only the player's origin and path, and no window
// opens. Its website data store is non-persistent, so the embed keeps no cookies or storage past the view.
// Messages from the host page's own script (the main frame only) reach JavaScript as onEmbedMessage.
// tvOS has no WebKit: the module exists there, with no view (the app never embeds on a TV).
import ExpoModulesCore

public final class VelaEmbedModule: Module {
    public func definition() -> ModuleDefinition {
        Name("VelaEmbed")
        #if os(iOS)
        View(VelaEmbedView.self) {
            Events("onEmbedMessage", "onEmbedFailure", "onMenuRequest")
            Prop("page") { (view: VelaEmbedView, value: String?) in view.page = value ?? "" }
            Prop("pageOrigin") { (view: VelaEmbedView, value: String?) in view.pageOrigin = value ?? "" }
            Prop("frameUrl") { (view: VelaEmbedView, value: String?) in view.frameUrl = value ?? "" }
            Prop("interactiveUrl") { (view: VelaEmbedView, value: String?) in view.interactiveUrl = value ?? "" }
            Prop("companionBundle") { (view: VelaEmbedView, value: String?) in view.companionBundle = value ?? "" }
            Prop("command") { (view: VelaEmbedView, value: String?) in view.command = value ?? "" }
            Prop("layoutKey") { (view: VelaEmbedView, value: String?) in view.layoutKey = value ?? "" }
            Prop("layoutMessage") { (view: VelaEmbedView, value: String?) in view.layoutMessage = value ?? "" }
            Prop("bridgeScript") { (view: VelaEmbedView, value: String?) in view.bridgeScript = value ?? "" }
            Prop("inputActive") { (view: VelaEmbedView, value: Bool?) in view.inputActive = value ?? false }
            Prop("suspended") { (view: VelaEmbedView, value: Bool?) in view.suspended = value ?? false }
            OnViewDidUpdateProps { (view: VelaEmbedView) in
                view.load()
                view.deliverCommand()
                view.deliverLayout()
                view.updateInput()
            }
        }
        #endif
    }
}

#if os(iOS)
import UIKit
import WebKit

/// Where a frame may go: the scheme, host, port and path of a URL.
struct EmbedFrameRule: Equatable {
    let scheme: String
    let host: String
    let port: Int?
    let path: String

    init?(_ url: URL?) {
        guard let url, let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = components.host?.lowercased(), !host.isEmpty,
              components.user == nil, components.password == nil else { return nil }
        self.scheme = scheme
        self.host = host
        self.port = components.port
        self.path = components.path
    }

    func sameOrigin(_ other: EmbedFrameRule) -> Bool {
        scheme == other.scheme && host == other.host && port == other.port
    }
}

/// Holds the view weakly: WKUserContentController retains its handlers.
private final class EmbedMessageRelay: NSObject, WKScriptMessageHandler {
    weak var view: VelaEmbedView?
    init(view: VelaEmbedView) { self.view = view }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // Only the host page's own script; the player frame cannot speak for it.
        guard message.frameInfo.isMainFrame, let data = message.body as? String, data.utf8.count <= 65_536 else { return }
        view?.onEmbedMessage(["data": data])
    }
}

final class VelaEmbedView: ExpoView, WKNavigationDelegate, WKUIDelegate {
    static let handlerName = "velaEmbed"
    let onEmbedMessage = EventDispatcher()
    let onEmbedFailure = EventDispatcher()
    let onMenuRequest = EventDispatcher()
    var page = ""
    var pageOrigin = ""
    var frameUrl = ""
    var interactiveUrl = ""
    var command = ""
    var layoutKey = ""
    var layoutMessage = ""
    var companionBundle = ""
    var bridgeScript = ""
    var inputActive = false
    var suspended = false
    private var inputForwarder: StandardInputForwarder?
    private var phones: CompanionControllers?
    private var openingPhones = false
    private var deliveredCommand = ""
    private var deliveredLayoutKey = ""
    private var launchNonce = ""
    private lazy var playbackHost = UIKitPlaybackHost(view: self)
    private var loaded: [String]?
    private var host: EmbedFrameRule?
    private var player: EmbedFrameRule?
    /// The host page's own load is the one main-frame navigation allowed.
    private var awaitingHostPage = false
    private var failed = false

    private lazy var web: WKWebView = {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.allowsPictureInPictureMediaPlayback = false
        configuration.allowsAirPlayForMediaPlayback = false
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.dataDetectorTypes = []
        configuration.userContentController.add(EmbedMessageRelay(view: self), name: Self.handlerName)
        let view = WKWebView(frame: bounds, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsLinkPreview = false
        view.allowsBackForwardNavigationGestures = false
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        return view
    }()

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .black
        clipsToBounds = true
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if web.superview === self { web.frame = bounds }
    }

    func load() {
        let next = [page, pageOrigin, frameUrl, interactiveUrl]
        if loaded == next { return }
        closeCompanions()
        web.configuration.userContentController.removeAllUserScripts()
        if !interactiveUrl.isEmpty {
            guard let url = URL(string: interactiveUrl), let launchDocument = EmbedFrameRule(url),
                  launchDocument.path.range(of: "/vela/v0/launch/[A-Za-z0-9._~-]+/player/$", options: .regularExpression) != nil else {
                fail("invalid")
                return
            }
            loaded = next
            player = launchDocument
            deliveredCommand = ""
            deliveredLayoutKey = ""
            launchNonce = ""
            if !bridgeScript.isEmpty {
                web.configuration.userContentController.addUserScript(WKUserScript(
                    source: bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true
                ))
            }
            failed = false
            awaitingHostPage = true
            if web.superview !== self {
                web.frame = bounds
                addSubview(web)
            }
            updateIdleTimer()
            updateGamePad()
            web.load(URLRequest(url: url))
            return
        }
        guard !page.isEmpty, let host = EmbedFrameRule(URL(string: pageOrigin)), host.path.isEmpty || host.path == "/",
              let player = EmbedFrameRule(URL(string: frameUrl)), player.path.hasPrefix("/embed/"),
              let base = URL(string: "\(host.scheme)://\(host.host)\(host.port.map { ":\($0)" } ?? "")/") else {
            fail("invalid")
            return
        }
        loaded = next
        self.host = host
        self.player = player
        failed = false
        awaitingHostPage = true
        if web.superview !== self {
            web.frame = bounds
            addSubview(web)
        }
        web.loadHTMLString(page, baseURL: base)
    }

    func deliverCommand() {
        guard !interactiveUrl.isEmpty, !command.isEmpty, command != deliveredCommand else { return }
        deliveredCommand = command
        let raw = command
        let fallback = { [weak self] in self?.postToPlayer(raw) }
        if !handleCompanionCommand(raw, fallback: { fallback() }) { fallback() }
    }

    func deliverLayout() {
        guard !interactiveUrl.isEmpty, !layoutMessage.isEmpty, layoutKey != deliveredLayoutKey else { return }
        deliveredLayoutKey = layoutKey
        postToPlayer(layoutMessage)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateIdleTimer()
        updateGamePad()
        if window == nil { closeCompanions() }
    }

    private func handleCompanionCommand(_ raw: String, fallback: @escaping () -> Void) -> Bool {
        guard let message = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
              let type = message["type"] as? String, let nonce = message["nonce"] as? String,
              nonce.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil else { return false }
        launchNonce = nonce
        let payload = message["payload"] as? [String: Any]
        if type == "quit" || type == "suspend" || (type == "pause" && payload?["background"] as? Bool == true) { closeCompanions() }
        guard type == "reserveController" || type == "revokeController", let slot = payload?["slot"] as? Int,
              let id = message["id"] as? String else { return false }
        let send: (String, [String: Any]) -> Void = { [weak self] type, fields in
            let value = fields.merging(["type": type, "nonce": nonce, "version": 1, "protocol": "ether.clientLaunch"]) { first, _ in first }
            if let data = try? JSONSerialization.data(withJSONObject: value), let packet = String(data: data, encoding: .utf8) {
                self?.onEmbedMessage(["data": packet])
            }
        }
        if type == "revokeController", let phones {
            phones.revoke(slot)
            send("ack", ["id": id])
            return true
        }
        guard type == "reserveController" else { return false }
        let reserve: (CompanionControllers) -> Void = { server in
            server.reserve(slot) { url in
                guard let url else { fallback(); return }
                send("controllerReserved", ["payload": ["slot": slot, "url": url, "transport": "lan"]])
                send("ack", ["id": id])
            }
        }
        if let phones, !openingPhones { reserve(phones); return true }
        guard !openingPhones,
              let hints = (try? JSONSerialization.jsonObject(with: Data(companionBundle.utf8))) as? [String: Any] else { return false }
        openingPhones = true
        phones = CompanionControllers(hints: hints, ready: { [weak self] ready in
            guard let self, self.openingPhones else { return }
            self.openingPhones = false
            guard ready, let phones = self.phones else { self.closeCompanions(); fallback(); return }
            reserve(phones)
        }, emit: { [weak self] input in
            self?.controller(input)
        })
        if phones == nil { openingPhones = false; return false }
        return true
    }

    private func controller(_ input: [String: Any]) {
        guard !launchNonce.isEmpty,
              let data = try? JSONSerialization.data(withJSONObject: [
                  "protocol": "ether.clientLaunch", "version": 1, "type": "controllerInput",
                  "nonce": launchNonce, "payload": input,
              ]), let message = String(data: data, encoding: .utf8) else { return }
        postToPlayer(message)
    }

    private func postToPlayer(_ message: String) {
        guard let quoted = try? JSONSerialization.data(withJSONObject: message, options: .fragmentsAllowed),
              let argument = String(data: quoted, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.postMessage(\(argument), '*')")
    }

    func updateInput() {
        if suspended { closeCompanions() }
        inputForwarder?.active = inputActive && !suspended
    }

    private func closeCompanions() {
        openingPhones = false
        phones?.close()
        phones = nil
    }

    private func updateGamePad() {
        if window != nil && !interactiveUrl.isEmpty {
            if inputForwarder == nil {
                inputForwarder = StandardInputForwarder(emit: { [weak self] in self?.controller($0) }, menu: { [weak self] in
                    if let self, !self.suspended { self.onMenuRequest([:]) }
                })
            }
            updateInput()
        } else {
            inputForwarder?.close()
            inputForwarder = nil
        }
    }

    private func updateIdleTimer() {
        playbackHost.keepAwake(window != nil && !interactiveUrl.isEmpty)
    }

    private func fail(_ reason: String) {
        if failed { return }
        failed = true
        onEmbedFailure(["reason": reason])
    }

    // MARK: Navigation: the host page, then only the player frame.

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let target = action.targetFrame else { return .cancel } // a new window
        let url = action.request.url
        let blank = url?.scheme?.lowercased() == "about"
        if !interactiveUrl.isEmpty {
            guard target.isMainFrame, awaitingHostPage, url?.absoluteString == interactiveUrl else { return .cancel }
            awaitingHostPage = false
            return .allow
        }
        if target.isMainFrame {
            // The host page's own load (reported under its base URL, or about:blank first), and nothing after.
            guard awaitingHostPage else { return .cancel }
            if blank { return .allow }
            if let rule = EmbedFrameRule(url), let host, rule.sameOrigin(host) { return .allow }
            return .cancel
        }
        if blank { return .allow } // a blank frame the player scripts itself
        if let rule = EmbedFrameRule(url), let player, rule == player { return .allow }
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        awaitingHostPage = false
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failedLoad(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failedLoad(error)
    }

    private func failedLoad(_ error: Error) {
        let error = error as NSError
        // A navigation this view refused is not the page failing.
        if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
        if error.domain == "WebKitErrorDomain" && error.code == 102 { return } // frame load interrupted by policy
        fail("load")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        fail("terminated")
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        nil
    }
}
#endif
