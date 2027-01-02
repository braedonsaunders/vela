import { expect, test } from 'bun:test';
import type { Snapshot } from '@vela/player-api';
import type { PlaybackPlan } from '@vela/protocol/types';
import { livePaceWatch } from '../src/widgets/player/live-pace';

/** A channel opened in a player, reporting once a second. */
function channel() {
  const plan = { sessionId: 's', channelId: 'news', live: { mode: 'adaptive' } } as unknown as PlaybackPlan;
  const watch = livePaceWatch(), sent: number[] = [];
  let now = 0, seek = 1;
  return {
    watch, sent,
    reopen() { seek += 1; },
    see(seconds: number, distance: number, state: Snapshot['state'] = 'playing') {
      for (let i = 0; i < seconds; i++, now += 1000) watch.see(plan, {
        sessionId: 's', sourceGeneration: 1, seekGeneration: seek, strategy: 'adaptive', state, waiting: state === 'loading', seekTarget: null,
        position: now / 1000, bufferAheadSeconds: distance, live: { edgeSeconds: now / 1000 + distance, edgeSource: 'player' },
      } as unknown as Snapshot, now, { pace: value => sent.push(value), rejoin() {} });
    },
  };
}

test('a channel that reloads after an outage goes back to where it was, whatever the new player says first', () => {
  const live = channel();
  live.see(200, 12);
  expect(live.sent).toEqual([]);
  live.see(25, 30, 'loading');
  live.reopen();
  live.see(2, 32, 'paused');
  live.see(30, 32);
  expect(live.sent).toEqual([1.05]);
});

test('where a viewer paused and played on is where the channel stays', () => {
  const live = channel();
  live.see(200, 12);
  live.see(30, 30, 'paused');
  live.see(60, 42);
  expect(live.sent).toEqual([]);
  live.watch.viewerMoved();
  live.see(60, 60);
  expect(live.sent).toEqual([]);
});
