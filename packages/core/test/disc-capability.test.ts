import { expect, test } from 'bun:test';
import { supportsDiscMenu } from '../src/adapter/capabilities';
import type { DiscMenusFeature, TitleDisc } from '../src/wire';

test('disc actions require the engine for the authored menu', () => {
  const dvd: TitleDisc = { format: 'dvd', menus: 'scene' };
  const hdmv: TitleDisc = { format: 'bluray', menus: 'scene' };
  const bdj: TitleDisc = { format: 'bluray', menus: 'stream' };
  const feature: DiscMenusFeature = { available: true, version: 1, formats: ['dvd', 'hdmv'] };
  expect(supportsDiscMenu(feature, dvd)).toBe(true);
  expect(supportsDiscMenu(feature, hdmv)).toBe(true);
  expect(supportsDiscMenu(feature, bdj)).toBe(false);
  const javaOnly: DiscMenusFeature = { ...feature, formats: ['bdj'] };
  expect(supportsDiscMenu(javaOnly, bdj)).toBe(true);
  expect(supportsDiscMenu(javaOnly, hdmv)).toBe(false);
  expect(supportsDiscMenu(javaOnly, dvd)).toBe(false);
  expect(supportsDiscMenu({ ...feature, formats: [] }, dvd)).toBe(false);
  expect(supportsDiscMenu({ ...feature, available: false }, dvd)).toBe(false);
  expect(supportsDiscMenu(feature, { ...dvd, menus: 'none' })).toBe(false);
  expect(supportsDiscMenu(feature)).toBe(false);
});
