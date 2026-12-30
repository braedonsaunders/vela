import { expect, test } from 'bun:test';
import { appearanceModel } from '../src/appearance';
import { refreshed, refreshing, settled } from '../src/store/appearance';
import { ready } from '../src/store/state';

const model = (revision: number) => appearanceModel({ revision, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [] }, 'https://server.test');

test('refreshing an unchanged appearance keeps the current model, so the page is not re-resolved', () => {
  const current = model(3);
  expect(settled(current, model(3))).toBe(current);
});

test('an unchanged ready appearance is a state-level no-op throughout a background refresh', () => {
  const current = ready(model(3));
  expect(refreshing(current)).toBe(current);
  expect(refreshed(current, model(3))).toBe(current);
});

test('a changed or first appearance replaces the model', () => {
  const next = model(4);
  expect(settled(model(3), next)).toBe(next);
  expect(settled(undefined, next)).toBe(next);
});

test('appearance loads asked for together while the app starts share one read', async () => {
  const { Appearance } = await import('../src/store/appearance');
  const { StateBox } = await import('../src/store/state');
  let reads = 0;
  const adapter = { skinDocument: async () => ({}), appearance: async () => { reads++; return { revision: 1, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [] }; } };
  const session = { epoch: 0, onReset() {}, hasServer: () => true, selected: () => ({ adapter, record: { origin: 'https://server.test' } }) };
  const box = new StateBox({ appearance: { load: 'idle' } } as never);
  const appearance = new Appearance(box as never, session as never, 16, 'https://app.test');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
  try {
    await Promise.all([appearance.load(), appearance.load(), appearance.load()]);
    await appearance.load();
    expect(reads).toBe(1);
    session.epoch++;
    await appearance.load();
    expect(reads).toBe(2);
  } finally { globalThis.fetch = realFetch; }
});

test('a cancelled appearance request settles quietly and can be read again', async () => {
  const { Appearance } = await import('../src/store/appearance');
  const { StateBox } = await import('../src/store/state');
  let firstSignal: AbortSignal | undefined;
  const adapter = {
    skinDocument: async () => ({}),
    appearance: (signal: AbortSignal) => {
      if (firstSignal) return Promise.resolve({ revision: 2, defaultSkinId: 'cinematic', force: false, packs: [] });
      firstSignal = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new TypeError('Load failed')), { once: true }));
    },
  };
  const session = { epoch: 0, onReset() {}, hasServer: () => true, selected: () => ({ adapter, record: { origin: 'https://server.test' } }) };
  const current = ready(model(1));
  const box = new StateBox({ appearance: current });
  const appearance = new Appearance(box as never, session as never, 16, 'https://app.test');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;

  try {
    const pending = appearance.load();
    appearance.cancelLoad();
    await pending;
    expect(firstSignal?.aborted).toBe(true);
    expect(box.get().appearance).toBe(current);
    await appearance.load();
    expect(box.get().appearance.value?.revision).toBe(2);
  } finally { globalThis.fetch = realFetch; }
});

test('a transient startup failure is retried by the shared appearance read', async () => {
  const { Appearance } = await import('../src/store/appearance');
  const { StateBox, idle } = await import('../src/store/state');
  let reads = 0;
  const adapter = {
    skinDocument: async () => ({}),
    appearance: async () => {
      if (++reads === 1) throw new TypeError('Load failed');
      return { revision: 2, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [] };
    },
  };
  const session = { epoch: 0, onReset() {}, hasServer: () => true, selected: () => ({ adapter, record: { origin: 'https://server.test' } }) };
  const box = new StateBox({ appearance: idle<ReturnType<typeof model>>() });
  const appearance = new Appearance(box as never, session as never, 16, 'https://app.test');

  await Promise.all([appearance.load(), appearance.load()]);
  expect(reads).toBe(2);
  expect(box.get().appearance.load).toBe('ready');
  expect(box.get().appearance.value?.revision).toBe(2);
});

test('an exhausted read keeps the last appearance and the next load can recover immediately', async () => {
  const { Appearance } = await import('../src/store/appearance');
  const { StateBox } = await import('../src/store/state');
  let reads = 0;
  const adapter = {
    skinDocument: async () => ({}),
    appearance: async () => {
      if (++reads <= 2) throw new TypeError('Load failed');
      return { revision: 2, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [] };
    },
  };
  const session = { epoch: 0, onReset() {}, hasServer: () => true, selected: () => ({ adapter, record: { origin: 'https://server.test' } }) };
  const previous = model(1);
  const box = new StateBox({ appearance: ready(previous) });
  const appearance = new Appearance(box as never, session as never, 16, 'https://app.test');

  await appearance.load();
  expect(reads).toBe(2);
  expect(box.get().appearance.load).toBe('failed');
  expect(box.get().appearance.value).toBe(previous);

  await appearance.load();
  expect(reads).toBe(3);
  expect(box.get().appearance.load).toBe('ready');
  expect(box.get().appearance.value?.revision).toBe(2);
});

test('launch settles with bundled appearance when the catalog body stalls, and can retry', async () => {
  const { Appearance } = await import('../src/store/appearance');
  const { StateBox, idle } = await import('../src/store/state');
  const appOrigin = 'https://stalled-catalog.test';
  const session = { epoch: 0, onReset() {}, hasServer: () => false };
  const box = new StateBox({ appearance: idle<ReturnType<typeof model>>() });
  const appearance = new Appearance(box as never, session as never, 16, appOrigin);
  const realFetch = globalThis.fetch;
  let canceled = false;
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    // Only the stalled catalog read counts: a background read left over from another test may also land here.
    if (!String(url).startsWith(appOrigin)) return realFetch(url, init);
    signal = init?.signal;
    return new Response(new ReadableStream({ cancel() { canceled = true; } }));
  }) as unknown as typeof fetch;
  try {
    await appearance.load();
    expect(signal?.aborted).toBe(true);
    expect(canceled).toBe(true);
    expect(box.get().appearance).toMatchObject({ load: 'ready', value: { defaultSkinId: 'cinematic', docs: [] } });

    globalThis.fetch = (async () => Response.json({ documents: [
      { renderer: 16, id: 'available', name: 'Available', url: '/vela/skins/available/document.json' },
      { renderer: 17, id: 'newer', name: 'Newer', url: '/vela/skins/newer/document.json' },
    ] })) as unknown as typeof fetch;
    session.epoch++;
    await appearance.load();
    expect(box.get().appearance.value?.docs.map(doc => doc.id)).toEqual(['available']);
  } finally { globalThis.fetch = realFetch; }
});

test("the owner's announcement reaches the model, trimmed, and a change to it alone replaces the model", () => {
  const base = { revision: 3, defaultSkinId: 'cinematic', defaultEngineId: 'cinematic', force: false, packs: [] };
  const plain = appearanceModel(base, 'https://server.test');
  expect(plain.announcement).toBeUndefined();
  const noted = appearanceModel({ ...base, announcement: '  Movie night is Friday  ' }, 'https://server.test');
  expect(noted.announcement).toBe('Movie night is Friday');
  // Same revision: the server sends a changed note without a new revision.
  expect(settled(plain, noted)).toBe(noted);
  expect(appearanceModel({ ...base, announcement: '   ' }, 'https://server.test').announcement).toBeUndefined();
  expect(appearanceModel({ ...base, announcement: 42 as never }, 'https://server.test').announcement).toBeUndefined();
});

test('a damaged built-in skin catalog and document are re-read without their cached bodies', async () => {
  const { Appearance } = await import('../src/store/appearance');
  const { builtInDocuments } = await import('../src/appearance');
  const { StateBox } = await import('../src/store/state');
  const origin = 'https://damaged-skin.test';
  const url = '/vela/skins/example/document.json';
  const session = { onReset() {}, hasServer: () => false };
  const appearance = new Appearance(new StateBox({} as never), session as never, 19, origin);
  const reads: (RequestCache | undefined)[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    reads.push(init?.cache);
    if (init?.cache !== 'reload') return new Response('{"schema":');
    return Response.json(path.endsWith('catalog.json')
      ? { documents: [{ id: 'example', renderer: 19, url }] }
      : { schema: 1, id: 'example' });
  }) as typeof fetch;
  try {
    expect(await builtInDocuments(origin, 19)).toMatchObject([{ id: 'example' }]);
    expect(await appearance.document(url)).toEqual({ schema: 1, id: 'example' });
    expect(reads).toEqual([undefined, 'reload', undefined, 'reload']);
  } finally { globalThis.fetch = realFetch; }
});
