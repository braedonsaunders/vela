import { expect, test } from 'bun:test';
import { fitHomeHero } from '../src/home-lead';

test('a TV Home hero gives its opening lead room within the authored viewport height', () => {
  expect(fitHomeHero({ minHeight: 700, paddingTop: 32 }, { 'min-height': 'max(500px, 64vh)' }, 130, 1080))
    .toEqual({ minHeight: 570, paddingTop: 32 });
  expect(fitHomeHero({ height: 1080, paddingBottom: 20 }, { height: '100vh' }, 180, 1080))
    .toEqual({ height: undefined, minHeight: 900, paddingBottom: 20 });
});

test('short heroes and absolute artwork keep their authored size', () => {
  const short = { minHeight: 380 };
  expect(fitHomeHero(short, { 'min-height': '380px' }, 200, 1080)).toBe(short);
  const artwork = { position: 'absolute' as const, height: 1000 };
  expect(fitHomeHero(artwork, { height: '92vh' }, 200, 1080)).toBe(artwork);
  const sticky = { height: 1080, marginBottom: -1080 };
  expect(fitHomeHero(sticky, { position: 'sticky', height: '100vh' }, 200, 1080)).toBe(sticky);
});

test('a lead larger than the reserved space lets the hero grow from its content', () => {
  expect(fitHomeHero({ height: 350 }, { height: '60vh' }, 390, 540))
    .toEqual({ height: undefined, minHeight: 0 });
});
