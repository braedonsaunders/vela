package app.ether.vela.player

// VelaEmbedView (Android phones and tablets): one embedded web player, a trailer in YouTube's
// privacy-enhanced embed, in a WebView. The app hands it a host page (packages/core/src/trailer-embed.ts
// nativeEmbedPage), the origin that page loads under, and the one player frame it frames. The main frame
// never navigates after the host page; no window opens; files, content URIs, geolocation and third-party
// cookies are off. Messages the host page's script posts reach JavaScript as onEmbedMessage. TVs never
// embed (the app does not mount this view there). The WebView is destroyed with the view.

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject

class VelaEmbedModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VelaEmbed")
    View(VelaEmbedView::class) {
      Events("onEmbedMessage", "onEmbedFailure", "onMenuRequest")
      Prop("page") { view: VelaEmbedView, value: String? -> view.page = value.orEmpty() }
      Prop("pageOrigin") { view: VelaEmbedView, value: String? -> view.pageOrigin = value.orEmpty() }
      Prop("frameUrl") { view: VelaEmbedView, value: String? -> view.frameUrl = value.orEmpty() }
      Prop("interactiveUrl") { view: VelaEmbedView, value: String? -> view.interactiveUrl = value.orEmpty() }
      Prop("command") { view: VelaEmbedView, value: String? -> view.command = value.orEmpty() }
      Prop("layoutKey") { view: VelaEmbedView, value: String? -> view.layoutKey = value.orEmpty() }
      Prop("layoutMessage") { view: VelaEmbedView, value: String? -> view.layoutMessage = value.orEmpty() }
      Prop("companionBundle") { view: VelaEmbedView, value: String? -> view.companionBundle = value.orEmpty() }
      Prop("remoteOnly") { view: VelaEmbedView, value: Boolean? -> view.remoteOnly = value == true }
      Prop("inputActive") { view: VelaEmbedView, value: Boolean? -> view.inputActive = value == true }
      Prop("suspended") { view: VelaEmbedView, value: Boolean? -> view.suspended = value == true }
      Prop("bridgeScript") { view: VelaEmbedView, value: String? -> view.bridgeScript = value.orEmpty() }
      OnViewDidUpdateProps { view: VelaEmbedView ->
        view.load()
        view.deliverCommand()
        view.deliverLayout()
        view.updateInput()
      }
      OnViewDestroys { view: VelaEmbedView -> view.destroy() }
    }
  }
}

/** Where a frame may go: scheme, host, port and path. */
internal data class EmbedFrameRule(val scheme: String, val host: String, val port: Int, val path: String) {
  fun sameOrigin(other: EmbedFrameRule) = scheme == other.scheme && host == other.host && port == other.port

  companion object {
    fun of(value: String?): EmbedFrameRule? {
      val uri = runCatching { Uri.parse(value ?: return null) }.getOrNull() ?: return null
      val scheme = uri.scheme?.lowercase() ?: return null
      if (scheme != "https" && scheme != "http") return null
      val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
      if (uri.userInfo != null) return null
      return EmbedFrameRule(scheme, host, uri.port, uri.path.orEmpty())
    }
  }
}

@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
internal class VelaEmbedView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onEmbedMessage by EventDispatcher<Map<String, Any?>>()
  private val onEmbedFailure by EventDispatcher<Map<String, Any?>>()
  private val onMenuRequest by EventDispatcher<Map<String, Any?>>()
  var page = ""
  var pageOrigin = ""
  var frameUrl = ""
  var interactiveUrl = ""
  var command = ""
  var layoutKey = ""
  var layoutMessage = ""
  var remoteOnly = false
  var companionBundle = ""
  var bridgeScript = ""
  var inputActive = false
  var suspended = false
  private var inputForwarder: StandardInputForwarder? = null
  private var companionServer: CompanionControllerServer? = null
  private var deliveredCommand = ""
  private var deliveredLayoutKey = ""
  private var launchNonce = ""
  private var loaded: List<String>? = null
  private var player: EmbedFrameRule? = null
  private var failed = false
  private var destroyed = false
  private val main = Handler(Looper.getMainLooper())
  private var web: WebView? = null

  init {
    setBackgroundColor(Color.BLACK)
  }

  private fun webView(): WebView = web ?: WebView(context).also { view ->
    view.setBackgroundColor(Color.BLACK)
    view.isVerticalScrollBarEnabled = false
    view.isHorizontalScrollBarEnabled = false
    with(view.settings) {
      javaScriptEnabled = true
      domStorageEnabled = true
      mediaPlaybackRequiresUserGesture = false
      allowFileAccess = false
      allowContentAccess = false
      setSupportMultipleWindows(false)
      javaScriptCanOpenWindowsAutomatically = false
      setGeolocationEnabled(false)
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      setSupportZoom(false)
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
    view.webChromeClient = WebChromeClient()
    view.webViewClient = Client()
    // Injected into every frame of this view (Android cannot scope it to the main frame), so it only
    // relays short strings, which JavaScript reads strictly (parseEmbedMessage).
    view.addJavascriptInterface(Bridge(), "VelaEmbed")
    addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    web = view
  }

  fun load() {
    if (destroyed) return
    val next = listOf(page, pageOrigin, frameUrl, interactiveUrl)
    if (loaded == next) return
    closeCompanions()
    if (interactiveUrl.isNotEmpty()) {
      val launchDocument = EmbedFrameRule.of(interactiveUrl)
      if (launchDocument == null || !Regex("/vela/v0/launch/[A-Za-z0-9._~-]+/player/$").containsMatchIn(launchDocument.path)) {
        fail("invalid")
        return
      }
      loaded = next
      player = launchDocument
      deliveredCommand = ""
      deliveredLayoutKey = ""
      launchNonce = ""
      failed = false
      val view = webView()
      view.settings.domStorageEnabled = false
      view.keepScreenOn = true
      if (remoteOnly) {
        descendantFocusability = FOCUS_BLOCK_DESCENDANTS
        view.isFocusable = false
        view.isFocusableInTouchMode = false
      }
      connectGamePad()
      view.loadUrl(interactiveUrl)
      return
    }
    val host = EmbedFrameRule.of(pageOrigin)?.takeIf { it.path.isEmpty() || it.path == "/" }
    val player = EmbedFrameRule.of(frameUrl)?.takeIf { it.path.startsWith("/embed/") }
    if (page.isEmpty() || host == null || player == null) {
      fail("invalid")
      return
    }
    loaded = next
    this.player = player
    failed = false
    val port = if (host.port == -1) "" else ":${host.port}"
    webView().loadDataWithBaseURL("${host.scheme}://${host.host}$port/", page, "text/html", "utf-8", null)
  }

  fun deliverCommand() {
    if (interactiveUrl.isEmpty() || command.isEmpty() || command == deliveredCommand) return
    deliveredCommand = command
    if (handleCompanionCommand(command)) return
    postToPlayer(command)
  }

  fun deliverLayout() {
    if (interactiveUrl.isEmpty() || layoutMessage.isEmpty() || layoutKey == deliveredLayoutKey) return
    deliveredLayoutKey = layoutKey
    postToPlayer(layoutMessage)
  }

  private fun handleCompanionCommand(raw: String): Boolean {
    val message = runCatching { JSONObject(raw) }.getOrNull() ?: return false
    val payload = message.optJSONObject("payload")
    val type = message.optString("type")
    val nonce = message.optString("nonce")
    if (!Regex("[a-f0-9]{32}").matches(nonce)) return false
    launchNonce = nonce
    if (type == "quit" || type == "suspend" || (type == "pause" && payload?.optBoolean("background") == true)) closeCompanions()
    if (type != "reserveController" && type != "revokeController") return false
    val slot = payload?.optInt("slot", -1) ?: return false
    if (companionServer == null && type == "reserveController") {
      val hints = runCatching { JSONObject(companionBundle) }.getOrNull() ?: return false
      if (slot !in hints.optInt("firstSlot")..hints.optInt("lastSlot")) return false
      companionServer = runCatching {
        CompanionControllerServer.open(context, hints) { input ->
          main.post { if (!destroyed) controller(input) }
        }
      }.getOrNull()
    }
    val server = companionServer ?: return false
    val reply = JSONObject().put("protocol", "ether.clientLaunch").put("version", 1).put("nonce", nonce)
    if (type == "reserveController") {
      val url = server.reserve(slot) ?: return false
      reply.put("type", "controllerReserved").put("payload", JSONObject().put("slot", slot).put("transport", "lan").put("url", url))
      onEmbedMessage(mapOf("data" to reply.toString()))
    } else {
      server.revoke(slot)
    }
    reply.put("type", "ack").put("id", message.optString("id")).remove("payload")
    onEmbedMessage(mapOf("data" to reply.toString()))
    return true
  }

  private fun closeCompanions() {
    companionServer?.close()
    companionServer = null
  }

  private fun controller(input: JSONObject) {
    if (launchNonce.isEmpty()) return
    postToPlayer(JSONObject().put("protocol", "ether.clientLaunch").put("version", 1)
      .put("type", "controllerInput").put("nonce", launchNonce).put("payload", input).toString())
  }

  private fun postToPlayer(message: String) {
    web?.evaluateJavascript("window.postMessage(${JSONObject.quote(message)}, '*')", null)
  }

  fun updateInput() {
    if (suspended) closeCompanions()
    inputForwarder?.active = inputActive && !suspended
  }

  private fun connectGamePad() {
    if (isAttachedToWindow && interactiveUrl.isNotEmpty() && inputForwarder == null) {
      inputForwarder = appContext.currentActivity?.window?.let { window ->
        StandardInputForwarder(window, ::controller) { if (!suspended) onMenuRequest(emptyMap()) }
      }
      updateInput()
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    connectGamePad()
  }

  override fun onDetachedFromWindow() {
    inputForwarder?.close()
    inputForwarder = null
    closeCompanions()
    super.onDetachedFromWindow()
  }

  fun destroy() {
    if (destroyed) return
    destroyed = true
    inputForwarder?.close()
    inputForwarder = null
    closeCompanions()
    main.removeCallbacksAndMessages(null)
    web?.let { view ->
      view.stopLoading()
      view.removeJavascriptInterface("VelaEmbed")
      removeView(view)
      view.destroy()
    }
    web = null
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    web?.layout(0, 0, right - left, bottom - top)
  }

  private fun fail(reason: String) {
    if (failed || destroyed) return
    failed = true
    onEmbedFailure(mapOf("reason" to reason))
  }

  private inner class Bridge {
    @JavascriptInterface
    fun postMessage(data: String?) {
      if (data == null || data.length > 65_536) return
      main.post { if (!destroyed) onEmbedMessage(mapOf("data" to data)) }
    }
  }

  private inner class Client : WebViewClient() {
    override fun onPageFinished(view: WebView, url: String) {
      if (interactiveUrl.isNotEmpty() && bridgeScript.isNotEmpty() && EmbedFrameRule.of(url) == player) {
        // The player repeats hello until a host responds, including on WebViews without document-start injection.
        view.evaluateJavascript(bridgeScript, null)
      }
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      // The host page is loaded as data and never reaches here: any other main-frame navigation (a
      // link out to YouTube) stays put. A subframe may load the player only.
      if (interactiveUrl.isNotEmpty() || request.isForMainFrame) return true
      val rule = EmbedFrameRule.of(request.url.toString())
      return rule == null || rule != player
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
      if (request.isForMainFrame) fail("load")
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      // The renderer is gone: this WebView cannot be used again, but the app lives on.
      fail("terminated")
      if (web === view) {
        removeView(view)
        view.destroy()
        web = null
        loaded = null
      }
      return true
    }
  }
}
