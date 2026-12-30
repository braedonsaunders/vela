import { expect, test } from 'bun:test';
import { FrameDropFallback } from '../src/frame-drop-fallback';

const hd = { width: 1920, height: 1080 };
const uhd = { width: 3840, height: 2160 };
const capped = { maxWidth: 1920, maxHeight: 1080, maxBitrate: 10_000_000 };

function watch() {
  const rule = new FrameDropFallback();
  return (second: number, options: {
    key?: string; dropped?: number | null; total?: number | null; position?: number;
    playing?: boolean; automatic?: boolean; display?: typeof hd | null; video?: typeof uhd;
  } = {}) => rule.observe(
    options.key ?? 'session/0/0', options.display === null ? undefined : options.display ?? hd,
    options.video ?? uhd, options.automatic !== false && options.playing !== false,
    options.position ?? second, options.dropped === undefined ? second * 14 : options.dropped,
    options.total === undefined ? second * 24 : options.total, second * 1000,
  );
}

test('caps sustained drops after settling and fires only once across replacement sessions', () => {
  const sample = watch();
  for (let s = 0; s < 13; s++) expect(sample(s)).toBeUndefined();
  expect(sample(13)).toEqual(capped);
  for (let s = 14; s <= 30; s++) expect(sample(s, { key: 'replacement/0/0' })).toBeUndefined();
});

test('ignores startup drops and a burst confined to one half of the measurement window', () => {
  const sample = watch();
  for (let s = 0; s <= 30; s++) {
    expect(sample(s, { dropped: Math.min(s * 20, 60) + (s >= 7 ? 45 : 0) })).toBeUndefined();
  }
});

test('ignores drops during seeking and while playback settles after the new generation', () => {
  const sample = watch();
  for (let s = 0; s < 10; s++) expect(sample(s, { dropped: 0 })).toBeUndefined();
  expect(sample(10, { playing: false })).toBeUndefined();
  for (let s = 11; s <= 30; s++) {
    expect(sample(s, { key: 'session/0/1', position: 90 + s, dropped: Math.min(200, (s - 10) * 80), total: (90 + s) * 24 })).toBeUndefined();
  }
});

test('a clock discontinuity discards earlier evidence even without a seek generation', () => {
  const sample = watch();
  for (let s = 0; s <= 12; s++) expect(sample(s)).toBeUndefined();
  for (let s = 13; s < 26; s++) expect(sample(s, { position: 100 + s, total: (100 + s) * 24 })).toBeUndefined();
  expect(sample(26, { position: 126, total: 126 * 24 })).toEqual(capped);
});

test('caps sustained drops at 1080p when the 4K picture already fits the display', () => {
  const sample = watch();
  for (let s = 0; s < 13; s++) expect(sample(s, { display: uhd })).toBeUndefined();
  expect(sample(13, { display: uhd })).toEqual(capped);
});

test('skips explicit choices, missing counters or display, and 1080p sources that fit', () => {
  for (const facts of [{ automatic: false }, { total: null }, { dropped: null }, { display: null }, { video: hd }]) {
    const sample = watch();
    for (let s = 0; s <= 25; s++) expect(sample(s, facts)).toBeUndefined();
  }
});

test('skips exactly ten percent drops', () => {
  const sample = watch();
  for (let s = 0; s <= 25; s++) expect(sample(s, { total: s * 30, dropped: s * 3 })).toBeUndefined();
});

test('a brief clock correction or late host sample does not hide sustained drops', () => {
  const sample = watch();
  for (let s = 0; s < 13; s++) {
    if (s === 5 || s === 6) continue;
    const position = s === 10 ? 8.75 : s;
    expect(sample(s, { position, total: Math.round(position * 24) })).toBeUndefined();
  }
  expect(sample(13)).toEqual(capped);
});
