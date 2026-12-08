package app.ether.vela.player

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.Timeline
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.exoplayer.RendererConfiguration
import androidx.media3.exoplayer.RendererCapabilities
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.exoplayer.trackselection.TrackSelector
import androidx.media3.exoplayer.upstream.BandwidthMeter
import java.util.UUID

/** The selector runs on the playback thread before Media3 enables either renderer. */
internal class TunneledTrackSelector(
  private val delegate: DefaultTrackSelector,
  private val store: TunneledAttemptStore,
  private val passthrough: (Format) -> Boolean,
) : TrackSelector() {
  private val window = Timeline.Window()
  private val period = Timeline.Period()
  private val startup = TunneledStartup(store::write, store::complete)
  private var mediaId: String? = null
  private var selected: TunneledAudio? = null
  private val reportedFallbacks = mutableSetOf<TunneledAudio>()

  @Synchronized fun start(id: String) {
    resetAttempt()
    mediaId = id
    reportedFallbacks.clear()
  }

  @Synchronized fun finish() {
    resetAttempt()
    mediaId = null
  }

  @Synchronized fun resetAttempt() {
    startup.finish()
    selected = null
  }

  @Synchronized fun resetStability() = startup.interrupted()

  @Synchronized fun sample(mime: String?, hasFrame: Boolean, playing: Boolean, positionMs: Long) {
    val audio = selected?.takeIf { it.mime == mime } ?: return
    if (startup.sample(audio, hasFrame, playing, positionMs)) {
      Log.i(TAG, "tunneled startup stable audio=${audio.key}")
    }
  }

  override fun selectTracks(renderers: Array<RendererCapabilities>, groups: TrackGroupArray, id: MediaPeriodId, timeline: Timeline) =
    delegate.selectTracks(renderers, groups, id, timeline).also { result ->
      val audioIndex = renderers.indices.firstOrNull { index ->
        renderers[index].trackType == C.TRACK_TYPE_AUDIO && result.selections[index] != null
      } ?: return@also
      val format = result.selections[audioIndex]?.selectedFormat ?: return@also
      val item = timeline.getWindow(timeline.getPeriodByUid(id.periodUid, period).windowIndex, window).mediaItem
      if (!prepare(item.mediaId, format, result.rendererConfigurations[audioIndex]?.tunneling == true)) {
        result.rendererConfigurations.indices.forEach { index ->
          if (result.rendererConfigurations[index]?.tunneling == true) {
            result.rendererConfigurations[index] = RendererConfiguration.DEFAULT
          }
        }
      }
    }

  @Synchronized private fun prepare(id: String, format: Format, tunneling: Boolean): Boolean {
    if (id != mediaId) return false
    val mime = format.sampleMimeType ?: return false
    val audio = TunneledAudio(mime, passthrough(format))
    val canTunnel = store.policy.canTunnel(audio)
    if (delegate.parameters.tunnelingEnabled) {
      val encoded = TunneledAudio(mime, passthrough = true)
      if (store.policy.preferPcm(mime) && reportedFallbacks.add(encoded)) {
        Log.w(TAG, "tunneled startup fallback audio=${encoded.key} count=${store.policy.count(encoded)} " +
          "preferPcm=true tunneling=${tunneling && canTunnel}")
      }
      if (!canTunnel && reportedFallbacks.add(audio)) {
        Log.w(TAG, "tunneled startup fallback audio=${audio.key} count=${store.policy.count(audio)} tunneling=false")
      }
    }
    if (!tunneling || !canTunnel) {
      resetAttempt()
      return canTunnel
    }
    if (!startup.select(audio)) return false
    if (selected != audio) Log.i(TAG, "tunneled startup armed audio=${audio.key} count=${store.policy.count(audio)}")
    selected = audio
    return true
  }

  override fun init(listener: InvalidationListener, bandwidthMeter: BandwidthMeter) {
    super.init(listener, bandwidthMeter)
    delegate.init(listener, bandwidthMeter)
  }

  override fun release() {
    delegate.release()
    super.release()
  }

  override fun onSelectionActivated(info: Any?) = delegate.onSelectionActivated(info)
  override fun onParametersActivated(parameters: TrackSelectionParameters?) = delegate.onParametersActivated(parameters)
  override fun getParameters() = delegate.parameters
  override fun setParameters(parameters: TrackSelectionParameters) = delegate.setParameters(parameters)
  override fun isSetParametersSupported() = delegate.isSetParametersSupported
  override fun setAudioAttributes(audioAttributes: AudioAttributes) = delegate.setAudioAttributes(audioAttributes)
  override fun getRendererCapabilitiesListener() = delegate.rendererCapabilitiesListener
}

private const val TAG = "vela-media3"

internal class TunneledAttemptStore(context: Context) {
  private val prefs = context.getSharedPreferences("vela-tunneled-startup", Context.MODE_PRIVATE)
  // Engines in this process own independent markers, even while one renderer is being released.
  private val key = "$ATTEMPT$processId:${UUID.randomUUID()}"
  @Volatile var policy: TunneledStartupPolicy
    private set

  init {
    @Suppress("DEPRECATION")
    val appVersion = context.packageManager.getPackageInfo(context.packageName, 0).versionName
    val version = "$appVersion|${Build.FINGERPRINT}"
    synchronized(processId) {
      val storedVersion = prefs.getString(VERSION, null)
      val entries = prefs.all
      val interrupted = entries.filterKeys { it.startsWith(ATTEMPT) && !it.startsWith("$ATTEMPT$processId:") }
      val counts = entries.mapNotNull { (key, value) ->
        if (!key.startsWith(COUNT) || value !is Int) null
        else TunneledAudio.fromKey(key.removePrefix(COUNT))?.let { it to value }
      }.toMap()
      val abandoned = interrupted.values.mapNotNull { (it as? String)?.let(TunneledAudio::fromKey) }.distinct()
      policy = TunneledStartupPolicy.restore(storedVersion, version, counts, abandoned)
      if (storedVersion != version || interrupted.isNotEmpty()) {
        val saved = prefs.edit().putString(VERSION, version).apply {
          if (storedVersion != version) {
            entries.keys.filter { it.startsWith(COUNT) || it.startsWith(ATTEMPT) || it == "failed" }
              .forEach { remove(it) }
          } else {
            interrupted.keys.forEach { remove(it) }
            abandoned.forEach { putInt("$COUNT${it.key}", policy.count(it)) }
          }
        }.commit()
        if (storedVersion == version) {
          for (audio in abandoned) {
            Log.w(TAG, "interrupted tunneled startup audio=${audio.key} count=${policy.count(audio)} " +
              "retryTunneling=${policy.canTunnel(audio)} persisted=$saved")
          }
        }
      }
    }
  }

  fun write(audio: TunneledAudio?): Boolean {
    val written = prefs.edit().putString(key, audio?.key).commit()
    if (!written) Log.w(TAG, "could not persist tunneled startup marker audio=${audio?.key}")
    return written
  }

  fun complete(audio: TunneledAudio): Boolean {
    val written = prefs.edit().remove(key).remove("$COUNT${audio.key}").commit()
    if (written) policy = policy.stable(audio)
    else Log.w(TAG, "could not clear tunneled startup audio=${audio.key}")
    return written
  }

  companion object {
    private const val ATTEMPT = "attempt:"
    private const val COUNT = "count:"
    private const val VERSION = "version"
    private val processId = UUID.randomUUID().toString()
  }
}
