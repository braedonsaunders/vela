package androidx.media3.exoplayer.audio

interface AudioSink {
  class AudioTrackConfig(val encoding: Int, val channelConfig: Int, val sampleRate: Int)
}
