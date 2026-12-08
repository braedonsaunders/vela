package app.ether.vela.player

/** An empty media-button start needs a foreground acknowledgement before it can stop. */
internal fun needsEmptyMediaButtonShutdown(isMediaButton: Boolean, hasQueue: Boolean): Boolean =
  isMediaButton && !hasQueue
