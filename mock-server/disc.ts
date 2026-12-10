import type { DiscFormat, DiscInput, DiscMenusFeature, DiscSession, DiscSessionRequest, DiscState, MenuButton, MenuScene, Sprite } from '@vela/protocol/disc';
import type { PlaybackPlan, Title, TitleVersions } from '@vela/protocol/types';
import { artwork } from '@vela/protocol/fixtures/catalogue';
import { faults } from './media';
import { rebaseFragment } from './live-fragment';
import { publish, sessions, type Session } from './sessions';

export const discMenusEnabled = process.env.VELA_MOCK_DISC_MENUS === '1';
export const discMenusFeature: DiscMenusFeature = { available: true, version: 1, formats: ['dvd', 'hdmv', 'bdj'] };
const names: Record<DiscFormat, string> = { dvd: 'Copper Horizon', hdmv: 'Blue Meridian', bdj: 'Prism Station' };
const hdmvVersionId = 'disc-hdmv-bluray';
export const multiDiscVersions: TitleVersions = {
  titleId: 'disc-hdmv',
  selectedVersionId: hdmvVersionId,
  versions: [
    { id: hdmvVersionId, label: '1080p Blu-ray', recommended: true, availability: 'instant', disc: { format: 'bluray', menus: 'scene', menuFormat: 'hdmv' } },
    { id: 'disc-hdmv-dvd', label: 'SD · 9.4 GB · DVD9 · 9.4 GB', sizeBytes: 10_093_173_146, recommended: false, availability: 'instant', disc: { format: 'dvd', menus: 'scene', menuFormat: 'dvd' } },
    { id: 'disc-hdmv-file', label: '720p WEB-DL', recommended: false, availability: 'instant' },
  ],
};
export const discTitles: Title[] = discMenusEnabled ? discMenusFeature.formats.map(format => ({
  id: `disc-${format}`, kind: 'movie', name: names[format], year: 2026, durationSeconds: 8,
  summary: `Synthetic ${format.toUpperCase()} disc menu and short feature.`, genres: ['Adventure'],
  artwork: [artwork(`disc-${format}`), artwork(`disc-${format}`, 'backdrop')],
  disc: { format: format === 'dvd' ? 'dvd' : 'bluray', menus: format === 'bdj' ? 'stream' : 'scene', menuFormat: format },
})) : [];

type Page = 'top' | 'chapters' | 'popup';
interface Run {
  owner: string;
  session: DiscSession;
  pointer: boolean;
  expires: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  menuTimer?: ReturnType<typeof setTimeout>;
  wake: Set<() => void>;
  menu: Session;
  movie?: Session;
  bdjPage?: 'chapters';
  bdjFocus?: 'scenes' | 'chapter-2';
}
const runs = new Map<string, Run>();
const streamClocks = new Map<string, number>();
const idleMs = 600_000;
const noStore = { 'Cache-Control': 'no-store' };
const json = (value: unknown) => Response.json(value, { headers: noStore });
const refusal = (status: number, code: string, message: string, session?: DiscSession) => Response.json({
  error: { class: status === 409 ? 'conflict' : status === 404 ? 'not-found' : 'request',
    code, message, retry: { allowed: false } },
  ...(session ? { detail: { session } } : {}),
}, { status, headers: noStore });
const base = (media: Session) => `/sessions/media/${media.plan.sessionId}/${media.mediaToken}`;

function mediaSession(owner: string, titleId: string, file: string, durationSeconds?: number, positionSeconds = 0): Session {
  const id = crypto.randomUUID();
  const mediaToken = crypto.randomUUID();
  const live = file === 'bdj.m3u8';
  const hls = file.endsWith('.m3u8');
  const path = { id: 'disc', mimeType: hls ? 'application/vnd.apple.mpegurl' : 'video/mp4',
    url: `/sessions/media/${id}/${mediaToken}/disc/${file}`, qualities: [], boundaries: [], readiness: 'ready' as const };
  const plan: PlaybackPlan = {
    sessionId: id, titleId, revision: 1, sourceGeneration: 1, seekGeneration: 1, state: 'ready',
    positionSeconds, durationSeconds, selectedPathId: path.id,
    paths: [hls ? { ...path, kind: 'remux', transport: 'hls', ...(!live ? { timelineOriginSeconds: positionSeconds } : {}) } : { ...path, kind: 'direct', transport: 'file', range: true }],
    audioTracks: [], subtitleTracks: [], selectedSubtitleTrackId: null, chapters: [],
    fallback: { state: 'unsupported' },
    ...(live ? { live: { mode: 'low-delay' }, purpose: 'preview' } : {}),
  };
  const media: Session = { owner, mediaToken, plan, expires: Date.now() + idleMs, sequence: 0, history: [], listeners: new Map() };
  sessions.set(id, media);
  if (live) streamClocks.set(id, Date.now());
  return media;
}

function releaseMedia(media: Session): void {
  if (media.plan.state !== 'ended') {
    media.plan.state = 'ended';
    publish(media);
  }
  sessions.delete(media.plan.sessionId);
  streamClocks.delete(media.plan.sessionId);
}

export function discFeaturePlan(owner: string, titleId: string, positionSeconds = 0): Session {
  const movie = mediaSession(owner, titleId, 'feature.mp4', 8, positionSeconds);
  movie.plan.chapters = [
    { id: 'chapter-1', name: 'Departure', startSeconds: 0, endSeconds: 4 },
    { id: 'chapter-2', name: 'Arrival', startSeconds: 4, endSeconds: 8 },
  ];
  return movie;
}

const layout = {
  dvd: { width: 720, height: 480, aspect: '4:3', x: 58, y: 198, w: 260, h: 42, gap: 12,
    atlas: ['Play Movie', 'Scene Selection', 'Bonus Feature', 'Exit', 'Chapter 1', 'Chapter 2', 'Back'] },
  hdmv: { width: 1920, height: 1080, aspect: '16:9', x: 154, y: 470, w: 490, h: 84, gap: 26,
    atlas: ['Play Movie', 'Scene Selection', 'Exit', 'Chapter 1', 'Chapter 2', 'Back', 'Resume', 'Top Menu'] },
} as const;

function menu(run: Run, page: Page): DiscState {
  if (run.session.format === 'bdj') {
    return { mode: 'stream', stream: { plan: run.menu.plan, width: 640, height: 360, pointer: run.pointer,
      ...(faults.discPointerUnsupported && { touch: { planeWidth: 640, planeHeight: 360, pointerUnsupported: true } }) } };
  }
  const dvd = run.session.format === 'dvd';
  const theme = dvd ? 'dvd' : 'hdmv';
  const { width, height, aspect, x, y, w, h, gap, atlas } = layout[theme];
  const url = `${base(run.menu)}/disc`;
  const overlay = page === 'popup';
  const entries = page === 'chapters' ? [['chapter-1', 'Chapter 1'], ['chapter-2', 'Chapter 2'], ['back', 'Back']]
    : overlay ? [['resume', 'Resume'], ['popup-top', 'Top Menu']]
    : [['play', 'Play Movie'], ['chapters', 'Scene Selection'], ...(dvd ? [['bonus', 'Bonus Feature']] : []), ['exit', 'Exit']];
  const buttons: MenuButton[] = entries.map(([id, label], index) => {
    const row = (atlas as readonly string[]).indexOf(label!);
    const sprite = (columns: number[], loop = false): Sprite => ({
      atlas: `${url}/${theme}-buttons.png`, loop,
      frames: columns.map(column => ({ rect: { x: column * w, y: row * h, width: w, height: h }, durationMs: 280 })),
    });
    return {
      id: id!, label, number: index + 1,
      rect: { x, y: overlay ? height - (entries.length + 1) * (h + gap) + index * (h + gap) : y + index * (h + gap), width: w, height: h },
      normal: sprite([0]), selected: dvd ? sprite([1]) : sprite([1, 2], true), activated: sprite([3]),
      neighbours: { up: entries[(index + entries.length - 1) % entries.length]![0], down: entries[(index + 1) % entries.length]![0] },
      ...(dvd ? {} : { selectSound: 'select', activateSound: 'activate', ...(id === 'chapters' ? { autoActivate: true } : {}) }),
    };
  });
  const still = `${url}/${theme}-still.png`;
  const scene: MenuScene = {
    id: `${theme}-${page}`, width, height, aspect, overlay, layers: [], buttons, focus: buttons[0]?.id,
    ...(overlay ? {} : { background: dvd ? { kind: 'video', loop: true, plan: run.menu.plan, still } : { kind: 'still', url: still } }),
    ...(dvd ? {} : { sounds: { select: `${url}/select.wav`, activate: `${url}/activate.wav` } }),
  };
  return { mode: 'scene', scene };
}

function wake(run: Run) { for (const notify of run.wake) notify(); }

function remove(run: Run) {
  if (!runs.delete(run.session.id)) return;
  clearTimeout(run.idleTimer);
  clearTimeout(run.menuTimer);
  releaseMedia(run.menu);
  if (run.movie) releaseMedia(run.movie);
  wake(run);
}

export function closeViewerDiscs(owner: string): void {
  for (const run of runs.values()) if (run.owner === owner) remove(run);
}

function touch(run: Run) {
  run.expires = Date.now() + idleMs;
  run.menu.expires = run.expires;
  if (run.movie) run.movie.expires = run.expires;
  clearTimeout(run.idleTimer);
  run.idleTimer = setTimeout(() => remove(run), idleMs);
}

function update(run: Run, state: DiscState) {
  clearTimeout(run.menuTimer);
  run.session = { ...run.session, revision: run.session.revision + 1, state };
  wake(run);
}

function play(run: Run, position = 0): DiscState {
  if (run.movie) releaseMedia(run.movie);
  run.movie = discFeaturePlan(run.owner, run.session.titleId, position);
  return playing(run);
}

function playing(run: Run, menus = { top: true, popup: run.session.format === 'hdmv' }): DiscState {
  return { mode: 'play', plan: run.movie!.plan, menus };
}

function top(run: Run): DiscState {
  if (run.movie) releaseMedia(run.movie);
  run.movie = undefined;
  run.bdjPage = undefined;
  run.bdjFocus = undefined;
  return menu(run, 'top');
}

function activate(run: Run, id: string): DiscState {
  switch (id) {
    case 'play':
    case 'chapter-1': return play(run);
    case 'bonus': return play(run, 4);
    case 'chapter-2': {
      if (run.session.format === 'dvd') return play(run, 4);
      if (run.movie) releaseMedia(run.movie);
      // A disc chapter with an HLS path already trimmed to the chapter's title position.
      run.movie = mediaSession(run.owner, run.session.titleId, 'chapter.m3u8', 32, 24);
      if (run.session.format === 'hdmv') run.movie.plan.playingVersionId = hdmvVersionId;
      run.movie.plan.chapters = [{ id: 'chapter-2', startSeconds: 24, endSeconds: 32, name: 'Arrival' }];
      // Authored chapter playback can mask both menu calls until the clip ends.
      return playing(run, { top: false, popup: false });
    }
    case 'chapters': return menu(run, 'chapters');
    case 'back':
    case 'popup-top': return top(run);
    case 'resume': return playing(run);
    case 'exit': return { mode: 'ended', reason: 'stopped' };
    default: return run.session.state;
  }
}

function input(run: Run, command: DiscInput): DiscState | undefined {
  const { state } = run.session;
  if (state.mode === 'ended') return state;
  if (command.action === 'playback') {
    if (!['ended', 'stopped'].includes(command.event) || !Number.isFinite(command.positionSeconds) || command.positionSeconds < 0) return;
    return state.mode === 'play' || (state.mode === 'scene' && state.scene.overlay) ? top(run) : state;
  }
  if (command.action === 'select' || command.action === 'activate') {
    if (state.mode !== 'scene') return state;
    const button = state.scene.buttons.find(item => item.id === command.button && !item.disabled);
    if (!button) return state;
    if (command.action === 'activate' || button.autoActivate) return activate(run, button.id);
    return state.scene.focus === button.id ? state : { ...state, scene: { ...state.scene, focus: button.id } };
  }
  if (command.action === 'pointer') {
    if (![command.x, command.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)
        || !['move', 'press'].includes(command.kind)) return;
    if (state.mode !== 'stream' || !state.stream.pointer || command.x < 50 / 640 || command.x > 270 / 640) return state;
    if (command.y >= 0.65 && command.y <= 0.8) {
      if (run.bdjPage === 'chapters') {
        run.bdjFocus = 'chapter-2';
        return command.kind === 'press' ? activate(run, 'chapter-2') : state;
      }
      if (command.kind === 'press') {
        run.bdjPage = 'chapters';
        run.bdjFocus = undefined;
      }
    }
    return command.kind === 'press' && command.y >= 155 / 360 && command.y <= 209 / 360 ? play(run) : state;
  }
  if (command.action !== 'key' || typeof command.key !== 'string') return;
  if (run.session.format === 'bdj' && state.mode === 'play' && ['topMenu', 'back'].includes(command.key)) {
    if (run.movie) releaseMedia(run.movie);
    run.movie = undefined;
    // The fixture's authored runtime preserves its own page and focus while the feature plays.
    return menu(run, run.bdjPage ?? 'top');
  }
  switch (command.key) {
    case 'topMenu': return state.mode === 'play' && !state.menus.top ? state : top(run);
    case 'popupMenu':
      if (state.mode === 'play' && state.menus.popup) return menu(run, 'popup');
      return state.mode === 'scene' && state.scene.overlay ? playing(run) : state;
    case 'back':
      if (state.mode === 'scene' && state.scene.overlay) return playing(run);
      if (state.mode === 'scene' && state.scene.id.endsWith('-chapters')) return top(run);
      return { mode: 'ended', reason: 'stopped' };
    case 'stop': return { mode: 'ended', reason: 'stopped' };
    case 'right':
      if (state.mode === 'stream') run.bdjFocus = run.bdjPage === 'chapters' ? 'chapter-2' : 'scenes';
      return state;
    case 'play':
    case 'ok':
      if (state.mode === 'stream') {
        if (run.bdjFocus === 'scenes') {
          run.bdjPage = 'chapters';
          run.bdjFocus = undefined;
          return state;
        }
        return run.bdjFocus === 'chapter-2' ? activate(run, 'chapter-2') : play(run);
      }
      if (state.mode === 'scene' && state.scene.focus) return activate(run, state.scene.focus);
      return state;
    default: return state;
  }
}

export async function discEndpoint(req: Request, url: URL, owner: string, body: unknown): Promise<Response> {
  if (!discMenusEnabled) return refusal(404, 'endpoint_not_found', 'Disc menus are unavailable');
  const path = url.pathname;
  if (path === '/vela/v0/disc-sessions' && req.method === 'POST') {
    const request = body as Partial<DiscSessionRequest>;
    const title = discTitles.find(title => title.id === request.titleId);
    if (!title) return refusal(404, 'disc_not_found', 'Disc title not found');
    if ((request.start !== 'firstPlay' && request.start !== 'topMenu') || typeof request.pointer !== 'boolean'
      || !request.viewport || ![request.viewport.width, request.viewport.height].every(value => Number.isFinite(value) && value > 0)) {
      return refusal(400, 'invalid_disc_request', 'Start mode, viewport and pointer capability are required');
    }
    const version = title.id === multiDiscVersions.titleId
      ? multiDiscVersions.versions.find(item => item.id === (request.versionId ?? multiDiscVersions.selectedVersionId))
      : undefined;
    if (request.versionId !== undefined && !version?.disc) return refusal(404, 'disc_not_found', 'Disc version not found');
    if (faults.discCreateDelayMs > 0) await Bun.sleep(faults.discCreateDelayMs);
    if (faults.discCreateTimeouts > 0) {
      faults.discCreateTimeouts--;
      return refusal(504, 'disc_start_timeout', 'signal is aborted without reason');
    }
    if (faults.discViewerLimit) {
      return refusal(409, 'disc_session_viewer_limit',
        'You already have the maximum number of disc menus open on other devices. Close one to open this disc.');
    }
    if (faults.discCapacityFailures > 0) {
      faults.discCapacityFailures--;
      return Response.json({ error: { class: 'capacity', code: 'disc_session_capacity',
        message: 'The server is already running as many disc menus as it can.', retry: { allowed: true } } },
        { status: 503, headers: { ...noStore, 'Retry-After': '5' } });
    }
    const format = version?.disc?.menuFormat ?? title.disc?.menuFormat;
    if (!format) return refusal(404, 'disc_not_found', 'Disc menu format not found');
    if (format === 'bdj' && faults.discJavaUnavailable) {
      return Response.json({ error: {
        class: 'policy', code: 'feature_unavailable', detail: { reason: 'bdj_runtime_missing' },
        message: 'this disc needs Blu-ray Java menus', retry: { allowed: false },
      } }, { status: 403, headers: noStore });
    }
    const id = crypto.randomUUID();
    const media = mediaSession(owner, title.id, format === 'bdj' ? 'bdj.m3u8' : 'dvd-loop.mp4', format === 'bdj' ? undefined : 3);
    if (format !== 'bdj') media.plan.purpose = 'preview';
    const run: Run = { owner, pointer: request.pointer, menu: media, wake: new Set(), expires: 0,
      session: { id, titleId: title.id, format, revision: 1, title: { number: 1, chapters: 2 }, state: { mode: 'ended', reason: 'stopped' } } };
    runs.set(id, run);
    touch(run);
    const firstPlay = () => {
      // The BD-J first-play sequence demonstrates a server-driven jump with no client input.
      if (format === 'bdj' && request.start === 'firstPlay') run.menuTimer = setTimeout(() => update(run, play(run)), 2500);
    };
    const indexStepMs = faults.discIndexStepMs;
    if (indexStepMs > 0 || faults.discPrepareDelayMs > 0) {
      const timeout = faults.discPrepareTimeouts > 0;
      if (timeout) faults.discPrepareTimeouts--;
      const preparing: DiscState = {
        mode: 'scene', preparing: true, progressHint: 'opening_disc',
        scene: { id: 'preparing', width: 720, height: 480, aspect: '4:3', overlay: false, layers: [], buttons: [],
          background: { kind: 'still', url: `${base(media)}/disc/dvd-still.png` } },
      };
      const finish = () => {
        if (timeout) {
          update(run, { mode: 'ended', reason: 'error', error: {
            class: 'transient', code: 'disc_start_timeout', message: 'signal is aborted without reason',
            retry: { allowed: true }, detail: { phase: 'preparing' },
          } });
        } else {
          update(run, menu(run, 'top'));
          firstPlay();
        }
      };
      if (indexStepMs > 0) {
        const indexing = { ...preparing, progressHint: 'indexing_disc', progress: 0 };
        run.session.state = indexing;
        const advance = (step: number) => {
          run.menuTimer = setTimeout(() => {
            if (step > 4) finish();
            else {
              update(run, { ...indexing, progress: step / 4 });
              advance(step + 1);
            }
          }, indexStepMs);
        };
        advance(1);
      } else {
        run.session.state = preparing;
        run.menuTimer = setTimeout(finish, faults.discPrepareDelayMs);
      }
    } else {
      run.session.state = menu(run, 'top');
      firstPlay();
    }
    return json(run.session);
  }
  const match = /^\/vela\/v0\/disc-sessions\/([^/]+)(?:\/(state|input))?$/.exec(path);
  if (!match) return refusal(404, 'endpoint_not_found', 'Disc endpoint not found');
  const id = match[1]!;
  const run = runs.get(id);
  if (req.method === 'DELETE' && !match[2]) {
    if (run?.owner === owner) remove(run);
    return new Response(null, { status: 204, headers: noStore });
  }
  if (!run || run.owner !== owner || run.expires <= Date.now()) return refusal(404, 'disc_session_not_found', 'Disc session not found');
  if (req.method === 'GET' && match[2] === 'state') {
    const after = Number(url.searchParams.get('after') ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) return refusal(400, 'invalid_revision', 'Revision must be a nonnegative integer');
    touch(run);
    if (run.session.revision <= after) await waitForChange(req.signal, run);
    if (!runs.has(id)) return refusal(404, 'disc_session_not_found', 'Disc session closed');
    return json(run.session);
  }
  if (req.method === 'POST' && match[2] === 'input') {
    const command = body as DiscInput;
    if (!Number.isSafeInteger(command.revision) || command.revision < 0) return refusal(400, 'invalid_revision', 'Revision must be a nonnegative integer');
    touch(run);
    if (command.revision !== run.session.revision) return refusal(409, 'stale_revision', 'Disc session revision changed', run.session);
    const next = input(run, command);
    if (!next) return refusal(400, 'invalid_disc_input', 'Invalid disc input');
    if (next !== run.session.state) update(run, next);
    return json(run.session);
  }
  return refusal(404, 'endpoint_not_found', 'Disc endpoint not found');
}

function waitForChange(signal: AbortSignal, run: Run): Promise<void> {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      run.wake.delete(done);
      resolve();
    };
    const timer = setTimeout(done, 15_000);
    run.wake.add(done);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

const discFixtures = `${import.meta.dir}/fixtures/disc`;
const bdjInit = `${discFixtures}/bdj-init.mp4`;

const assets: Record<string, string> = {
  'bdj-init.mp4': 'video/mp4', 'feature.mp4': 'video/mp4', 'dvd-loop.mp4': 'video/mp4',
  'dvd-still.png': 'image/png', 'dvd-buttons.png': 'image/png',
  'hdmv-still.png': 'image/png', 'hdmv-buttons.png': 'image/png',
  'select.wav': 'audio/wav', 'activate.wav': 'audio/wav',
};

export async function discMedia(req: Request, session: Session, resource: string): Promise<Response> {
  const id = session.plan.sessionId;
  const start = streamClocks.get(id);
  if (resource === 'bdj.m3u8' && start !== undefined) {
    if (req.method === 'GET' && faults.discStreamPlaylist503s > 0) {
      faults.discStreamPlaylist503s--;
      return new Response(null, { status: 503, headers: { ...noStore, 'Retry-After': '1' } });
    }
    const first = Math.floor((Date.now() - start) / 1000);
    const parts = Array.from({ length: 3 }, (_, i) => `#EXTINF:1.000,\nbdj-${first + i}.m4s`);
    return new Response(`#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:${first}\n#EXT-X-MAP:URI="bdj-init.mp4"\n${parts.join('\n')}\n`,
      { headers: { ...noStore, 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  const chapter = session.plan.paths[0]?.url?.endsWith('/chapter.m3u8');
  if (chapter && resource === 'chapter.m3u8') {
    const parts = Array.from({ length: 8 }, (_, i) => `#EXTINF:1.000,\nchapter-${i}.m4s`);
    return new Response(`#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:1\n#EXT-X-MAP:URI="bdj-init.mp4"\n${parts.join('\n')}\n#EXT-X-ENDLIST\n`,
      { headers: { ...noStore, 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  const chapterSegment = chapter && /^chapter-([0-7])\.m4s$/.exec(resource);
  const segment = start !== undefined && /^bdj-(\d+)\.m4s$/.exec(resource);
  const fragment = segment || chapterSegment;
  if (fragment) {
    const sequence = Number(fragment[1]);
    if (!Number.isSafeInteger(sequence) || (start !== undefined && sequence > Math.floor((Date.now() - start) / 1000) + 2)) {
      return new Response(null, { status: 404, headers: noStore });
    }
    const bytes = await rebaseFragment(bdjInit, `${discFixtures}/bdj-segment.m4s`, sequence);
    return new Response(req.method === 'HEAD' ? null : bytes, {
      headers: { ...noStore, 'Content-Type': 'video/iso.segment', 'Content-Length': String(bytes.byteLength) },
    });
  }
  if (!Object.hasOwn(assets, resource)) return new Response(null, { status: 404, headers: noStore });
  const file = Bun.file(`${discFixtures}/${resource}`);
  return new Response(file, { headers: { ...noStore, 'Content-Type': assets[resource]!, 'Accept-Ranges': 'bytes' } });
}
