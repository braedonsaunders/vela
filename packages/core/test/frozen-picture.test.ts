import { expect, test } from 'bun:test';
import { FrozenLivePicture, type LivePictureSample } from '../src/live/frozen-picture';

const stalled: LivePictureSample = {
  timeline: 'first', state: 'playing', position: 236.221, presented: true, bufferAhead: 9,
};

function clock(defaults: LivePictureSample = stalled) {
  const picture = new FrozenLivePicture();
  let now = 0;
  return {
    picture,
    sample: (input: Partial<LivePictureSample> = {}, advance = 1000) => {
      const action = picture.sample({ ...defaults, ...input }, now);
      now += advance;
      return action;
    },
  };
}

test('35 playing/buffering flips in 66 seconds cannot conceal a fixed picture with 9–12 seconds available', () => {
  const picture = new FrozenLivePicture();
  const flips = [700, 7300, ...Array.from({ length: 33 }, (_, i) => 7300 + Math.round((i + 1) * 58700 / 33))];
  const samples = [...new Set([...flips, ...Array.from({ length: 661 }, (_, i) => 100 * i)])].sort((a, b) => a - b);
  const actions = samples.flatMap(now => {
    const changes = flips.filter(at => at <= now).length;
    const action = picture.sample({
      ...stalled, state: changes % 2 ? 'buffering' : 'playing', bytes: 100 * now,
      bufferAhead: 9 + changes % 4, edge: stalled.position! + 9 + changes % 4,
    }, now);
    return action ? [{ now, ...action }] : [];
  });
  expect(actions[0]).toMatchObject({ now: 6000, step: 'seek', position: 236.221, stillSeconds: 6 });
  expect(actions[0]!.target).toBeGreaterThan(stalled.position!);
  expect(actions.filter(action => action.step === 'seek')).toHaveLength(1);
  expect(actions.filter(action => action.step === 'reopen')).toHaveLength(1);
  expect(actions.filter(action => action.step === 'replace')).toHaveLength(1);
});

test('an unfinished seek and an empty reload get their own time before a new session is requested', () => {
  const { sample } = clock();
  for (let sec = 0; sec < 6; sec++) expect(sample()).toBeUndefined();
  expect(sample()?.step).toBe('seek');
  for (let sec = 7; sec < 12; sec++) expect(sample({ seeking: true, state: 'buffering' })).toBeUndefined();
  expect(sample({ seeking: true, state: 'buffering' })?.step).toBe('reopen');
  for (let sec = 13; sec < 18; sec++) expect(sample({ state: 'loading', position: 0, bufferAhead: 0 })).toBeUndefined();
  expect(sample({ state: 'loading', position: 0, bufferAhead: 0 })).toMatchObject({ step: 'replace', position: 236.221 });
  for (let sec = 19; sec < 31; sec++) expect(sample({ timeline: 'replacement' })).toBeUndefined();
  expect(sample({ timeline: 'replacement' })?.step).toBe('lost');
});

test('position and state alone detect freezing and ignore flips with advancing positions', () => {
  const { sample } = clock({ timeline: 'legacy', state: 'playing', position: 0 });
  for (let sec = 0; sec <= 66; sec++) {
    expect(sample({ state: sec % 2 ? 'buffering' : 'playing', position: sec })).toBeUndefined();
  }
  for (let sec = 0; sec < 5; sec++) expect(sample({ state: 'buffering', position: 66 })).toBeUndefined();
  expect(sample({ state: 'playing', position: 66 })?.step).toBe('seek');
});

test('actual video frames override a running audio clock when the host can count them', () => {
  const { sample } = clock();
  for (let sec = 0; sec < 6; sec++) expect(sample({ frames: 900, position: 100 + sec })).toBeUndefined();
  expect(sample({ frames: 900, position: 106 })?.step).toBe('seek');
});

test.each([
  ['starved', { bufferAhead: 0 }],
  ['source quiet', { sourceQuiet: true }],
  ['paused', { state: 'paused' }],
  ['background or announced interruption', { blocked: true }],
  ['normal tune', { state: 'loading', presented: false }],
  ['viewer seek', { seeking: true }],
] as const)('%s does not start the ladder', (_reason, facts) => {
  const { sample } = clock();
  for (let sec = 0; sec < 40; sec++) expect(sample(facts)).toBeUndefined();
});

test('an interruption starts a fresh quiet interval without restoring an already used step', () => {
  const { sample } = clock();
  for (let sec = 0; sec < 6; sec++) sample();
  expect(sample()?.step).toBe('seek');
  for (let sec = 0; sec < 30; sec++) expect(sample({ blocked: true })).toBeUndefined();
  for (let sec = 0; sec < 6; sec++) expect(sample()).toBeUndefined();
  expect(sample()?.step).toBe('reopen');
});

test('a rewound viewer skips a hole near their position without jumping live', () => {
  const { sample } = clock();
  const facts = { position: 30, edge: 600, rewound: true, ranges: [{ start: 33, end: 47 }, { start: 580, end: 600 }] };
  for (let sec = 0; sec < 6; sec++) sample(facts);
  expect(sample(facts)).toMatchObject({ step: 'seek', target: 33 });
});

test('a native seekable 0–0 range consumes the seek step without assigning currentTime', () => {
  const { sample } = clock();
  const facts = { seekable: [{ start: 0, end: 0 }] };
  for (let sec = 0; sec < 6; sec++) sample(facts);
  expect(sample(facts)).toMatchObject({ step: 'seek', target: undefined });
  for (let sec = 7; sec < 12; sec++) sample(facts);
  expect(sample(facts)?.step).toBe('reopen');
});

test.each([3, 10])('after %i seconds of continuous advance, recovery uses the correct remaining budget', seconds => {
  const { sample } = clock();
  for (let sec = 0; sec < 6; sec++) sample();
  expect(sample()?.step).toBe('seek');
  // The initial reposition is not presentation.
  sample({ position: 300 });
  for (let sec = 1; sec <= seconds; sec++) expect(sample({ position: 300 + sec })).toBeUndefined();
  for (let sec = 1; sec < 6; sec++) expect(sample({ position: 300 + seconds })).toBeUndefined();
  expect(sample({ position: 300 + seconds })?.step).toBe(seconds === 10 ? 'seek' : 'reopen');
});

test('new bytes and published media establish availability without movement', () => {
  const { sample } = clock();
  for (let sec = 0; sec < 6; sec++) {
    expect(sample({ bufferAhead: 0, published: true, edge: 260, bytes: sec * 2000 })).toBeUndefined();
  }
  expect(sample({ bufferAhead: 0, published: true, edge: 261, bytes: 14000 })?.step).toBe('seek');
});

test('occasional frames keep the picture alive without forgiving its last recovery step', () => {
  const { sample } = clock();
  for (let sec = 0; sec < 6; sec++) sample({ frames: 0 });
  expect(sample({ frames: 0 })?.step).toBe('seek');
  for (let sec = 0; sec <= 20; sec++) expect(sample({ frames: Math.floor(sec / 4) })).toBeUndefined();
  for (let sec = 1; sec < 6; sec++) expect(sample({ frames: 5 })).toBeUndefined();
  expect(sample({ frames: 5 })?.step).toBe('reopen');
});
