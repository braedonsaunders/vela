import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type * as GuideClock from '../src/live/guide-clock';
import type { GuideChannel, GuideModel } from '../src/live/guide';

const repository = new URL('../../../', import.meta.url);
const file = new URL('packages/core/src/live/guide-clock.ts', repository);
const source = readFileSync(file, 'utf8');

for (const [name, app, platform, config] of [
  ['Vega', 'vela-vega', 'android', 'babel.config.js'],
  ['Expo Android', 'vela', 'android', 'babel.config.json'],
  ['Expo iOS', 'vela', 'ios', 'babel.config.json'],
  ['Expo web', 'vela', 'web', 'babel.config.json'],
]) {
  const directory = new URL(`apps/${app}/`, repository);
  const requireFromApp = createRequire(new URL('package.json', directory));
  // The Vega SDK has its own dependency install outside the Bun workspace.
  const available = app !== 'vela-vega' || ['@react-native/babel-preset', '@amazon-devices/react-native-worklets/plugin']
    .every(dependency => {
      try { requireFromApp.resolve(dependency); return true; } catch { return false; }
    });

  test.if(available)(`${name} defers guide clock reads until the visible consumer asks`, () => {
    const babel = requireFromApp('@babel/core');
    const { code } = babel.transformSync(source, {
      filename: fileURLToPath(file), configFile: fileURLToPath(new URL(config, directory)), babelrc: false,
      caller: { name: 'metro', platform, supportsStaticESM: false, supportsDynamicImport: true, supportsExportNamespaceFrom: true },
    });
    const module = { exports: {} as typeof GuideClock };
    new Function('module', 'exports', 'require', code)(module, module.exports, (name: string) =>
      name === './guide-rows' ? {} : requireFromApp(name));
    const { guideClockSnapshot, guideClockRows, guideClockChannel, trackGuideChannel } = module.exports;

    let walks = 0;
    const rows = new Proxy(Array.from({ length: 20_000 }, (_, i) => ({ id: String(i) }) as GuideChannel), {
      get(target, key, receiver) {
        if (key === 'map') walks++;
        return Reflect.get(target, key, receiver);
      },
    });
    const snapshot = guideClockSnapshot({ channels: rows } as GuideModel, 180_000, { nowMinute: 3, nowLabel: '12:03', landing: 3 });
    expect(walks).toBe(0);
    expect(guideClockRows(snapshot)).toBe(rows);
    expect(walks).toBe(0);
    expect(Object.getOwnPropertyDescriptor(snapshot, 'channels')?.enumerable).toBe(true);
    expect(snapshot.channels).toHaveLength(20_000);
    expect(snapshot.channels).toBe(snapshot.channels);
    expect(walks).toBe(1);

    let clockReads = 0, artworkReads = 0;
    const row = { ...rows[0], programmes: [], get logo() { artworkReads++; return '/art'; } } as GuideChannel;
    trackGuideChannel(row, () => {
      clockReads++;
      return { now: 'On air' } as ReturnType<Parameters<typeof trackGuideChannel>[1]>;
    });
    const clocked = guideClockChannel(row, 180_000);
    expect(clockReads).toBe(0);
    expect(artworkReads).toBe(0);
    expect(clocked.now).toBe('On air');
    expect(clockReads).toBe(1);
    expect(clocked.logo).toBe('/art');
    expect(artworkReads).toBe(1);
  });
}
