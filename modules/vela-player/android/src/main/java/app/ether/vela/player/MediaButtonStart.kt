package app.ether.vela.player

/**
 * A media-button intent can be delivered by either kind of service start. Android provides no
 * flag to distinguish them, so complete the foreground start before handing off the key.
 */
internal inline fun <T> handleMediaButtonStart(
  isForeground: Boolean,
  hasQueue: () -> Boolean,
  completeForegroundStart: () -> Unit,
  dispatch: () -> T,
  stopIdleStart: () -> T,
): T {
  if (!isForeground) completeForegroundStart()
  return if (isForeground || hasQueue()) dispatch() else stopIdleStart()
}
