// A desktop shell can publish the shared transport to its OS. The renderer owns playback and reads
// artwork with its existing access. The shell receives PNG bytes and display metadata only.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clampSeek, currentInQueue, timeshiftWindow, type AudioState, type Card, type Vela } from '@vela/core';
import type { PlayerChromeState } from '@vela/skin/src/widgets/player/context';
import { liveWatchOf } from '@vela/skin/src/widgets/player/target';
import { sessionMetadata } from './session-metadata';

type Kind = 'audio' | 'video';
type State = {
  id: number;
  title: string;
  artist?: string;
  album?: string;
  status: 'playing' | 'paused' | 'stopped';
  moving: boolean;
  position: number;
  duration?: number;
  rate: number;
  volume: number;
  live?: boolean;
  seek?: { start: number; end: number };
  seekSerial?: number;
  next: boolean;
  previous: boolean;
};
type Command = { kind: Kind; id: number } & (
  | { action: 'play' | 'pause' | 'stop' | 'next' | 'previous' }
  | { action: 'seek' | 'volume'; value: number }
);
type Port = {
  version: 1;
  update(kind: Kind, state: State): void;
  clear(kind: Kind, id: number): void;
  artwork(kind: Kind, id: number, bytes: Uint8Array): void;
  subscribe(listener: (command: Command) => void): () => void;
};

export function desktopMediaSession(): Port | undefined {
  if (typeof window === 'undefined') return undefined;
  const port = (window as Window & { __VELA_MEDIA_CONTROLS__?: Port }).__VELA_MEDIA_CONTROLS__;
  return port?.version === 1 ? port : undefined;
}

let nextId = 0;

async function artworkBytes(url: string, signal: AbortSignal): Promise<Uint8Array | undefined> {
  const response = await fetch(url, { signal });
  if (!response.ok) return;
  const blob = await response.blob();
  if (signal.aborted || !blob.type.startsWith('image/') || blob.size > 12 * 1024 * 1024) return;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (png && !signal.aborted && png.size <= 512 * 1024) return new Uint8Array(await png.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

function publisher(port: Port, kind: Kind, run: (command: Command) => void) {
  let key: string | undefined;
  let id = 0;
  let url = '';
  let published = '';
  let pending: AbortController | undefined;
  const unsubscribe = port.subscribe(command => {
    if (key !== undefined && command.kind === kind && command.id === id) run(command);
  });
  return {
    update(track: string | undefined, state?: Omit<State, 'id'>, artwork = '') {
      if (!track || !state) {
        if (key !== undefined) port.clear(kind, id);
        key = undefined;
        pending?.abort();
        return;
      }
      const changed = track !== key || artwork !== url;
      if (track !== key) {
        id = ++nextId;
        published = '';
      }
      key = track;
      url = artwork;
      const serialized = JSON.stringify(state);
      if (serialized !== published) {
        published = serialized;
        port.update(kind, { id, ...state });
      }
      if (!changed) return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      const requestId = id;
      // Clear the old image when the artwork changes, even within the same track.
      port.artwork(kind, requestId, new Uint8Array());
      if (url) void artworkBytes(url, controller.signal).then(bytes => {
        if (bytes && !controller.signal.aborted) port.artwork(kind, requestId, bytes);
      }).catch(() => {});
    },
    close() {
      pending?.abort();
      unsubscribe();
      if (key !== undefined) port.clear(kind, id);
      key = undefined;
    },
  };
}

export function followDesktopAudio(store: Vela, port: Port): () => void {
  const output = publisher(port, 'audio', command => {
    const audio = store.audio;
    switch (command.action) {
      case 'play': audio.resume(); break;
      case 'pause': audio.pause(); break;
      case 'stop': void audio.stop(); break;
      case 'next': audio.next(); break;
      case 'previous': audio.previous(); break;
      case 'seek': audio.seek(command.value); break;
      case 'volume': audio.setVolume(command.value); break;
    }
  });
  let last: AudioState | undefined;
  function update() {
    const state = store.getState().audio;
    if (last === state) return;
    last = state;
    const queue = state.queue;
    const item = currentInQueue(queue);
    const info = sessionMetadata(queue);
    if (!item || !queue || !info) { output.update(undefined); return; }
    const duration = state.durationSeconds;
    const { phase } = state;
    output.update(JSON.stringify([item.id, queue.at]), {
      title: info.title, artist: info.artist, album: info.album,
      status: phase === 'playing' || phase === 'buffering' || phase === 'loading' ? 'playing'
        : phase === 'paused' ? 'paused' : 'stopped',
      moving: phase === 'playing',
      position: state.positionSeconds, duration, rate: state.rate, volume: state.muted ? 0 : state.volume,
      seek: duration > 0 && !state.unreleased ? { start: 0, end: duration } : undefined,
      next: queue.at + 1 < queue.order.length || (queue.repeat !== 'off' && queue.order.length > 1),
      previous: queue.at > 0 || (queue.repeat === 'all' && queue.order.length > 1),
    }, info.artwork);
  }
  update();
  const unsubscribe = store.subscribe(update);
  return () => { unsubscribe(); output.close(); };
}

type VideoState = Pick<PlayerChromeState, 'plan' | 'snapshot' | 'target' | 'heldPaused' | 'landedSeeks' | 'send'>;
type Video = {
  state: VideoState;
  title: string;
  artwork?: string;
  active: boolean;
  close(): void;
  next?: () => void;
  previous?: () => void;
};

export function useDesktopVideo(video: Video): void {
  const port = desktopMediaSession();
  const output = useRef<ReturnType<typeof publisher> | undefined>(undefined);
  const latest = useRef(video);
  latest.current = video;
  useLayoutEffect(() => {
    if (!port || !video.active) return;
    const own = publisher(port, 'video', command => {
      const current = latest.current;
      if (!current.active) return;
      switch (command.action) {
        case 'play': case 'pause': current.state.send({ type: command.action }); break;
        case 'next': current.next?.(); break;
        case 'previous': current.previous?.(); break;
        case 'stop': current.close(); break;
        case 'seek': current.state.send({ type: 'seek', seconds: command.value, reason: 'system' }); break;
        case 'volume': current.state.send({ type: 'volume', value: command.value }); break;
      }
    });
    output.current = own;
    return () => { own.close(); output.current = undefined; };
  }, [port, video.active]);

  useLayoutEffect(() => {
    if (!output.current) return;
    const { plan, snapshot: sample, target, heldPaused, landedSeeks } = video.state;
    const snapshot = sample?.sessionId === plan?.sessionId ? sample : null;
    const matching = snapshot?.sourceGeneration === plan?.sourceGeneration && snapshot?.seekGeneration === plan?.seekGeneration;
    const phase = matching ? snapshot?.state : undefined;
    if (!plan || phase === 'failed') {
      output.current.update(undefined);
      return;
    }
    const live = liveWatchOf(plan, target).live;
    const reported = snapshot?.live;
    const position = snapshot?.position ?? plan.positionSeconds;
    const now = Date.now();
    // Wait for the player's window. A live plan on its own is not proof the host can rewind.
    const window = live && plan.live && reported?.edgeSeconds != null && reported.windowStartSeconds != null
      ? timeshiftWindow({ live: plan.live, now, receivedAt: now, position, engine: reported }) : null;
    const duration = plan.durationSeconds || snapshot?.duration || undefined;
    const seek = live ? window?.seekable ? { start: window.start, end: clampSeek(window, window.edge) } : undefined
      : duration ? { start: 0, end: duration } : undefined;
    const status = phase === 'ended' || plan.state === 'ended' ? 'stopped'
      : phase === 'paused' || (phase !== 'playing' && (heldPaused || plan.state === 'paused')) ? 'paused' : 'playing';
    output.current.update(plan.sessionId, {
      title: video.title, status, moving: phase === 'playing' && !snapshot?.waiting,
      position, duration, live, seek: status === 'stopped' ? undefined : seek,
      rate: snapshot?.speed ?? 1, volume: snapshot?.muted ? 0 : snapshot?.volume ?? 1,
      seekSerial: landedSeeks, next: !!video.next, previous: !!video.previous,
    }, video.artwork);
  });
}

/** Previous follows the catalogue's episode order and reuses the route's normal title handoff. */
export function useDesktopPreviousEpisode(store: Vela, episode: Card | undefined, enabled: boolean) {
  const [previous, setPrevious] = useState<{ of: string; title: Card | null }>();
  const { id, showId, seasonId, seasonNumber } = episode ?? {};
  useEffect(() => {
    if (!enabled || !id || !showId) return;
    let current = true;
    void store.playback.previousEpisode({ id, showId, seasonId, seasonNumber }).then(title => {
      if (current) setPrevious({ of: id, title });
    }).catch(() => {});
    return () => { current = false; };
  }, [store, enabled, id, showId, seasonId, seasonNumber]);
  return enabled && previous?.of === id ? previous?.title : undefined;
}
