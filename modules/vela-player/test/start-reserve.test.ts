import { expect, test } from 'bun:test';
import { outputReserve } from '../web/engine/core/start-buffer';

const output = {
  epoch: 3, bufferedUntilUs: 13_808_000, queuedFrames: 96_000, consumedFrames: 0,
  outputCredits: 48, pendingChunks: 48, submittedChunks: 48,
};

test('a full sound output ends the start reserve, whatever it reached', () => {
  // Two FLAC packets from before the resume point take part of the two seconds the output holds.
  expect(outputReserve(3, 13_766_334, output)).toEqual({ untilUs: 13_808_000, full: true });
});

test('the reserve counts sound submitted since the last clock anchor and keeps waiting for more', () => {
  expect(outputReserve(3, 13_766_334, { ...output, pendingChunks: 47 })).toEqual({ untilUs: 13_808_000, full: false });
});

test('an output from an earlier start says nothing about this one', () => {
  expect(outputReserve(4, 12_000_000, output)).toEqual({ untilUs: 12_000_000, full: false });
  expect(outputReserve(4, 12_000_000, null)).toEqual({ untilUs: 12_000_000, full: false });
});
