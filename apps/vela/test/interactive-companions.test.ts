import { expect, test } from 'bun:test';
import { readCompanionBundle } from '../src/interactive/companions';

const companion = { firstSlot: 2, lastSlot: 2, pageUrl: 'https://ether.test/companion/index.html', assets: ['layout.js'] };

test('companion asset limits count bytes in multibyte content', async () => {
  const original = globalThis.fetch;
  try {
    const bodies: Record<string, string> = { 'index.html': '<main>🎛</main>', 'layout.js': 'é'.repeat(48 * 1024) };
    globalThis.fetch = (async (address: URL, options: RequestInit) => {
      expect(options.credentials).toBe('omit');
      expect(options.redirect).toBe('error');
      return new Response(bodies[address.pathname.split('/').at(-1)!]);
    }) as typeof fetch;
    const signal = new AbortController().signal;
    const bundle = JSON.parse(await readCompanionBundle(companion, signal));
    expect(bundle.assets['index.html']).toBe(bodies['index.html']);
    expect(bundle.assets['layout.js']).toBe(bodies['layout.js']);
    bodies['layout.js'] += 'é';
    await expect(readCompanionBundle(companion, signal)).rejects.toThrow('Companion file is too large');
  } finally {
    globalThis.fetch = original;
  }
});
