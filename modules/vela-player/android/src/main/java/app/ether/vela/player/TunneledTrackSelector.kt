package app.ether.vela.player

import android.content.Context
import android.os.Build
import android.os.SystemClock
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
  private var selectionGeneration = 0L
  private val reportedFallbacks = mutableSetOf<TunneledAudio>()

  @Synchronized fun start(id: String) {
    startup.finish()
    mediaId = id
    selectionGeneration++
    reportedFallbacks.clear()
  }

  @Synchronized fun finish(): Long {
    startup.finish()
    mediaId = null
    return ++selectionGeneration
  }

  @Synchronized fun restart(id: String, generation: Long) {
    if (selectionGeneration == generation) start(id)
  }

  @Synchronized fun setActive(active: Boolean) {
    startup.active(active, SystemClock.elapsedRealtime())
  }

  @Synchronized fun sample(mime: String?, hasFrame: Boolean, playing: Boolean) {
    if (startup.sample(mime, hasFrame, playing, SystemClock.elapsedRealtime())) {
      Log.i(TAG, "tunneled startup stable audio=${startup.audio?.key}")
    }
  }

  override fun selectTracks(renderers: Array<RendererCapabilities>, groups: TrackGroupArray, id: MediaPeriodId, timeline: Timeline) =
    delegate.selectTracks(renderers, groups, id, timeline).also { result ->
      val item = timeline.getWindow(timeline.getPeriodByUid(id.periodUid, period).windowIndex, window).mediaItem
      val audioIndex = renderers.indices.firstOrNull { index ->
        renderers[index].trackType == C.TRACK_TYPE_AUDIO && result.selections[index] != null
      }
      val format = audioIndex?.let { result.selections[it]?.selectedFormat }
      val tunneling = audioIndex?.let { result.rendererConfigurations[it]?.tunneling } == true
      if (!prepare(item.mediaId, format, tunneling)) {
        result.rendererConfigurations.indices.forEach { index ->
          if (result.rendererConfigurations[index]?.tunneling == true) {
            result.rendererConfigurations[index] = RendererConfiguration.DEFAULT
          }
        }
      }
    }

  @Synchronized private fun prepare(id: String, format: Format?, tunneling: Boolean): Boolean {
    if (id != mediaId) return false
    val mime = format?.sampleMimeType
    if (mime == null) {
      startup.finish()
      return false
    }
    val audio = TunneledAudio(mime, passthrough(format)).normalized()
    val canTunnel = store.policy.canTunnel(audio)
    if (delegate.parameters.tunnelingEnabled) {
      val encoded = TunneledAudio(mime, passthrough = true).normalized()
      if (store.policy.preferPcm(mime) && reportedFallbacks.add(encoded)) {
        Log.w(TAG, "tunneled startup fallback audio=${encoded.key} count=${store.policy.count(encoded)} " +
          "preferPcm=true tunneling=${tunneling && canTunnel}")
      }
      if (!canTunnel && reportedFallbacks.add(audio)) {
        Log.w(TAG, "tunneled startup fallback audio=${audio.key} count=${store.policy.count(audio)} tunneling=false")
      }
    }
    if (!tunneling || !canTunnel) {
      startup.finish()
      return canTunnel
    }
    if (!startup.select(audio)) return false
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
      val counts = mutableMapOf<TunneledAudio, Int>()
      for ((key, value) in entries) {
        if (!key.startsWith(COUNT) || value !is Int) continue
        val audio = TunneledAudio.fromKey(key.removePrefix(COUNT)) ?: continue
        counts[audio] = maxOf(counts[audio] ?: 0, value)
      }
      val abandoned = interrupted.values.mapNotNull { (it as? String)?.let(TunneledAudio::fromKey) }.distinct()
      policy = TunneledStartupPolicy.restore(storedVersion, version, counts, abandoned)
      // Fold legacy JOC counts into EAC3 and remove the alias so a stable run clears both.
      val jocCounts = entries.keys.filter { it.startsWith("${COUNT}audio/eac3-joc|") }
      if (storedVersion != version || interrupted.isNotEmpty() || jocCounts.isNotEmpty()) {
        val saved = prefs.edit().putString(VERSION, version).apply {
          if (storedVersion != version) {
            entries.keys.filter { it.startsWith(COUNT) || it.startsWith(ATTEMPT) || it == "failed" }
              .forEach { remove(it) }
          } else {
            interrupted.keys.forEach { remove(it) }
            jocCounts.forEach { remove(it) }
            policy.counts.forEach { (audio, count) -> putInt("$COUNT${audio.key}", count) }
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
    else if (audio != null) Log.i(TAG, "tunneled startup armed audio=${audio.key} count=${policy.count(audio)}")
    else Log.i(TAG, "tunneled startup disarmed")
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
