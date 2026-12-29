import type { Snapshot } from '@vela/player-api';

export interface VegaControlsClock {
  session: string;
  source: number;
  seek: number;
  position: number;
  duration: number;
  bufferStart: number;
  bufferEnd: number;
  liveStart: number | null;
  liveEdge: number | null;
  speed: number;
  moving: boolean;
  wallTime: number;
  zoneMinutes: number;
}

type Listener = (clock: VegaControlsClock | null) => void;
const owners = new Map<string, { order: number; clock: VegaControlsClock }>();
const listeners = new Map<string, Set<Listener>>();
let order = 0;
const key = (session: string, source: number) => JSON.stringify([session, source]);

export function subscribeVegaControlsClock(session: string, source: number, listener: Listener) {
  const id = key(session, source);
  const list = listeners.get(id) ?? new Set<Listener>();
  list.add(listener);
  listeners.set(id, list);
  listener(owners.get(id)?.clock ?? null);
  return () => {
    list.delete(listener);
    if (!list.size) listeners.delete(id);
  };
}

/** One publisher per watch player. Ambient guide pictures and preroll never enter this channel. */
export function createVegaControlsClock(session: string, source: number) {
  const id = key(session, source);
  const mine = ++order;
  let closed = false;
  return {
    publish(snapshot: Snapshot) {
      if (closed || snapshot.sessionId !== session || snapshot.sourceGeneration !== source ||
          (owners.get(id)?.order ?? 0) > mine || !Number.isFinite(snapshot.position)) return;
      const range = snapshot.playable?.find(pair => pair.start <= snapshot.position && pair.end >= snapshot.position);
      const live = snapshot.live;
      const now = new Date();
      const clock: VegaControlsClock = {
        session, source, seek: snapshot.seekGeneration,
        position: snapshot.position, duration: snapshot.duration ?? 0,
        bufferStart: range?.start ?? snapshot.position, bufferEnd: range?.end ?? snapshot.position,
        liveStart: live?.windowStartSeconds ?? null, liveEdge: live?.edgeSeconds ?? null,
        speed: snapshot.speed ?? 1, moving: snapshot.state === 'playing' && !snapshot.waiting &&
          snapshot.seekTarget == null && snapshot.videoPresented === true,
        wallTime: now.valueOf() / 1000, zoneMinutes: -now.getTimezoneOffset(),
      };
      owners.set(id, { order: mine, clock });
      for (const listener of listeners.get(id) ?? []) listener(clock);
    },
    close() {
      closed = true;
      if (owners.get(id)?.order !== mine) return;
      owners.delete(id);
      for (const listener of listeners.get(id) ?? []) listener(null);
    },
  };
}
