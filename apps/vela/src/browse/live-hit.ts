import { guideFocus, type LiveProgrammeResult } from '@vela/core';

type Programme = Pick<LiveProgrammeResult, 'id' | 'channelId' | 'startMs' | 'endMs' | 'startISO'>;

const GUIDE_REACH_MS = 6 * 24 * 3600 * 1000;

function watchChannel(id: string) {
  return { pathname: '/watch/[id]' as const, params: { id, kind: 'channel' } };
}

/** Open an airing hit live unless it started on an earlier guide day. */
export function liveHitTarget(ref: string, programmes: readonly Programme[], now: number) {
  const [kind, id] = ref.split('|');
  if (!id) return;
  if (kind === 'channel') return watchChannel(id);
  if (kind !== 'programme') return;
  const programme = programmes.find(p => p.id === id);
  if (!programme) return;
  const airing = programme.startMs <= now && now < programme.endMs;
  if (airing && guideFocus(programme.startISO, now).available) return watchChannel(programme.channelId);
  if (programme.startMs - now <= GUIDE_REACH_MS) {
    return {
      pathname: '/live' as const,
      params: { ch: programme.channelId, prog: programme.id, at: airing ? new Date(now).toISOString() : programme.startISO },
    };
  }
}
