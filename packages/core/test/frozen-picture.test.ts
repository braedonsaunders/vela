import { expect, test } from 'bun:test';
import { FrozenLivePicture, type LivePictureSample } from '../src/live/frozen-picture';
import type { PlaybackPlan } from '../src/wire';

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

test.each([
  ['radio', () => 0],
  ['radio without a frame counter', () => undefined],
  ['still picture', (seconds: number) => Math.floor(seconds / 12)],
  ['tunnelled playback with a constant frame counter', () => 120],
  ['keyframes only', (seconds: number) => Math.floor(seconds / 8)],
] as const)('%s keeps playing while its position advances', (_kind, frames) => {
  const { sample } = clock();
  for (let sec = 0; sec <= 90; sec++) expect(sample({ frames: frames(sec), position: 100 + sec })).toBeUndefined();
});

test('60 fps video that stops while sound continues is repaired after ten seconds without a frame', () => {
  const { sample } = clock();
  const actions = [];
  for (let sec = 0; sec <= 27; sec++) {
    const action = sample({ frames: Math.min(sec, 5) * 60, position: 100 + sec });
    if (action) actions.push([sec, action.step]);
  }
  expect(actions).toEqual([[15, 'seek'], [21, 'reopen'], [27, 'replace']]);
});

test('a channel that changes to a still card gets one video repair and can keep playing audio', () => {
  const { sample } = clock();
  for (let sec = 0; sec < 27; sec++) sample({ frames: Math.min(sec, 5) * 60, position: 100 + sec });
  expect(sample({ frames: 300, position: 127 })?.step).toBe('replace');
  const report = (sec: number, position: number) => sample({ timeline: 'replacement', frames: Math.floor(sec / 2), position });
  for (let sec = 0; sec <= 90; sec++) expect(report(sec, 200 + sec)).toBeUndefined();
  for (let sec = 91; sec < 96; sec++) expect(sample({ timeline: 'replacement', frames: 45, position: 290 })).toBeUndefined();
  expect(sample({ timeline: 'replacement', frames: 45, position: 290 })?.step).toBe('seek');
});

test('a replacement that shows a few frames and stops under running sound is no still card', () => {
  const { picture, sample } = clock();
  for (let sec = 0; sec <= 27; sec++) sample({ frames: Math.min(sec, 5) * 60, position: 100 + sec });
  expect(picture.replacing).toBe(true);
  // Fire TV, 29 December: frames at 0, 2 and 9 s, then none while the clock ran on.
  const steps = [];
  for (let sec = 0; sec <= 40 && !steps.length; sec++) {
    const action = sample({ timeline: 'replacement', frames: sec < 2 ? 12 : sec < 9 ? 14 : 15, position: 200 + sec });
    if (action) steps.push([sec, action.step]);
    if (sec > 3) expect(picture.moving(sec * 1000 + 28_000)).toBe(false);
  }
  expect(steps).toEqual([[12, 'lost']]);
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

test('a growing Start over playlist repairs at the programme cursor and waits through announcements', () => {
  const plan: PlaybackPlan = {
    sessionId: 'programme', sourceGeneration: 1, seekGeneration: 1, revision: 1, state: 'playing',
    positionSeconds: 40, audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null,
    selectedPathId: 'hls', paths: [], chapters: [], fallback: { state: 'unsupported' },
    catchUp: { channelId: 'channel', startAt: '2026-10-01T00:00:00Z' },
  };
  const picture = new FrozenLivePicture();
  const snapshot = { position: 40, state: 'playing', bufferAheadSeconds: 10, playable: [{ start: 20, end: 50 }] };
  expect(picture.report(plan, snapshot, 0)).toBeUndefined();
  expect(picture.report(plan, snapshot, 6000)).toBeUndefined();

  const live = { mode: 'startOver', liveEdgeSeconds: 600 } as const;
  for (const interruption of ['ad', 'server-restart'] as const) {
    expect(picture.report({ ...plan, live: { ...live, interruption } }, snapshot, 20000)).toBeUndefined();
    expect(picture.report({ ...plan, live: { ...live, interruption } }, snapshot, 40000)).toBeUndefined();
  }
  expect(picture.report({ ...plan, live }, snapshot, 40000)).toBeUndefined();
  expect(picture.report({ ...plan, live }, snapshot, 46000)).toMatchObject({ step: 'seek', target: 41, rewound: true });
});

test('internal loading reports after a picture showed cannot extend a buffered stall', () => {
  const { sample } = clock();
  expect(sample()).toBeUndefined();
  for (let sec = 1; sec < 6; sec++) {
    expect(sample({ state: sec % 2 ? 'loading' : 'buffering' })).toBeUndefined();
  }
  expect(sample({ state: 'loading' })?.step).toBe('seek');
});

test('a position-only host can establish playback even if it always reports buffering', () => {
  const { sample } = clock({ timeline: 'legacy', state: 'buffering', position: 0 });
  for (let sec = 0; sec <= 10; sec++) expect(sample({ position: sec })).toBeUndefined();
  for (let sec = 1; sec < 6; sec++) expect(sample({ position: 10 })).toBeUndefined();
  expect(sample({ position: 10 })?.step).toBe('seek');
});

test('an automatic path change keeps the frozen deadline without counting its new cursor as movement', () => {
  const { sample } = clock({ ...stalled, session: 'current' });
  for (let sec = 0; sec < 6; sec++) {
    expect(sample({ timeline: `generation-${sec}`, position: 93 + sec })).toBeUndefined();
  }
  expect(sample({ timeline: 'generation-6', position: 100 })?.step).toBe('seek');
});

test('a previously steady picture only becomes suspect after ten seconds with data and a running clock', () => {
  const { sample } = clock();
  for (let sec = 0; sec <= 5; sec++) sample({ frames: sec * 60, position: sec });
  for (let sec = 6; sec < 30; sec++) {
    expect(sample({ frames: 300, position: sec, bufferAhead: 0 })).toBeUndefined();
  }
  for (let sec = 30; sec < 40; sec++) expect(sample({ frames: 300, position: sec })).toBeUndefined();
  expect(sample({ frames: 300, position: 40 })?.step).toBe('seek');
});

const WINDOW = 3600;
const SEGMENT = 2.002;

/** A player that keeps up for a minute, half a dozen seconds behind a one-hour window, then does what `stuck` says. */
function replay(stuck: (seconds: number) => { media: number; frames?: number; buffering?: boolean }, wallClock: boolean, seconds: number) {
  const picture = new FrozenLivePicture();
  const steps: { at: number; step: string }[] = [];
  for (let at = 0; at <= seconds; at += 0.5) {
    const slid = Math.floor(at / SEGMENT) * SEGMENT;
    const { media, frames, buffering } = at < 60 ? { media: at, frames: 0, buffering: false } : stuck(at - 60);
    const played = at < 60 ? media : 60 + media;
    const action = picture.sample({
      timeline: 'session', state: buffering ? 'buffering' : 'playing', presented: true, bufferAhead: 9,
      frames: 1000 + Math.min(at, 60) * 60 + (frames ?? 0), published: true, targetLatency: 6,
      position: WINDOW - 10.5 + played - (wallClock ? 0 : slid), edge: WINDOW + (wallClock ? slid : 0),
    }, at * 1000);
    if (action) steps.push({ at: at - 60, step: action.step });
  }
  return steps;
}

for (const wallClock of [false, true]) {
  const clockName = wallClock ? 'a broadcast clock' : 'a clock that counts from the start of the window';
  const flips = (seconds: number) => Math.floor(seconds / 2.16);

  test(`on ${clockName}, a player left behind by its window is repaired however often it says playing`, () => {
    const steps = replay(seconds => ({ media: 0, buffering: flips(seconds) % 2 === 0 }), wallClock, 120);
    expect(steps.map(({ step }) => step)).toEqual(['seek', 'reopen', 'replace', 'lost']);
    expect(steps[0]!.at).toBeLessThanOrEqual(7);
  });

  test(`on ${clockName}, one new frame at every restart is no progress`, () => {
    const steps = replay(seconds => ({ media: 0, frames: flips(seconds), buffering: flips(seconds) % 2 === 0 }), wallClock, 240);
    expect(steps.map(({ step }) => step)).toEqual(['seek', 'reopen', 'replace', 'lost']);
    expect(steps[0]!.at).toBeLessThanOrEqual(60);
  });

  test(`on ${clockName}, repeating the same two seconds is no progress and no recovery`, () => {
    const steps = replay(seconds => ({ media: seconds % 2, frames: seconds * 60 }), wallClock, 240);
    expect(steps.map(({ step }) => step)).toEqual(['seek', 'reopen', 'replace', 'lost']);
    expect(steps[0]!.at).toBeLessThanOrEqual(60);
  });

  test(`on ${clockName}, a player that keeps up is left alone, and so is one that pauses for data half the time`, () => {
    expect(replay(seconds => ({ media: seconds, frames: seconds * 60 }), wallClock, 900)).toEqual([]);
    expect(replay(seconds => ({ media: seconds / 2, frames: seconds * 30, buffering: seconds % 4 >= 2 }), wallClock, 900)).toEqual([]);
  });

  test(`on ${clockName}, a repaired picture starts the next stall from the first step`, () => {
    const media = (seconds: number) => seconds < 7 ? 0 : seconds < 60 ? seconds - 7 : 53;
    expect(replay(seconds => ({ media: media(seconds), frames: media(seconds) * 60 }), wallClock, 127)
      .map(({ step }) => step)).toEqual(['seek', 'seek']);
  });
}

test('an outage is waited out, never answered with a step back, and not held against the picture that returns', () => {
  const picture = new FrozenLivePicture();
  const actions: unknown[] = [];
  // AVPlayer: its edge leaves out a hold-back of 12 s, which it plays when nothing new arrives for 35 s.
  for (let at = 0; at < 240; at += 0.5) {
    const edge = at < 60 ? at : at < 95 ? 60 : at;
    const position = at < 72 ? at : at < 95 ? 72 : at - 23;
    const waiting = at >= 72 && at < 95;
    const action = picture.sample({ timeline: 'session', state: waiting ? 'buffering' : 'playing', position, presented: true, frames: position * 60,
      bufferAhead: edge + 12 - position, ranges: [{ start: 0, end: edge + 12 }], published: true, edge, targetLatency: 6, bytes: at }, at * 1000);
    if (action) actions.push(action);
  }
  expect(actions).toEqual([]);
});

test('a player that says it plays with nothing left, and a burst after the gap, are no reason to skip', () => {
  const picture = new FrozenLivePicture();
  const actions = [];
  for (let tick = 0; tick < 480; tick++) {
    const at = tick / 4;
    // Nothing new from 40 to 75 s, then all of it at once.
    const edge = at < 40 ? 20 + at : at < 75 ? 60 : 20 + at;
    const position = at < 50 ? 10 + at : at < 76 ? 59.8 : at - 16.2;
    const action = picture.sample({ timeline: 'session', state: 'playing', position, presented: true, frames: Math.round(position * 60),
      bufferAhead: edge - position, ranges: [{ start: 0, end: edge }], published: true, edge, targetLatency: 6, bytes: at }, at * 1000);
    if (action) actions.push({ at, ...action });
  }
  expect(actions).toEqual([]);
});

test('a picture that stands at the very end of the media is not sent back', () => {
  const { sample } = clock({ timeline: 'session', state: 'playing', presented: true, published: true, edge: 90, bufferAhead: 9 });
  const actions = Array.from({ length: 12 }, () => sample({ position: 100 })).filter(action => action !== undefined);
  expect(actions[0]).toMatchObject({ step: 'seek', target: undefined });
});

test('ten-second segments and a slow playlist do not look like falling behind', () => {
  const picture = new FrozenLivePicture();
  for (let at = 0; at < 900; at++) {
    expect(picture.sample({ timeline: 'session', state: 'playing', position: 100 + at, presented: true,
      bufferAhead: 9, published: true, edge: 130 + Math.floor(at / 10) * 10 + (at % 60 > 40 ? 10 : 0) }, at * 1000)).toBeUndefined();
  }
});

/** Live as the players report it: behind counts as chosen from twenty seconds, the edge grows with the clock. */
function broadcast() {
  const { picture, sample } = clock({ timeline: 'channel', state: 'playing', presented: true, published: true, targetLatency: 6 });
  let edge = 30;
  return {
    picture,
    sample: (position: number, input: Partial<LivePictureSample> = {}, grow = 1) => {
      const action = sample({ position, edge, rewound: edge - position > 20,
        ranges: [{ start: 0, end: edge }], ...input });
      edge += grow;
      return action;
    },
    edge: () => edge,
  };
}

test('a picture that stuck after a short pause at live is opened again at live, not where it stood', () => {
  // The owner's evening: paused for 2.5 s, played on, stood still, and stayed 31 s behind from then on.
  const live = broadcast();
  for (let sec = 0; sec < 10; sec++) expect(live.sample(24 + sec)).toBeUndefined();
  for (let sec = 0; sec < 3; sec++) live.sample(33, { state: 'paused' });
  let reopened;
  for (let sec = 0; sec < 30 && !reopened; sec++) {
    const action = live.sample(33, { state: sec % 2 ? 'buffering' : 'playing' });
    if (action?.step === 'seek') expect(action).toMatchObject({ rewound: false });
    if (action?.step === 'reopen') reopened = action;
  }
  expect(reopened).toMatchObject({ rewound: false });
  expect(live.edge() - reopened!.position).toBeLessThan(8);
});

test('a live edge that stopped with the picture is still counted on', () => {
  const live = broadcast();
  for (let sec = 0; sec < 10; sec++) live.sample(24 + sec);
  let reopened;
  for (let sec = 0; sec < 30 && !reopened; sec++) {
    const action = live.sample(33, {}, 0);
    if (action?.step === 'reopen') reopened = action;
  }
  expect(reopened!.position).toBeGreaterThan(40);
});

test('a viewer who rewound or paused for long is opened again at their own place', () => {
  for (const state of ['playing', 'paused']) {
    const live = broadcast();
    for (let sec = 0; sec < 90; sec++) live.sample(24 + sec);
    const place = state === 'paused' ? 113 : 50;
    if (state === 'paused') for (let sec = 0; sec < 60; sec++) live.sample(place, { state });
    let reopened;
    for (let sec = 0; sec < 30 && !reopened; sec++) {
      const action = live.sample(place);
      if (action?.step === 'reopen') reopened = action;
    }
    expect(reopened).toMatchObject({ rewound: true, position: place });
  }
});

test('a window without a broadcast clock is never aimed past its edge', () => {
  const live = broadcast();
  for (let sec = 0; sec < 60; sec++) live.sample(24 + sec * 0.3, { edge: 60, rewound: false });
  let reopened;
  for (let sec = 0; sec < 30 && !reopened; sec++) {
    const action = live.sample(42, { edge: 60, rewound: false });
    if (action?.step === 'reopen') reopened = action;
  }
  expect(reopened!.position).toBe(54);
});
