import { expect, test } from 'bun:test';
import { DEFAULT_SIDE_CLIP, DEFAULT_SIDE_CLIP_LINK, sideClipEmbedUrl, sideClipHeight, sideClipLayout, sideClipSettings, sideClipVideoId } from '../src/side-clip';

test('a pasted YouTube link of any common shape gives its video id', () => {
  const id = 'i0M4ARe9v0Y';
  for (const link of [id, `https://www.youtube.com/watch?v=${id}&t=30s`, `youtube.com/watch?v=${id}`, `https://youtu.be/${id}?si=abc`,
    `https://m.youtube.com/watch?v=${id}`, `https://www.youtube.com/shorts/${id}`, `https://music.youtube.com/watch?v=${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`, `  https://youtube.com/live/${id}  `]) {
    expect(sideClipVideoId(link)).toBe(id);
  }
  for (const link of ['', 'hello', 'https://vimeo.com/12345', `https://evil.test/watch?v=${id}`, `javascript:alert(1)//youtube.com/watch?v=${id}`, 'https://youtu.be/short']) {
    expect(sideClipVideoId(link)).toBeNull();
  }
  expect(sideClipVideoId(DEFAULT_SIDE_CLIP_LINK)).toBe('i0M4ARe9v0Y');
});

test('stored settings fall back field by field, and nothing stored is off with the default clip', () => {
  expect(sideClipSettings(null)).toEqual(DEFAULT_SIDE_CLIP);
  expect(sideClipSettings('not json')).toEqual(DEFAULT_SIDE_CLIP);
  expect(sideClipSettings(JSON.stringify({ mode: 'split', side: 'sideways', corner: 'top-left', size: 'huge', link: ' x ' })))
    .toEqual({ ...DEFAULT_SIDE_CLIP, mode: 'split', corner: 'top-left', link: 'x' });
});

test('a corner clip floats over the full picture in its corner, shaped like the clip', () => {
  const wide = sideClipLayout({ mode: 'corner', corner: 'top-left', side: 'right', size: 'medium' }, 1600, 900, 16, 16 / 9)!;
  expect(wide.main).toEqual({ left: 0, top: 0, width: 1600, height: 900 });
  expect(wide.clip).toEqual({ left: 16, top: 16, width: 480, height: 270 });
  const tall = sideClipLayout({ mode: 'corner', corner: 'bottom-right', side: 'right', size: 'medium' }, 1600, 900, 16, 9 / 16)!;
  expect(tall.clip.height).toBeGreaterThan(tall.clip.width);
  expect(tall.clip.left + tall.clip.width).toBe(1600 - 16);
  expect(tall.clip.top + tall.clip.height).toBe(900 - 16);
  const phone = sideClipLayout({ mode: 'corner', corner: 'top-right', side: 'right', size: 'large' }, 390, 220, 8, 9 / 16)!;
  expect(phone.clip.height).toBeLessThanOrEqual(220 - 16);
});

test('a corner clip stays clear of the player title and controls strips', () => {
  const reserve = { top: 88, bottom: 132 };
  const bottom = sideClipLayout({ mode: 'corner', corner: 'bottom-right', side: 'right', size: 'medium' }, 1600, 900, 16, 16 / 9, reserve)!;
  expect(bottom.clip.top + bottom.clip.height).toBe(900 - 16 - 132);
  const top = sideClipLayout({ mode: 'corner', corner: 'top-left', side: 'right', size: 'large' }, 1600, 900, 16, 9 / 16, reserve)!;
  expect(top.clip.top).toBe(16 + 88);
  expect(top.clip.top + top.clip.height).toBeLessThanOrEqual(900 - 16 - 132);
});

test('a split gives the clip and the picture each half, on the side chosen', () => {
  const right = sideClipLayout({ mode: 'split', corner: 'top-left', side: 'right', size: 'small' }, 1601, 900)!;
  expect(right.main).toEqual({ left: 0, top: 0, width: 800, height: 900 });
  expect(right.clip).toEqual({ left: 800, top: 0, width: 801, height: 900 });
  const top = sideClipLayout({ mode: 'split', corner: 'top-left', side: 'top', size: 'small' }, 390, 844)!;
  expect(top.clip).toEqual({ left: 0, top: 0, width: 390, height: 422 });
  expect(top.main).toEqual({ left: 0, top: 422, width: 390, height: 422 });
  expect(sideClipLayout({ ...DEFAULT_SIDE_CLIP, mode: 'off' }, 100, 100)).toBeNull();
});

test('the fallback player is muted, looping and without controls', () => {
  const url = new URL(sideClipEmbedUrl('i0M4ARe9v0Y', 'https://ether.test'));
  expect(url.searchParams.get('end')).toBe('180');
  expect(url.origin + url.pathname).toBe('https://www.youtube-nocookie.com/embed/i0M4ARe9v0Y');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ autoplay: '1', mute: '1', loop: '1', playlist: 'i0M4ARe9v0Y', controls: '0' });
  expect(() => sideClipEmbedUrl('bad', 'https://ether.test')).toThrow();
});

test('clip quality is kept, unknown values fall back to auto, and maps to a height cap', () => {
  expect(sideClipSettings(JSON.stringify({ quality: '480' })).quality).toBe('480');
  expect(sideClipSettings(JSON.stringify({ quality: '4k' })).quality).toBe('auto');
  expect(sideClipSettings(null).quality).toBe('auto');
  expect(sideClipHeight('auto')).toBe(0);
  expect(sideClipHeight('720')).toBe(720);
  expect(sideClipHeight('144')).toBe(144);
  expect(sideClipHeight('2160')).toBe(2160);
});

test('attention span keeps only the offered minutes, anything else shows the clip right away', () => {
  expect(sideClipSettings(null).delayMinutes).toBe(0);
  expect(sideClipSettings(JSON.stringify({ delayMinutes: 10 })).delayMinutes).toBe(10);
  expect(sideClipSettings(JSON.stringify({ delayMinutes: 7 })).delayMinutes).toBe(0);
  expect(sideClipSettings(JSON.stringify({ delayMinutes: '10' })).delayMinutes).toBe(0);
  expect(sideClipSettings(JSON.stringify({ delayMinutes: -5 })).delayMinutes).toBe(0);
});
