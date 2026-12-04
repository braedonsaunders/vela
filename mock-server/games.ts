import { mkdtemp, mkdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ClientLaunch, Library, Title } from '../packages/protocol/types';

export const gameTitle: Title = {
  id: 'mock-blue-screen', kind: 'movie', name: 'Blue Screen',
  summary: 'A small NES homebrew cartridge that paints a blue screen and writes battery-backed RAM.',
  genres: ['Homebrew'], artwork: [], media: { class: 'video', role: 'game' },
  libraryId: 'mock-games', level: 'game', clientLaunch: { version: 1 },
  presentation: { cardShape: 'landscape', viewerActions: ['favorite'], detailFacts: [{ field: 'players', label: 'Players', value: '2' }] },
};
export const gbaTitle: Title = {
  id: 'mock-gba-signal', kind: 'movie', name: 'Signal Screen',
  summary: 'An original silent cartridge that changes the display colour when Start is pressed.',
  genres: ['Homebrew'], artwork: [], clientLaunch: { version: 1 },
};
export const gameSystem: Title = {
  id: 'mock-nes', kind: 'show', name: 'Nintendo Entertainment System',
  summary: '', genres: [], artwork: [], media: { class: 'video', role: 'system', childCounts: { game: 1 } },
  libraryId: 'mock-games', level: 'system', presentation: { cardShape: 'square', viewerActions: [] },
};
export const gameLibrary: Library = {
  id: 'mock-games', name: 'Games', experience: 'games', kind: 'mixed', artwork: [],
  levels: [
    { key: 'system', label: 'Platforms', presentation: { cardShape: 'square', viewerActions: [] } },
    { key: 'game', label: 'Cartridges', parent: 'system', presentation: { cardShape: 'landscape', viewerActions: ['favorite'] } },
  ],
  browse: { defaultSort: 'title', defaultDirection: 'asc', sorts: [{ id: 'title', directions: ['asc'] }], filters: {} },
};

const cores = ['fceumm', 'mgba'];
const variants = cores.flatMap(core => [core, core + '-legacy']);
const files = (variant: string) => {
  const core = variant.replace(/-legacy$/, '');
  return [core + '_libretro.js', core + '_libretro.wasm', 'build.json', 'core.json', 'license.txt'];
};
const sharedAssets = ['loader.js', 'emulator.min.js', 'emulator.min.css', 'version.json',
  ...cores.map(core => 'cores/reports/' + core + '.json')];
const archiveUrl = 'https://github.com/EmulatorJS/EmulatorJS/releases/download/v4.2.3/4.2.3.7z';
const digest = '07d451bc06fa3ad04ab30d9b94eb63ac34ad0babee52d60357b002bde8f3850b';
const type = 'application/octet-stream';
const tickets = new Map<string, { launch: ReturnType<typeof fixturePayload>; viewer: string; parentOrigin: string }>();
const saves = new Map<string, { bytes: ArrayBuffer; etag: string }>();
const packagePath = process.env.VELA_MOCK_GAMES_PLUGIN;
const scripts = new Map<string, Promise<ArrayBuffer>>();
async function playerScript(name: string): Promise<ArrayBuffer> {
  let loaded = scripts.get(name);
  if (!loaded) {
    loaded = (async () => {
      if (!packagePath) throw new Error('Set VELA_MOCK_GAMES_PLUGIN to a verified Ether Games package');
      const proc = Bun.spawn(['unzip', '-p', packagePath, 'assets/' + name], { stdout: 'pipe' });
      const bytes = await new Response(proc.stdout).arrayBuffer();
      if (await proc.exited || bytes.byteLength === 0) throw new Error('Games player asset unavailable');
      return bytes;
    })();
    scripts.set(name, loaded);
  }
  return loaded;
}
let assetRoot: Promise<string> | undefined;

/** Original NES NROM fixture: wait for the PPU, paint one color, then write $42 to battery RAM. */
function homebrew(): Uint8Array<ArrayBuffer> {
  const rom = new Uint8Array(16 + 16384 + 8192);
  rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 2]);
  rom.fill(0xea, 16, 16 + 16384);
  const program = '78 d8 a2 ff 9a e8 8e 00 20 8e 01 20 8e 15 40 2c 02 20 10 fb 2c 02 20 10 fb a9 3f 8d 06 20 a9 00 8d 06 20 a9 21 8d 07 20 a9 42 8d 00 60 4c 2d 80';
  rom.set(program.split(' ').map(hex => Number.parseInt(hex, 16)), 16);
  rom.set([0, 0x80, 0, 0x80, 0, 0x80], 16 + 16384 - 6);
  return rom;
}

/** Original ARM cartridge. Mode 3 fills VRAM pink, waits for KEYINPUT Start, then fills it teal. */
function gbaSignal(): Uint8Array<ArrayBuffer> {
  const rom = new Uint8Array(256 * 1024);
  rom.set([0x2e, 0, 0, 0xea]); // B to the program after the header.
  rom.set(new TextEncoder().encode('SIGNAL      VLAS00'), 0xa0);
  rom[0xb2] = 0x96;
  rom[0xbd] = -(0x19 + rom.slice(0xa0, 0xbd).reduce((sum, byte) => sum + byte, 0)) & 0xff;
  const program = [
    '40009fe5 40109fe5 b010c0e1 48309fe5', // Set mode 3 and select pink.
    '060000eb 34009fe5 b010d0e1 080011e3', // Paint, then read KEYINPUT and test Start.
    'fbffff1a 34309fe5 000000eb feffffea', // Wait for Start, paint teal, then idle.
    '1c009fe5 1c209fe5 b230c0e0 012052e2', // Write each framebuffer pixel.
    'fcffff1a 1eff2fe1 00000004 03040000',
    '30010004 00000006 00960000 1f400000',
    'e05f0000',
  ];
  rom.set(Buffer.from(program.join(' ').replaceAll(' ', ''), 'hex'), 0xc0);
  return rom;
}

async function extract(archive: string, destination: string, ...entries: string[]) {
  const tool = Bun.which('7zz') ?? Bun.which('7z');
  if (!tool) throw new Error('The Games mock needs 7-Zip or VELA_MOCK_GAMES_RUNTIME');
  await mkdir(destination, { recursive: true });
  const proc = Bun.spawn([tool, 'x', '-y', '-o' + destination, archive, ...entries], { stdout: 'ignore', stderr: 'ignore' });
  if (await proc.exited) throw new Error('Could not extract the pinned Games fixture runtime');
}

async function prepareAssets(destination?: string) {
  if (!destination && process.env.VELA_MOCK_GAMES_RUNTIME) return process.env.VELA_MOCK_GAMES_RUNTIME;
  const parent = destination ? dirname(destination) : tmpdir();
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'vela-mock-games-'));
  const archive = join(root, 'runtime.7z');
  try {
    const response = await fetch(archiveUrl, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error('Could not fetch pinned EmulatorJS');
    await Bun.write(archive, response);
    const hash = new Bun.CryptoHasher('sha256');
    for await (const bytes of Bun.file(archive).stream()) hash.update(bytes);
    if (hash.digest('hex') !== digest) throw new Error('Wrong EmulatorJS archive hash');
    await extract(archive, root, ...sharedAssets.map(name => 'data/' + name), ...variants.map(name => 'data/cores/' + name + '-wasm.data'));
    for (const variant of variants) {
      await extract(join(root, 'data/cores', variant + '-wasm.data'), join(root, 'data/cores/extracted', variant), ...files(variant));
      await rm(join(root, 'data/cores', variant + '-wasm.data'));
    }
    await rm(archive);
    if (destination) {
      await rename(root, destination);
      return destination;
    }
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

function fixturePayload(base: string, titleId: string) {
  const gba = titleId === gbaTitle.id;
  const core = gba ? 'mgba' : 'fceumm';
  return {
    version: 1 as const, titleId, system: gba ? 'gba' : 'nes', core,
    romUrl: base + (gba ? '/rom/signal.gba' : '/rom/blue-screen.nes'),
    bios: [], controller: { players: 2, buttons: ['Up', 'Down', 'Left', 'Right', 'A', 'B', 'Start', 'Select'], analog: false, touchscreen: false },
    coreOptions: {}, expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    saves: { sramUrl: base + '/sram', statesUrl: base + '/states', stateUrlTemplate: base + '/states/{slot}',
      firstSlot: 1, lastSlot: 10, maxSramBytes: 2_097_152, maxStateBytes: 33_554_432,
      compatibilityKey: gba ? '4.2.3:mgba:signal' : '4.2.3:fceumm:blue-screen' },
    runtime: { version: '4.2.3', threads: false, playerUrl: base + '/player/', dataUrl: base + '/data/', loaderUrl: base + '/data/loader.js' },
  };
}

export function mockGameLaunch(origin: string, viewer: string, parentOrigin: string, titleId: string): Response {
  const ticket = crypto.randomUUID();
  const launch = fixturePayload(origin + '/vela/v0/launch/' + ticket, titleId);
  tickets.set(ticket, { launch, viewer, parentOrigin });
  const parameter = { label: 'Save slot', min: 1, max: 10, default: 1 };
  return Response.json({
    version: 1, titleId: launch.titleId, expiresAt: launch.expiresAt, playerUrl: launch.runtime.playerUrl, payload: launch,
    menuActions: [
      { id: 'save_state', label: 'Save state', successLabel: 'State saved.', parameter },
      { id: 'load_state', label: 'Load state', successLabel: 'State loaded.', parameter },
    ],
  } satisfies ClientLaunch, { headers: { 'Cache-Control': 'no-store' } });
}

export function resetMockGames(): void {
  saves.clear();
  tickets.clear();
}

export async function mockGameResource(req: Request, origin: string): Promise<Response> {
  const match = /^\/vela\/v0\/launch\/([^/]+)\/(.*)$/.exec(new URL(req.url).pathname);
  const ticket = match && tickets.get(match[1]!);
  const hdr = {
    'Access-Control-Allow-Origin': 'null',
    'Access-Control-Allow-Methods': 'GET, HEAD, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, If-Match, If-None-Match, X-Ether-State-Compatibility',
    'Access-Control-Expose-Headers': 'ETag, Content-Length',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  const empty = (status: number) => new Response(null, { status, headers: hdr });
  if (!ticket || !match || Date.parse(ticket.launch.expiresAt) < Date.now()) return empty(404);
  if (req.method === 'OPTIONS') return empty(204);
  const resource = match[2]!;
  if (resource === 'player/') {
    const nonce = crypto.randomUUID();
    const csp = `default-src 'none'; script-src 'nonce-${nonce}' ${origin} blob: 'wasm-unsafe-eval'; style-src ${origin} 'unsafe-inline'; connect-src ${origin}/vela/v0/launch/ blob:; worker-src blob:; img-src ${origin} data: blob:; frame-ancestors ${ticket.parentOrigin || "'none'"}`;
    const bootstrap = JSON.stringify(ticket.launch).replace(/</g, '\\u003c');
    return new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="player" style="position:absolute;inset:0"></main><script nonce="${nonce}">window.ETHER_LAUNCH=${bootstrap};window.ETHER_PARENT_ORIGIN=${JSON.stringify(ticket.parentOrigin)}</script><script type="module" src="runtime.mjs"></script>`, {
      headers: { ...hdr, 'Content-Type': 'text/html', 'Content-Security-Policy': csp },
    });
  }
  if (resource === 'player/runtime.mjs' || resource === 'player/controller.mjs') {
    const script = resource === 'player/runtime.mjs' ? 'player.mjs' : 'controller.mjs';
    return new Response(await playerScript(script), { headers: { ...hdr, 'Content-Type': 'text/javascript' } });
  }
  if (ticket.launch.romUrl.endsWith('/' + resource) && resource.startsWith('rom/')) {
    const bytes = ticket.launch.system === 'gba' ? gbaSignal() : homebrew();
    return new Response(req.method === 'HEAD' ? null : bytes, { headers: { ...hdr, 'Content-Type': type, 'Content-Length': String(bytes.byteLength) } });
  }
  if (resource === 'states' && req.method === 'GET') {
    const states = Array.from({ length: 10 }, (_, index) => index + 1).flatMap(slot => {
      const state = saves.get(ticket.viewer + '/' + ticket.launch.titleId + '/states/' + slot);
      return state ? [{ slot, byteLength: state.bytes.byteLength, etag: state.etag, compatibilityKey: ticket.launch.saves.compatibilityKey }] : [];
    });
    return Response.json({ states }, { headers: hdr });
  }
  if (/^(sram|states\/(?:[1-9]|10))$/.test(resource)) {
    const key = ticket.viewer + '/' + ticket.launch.titleId + '/' + resource;
    if (req.method === 'GET' || req.method === 'HEAD') {
      const previous = saves.get(key);
      if (!previous) return empty(404);
      return new Response(req.method === 'HEAD' ? null : previous.bytes, {
        headers: { ...hdr, ETag: previous.etag, 'Content-Type': type, 'Content-Length': String(previous.bytes.byteLength) },
      });
    }
    if (req.method === 'PUT') {
      if (req.headers.get('Content-Type') !== type) return empty(415);
      if (resource.startsWith('states/') && req.headers.get('X-Ether-State-Compatibility') !== ticket.launch.saves.compatibilityKey) return empty(409);
      const bytes = await req.arrayBuffer();
      const previous = saves.get(key);
      if (previous ? req.headers.get('If-Match') !== previous.etag : req.headers.get('If-None-Match') !== '*') return empty(412);
      const etag = '"' + crypto.randomUUID() + '"';
      saves.set(key, { bytes, etag });
      return new Response(null, { status: 204, headers: { ...hdr, ETag: etag } });
    }
    return empty(405);
  }
  const manifest = variants.find(variant => resource === 'data/cores/' + variant + '-wasm.data');
  if (manifest) return Response.json({ files: files(manifest) }, { headers: hdr });
  const assetAllowed = sharedAssets.some(asset => resource === 'data/' + asset) ||
    variants.some(variant => files(variant).some(name => resource === 'data/cores/extracted/' + variant + '/' + name));
  if (assetAllowed) {
    assetRoot ??= prepareAssets().catch(error => {
      assetRoot = undefined;
      throw error;
    });
    const file = Bun.file(join(await assetRoot, resource));
    if (await file.exists()) return new Response(file, { headers: { ...hdr, 'Content-Type': file.type || type } });
  }
  return empty(404);
}

if (import.meta.main) {
  const destination = process.argv[2];
  if (destination === '--digest') console.log(digest);
  else if (destination) await prepareAssets(destination);
  else throw new Error('Supply a runtime destination or --digest');
}
