import { LivePace } from '@vela/core';
import type { Snapshot } from '@vela/player-api';
import type { PlaybackPlan } from '@vela/protocol/types';

export interface LivePaceActions {
  pace(value: number): void;
  /** A recovery seek inside the published window, which no viewer asked for. */
  rejoin(seconds: number): void;
}

const PAUSED_MS = 3000;

/** Feeds a channel's reports to core's LivePace and passes on what changes. One per player screen. */
export function livePaceWatch() {
  let pace = new LivePace(), channel: string | undefined, session = '', generation = '', sent = 1, pausedAt: number | undefined;
  return {
    /** The viewer paused, moved or went to live: where the channel now settles is where it belongs. */
    viewerMoved() { pace.viewerMoved(); },
    see(plan: PlaybackPlan | null | undefined, next: Snapshot, now: number, actions: LivePaceActions) {
      const live = plan?.live;
      if (!plan || !live || live.mode === 'startOver' || next.sessionId !== plan.sessionId) return;
      if (session !== plan.sessionId) {
        // A session opened again for the same channel goes on where the viewer was, at the distance they had.
        if (channel === undefined || plan.channelId !== channel) pace = new LivePace();
        session = plan.sessionId;
        channel = plan.channelId;
        sent = 1;
      }
      const source = `${next.sourceGeneration}:${next.seekGeneration}:${next.strategy}`;
      if (source !== generation) {
        generation = source;
        pausedAt = undefined;
        pace.restart();
      }
      // A player opening the channel again can say paused for a moment. Only one that stays so was paused.
      if (next.state !== 'paused') pausedAt = undefined;
      else if (now - (pausedAt ??= now) >= PAUSED_MS) pace.viewerMoved();
      const edge = next.live?.edgeSeconds;
      const known = edge != null && next.live?.edgeSource !== 'server' && next.seekTarget === null;
      const decision = known ? pace.sample({
        now, edge, position: next.position, buffered: next.bufferAheadSeconds ?? 0,
        playing: next.state === 'playing' && !next.waiting, waiting: next.state !== 'paused' && next.waiting,
      }) : { rate: 1 };
      // One command at a time: a changed speed follows with the next report.
      if (decision.rejoinAt !== undefined) return actions.rejoin(decision.rejoinAt);
      if (decision.rate !== sent) actions.pace(decision.rate);
      sent = decision.rate;
    },
  };
}
