// The app's one Media3 MediaSession, hosted by VelaAudioService: the media notification, the lock screen,
// Bluetooth and headset buttons, Android TV's Now Playing card, Android Auto and the Assistant. It shows
// whichever player owns it, the audio player (music, audiobooks, podcasts) or the full-screen video
// player (never a preview or a multiview tile), as Apple's SystemMediaControls does. The system's commands
// go to the owner, which runs them through its own command path; the players never take them directly.
package app.ether.vela.player

import android.app.ActivityManager
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.source.ForwardingTimeline
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.Util
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaController
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/** Which commands the system offers: a video's chosen skips, music's previous and next, spoken word's
 * 15/30-second skips (with previous and next for the headset's double and triple press). */
internal enum class SessionStyle(val back: Double, val forward: Double, val tracks: Boolean) {
  VIDEO(10.0, 10.0, false),
  MUSIC(15.0, 30.0, true),
  SPOKEN(15.0, 30.0, true),
}

/** What the session shows: title, artist or subtitle, album, artwork. */
internal data class SessionInfo(val title: String, val artist: String, val album: String, val artwork: Uri?) {
  fun metadata(spoken: Boolean, video: Boolean): MediaMetadata = MediaMetadata.Builder()
    .setTitle(title.ifEmpty { "Vela" })
    .setDisplayTitle(title.ifEmpty { "Vela" })
    .setArtist(artist.ifEmpty { null })
    .setSubtitle(artist.ifEmpty { null })
    .setAlbumTitle(album.ifEmpty { null })
    .setArtworkUri(artwork)
    .setMediaType(when {
      video -> MediaMetadata.MEDIA_TYPE_VIDEO
      spoken -> MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER
      else -> MediaMetadata.MEDIA_TYPE_MUSIC
    })
    .build()
}

internal interface SessionOwner {
  /** The player whose state (position, playing, duration) the system shows. Main-looper ExoPlayer. */
  val sessionPlayer: Player?
  val sessionIsOnDemandVideo: Boolean get() = false
  val sessionPositionOffsetMs: Long get() = 0
  val videoSeekSteps: SessionSeekSteps? get() = null
  val sessionStyle: SessionStyle
  val sessionMetadata: MediaMetadata?
  /** play, pause, next, previous, seek (to `seconds`), skip (by `seconds`). */
  fun sessionCommand(command: String, seconds: Double?)
}

internal data class SessionSeekSteps(
  val back: Double, val forward: Double, val backLabel: String? = null, val forwardLabel: String? = null,
)

internal object MediaSessionHub {
  private var owner: SessionOwner? = null
  private var session: MediaSession? = null
  private var player: SessionPlayer? = null
  private var controller: ListenableFuture<MediaController>? = null

  /** Makes `owner` the player the system's controls show and reach (the last to claim wins). */
  fun claim(context: Context, owner: SessionOwner) {
    this.owner = owner
    connect(context)
    follow()
  }

  /** Gives the session up, if `owner` holds it; it falls back to the (usually empty) audio player. */
  fun release(owner: SessionOwner) {
    if (this.owner !== owner) return
    this.owner = null
    follow()
  }

  /** The owner's metadata or style changed. */
  fun update(owner: SessionOwner) {
    if (this.owner === owner) follow()
  }

  fun owns(owner: SessionOwner): Boolean = this.owner === owner

  internal fun command(command: String, seconds: Double?) { owner?.sessionCommand(command, seconds) }
  internal val onDemandVideo: Boolean get() = owner?.sessionIsOnDemandVideo == true
  internal val positionOffsetMs: Long get() = owner?.sessionPositionOffsetMs ?: 0
  internal val style: SessionStyle get() = owner?.sessionStyle ?: SessionStyle.MUSIC
  internal val seekSteps: SessionSeekSteps get() =
    owner?.videoSeekSteps ?: style.let { SessionSeekSteps(it.back, it.forward) }
  internal val metadata: MediaMetadata? get() = owner?.sessionMetadata

  /** The player to show: the owner's, else the audio player (empty unless something is queued). */
  internal fun current(context: Context): Player = existingPlayer() ?: AudioPlayback.player(context)

  internal fun existingPlayer(): Player? = owner?.sessionPlayer ?: AudioPlayback.sessionPlayer

  private fun follow() {
    val player = player ?: return
    val session = session ?: return
    player.follow(current(player.context))
    buttons(session)
  }

  /** Binds VelaAudioService, which builds the session (and keeps it while the app runs). */
  private fun connect(context: Context) {
    if (controller != null) return
    val app = context.applicationContext
    val connection = MediaController.Builder(app, SessionToken(app, ComponentName(app, VelaAudioService::class.java)))
      .setListener(object : MediaController.Listener {
        override fun onDisconnected(disconnected: MediaController) {
          val pending = controller ?: return
          if (pending.isDone && runCatching { Futures.getDone(pending) }.getOrNull() === disconnected) {
            controller = null
          }
        }
      })
      .buildAsync()
    controller = connection
    connection.addListener({
      if (controller === connection && runCatching { Futures.getDone(connection) }.isFailure) {
        controller = null
      }
    }, ContextCompat.getMainExecutor(app))
  }

  internal fun attach(session: MediaSession, player: SessionPlayer) {
    this.session = session
    this.player = player
    follow()
  }

  internal fun detach(session: MediaSession) {
    if (this.session !== session) return
    this.session = null
    player = null
    // The controller is an app-owned binding. Its own completion/disconnect callbacks clear it.
  }

  /** The notification's skip buttons for video and spoken word; music keeps previous and next. */
  private fun buttons(session: MediaSession) {
    val style = style
    session.setMediaButtonPreferences(when (style) {
      SessionStyle.MUSIC -> emptyList()
      SessionStyle.VIDEO -> {
        val steps = seekSteps
        val backIcon = when (steps.back) {
          5.0 -> CommandButton.ICON_SKIP_BACK_5
          10.0 -> CommandButton.ICON_SKIP_BACK_10
          15.0 -> CommandButton.ICON_SKIP_BACK_15
          30.0 -> CommandButton.ICON_SKIP_BACK_30
          else -> CommandButton.ICON_SKIP_BACK
        }
        val forwardIcon = when (steps.forward) {
          5.0 -> CommandButton.ICON_SKIP_FORWARD_5
          10.0 -> CommandButton.ICON_SKIP_FORWARD_10
          15.0 -> CommandButton.ICON_SKIP_FORWARD_15
          30.0 -> CommandButton.ICON_SKIP_FORWARD_30
          else -> CommandButton.ICON_SKIP_FORWARD
        }
        listOf(
          CommandButton.Builder(backIcon).setDisplayName(steps.backLabel ?: "Back ${steps.back.toInt()} seconds")
            .setPlayerCommand(Player.COMMAND_SEEK_BACK).setSlots(CommandButton.SLOT_BACK).build(),
          CommandButton.Builder(forwardIcon).setDisplayName(steps.forwardLabel ?: "Forward ${steps.forward.toInt()} seconds")
            .setPlayerCommand(Player.COMMAND_SEEK_FORWARD).setSlots(CommandButton.SLOT_FORWARD).build(),
        )
      }
      SessionStyle.SPOKEN -> listOf(
        CommandButton.Builder(CommandButton.ICON_SKIP_BACK_15).setDisplayName("Back 15 seconds")
          .setPlayerCommand(Player.COMMAND_SEEK_BACK).setSlots(CommandButton.SLOT_BACK).build(),
        CommandButton.Builder(CommandButton.ICON_SKIP_FORWARD_30).setDisplayName("Forward 30 seconds")
          .setPlayerCommand(Player.COMMAND_SEEK_FORWARD).setSlots(CommandButton.SLOT_FORWARD).build(),
      )
    })
  }
}

/**
 * The player the session sees: the owner's player for state, with the owner's metadata, and every command
 * the system sends handed to the owner instead of the player.
 */
internal class SessionPlayer(val context: Context, player: Player) : ForwardingSimpleBasePlayer(player) {
  private var sourceTimeline: Timeline? = null
  private var adjustedTimeline: Timeline? = null
  private var timelineOffsetMs = 0L
  private var timelineOnDemand = false

  private fun titlePosition(positionMs: Long, offsetMs: Long): Long =
    if (positionMs == C.TIME_UNSET || positionMs == C.TIME_END_OF_SOURCE) positionMs
    else (positionMs + offsetMs).coerceAtLeast(0)

  private fun sessionTimeline(timeline: Timeline, offsetMs: Long): Timeline {
    val onDemand = MediaSessionHub.onDemandVideo
    if (!onDemand && offsetMs == 0L) return timeline
    if (sourceTimeline !== timeline || timelineOffsetMs != offsetMs || timelineOnDemand != onDemand) {
      sourceTimeline = timeline
      timelineOffsetMs = offsetMs
      timelineOnDemand = onDemand
      adjustedTimeline = object : ForwardingTimeline(timeline) {
        override fun getWindow(index: Int, window: Timeline.Window, projectionUs: Long): Timeline.Window =
          super.getWindow(index, window, projectionUs).apply {
            if (onDemand) liveConfiguration = null
            durationUs = titlePosition(durationUs, offsetMs * 1000)
            defaultPositionUs = titlePosition(defaultPositionUs, offsetMs * 1000)
          }
      }
    }
    return checkNotNull(adjustedTimeline)
  }

  fun follow(next: Player) {
    if (next.applicationLooper != applicationLooper) return
    setPlayer(next)
    invalidateState()
  }

  override fun getState(): State {
    val state = super.getState()
    // The owner supplies the playlist and its media access. There is no cold queue to restore
    // through Media3's onPlaybackResumption after the owner unloads it.
    if (state.timeline.isEmpty) return state.buildUpon().setAvailableCommands(
      state.availableCommands.buildUpon()
        .removeAll(Player.COMMAND_SET_MEDIA_ITEM, Player.COMMAND_CHANGE_MEDIA_ITEMS).build(),
    ).build()
    val style = MediaSessionHub.style
    val commands = state.availableCommands.buildUpon()
      .addAll(Player.COMMAND_PLAY_PAUSE, Player.COMMAND_SEEK_BACK, Player.COMMAND_SEEK_FORWARD, Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
    if (style.tracks) commands.addAll(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
      Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
    else commands.removeAll(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
      Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
    val builder = state.buildUpon()
      .setAvailableCommands(commands.build())
      .setSeekBackIncrementMs((MediaSessionHub.seekSteps.back * 1000).toLong())
      .setSeekForwardIncrementMs((MediaSessionHub.seekSteps.forward * 1000).toLong())
    // The notification's seek bar shares the app's title clock, even when a new HLS
    // source begins at the resume or seek point. Keep the live suppliers so the position
    // advances between events. A growing VOD or Start over playlist also needs its live
    // flag cleared here, since the platform bridge hides position for live windows.
    val offsetMs = MediaSessionHub.positionOffsetMs
    if (offsetMs != 0L) {
      builder.setContentPositionMs { titlePosition(state.contentPositionMsSupplier.get(), offsetMs) }
      builder.setContentBufferedPositionMs { titlePosition(state.contentBufferedPositionMsSupplier.get(), offsetMs) }
      if (state.hasPositionDiscontinuity) {
        builder.setPositionDiscontinuity(state.positionDiscontinuityReason, titlePosition(state.discontinuityPositionMs, offsetMs))
      }
    }
    MediaSessionHub.metadata?.let { builder.setPlaylist(sessionTimeline(state.timeline, offsetMs), state.currentTracks, it) }
    return builder.build()
  }

  override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
    MediaSessionHub.command(if (playWhenReady) "play" else "pause", null)
    return Futures.immediateVoidFuture()
  }

  // Play on an idle or finished item is the owner's to restart (JavaScript asks the server for a session).
  override fun handlePrepare(): ListenableFuture<*> = Futures.immediateVoidFuture()

  override fun handleStop(): ListenableFuture<*> {
    MediaSessionHub.command("pause", null)
    return Futures.immediateVoidFuture()
  }

  // The players belong to their owners; the session never releases them.
  override fun handleRelease(): ListenableFuture<*> = Futures.immediateVoidFuture()

  override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
    val style = MediaSessionHub.style
    when (seekCommand) {
      Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> if (style.tracks) MediaSessionHub.command("next", null)
      Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> if (style.tracks) MediaSessionHub.command("previous", null)
      Player.COMMAND_SEEK_BACK -> MediaSessionHub.command("skip", -MediaSessionHub.seekSteps.back)
      Player.COMMAND_SEEK_FORWARD -> MediaSessionHub.command("skip", MediaSessionHub.seekSteps.forward)
      Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM, Player.COMMAND_SEEK_TO_MEDIA_ITEM ->
        if (positionMs != C.TIME_UNSET) MediaSessionHub.command("seek", positionMs.coerceAtLeast(0) / 1000.0)
    }
    return Futures.immediateVoidFuture()
  }
}

/**
 * Hosts the session as a foreground service of type mediaPlayback while something plays, so audio keeps
 * playing in the background and with the screen off; Media3 posts the media notification and keeps the
 * service in the foreground for ten minutes after a pause, so the next track can start from the background.
 */
class VelaAudioService : MediaSessionService() {
  private var session: MediaSession? = null
  private val mediaButtonStart = MediaButtonStart()
  private val main = Handler(Looper.getMainLooper())
  private val mediaButtonDeadline = Runnable { finishMediaButtonStart() }

  private fun finishMediaButtonStart() {
    if (!mediaButtonStart.holdingForeground || finishMediaButtonHandoff()) return
    if (mediaButtonStart.deadline(playbackEngaged())) {
      Util.stopForeground(this, /* removeNotification= */ true)
    } else {
      // Playback is already engaging, but the Media3 notification may still be posting.
      main.postDelayed(mediaButtonDeadline, MEDIA_BUTTON_TIMEOUT_MS)
    }
    triggerNotificationUpdate()
  }

  private fun finishMediaButtonHandoff(): Boolean {
    val manager = getSystemService(NotificationManager::class.java)
    val media3Foreground = manager.activeNotifications.any {
      it.tag == null && it.id == DefaultMediaNotificationProvider.DEFAULT_NOTIFICATION_ID &&
        it.notification.flags and Notification.FLAG_FOREGROUND_SERVICE != 0
    }
    if (!media3Foreground || !mediaButtonStart.handOff()) return false
    main.removeCallbacks(mediaButtonDeadline)
    manager.cancel(MEDIA_BUTTON_NOTIFICATION_ID)
    return true
  }

  private fun playbackEngaged(): Boolean {
    val player = MediaSessionHub.existingPlayer() ?: return false
    return player.playWhenReady &&
      (player.playbackState == Player.STATE_READY || player.playbackState == Player.STATE_BUFFERING)
  }


  override fun onCreate() {
    super.onCreate()
    // An emptied player (the queue stopped, a video took over) takes its notification with it.
    setShowNotificationForIdlePlayer(SHOW_NOTIFICATION_FOR_IDLE_PLAYER_NEVER)
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession {
    session?.let { return it }
    // An idle media-button start can stop before Android delivers a pending playback bind.
    // Publish a session only when Media3 actually requests one.
    val player = SessionPlayer(this, MediaSessionHub.current(this))
    val builder = MediaSession.Builder(this, player).setId("vela")
    packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
      launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
      builder.setSessionActivity(PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }
    val session = builder.build()
    this.session = session
    MediaSessionHub.attach(session, player)
    return session
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action != Intent.ACTION_MEDIA_BUTTON) return super.onStartCommand(intent, flags, startId)

    return mediaButtonStart.start(
      isForeground = isActuallyForeground(),
      hasQueue = MediaSessionHub.existingPlayer()?.currentTimeline?.isEmpty == false,
      promote = ::promoteMediaButtonStart,
      armDeadline = {
        main.removeCallbacks(mediaButtonDeadline)
        main.postDelayed(mediaButtonDeadline, MEDIA_BUTTON_TIMEOUT_MS)
      },
      dispatch = { super.onStartCommand(intent, flags, startId) },
      stopIdle = { promoted ->
        main.removeCallbacks(mediaButtonDeadline)
        if (promoted) Util.stopForeground(this, /* removeNotification= */ true)
        getSystemService(NotificationManager::class.java).cancel(DefaultMediaNotificationProvider.DEFAULT_NOTIFICATION_ID)
        stopSelfResult(startId)
        START_NOT_STICKY
      },
    )
  }

  override fun onUpdateNotificationAsync(session: MediaSession, startInForegroundRequired: Boolean): ListenableFuture<Void?> {
    // Media3 may update the paused notification before the asynchronous owner command starts
    // playback. Its paused update would demote the service, including our temporary promotion.
    if (mediaButtonStart.deferNotification(startInForegroundRequired && playbackEngaged())) {
      return Futures.immediateVoidFuture()
    }
    val update = super.onUpdateNotificationAsync(session, startInForegroundRequired)
    if (mediaButtonStart.holdingForeground && startInForegroundRequired) {
      update.addListener({
        if (runCatching { Futures.getDone(update) }.isSuccess) finishMediaButtonHandoff()
      }, ContextCompat.getMainExecutor(this))
    }
    return update
  }

  // The deprecated query still reports this app's services. getForegroundServiceType() can
  // return the previous type after demotion on older Android versions.
  @Suppress("DEPRECATION")
  private fun isActuallyForeground(): Boolean {
    val component = ComponentName(this, VelaAudioService::class.java)
    return getSystemService(ActivityManager::class.java).getRunningServices(Int.MAX_VALUE)
      .any { it.service == component && it.foreground }
  }

  private fun promoteMediaButtonStart(): Boolean {
    val manager = getSystemService(NotificationManager::class.java)
    val channel = DefaultMediaNotificationProvider.DEFAULT_CHANNEL_ID
    Util.ensureNotificationChannel(manager, channel, getString(DefaultMediaNotificationProvider.DEFAULT_CHANNEL_NAME_RESOURCE_ID))
    val notification = NotificationCompat.Builder(this, channel)
      .setSmallIcon(androidx.media3.session.R.drawable.media3_notification_small_icon)
      .setVisibility(NotificationCompat.VISIBILITY_SECRET)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_DEFERRED)
      .build()
    try {
      Util.setForegroundServiceNotification(
        this, MEDIA_BUTTON_NOTIFICATION_ID, notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK, "mediaPlayback",
      )
    } catch (e: IllegalStateException) {
      // Ordinary service starts may be denied promotion on Android 12 and later.
      if (Build.VERSION.SDK_INT >= 31 && e is ForegroundServiceStartNotAllowedException) {
        Log.d("VelaAudioService", "Foreground promotion denied for a media button", e)
        return false
      }
      throw e
    }
    return true
  }

  override fun onDestroy() {
    main.removeCallbacks(mediaButtonDeadline)
    if (mediaButtonStart.handOff()) Util.stopForeground(this, /* removeNotification= */ true)
    session?.let {
      MediaSessionHub.detach(it)
      it.player.release()
      it.release()
    }
    session = null
    super.onDestroy()
  }
}

private const val MEDIA_BUTTON_NOTIFICATION_ID = 14301
private const val MEDIA_BUTTON_TIMEOUT_MS = 10_000L
