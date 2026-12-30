import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { advertise } from '../src/adapter/advertise';
import type { ServerAdapter, ServerDescription } from '../src/adapter';
import { EtherAdapter } from '../src/adapter/ether';
import { FakeCredentials } from './helpers';

/** Read by the adapter itself or by no screen at all; everything else is the app's to see. */
const KEPT_IN_THE_ADAPTER = ['libraryJump', 'profileSwitching', 'appSettings'];

/** The feature names of the wire's own declaration, so a feature added there cannot be forgotten here. */
function wireFeatures(): string[] {
  const source = readFileSync(new URL('../../protocol/types.ts', import.meta.url), 'utf8');
  const start = source.indexOf('{', source.lastIndexOf('features: {', source.indexOf('proactiveFallback: Feature'))) + 1;
  const names: string[] = [];
  for (let at = start, depth = 0, open = true; depth >= 0; at++) {
    const char = source[at]!;
    if (source.startsWith('/*', at)) { at = source.indexOf('*/', at) + 1; continue; }
    if (source.startsWith('//', at)) { at = source.indexOf('\n', at); continue; }
    if (char === '{' || char === '(' || char === '[') depth++;
    else if (char === '}' || char === ')' || char === ']') depth--;
    else if (depth === 0 && char === ';') open = true;
    else if (depth === 0 && open && /\w/.test(char)) {
      names.push(/^\w+/.exec(source.slice(at))![0]);
      open = false;
    }
  }
  return names;
}

test('every feature an Ether server states reaches the app', () => {
  const names = wireFeatures();
  expect(names).toContain('liveReminders');
  expect(names.length).toBeGreaterThan(50);
  const ether = new EtherAdapter('https://ether.example', new FakeCredentials(), 'web');
  const stated = Object.fromEntries(names.map(name => [name, { available: true, version: 1 }]));
  const reached = advertise(ether, { features: stated } as unknown as ServerDescription).features as Record<string, unknown>;
  expect(names.filter(name => !KEPT_IN_THE_ADAPTER.includes(name) && !(reached[name] as { available?: boolean } | undefined)?.available)).toEqual([]);
});

test('reminders are withheld from a server whose adapter cannot set them', () => {
  const liveOnly = { channels() {}, guide() {} } as unknown as ServerAdapter;
  const description = { features: { liveReminders: { available: true } } } as unknown as ServerDescription;
  expect(advertise(liveOnly, description).features.liveReminders).toBeUndefined();
});
