import { expect, test } from 'bun:test';
import { supportsDiscMenu } from '../src/adapter/capabilities';
import type { DiscMenusFeature, TitleDisc } from '../src/wire';

test('disc actions fall back to the medium when the menu format is absent', () => {
  const dvd: TitleDisc = { format: 'dvd', menus: 'scene' };
  const hdmv: TitleDisc = { format: 'bluray', menus: 'scene' };
  const bdj: TitleDisc = { format: 'bluray', menus: 'stream' };
  const feature: DiscMenusFeature = { available: true, version: 1, formats: ['dvd', 'hdmv'] };
  expect(supportsDiscMenu(feature, dvd)).toBe(true);
  expect(supportsDiscMenu(feature, hdmv)).toBe(true);
  expect(supportsDiscMenu(feature, bdj)).toBe(true);
  const javaOnly: DiscMenusFeature = { ...feature, formats: ['bdj'] };
  expect(supportsDiscMenu(javaOnly, bdj)).toBe(true);
  expect(supportsDiscMenu(javaOnly, hdmv)).toBe(true);
  expect(supportsDiscMenu(javaOnly, dvd)).toBe(false);
  const dvdOnly: DiscMenusFeature = { ...feature, formats: ['dvd'] };
  expect(supportsDiscMenu(dvdOnly, hdmv)).toBe(false);
  expect(supportsDiscMenu(dvdOnly, bdj)).toBe(false);
  expect(supportsDiscMenu({ ...feature, formats: [] }, dvd)).toBe(false);
  expect(supportsDiscMenu({ ...feature, available: false }, dvd)).toBe(false);
  expect(supportsDiscMenu(feature, { ...dvd, menus: 'none' })).toBe(false);
  expect(supportsDiscMenu(feature)).toBe(false);
});

test('disc actions require the exact advertised menu format regardless of delivery', () => {
  const hdmvOnly: DiscMenusFeature = { available: true, version: 1, formats: ['hdmv'] };
  const bdjOnly: DiscMenusFeature = { ...hdmvOnly, formats: ['bdj'] };
  const hdmv: TitleDisc = { format: 'bluray', menus: 'stream', menuFormat: 'hdmv' };
  const bdj: TitleDisc = { format: 'bluray', menus: 'stream', menuFormat: 'bdj' };
  const dvd: TitleDisc = { format: 'dvd', menus: 'scene', menuFormat: 'dvd' };
  expect(supportsDiscMenu(hdmvOnly, hdmv)).toBe(true);
  expect(supportsDiscMenu(hdmvOnly, bdj)).toBe(false);
  expect(supportsDiscMenu(bdjOnly, hdmv)).toBe(false);
  expect(supportsDiscMenu(bdjOnly, bdj)).toBe(true);
  expect(supportsDiscMenu({ ...hdmvOnly, formats: ['dvd'] }, dvd)).toBe(true);
  expect(supportsDiscMenu(hdmvOnly, { ...hdmv, menus: 'none' })).toBe(false);
});
