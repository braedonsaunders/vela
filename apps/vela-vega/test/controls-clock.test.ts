import { expect, test } from 'bun:test';
import type { Snapshot } from '@vela/player-api';
import { createVegaControlsClock, subscribeVegaControlsClock, type VegaControlsClock } from '../../../modules/vela-player/src/vega/controls-clock';

const tick = (sessionId: string, sourceGeneration: number, position: number, state: Snapshot['state'] = 'playing') => ({
  sessionId, sourceGeneration, seekGeneration: 0, position, state, duration: 120, videoPresented: position > 0,
  waiting: state === 'buffering', seekTarget: null, speed: 1, playable: [{ start: 0, end: 100 }],
}) as Snapshot;

test('the native timeline receives only its current watch source and rejects stale publishers', () => {
  const received: (VegaControlsClock | null)[] = [];
  const release = subscribeVegaControlsClock('watch', 2, sample => received.push(sample));
  const earlier = createVegaControlsClock('watch', 2);
  const newer = createVegaControlsClock('watch', 2);
  const other = createVegaControlsClock('preview', 2);
  try {
    earlier.publish(tick('watch', 1, 45));
    other.publish(tick('preview', 2, 80));
    earlier.publish(tick('watch', 2, 0));
    newer.publish(tick('watch', 2, 1));
    earlier.publish(tick('watch', 2, 50));
    earlier.close();
    newer.publish(tick('watch', 2, 2, 'buffering'));
    expect(received.map(sample => sample && [sample.position, sample.moving])).toEqual([null, [0, false], [1, true], [2, false]]);
    expect(received.at(-1)?.bufferEnd).toBe(100);
    newer.close();
    expect(received.at(-1)).toBeNull();
  } finally {
    release();
    earlier.close();
    newer.close();
    other.close();
  }
});
