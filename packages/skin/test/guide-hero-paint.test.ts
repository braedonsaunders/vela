import { expect, test } from 'bun:test';
import { guideHeroPaint } from '../src/widgets/guide/hero-paint';

const look = {
  page: '#101114', aura: '#33224455', scrimClear: '#10111400',
  scrimSoft: '#10111433', scrimMid: '#10111488', scrimDeep: '#101114cc',
};
const geometry = { height: 200, top: 100, pageHeight: 800, small: false };

test('programme art is painted between the page ambience and the guide scrims', () => {
  const paint = guideHeroPaint(look, { uri: 'lab-still', fit: 'contain', glow: '#22448822' }, geometry);
  expect(paint?.fill).toBe(look.page);
  expect(paint?.layers[0]).toMatchObject({ center: [0.82, -0.5], radius: [0.49, 1.68] });
  expect(paint?.layers[1]).toMatchObject({ image: true, bounds: [0.3, 0, 1, 1], inset: 12, opacity: 0.55 });
  expect(paint?.layers.at(-2)).toMatchObject({ from: [0.5, 1], to: [0.5, 0], stops: [0, 0.45, 1] });
  expect(paint?.layers.at(-1)).toMatchObject({ from: [0, 0.5], to: [1, 0.5], stops: [0, 0.4, 1] });
});

test('a programme without art needs neither an image nor an artwork scrim', () => {
  expect(guideHeroPaint(look, { uri: '' }, geometry)).toBeUndefined();
  expect(guideHeroPaint(look, { uri: 'lab-still' }, { ...geometry, height: 0 })).toBeUndefined();
});

test('compact paint spans the full width with the authored lower opacity', () => {
  const paint = guideHeroPaint(look, { uri: 'lab-still' }, { ...geometry, small: true });
  expect(paint?.layers[1]).toMatchObject({ image: true, bounds: [0, 0, 1, 1], fit: 'cover', inset: 0, opacity: 0.32 });
});
