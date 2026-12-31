import { bufferedPackets } from './packet-buffer';
import type { AudioTrack, MediaTrack, VideoTrack } from './types';
import type { DecodeEpoch, CoreContext } from './runtime-state';
import { isCurrentDecodeEpoch } from './decode-epoch';
import { checkCoreEnded } from './live-session';
import { failCore } from './lifecycle';
import type { VideoBackend } from './decode/video';
import { sameVideoConfiguration } from './decode/video-configuration';
import { delay } from './async';

export async function* observeEncodedPackets(
  context: CoreContext,
  run: DecodeEpoch,
  track: MediaTrack,
  positionUs: number,
  signal: AbortSignal,
) {
  for await (const packet of run.demux.packets(track.id, positionUs, run.id, signal)) {
    if (!isCurrentDecodeEpoch(context, run)) return;
    run.packetBytes[track.kind] += packet.data.length;
    run.packetDurationUs[track.kind] += packet.durationUs;
    if (context.session.source?.kind === 'file' && packet.sourceOffset !== undefined) {
      context.session.source.reader.notePacket(track.kind, packet.timestampUs, packet.sourceOffset);
      context.session.source.reader.advance(context.clock.time());
    }
    yield packet;
  }
}

/** Another encoder took the stream over: show what the old decoder still holds, then set up its successor. */
async function changeVideoDecoder(
  context: CoreContext,
  run: DecodeEpoch,
  track: VideoTrack,
  signal: AbortSignal,
  createDecoder: () => VideoBackend,
) {
  await run.decoder.drain(signal);
  while (context.scheduler.buffer.length) {
    await delay(10, signal);
    if (!isCurrentDecodeEpoch(context, run)) return;
  }
  context.decode.decodedBeforeEpoch += run.decoder.metrics.decoded;
  run.decoder.dispose();
  run.decoder = createDecoder();
  await run.decoder.configure(track, run.id, signal);
  if (!isCurrentDecodeEpoch(context, run)) return;
  context.scheduler.buffer.resize(run.decoder.frameBound ?? 8);
  if (context.session.video) {
    context.session.tracks = context.session.tracks.map(item => item === context.session.video ? track : item);
    context.session.video = track;
  }
}

export async function decodeVideoPackets(
  context: CoreContext,
  run: DecodeEpoch,
  track: VideoTrack,
  positionUs: number,
  signal: AbortSignal,
  createDecoder: () => VideoBackend,
) {
  try {
    // Restart only the video reader and decoder. The demux and source stay
    // open for audio, whose clock continues to lead the presentation.
    for (;;) {
      let resync = false;
      for await (const packet of bufferedPackets(
        observeEncodedPackets(context, run, track, positionUs, signal),
        signal,
        (end) => {
          if (isCurrentDecodeEpoch(context, run)) run.readAheadEndUs = end;
        },
        (sample) => {
          if (isCurrentDecodeEpoch(context, run)) run.encodedVideo = sample;
        },
      )) {
        if (!isCurrentDecodeEpoch(context, run)) return;
        resync = context.scheduler.takeResyncRequest();
        if (resync) break;
        if (packet.video && !sameVideoConfiguration(track, packet.video)) {
          track = packet.video;
          await changeVideoDecoder(context, run, track, signal, createDecoder);
          if (!isCurrentDecodeEpoch(context, run)) return;
        }
        run.videoEndUs = Math.max(run.videoEndUs, packet.timestampUs + packet.durationUs);
        await run.decoder.decode(packet, signal);
      }
      if (!resync) break;
      if (!isCurrentDecodeEpoch(context, run)) return;
      positionUs = context.clock.time(); // The packet iterator starts at the preceding keyframe.
      context.decode.decodedBeforeEpoch += run.decoder.metrics.decoded;
      run.decoder.dispose();
      context.scheduler.buffer.clear();
      run.decoder = createDecoder();
      await run.decoder.configure(track, run.id, signal);
      if (!isCurrentDecodeEpoch(context, run)) return;
      context.scheduler.buffer.resize(run.decoder.frameBound ?? 8);
    }
    await run.decoder.drain(signal);
    if (!isCurrentDecodeEpoch(context, run)) return;
    run.videoEnded = true;
    checkCoreEnded(context);
  } catch (error) {
    if (isCurrentDecodeEpoch(context, run))
      failCore(context, new Error(`Video decode: ${error instanceof Error ? error.message : 'decoder failed'}`, { cause: error }));
  }
}

export async function decodeAudioPackets(
  context: CoreContext,
  run: DecodeEpoch,
  track: AudioTrack,
  positionUs: number,
  signal: AbortSignal,
) {
  const audio = context.session.source!.audio;
  try {
    for await (const packet of observeEncodedPackets(context, run, track, positionUs, signal)) {
      if (!isCurrentDecodeEpoch(context, run)) return;
      run.audioEndUs = Math.max(run.audioEndUs, packet.timestampUs + packet.durationUs);
      await audio.decode(packet, signal);
    }
    await audio.drain?.(signal);
    if (!isCurrentDecodeEpoch(context, run)) return;
    run.audioEnded = true;
    checkCoreEnded(context);
  } catch (error) {
    if (isCurrentDecodeEpoch(context, run)) failCore(context, error);
  }
}
