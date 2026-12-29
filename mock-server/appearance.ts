import { followReminders, liveReminderFeature } from './live-reminders';
// The server's appearance: its default skin, the owner's force flag and its installed
// runtime skin packs, with the viewer-level event stream that pushes changes live.
// Ether's equivalent is the Vela Apps card (docs/skin-distribution.md).
import type * as V from '@vela/protocol/types';
import type { SkinDocument } from '@vela/protocol/skin';
import { cinematicDoc } from '@vela/protocol/fixtures/skins/cinematic';
import { shell } from '../packages/skin/src/resolve/vela-base/shell';
import { existsSync, readdirSync } from 'node:fs';

const harbor: V.SkinPack = {
  schema: 1, id: 'harbor', version: '1.0.0', name: 'Harbor', tagline: 'Sea-glass light over a night harbour.', engine: 'cinematic',
  palette: { page: '#06121a', raised: '#0e1c26', ink: '#eaf4f5', inkSecondary: '#a6bbc3', inkQuiet: '#7a8f99', inkInverse: '#08131a',
    accent: '#7fd6cb', ember: '#2a78a8', tide: '#139c8f', dusk: '#2f3c78', live: '#ff6b5e' },
  fonts: { display: { family: 'Harbor Display', sizeAdjust: 78, files: [{ url: '/vela/v0/appearance/packs/harbor/1.0.0/display.ttf', weight: 400, style: 'normal' }] } },
  radius: { card: 20, panel: 36, pill: 999 },
  images: { preview: '/vela/v0/appearance/packs/harbor/1.0.0/preview.svg', backdrop: '/vela/v0/appearance/packs/harbor/1.0.0/backdrop.svg', wordmark: '/vela/v0/appearance/packs/harbor/1.0.0/wordmark.svg' },
  swatches: ['#06121a', '#eaf4f5', '#7fd6cb', '#2a78a8', '#139c8f'],
};
const packs = [harbor];
const engines = ['cinematic', 'index', 'jellytwin', 'mochi', 'marquee', 'gallery', 'example'];
// Skin documents (packages/protocol/skin.ts): whole skins as data, drawn by the client's doc engine.
// Besides cinematic, every `packages/protocol/fixtures/skins/<id>/document.ts` (default export) is
// installed, its files in `<id>/assets/` served at `/vela/v0/appearance/skins/<id>/<version>/<file>`.
const skinsDir = new URL('../packages/protocol/fixtures/skins/', import.meta.url);
const packaged: { doc: SkinDocument; assets?: URL }[] = [{ doc: cinematicDoc }];
for (const entry of readdirSync(skinsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)))
  if (entry.isDirectory() && existsSync(new URL(`${entry.name}/document.ts`, skinsDir)))
    packaged.push({ doc: (await import(new URL(`${entry.name}/document.ts`, skinsDir).href)).default as SkinDocument, assets: new URL(`${entry.name}/assets/`, skinsDir) });
packaged.push({ doc: { ...cinematicDoc, id: 'harbor-document', name: 'Harbor Document', tagline: 'An owner-installed full skin.', ui: { accent: '#7fd6cb', page: '#06121a' }, preview: '/vela/v0/appearance/packs/harbor/1.0.0/preview.svg' } });
const docUrl = (d: SkinDocument) => `/vela/v0/appearance/skins/${d.id}/${d.version}.json`;
// A named series opener in the Live shell for navigation tests. Real guide programmes play or
// show their listings; they need not have a matching catalogue title.
const liveDetailDoc: SkinDocument = {
  ...cinematicDoc,
  id: 'detail-return-live',
  name: 'Detail Return',
  slots: {
    ...cinematicDoc.slots,
    shell: {
      type: 'box',
      style: { flex: '1' },
      children: [
        JSON.parse(JSON.stringify(shell).replace('"assets/brand/vela-lockup.svg"', JSON.stringify(harbor.images!.wordmark))),
        {
          type: 'box', testId: 'home-scrolled-flag',
          when: [{ test: 'env.route', is: 'eq', value: 'home' }, { test: 'flag:keep-page-scrolled' }],
          style: { position: 'absolute', top: '0px', left: '0px', width: '1px', height: '1px', 'pointer-events': 'none' },
        },
        {
          type: 'box', testId: 'guide-series-detail', label: 'Meridian Station details',
          when: [{ test: 'env.route', is: 'eq', value: 'live' }],
          press: { action: 'select', arg: 'show-meridian|show' },
          style: { position: 'absolute', right: '24px', top: '90px', padding: '8px 14px', 'z-index': '10', 'background-color': '$ui.raised' },
          children: [{ type: 'text', text: 'Meridian Station details' }],
        },
      ],
    },
  },
};
const liveDetailRef: V.SkinDocumentRef = {
  id: liveDetailDoc.id, name: liveDetailDoc.name, version: liveDetailDoc.version, url: docUrl(liveDetailDoc), swatches: [],
};
const documents: V.SkinDocumentRef[] = packaged.map(({ doc }) => ({ id: doc.id, name: doc.name, version: doc.version, tagline: doc.tagline, url: docUrl(doc), preview: doc.preview, swatches: doc.swatches }));
// `VELA_MOCK_SKIN=<id>` starts the mock with that engine, pack or document as the server default.
const startSkin = process.env.VELA_MOCK_SKIN ?? 'cinematic';
const startDoc = documents.find(d => d.id === startSkin), startPack = packs.find(p => p.id === startSkin);
let state: V.Appearance = { branding: process.env.VELA_MOCK_BRANDING === 'name' ? { name: 'Harbor Family' } : process.env.VELA_MOCK_BRANDING === 'image' ? {name: 'Harbor Family', wordmark: {url: harbor.images!.wordmark!, width: 360, height: 80}} : undefined, revision: 1, defaultSkinId: startDoc || startPack || engines.includes(startSkin) ? startSkin : 'cinematic',
  defaultEngineId: startDoc ? 'doc' : startPack ? startPack.engine : engines.includes(startSkin) ? startSkin : 'cinematic', force: process.env.VELA_MOCK_FORCE === '1', packs, documents };
const listeners = new Set<ReadableStreamDefaultController<Uint8Array>>();
const encode = (a: V.Appearance) => new TextEncoder().encode(`id: ${a.revision}\ndata: ${JSON.stringify({ type: 'appearance', cursor: String(a.revision), appearance: a } satisfies V.ServerEvent)}\n\n`);

export const appearance = () => state;

/** The owner's change (Ether: the Apps card). Every connected viewer hears it at once. */
export function setAppearance(change: { defaultSkinId?: unknown; force?: unknown }): V.Appearance {
  const id = typeof change.defaultSkinId === 'string' ? change.defaultSkinId : state.defaultSkinId;
  const pack = packs.find(p => p.id === id), doc = id === liveDetailDoc.id ? liveDetailRef : documents.find(d => d.id === id);
  if (!pack && !doc && !engines.includes(id)) throw Response.json({ error: { class: 'request', code: 'unknown_skin', message: 'Not an installed engine or pack', retry: { allowed: false } } }, { status: 400 });
  state = { ...state, revision: state.revision + 1, defaultSkinId: id, defaultEngineId: pack ? pack.engine : doc ? 'doc' : id,
    documents: id === liveDetailDoc.id ? [...documents, liveDetailRef] : documents,
    force: typeof change.force === 'boolean' ? change.force : state.force };
  const frame = encode(state);
  for (const c of listeners) try { c.enqueue(frame); } catch { listeners.delete(c); }
  return state;
}

let channelsRevision = 0;
const lineupListeners = new Set<(channels: boolean, listings: boolean, range?: Exclude<V.LineupEvent['listings'], 'all' | undefined>) => void>();
export function publishLineup(channels: boolean, listings: boolean, range?: Exclude<V.LineupEvent['listings'], 'all' | undefined>): void {
  if (channels) channelsRevision++;
  if (channels || listings) for (const listener of lineupListeners) listener(channels, listings, range);
}

/** The viewer's appearance stream, optionally also carrying lineup revisions. */
export function serverEvents(req: Request, authorized: () => boolean, viewer?: { id: string; deviceId: string }): Response {
  const wantsLineup = new URL(req.url).searchParams.get('lineup') === '1' && process.env.VELA_MOCK_LINEUP_EVENTS !== '0';
  const wantsReminders = new URL(req.url).searchParams.get('reminders') === '1' && viewer && liveReminderFeature()?.available;
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let unwatchReminders: (() => void) | undefined;
  let lineupTimer: ReturnType<typeof setTimeout> | undefined;
  let lastLineup = 0;
  let pendingListings = false;
  let range: Exclude<V.LineupEvent['listings'], 'all' | undefined> | undefined;
  const close = () => {
    clearInterval(heartbeat);
    unwatchReminders?.();
    unwatchReminders = undefined;
    clearTimeout(lineupTimer);
    req.signal.removeEventListener('abort', close);
    lineupListeners.delete(lineupChanged);
    if (controller) { listeners.delete(controller); try { controller.close(); } catch {} }
  };
  const sendLineup = () => {
    lineupTimer = undefined;
    if (!authorized()) { close(); return; }
    const frame: V.LineupEvent = { type: 'lineup', channelsRevision: String(channelsRevision),
      ...(pendingListings ? { listings: range ?? 'all' } : {}) };
    try { controller?.enqueue(encoder.encode(`event: lineup\ndata: ${JSON.stringify(frame)}\n\n`)); } catch { close(); }
    lastLineup = Date.now();
    range = undefined;
    pendingListings = false;
  };
  const lineupChanged = (_channels: boolean, listings: boolean, changed?: Exclude<V.LineupEvent['listings'], 'all' | undefined>) => {
    if (listings) {
      if (!pendingListings) range = changed;
      else range = range?.from && range.until && changed?.from && changed.until ? {
        from: range.from < changed.from ? range.from : changed.from,
        until: range.until > changed.until ? range.until : changed.until,
      } : undefined;
      pendingListings = true;
    }
    lineupTimer ??= setTimeout(sendLineup, Math.max(0, 10_000 - (Date.now() - lastLineup)));
  };
  const stream = new ReadableStream<Uint8Array>({ start(c) {
    controller = c; listeners.add(c); c.enqueue(encode(state));
    if (wantsLineup) { lineupListeners.add(lineupChanged); sendLineup(); }
    if (wantsReminders && viewer) unwatchReminders = followReminders(viewer, event => {
      if (!authorized()) { close(); return; }
      try { c.enqueue(encoder.encode(`event: reminder\ndata: ${JSON.stringify(event)}\n\n`)); } catch { close(); }
    }, close);
    heartbeat = setInterval(() => { if (!authorized()) close(); else c.enqueue(encoder.encode(': keepalive\n\n')); }, 15000);
    req.signal.addEventListener('abort', close, { once: true });
  }, cancel: close });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}

const fontFile = new URL('../apps/vela/assets/fonts/mochi/Fredoka.ttf', import.meta.url);
const svg = (body: string, w: number, h: number) => new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${body}</svg>`, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=31536000, immutable' } });
const sea = `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b2a3a"/><stop offset="1" stop-color="#06121a"/></linearGradient><radialGradient id="m" cx=".72" cy=".22" r=".5"><stop offset="0" stop-color="#7fd6cb" stop-opacity=".55"/><stop offset="1" stop-color="#7fd6cb" stop-opacity="0"/></radialGradient></defs><rect width="1600" height="1000" fill="url(#g)"/><rect width="1600" height="1000" fill="url(#m)"/>${[0, 1, 2, 3, 4].map(i => `<path d="M0 ${620 + i * 70} C 300 ${580 + i * 70}, 500 ${680 + i * 70}, 800 ${630 + i * 70} S 1300 ${590 + i * 70}, 1600 ${640 + i * 70} V 1000 H 0 Z" fill="#139c8f" fill-opacity="${0.08 + i * 0.05}"/>`).join('')}`;

/** Pack and skin-document assets: immutable per version, public like the appearance itself. */
export async function packAsset(path: string): Promise<Response | undefined> {
  const immutable = (body: BodyInit, type: string) => new Response(body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
  if (path === liveDetailRef.url) return immutable(JSON.stringify(liveDetailDoc), 'application/json');
  const json = packaged.find(p => docUrl(p.doc) === path);
  if (json) return immutable(JSON.stringify(json.doc), 'application/json');
  const file = /^\/vela\/v0\/appearance\/skins\/([a-z0-9-]+)\/([0-9.]+)\/([a-z0-9-]+\.(svg|png|jpg|webp|woff2|ttf|otf))$/.exec(path);
  const owner = file && packaged.find(p => p.assets && p.doc.id === file[1] && p.doc.version === file[2]);
  if (file && owner?.assets && existsSync(new URL(file[3], owner.assets)))
    return immutable(Bun.file(new URL(file[3], owner.assets)), ({ svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf' } as Record<string, string>)[file[4]]);
  if (path === cinematicDoc.preview) return new Response(Bun.file(new URL('../apps/vela/assets/skins/cinematic.jpg', import.meta.url)), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' } });
  const m = /^\/vela\/v0\/appearance\/packs\/([a-z0-9-]+)\/([0-9.]+)\/([a-z]+\.(?:svg|ttf))$/.exec(path);
  const pack = m && packs.find(p => p.id === m[1] && p.version === m[2]);
  if (!m || !pack) return undefined;
  if (m[3] === 'display.ttf') return new Response(Bun.file(fontFile), { headers: { 'Content-Type': 'font/ttf', 'Cache-Control': 'public, max-age=31536000, immutable' } });
  if (m[3] === 'preview.svg') return svg(sea + `<rect x="90" y="120" width="620" height="44" rx="22" fill="#eaf4f5" fill-opacity=".9"/><rect x="90" y="190" width="420" height="22" rx="11" fill="#a6bbc3" fill-opacity=".7"/><rect x="90" y="250" width="180" height="56" rx="28" fill="#7fd6cb"/>${[0, 1, 2, 3, 4].map(i => `<rect x="${90 + i * 290}" y="720" width="260" height="160" rx="20" fill="#0e1c26" stroke="#7fd6cb" stroke-opacity=".25"/>`).join('')}`, 1600, 1000);
  if (m[3] === 'backdrop.svg') return svg(sea, 1600, 1000);
  if (m[3] === 'wordmark.svg') return svg(`<circle cx="40" cy="40" r="26" fill="none" stroke="#7fd6cb" stroke-width="6"/><path d="M40 18 V 62 M24 46 C 30 58, 50 58, 56 46" fill="none" stroke="#7fd6cb" stroke-width="6" stroke-linecap="round"/><text x="88" y="56" font-family="Georgia, serif" font-size="46" fill="#eaf4f5" letter-spacing="2">Harbor</text>`, 300, 80);
  return undefined;
}
