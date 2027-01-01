// The Expo module: VelaPlayer.setMediaAccess, VelaPlayer.capabilities and the VelaPlayerView view
// (packages/player-api).
package app.ether.vela.player

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.InputDevice
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.facebook.react.uimanager.UIManagerHelper
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class VelaPlayerModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val discSounds = LinkedHashMap<Int, ExoPlayer>()

  private fun stopDiscSound(id: Int) {
    discSounds.remove(id)?.release()
  }
  /** The audio player, reporting to this module's JavaScript. */
  private fun audio(): AudioPlayback {
    AudioPlayback.emit = { body -> sendEvent("onAudio", body) }
    return AudioPlayback
  }

  /** The offline downloads engine, reporting to this module's JavaScript (onDownload). */
  private fun downloads(): OfflineDownloads {
    val context = appContext.reactContext ?: throw IllegalStateException("Downloads context unavailable")
    return OfflineDownloads.start(context).also { it.emit = { body -> sendEvent("onDownload", body) } }
  }

  /** Android 13+: ask once, at the first download, to show its progress notification. Downloads go on
   * whatever the answer (without a notification when it is denied). */
  private fun askForDownloadNotifications() {
    if (!OfflineDownloads.shouldAskForNotifications()) return
    val context = appContext.reactContext ?: return
    val permission = "android.permission.POST_NOTIFICATIONS"
    if (context.checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED) return
    try { appContext.permissions?.askForPermissions({ }, permission) } catch (_: Exception) { }
  }

  private fun resolveView(tag: Int) = appContext.runtime.reactContext?.let { react ->
    runCatching { UIManagerHelper.getUIManagerForReactTag(react, tag)?.resolveView(tag) }.getOrNull()
  }

  override fun definition() = ModuleDefinition {
    Name("VelaPlayer")

    AsyncFunction("diagnosticFacts") {
      appContext.reactContext?.let(DiagnosticFacts::read)
    }
    Constant("liveScrubSeek") { true }

    Function("recoverRouteFocus") { scopeTag: Int, preferredTag: Int?, settled: Boolean ->
      main.post {
        val scope = resolveView(scopeTag) ?: return@post
        WindowFocus.recover(scope, preferredTag?.let(::resolveView), settled)
      }
      Unit
    }

    Function("reviveFocus") {
      main.post { appContext.currentActivity?.window?.decorView?.let(WindowFocus::revive) }
      Unit
    }

    Function("bufferedSeek") { viewTag: Int, seek: Map<String, Any?> ->
      // ExoPlayer belongs to the main looper. Enqueue directly from the synchronous
      // Expo call so the command does not wait for React to render and mount props.
      main.post {
        val view = resolveView(viewTag) as? VelaPlayerView
        view?.bufferedSeek(seek)
      }
      Unit
    }

    Function("hasHardwareKeyboard") {
      appContext.reactContext?.let {
        InputDevice.getDeviceIds().any { id ->
          val device = InputDevice.getDevice(id) ?: return@any false
          isHardwareKeyboard(
            virtual = device.isVirtual,
            alphabetic = device.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC,
            // Older Android versions lack the external-device flag, but report USB/Bluetooth IDs.
            external = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) device.isExternal else null,
            hasHardwareId = device.vendorId != 0 && device.productId != 0,
            directional = device.supportsSource(InputDevice.SOURCE_DPAD),
          )
        }
      }
    }

    // Local playback of downloads needs the downloads root's scope even before any downloads call.
    OnCreate {
      appContext.reactContext?.let { OfflineDownloads.start(it) }
    }

    // The trusted playback controller's media access; null clears it.
    Function("setMediaAccess") { access: Map<String, Any?>? ->
      MediaAccessStore.current = access?.let(MediaAccess::from)
    }

    // What this device plays, for the client's negotiation request (probed once per process).
    Function("capabilities") {
      PlayerCapabilities.capabilities(appContext.reactContext)
    }

    Function("markPlayStart") { actionId: String, event: String ->
      if (event.length <= 48 && event.all { it in 'a'..'z' || it == '_' }) {
        PlayStartLog.id(actionId)?.let { PlayStartLog.mark(it, event) }
      }
    }

    // What the device is (memory, low-RAM flag, CPU), for the app's render tier.
    Function("deviceProfile") {
      DeviceProfile.read(appContext.reactContext)
    }

    Function("decoderCapabilities") {
      PlayerCapabilities.decoderDetails()
    }

    // Internal diagnostics for device profiling; no player/chrome API or media data changes.
    Function("setCPUProfiling") { enabled: Boolean ->
      val profiler = Class.forName("com.facebook.hermes.instrumentation.HermesSamplingProfiler")
      if (enabled) {
        profiler.getMethod("enable").invoke(null)
        null
      } else {
        val context = appContext.reactContext ?: throw IllegalStateException("Player context unavailable")
        val file = java.io.File(context.externalCacheDir ?: context.cacheDir, "vela-cpu-profile.json")
        profiler.getMethod("dumpSampledTraceToFile", String::class.java).invoke(null, file.path)
        profiler.getMethod("disable").invoke(null)
        file.path
      }
    }

    // Music, audiobooks and podcasts: one Media3 player for the app in the media session
    // (modules/vela-player/src/audio.ts). Its status and the system's media commands arrive as onAudio.
    // onNetwork: the default network connection or metering changed.
    // onDownload: offline transfer progress, pauses, completion and failure (OfflineDownloads).
    Events("onAudio", "onNetwork", "onDownload")
    Function("networkMetered") {
      NetworkMetering.changed = { metered, connected ->
        sendEvent("onNetwork", mapOf("metered" to metered, "connected" to connected))
      }
      NetworkMetering.metered(appContext.reactContext)
    }

    AsyncFunction("startDiscSound") { id: Int, url: String, loop: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction
      val uri = MediaAccessStore.resolve(url) ?: return@AsyncFunction
      if (uri.scheme !in listOf("http", "https") || uri.userInfo != null) return@AsyncFunction
      if (discSounds.size >= 8) stopDiscSound(discSounds.keys.first())
      val grant = MediaAccessStore.current
      val sources = DataSource.Factory { ScopedMediaDataSource(grant) }
      val player = ExoPlayer.Builder(context).setMediaSourceFactory(DefaultMediaSourceFactory(sources)).build()
      discSounds[id] = player
      player.addListener(object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
          if (state == Player.STATE_ENDED) stopDiscSound(id)
        }
        override fun onPlayerError(error: PlaybackException) {
          stopDiscSound(id)
        }
      })
      player.repeatMode = if (loop) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
      player.setMediaItem(MediaItem.fromUri(uri))
      player.prepare()
      player.play()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopDiscSound") { id: Int ->
      stopDiscSound(id)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("audioLoad") { request: Map<String, Any?> ->
      val context = appContext.reactContext ?: throw IllegalStateException("Player context unavailable")
      audio().load(context, (request["id"] as? Number)?.toInt() ?: 0, request["url"] as? String ?: "",
        @Suppress("UNCHECKED_CAST") (request["access"] as? Map<String, Any?>),
        (request["start"] as? Number)?.toDouble() ?: 0.0, (request["rate"] as? Number)?.toDouble() ?: 1.0)
    }.runOnQueue(Queues.MAIN)
    // `gain`: the preloaded item's levelling; `crossfade` { seconds, at }: AutoMix (docs/sound.md).
    AsyncFunction("audioPreload") { request: Map<String, Any?>? ->
      val crossfade = request?.get("crossfade") as? Map<*, *>
      audio().preload((request?.get("id") as? Number)?.toInt(), request?.get("url") as? String,
        @Suppress("UNCHECKED_CAST") (request?.get("access") as? Map<String, Any?>),
        (request?.get("start") as? Number)?.toDouble() ?: 0.0,
        (request?.get("gain") as? Number)?.toDouble() ?: 1.0,
        crossfade?.let { fade ->
          val seconds = (fade["seconds"] as? Number)?.toDouble() ?: return@let null
          val at = (fade["at"] as? Number)?.toDouble() ?: return@let null
          seconds to at
        })
    }.runOnQueue(Queues.MAIN)
    // Levelling (the playing item's gain, linear) and the EQ ({ preGainDb, filters } or null).
    AsyncFunction("audioSound") { sound: Map<String, Any?> ->
      audio().sound((sound["gain"] as? Number)?.toDouble() ?: 1.0, EqChain.from(sound["eq"]))
    }.runOnQueue(Queues.MAIN)
    // Measurement only (debuggable builds): captures the processed output to `<path>-deck<n>.wav/.json`
    // (the device gets silence) until called with null, which returns the files written.
    AsyncFunction("audioCapture") { path: String? ->
      val context = appContext.reactContext ?: throw IllegalStateException("Player context unavailable")
      if ((context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
        throw IllegalStateException("Audio capture is only in debug builds")
      }
      audio().capture(path)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("audioPlay") { audio().play() }.runOnQueue(Queues.MAIN)
    AsyncFunction("audioPause") { audio().pause() }.runOnQueue(Queues.MAIN)
    AsyncFunction("audioSeek") { seconds: Double -> audio().seek(seconds) }.runOnQueue(Queues.MAIN)
    AsyncFunction("audioSetRate") { rate: Double -> audio().setRate(rate) }.runOnQueue(Queues.MAIN)
    AsyncFunction("audioUnload") { audio().unload() }.runOnQueue(Queues.MAIN)
    AsyncFunction("audioNowPlaying") { info: Map<String, Any?>? ->
      val artwork = (info?.get("artwork") as? String)?.takeIf { it.isNotEmpty() }?.let(android.net.Uri::parse)
      audio().setNowPlaying(info?.let { SessionInfo(it["title"] as? String ?: "", it["artist"] as? String ?: "", it["album"] as? String ?: "", artwork) },
        info?.get("spoken") as? Boolean ?: false)
    }.runOnQueue(Queues.MAIN)

    // Offline original-file downloads on Android phones, tablets and TVs (OfflineDownloads, DownloadService).
    Function("downloadsBaseDirectoryUrl") { downloads().baseDirectoryUrl() }
    AsyncFunction("downloadsFreeBytes") { downloads().freeBytes()?.toDouble() }
    // Snapshots and requests cross as JSON text: Expo's map conversion refuses the nulls records carry.
    AsyncFunction("downloadsReadSnapshot") { downloads().readSnapshotJson() }
    AsyncFunction("downloadsWriteSnapshot") { snapshot: String -> downloads().writeSnapshot(OfflineDownloads.parse(snapshot)) }
    AsyncFunction("downloadsStartTransfer") { request: String ->
      val parsed = DownloadRequest.from(OfflineDownloads.parse(request))
      askForDownloadNotifications()
      downloads().startTransfer(parsed)
    }
    AsyncFunction("downloadsResumeTransfer") { request: String ->
      downloads().resumeTransfer(DownloadRequest.from(OfflineDownloads.parse(request)))
    }
    AsyncFunction("downloadsPauseTransfer") { serverId: String, viewerId: String, titleId: String ->
      downloads().pauseTransfer(serverId, viewerId, titleId)
    }
    AsyncFunction("downloadsRemoveTitle") { serverId: String, viewerId: String, titleId: String ->
      downloads().removeTitle(serverId, viewerId, titleId)
    }
    AsyncFunction("downloadsRemoveViewer") { serverId: String, viewerId: String -> downloads().removeViewer(serverId, viewerId) }
    AsyncFunction("downloadsRemoveServer") { serverId: String -> downloads().removeServer(serverId) }

    // The viewer left the app: playing views pause, previews stop with their windows.
    OnActivityEntersBackground {
      VelaPlayerView.live.forEach { it.enterBackground() }
    }

    OnActivityEntersForeground {
      VelaPlayerView.live.forEach { it.enterForeground() }
    }

    // Home while a full-screen video plays: Android before 12 has no auto-enter, so the player opens the window.
    OnUserLeavesActivity {
      PictureInPicture.userLeaving(appContext.currentActivity)
    }

    // Whether the activity shows the player in picture-in-picture now: the app is paused yet still on screen,
    // so its watch session goes on (read as the app leaves the foreground).
    Function("pictureInPicture") {
      PictureInPicture.active(appContext.currentActivity)
    }

    AsyncFunction("automaticPictureInPicturePreference") { enabled: Boolean? ->
      PictureInPicture.preference(appContext.currentActivity, enabled)
    }.runOnQueue(Queues.MAIN)

    View(VelaPlayerView::class) {
      Events("onSnapshot", "onError", "onObservation", "onCommand", "onSessionCommand", "onSessionRefresh", "onPictureInPicture")

      Prop("previewPictureInPicture") { view: VelaPlayerView, enabled: Boolean? ->
        view.previewPictureInPicture = enabled ?: false
      }
      Prop("promotePreview") { view: VelaPlayerView, value: Boolean? ->
        view.promotePreview = value ?: false
      }
      Prop("ambient") { view: VelaPlayerView, ambient: Boolean? ->
        view.setAmbient(ambient ?: false)
      }
      Prop("systemMediaControls") { view: VelaPlayerView, enabled: Boolean? ->
        view.setSystemMediaControls(enabled ?: true)
      }
      Prop("tile") { view: VelaPlayerView, tile: Int? ->
        view.setTile(tile)
      }
      Prop("captionInsets") { view: VelaPlayerView, insets: Map<String, Double>? ->
        view.setCaptionInsets(insets)
      }
      Prop("videoFill") { view: VelaPlayerView, fill: Boolean? ->
        view.setVideoFill(fill ?: false)
      }
      Prop("seekSteps") { view: VelaPlayerView, steps: Map<String, Any?>? ->
        view.setSeekSteps(steps)
      }
      Prop("metadata") { view: VelaPlayerView, metadata: Map<String, Any?>? ->
        view.setMetadata(metadata)
      }
      Prop("pgsWindow") { view: VelaPlayerView, window: Map<String, Any?>? ->
        view.setPgsWindow(window)
      }
      Prop("plan") { view: VelaPlayerView, plan: Map<String, Any?>? ->
        view.setPlan(plan)
      }
      Prop("preroll") { view: VelaPlayerView, enabled: Boolean? ->
        view.setPreroll(enabled == true)
      }
      Prop("preview") { view: VelaPlayerView, preview: Map<String, Any?>? ->
        view.setPreview(preview)
      }
      Prop("active") { view: VelaPlayerView, active: Boolean? ->
        view.setActive(active ?: true)
      }
      Prop("audioShaping") { view: VelaPlayerView, shaping: Map<String, Any?>? ->
        view.setAudioShaping(shaping)
      }
      Prop("sound") { view: VelaPlayerView, sound: Map<String, Any?>? ->
        view.setSound(sound)
      }
      Prop("warmAdmission") { view: VelaPlayerView, result: Map<String, Any?>? ->
        view.pendingWarmAdmission = result
      }
      Prop("recoveryRefusal") { view: VelaPlayerView, refusal: Map<String, Any?>? ->
        view.pendingRecoveryRefusal = refusal
      }
      Prop("command") { view: VelaPlayerView, command: Map<String, Any?>? ->
        view.setCommand(command)
      }
      Prop("serverError") { view: VelaPlayerView, failure: Map<String, Any?>? ->
        view.setServerError(failure)
      }

      OnViewDidUpdateProps { view: VelaPlayerView -> view.applyProps() }

      OnViewDestroys { view: VelaPlayerView ->
        view.release()
      }
    }
  }
}
