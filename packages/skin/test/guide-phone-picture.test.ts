import { expect, test } from 'bun:test';
import type { PlaybackPlan, Snapshot } from '@vela/player-api';
import { heldGuidePicture, heldPicturePlayer, keepsGuidePreview, phonePicturePlan, phonePicturePlayer, phonePictureSnapshot } from '../src/widgets/guide/phone-picture-plan';
import { Tile } from '../src/widgets/guide/tile';

test('opening watch on the previewed channel retains the session and player reconciliation identity', async () => {
  const plan = { sessionId: 'one', channelId: 'news' } as PlaybackPlan;
  const starts: string[] = [];
  const stops: PlaybackPlan[] = [];
  const opened: string[] = [];
  const tile = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async query => ({ items: [], from: query.from, until: query.until, continuation: 'exhausted' }),
    tune: async channel => { starts.push(channel); return plan; },
    stop: async stopped => { stops.push(stopped); },
  }, () => {}, channel => { opened.push(channel); });
  const Player = () => null;
  const picture = (held?: string, shown = true, watchPlan?: PlaybackPlan) => {
    const selected = phonePicturePlan(tile.view(), held ?? null, shown, watchPlan);
    return selected && phonePicturePlayer(Player, selected, { ambient: !tile.view().fullscreen });
  };
  tile.update({ open: true, order: ['news'], remembered: '', quiet: false, canPreview: true });
  await Promise.resolve();
  tile.snapshot({ sessionId: plan.sessionId, state: 'playing', videoPresented: true } as Snapshot, 'preview');
  const preview = picture();
  expect(tile.view().state).toBe('playing');
  expect(preview?.props.plan).toBe(plan);
  tile.watch('news', true);
  tile.update({ open: false, order: ['news'], remembered: '', quiet: false, canPreview: true });
  const duringNavigation = picture(plan.sessionId, false);
  const watch = picture(plan.sessionId, false, plan);
  expect(duringNavigation?.props.plan).toBe(plan);
  expect(watch?.props.plan).toBe(plan);
  expect(duringNavigation?.key).toBe(preview?.key);
  expect(watch?.key).toBe(preview?.key);
  expect(watch?.type).toBe(preview?.type);
  const pip = phonePicturePlayer(Player, plan, { style: { width: 240, height: 135 } });
  const unfolded = phonePicturePlayer(Player, plan, { style: { width: 750, height: 820 } });
  expect(pip.key).toBe(plan.sessionId);
  expect(unfolded.key).toBe(pip.key);
  expect(unfolded.type).toBe(pip.type);
  expect(tile.view().state).toBe('playing');
  tile.leaveWatch();
  tile.update({ open: false, order: ['news'], remembered: '', quiet: false, canPreview: true });
  const duringBack = picture(plan.sessionId, false);
  tile.update({ open: true, order: ['news'], remembered: '', quiet: false, canPreview: true });
  const returnedPreview = picture(plan.sessionId);
  expect(tile.view().state).toBe('playing');
  expect(duringBack?.props.plan).toBe(plan);
  expect(returnedPreview?.key).toBe(preview?.key);
  expect(duringBack?.key).toBe(preview?.key);
  expect(starts).toEqual(['news']);
  expect(opened).toEqual(['news']);
  expect(stops).toEqual([]);
  tile.dispose();
});

test('a covered preview is released unless it belongs to the opening watch', () => {
  const plan = { sessionId: 'one' } as PlaybackPlan;
  expect(phonePicturePlan({ plan, fullscreen: false }, null, false)).toBeUndefined();
  expect(phonePicturePlan({ plan, fullscreen: true }, 'other', false)).toBeUndefined();
});

test('Watch startup can use the preview report only for the same source and seek generation', () => {
  const plan = { sessionId: 'one', sourceGeneration: 2, seekGeneration: 3 } as PlaybackPlan;
  const snapshot = { sessionId: 'one', sourceGeneration: 2, seekGeneration: 3, state: 'playing' } as Snapshot;
  expect(phonePictureSnapshot(plan, snapshot)).toBe(snapshot);
  expect(phonePictureSnapshot(plan, { ...snapshot, waiting: true })).toBeUndefined();
  expect(phonePictureSnapshot({ ...plan, seekGeneration: 4 }, snapshot)).toBeUndefined();
});

test('the root picture provider renders the app shell before a preview or watch exists', async () => {
  const fixture = new URL('./fixtures/guide-phone-picture-idle.ts', import.meta.url);
  const render = Bun.spawn([process.execPath, fixture.pathname], { stdout: 'pipe', stderr: 'pipe' });
  const [status, markup, errors] = await Promise.all([
    render.exited, new Response(render.stdout).text(), new Response(render.stderr).text(),
  ]);
  expect(status, errors).toBe(0);
  // Nothing lies over the shell: tvOS 27 refuses the remote every control under a layer, an empty one too.
  expect(markup).toBe('<div><main>Vela app shell</main></div>\n');
});

test('a watch above the pages takes Menu for its page, and only while it stands', async () => {
  const fixture = new URL('./fixtures/guide-phone-picture-menu.ts', import.meta.url);
  const render = Bun.spawn([process.execPath, fixture.pathname], { stdout: 'pipe', stderr: 'pipe' });
  const [status, report, errors] = await Promise.all([
    render.exited, new Response(render.stdout).text(), new Response(render.stderr).text(),
  ]);
  expect(status, errors).toBe(0);
  expect(JSON.parse(report)).toEqual([false, true, false, ['first', 'second']]);
});

test('expanding the touch guide keeps the same player even when the preview is muted', () => {
  const Player = () => null;
  const plan = { sessionId: 'news' } as PlaybackPlan;
  const tile = { plan, fullscreen: false };
  const visible = { shown: true };
  const expanded = { shown: false, holdWhileHidden: true };
  const normal = phonePicturePlan(tile, null, keepsGuidePreview(visible, false, true));
  const hidden = phonePicturePlan(tile, null, keepsGuidePreview(expanded, false, true));
  expect(normal).toBe(plan);
  expect(hidden).toBe(plan);
  expect(phonePicturePlayer(Player, hidden!, { sound: { muted: true } }).key)
    .toBe(phonePicturePlayer(Player, normal!, { sound: { muted: true } }).key);
  expect(keepsGuidePreview(expanded, false, false)).toBe(true);
  expect(keepsGuidePreview(expanded, true, false)).toBe(false);
  expect(keepsGuidePreview(null, false, false)).toBe(false);
  expect(phonePicturePlan({ ...tile, plan: null }, null, keepsGuidePreview(expanded, false, false))).toBeUndefined();
});

test('closing a rotated watch without a preview slot releases its session immediately', async () => {
  const plan = { sessionId: 'one', channelId: 'news' } as PlaybackPlan;
  const stopped: string[] = [];
  const tile = new Tile({
    channels: async () => ({ items: [], continuation: 'exhausted' }),
    guide: async query => ({ items: [], from: query.from, until: query.until, continuation: 'exhausted' }),
    tune: async () => plan,
    stop: async value => { stopped.push(value.sessionId); },
  }, () => {}, () => {});
  const inputs = { order: ['news'], remembered: 'news', quiet: false, canPreview: true };
  tile.update({ ...inputs, open: true });
  await Promise.resolve();
  tile.watch('news', true, 'rotation');
  tile.update({ ...inputs, open: false });

  tile.leaveWatch(false);
  expect(tile.view().fullscreen).toBe(false);
  expect(tile.view().plan).toBeNull();
  expect(stopped).toEqual(['one']);
  await Promise.resolve();
  tile.dispose();
});

test('the previous channel stands in the preview until the next one has a picture', () => {
  const Player = () => null;
  const news = { sessionId: 'news' } as PlaybackPlan, sport = { sessionId: 'sport' } as PlaybackPlan;
  const tuning = { state: 'connecting', fullscreen: false } as const;
  expect(heldGuidePicture(tuning, news, undefined, true)).toBe(news);
  expect(heldGuidePicture(tuning, news, sport, true)).toBe(news);
  // A rebuffering channel is its own picture.
  expect(heldGuidePicture(tuning, news, news, true)).toBeUndefined();
  expect(heldGuidePicture({ ...tuning, state: 'playing' }, news, sport, true)).toBeUndefined();
  expect(heldGuidePicture({ ...tuning, state: 'unavailable' }, news, undefined, true)).toBeUndefined();
  expect(heldGuidePicture(tuning, news, undefined, false)).toBeUndefined();
  expect(heldGuidePicture({ ...tuning, fullscreen: true }, news, sport, true)).toBeUndefined();
  const held = heldPicturePlayer(Player, news, {});
  expect(held.key).toBe(phonePicturePlayer(Player, news, {}).key);
  expect(held.props).toMatchObject({ sound: { muted: true }, command: { type: 'pause' }, ambient: true });
});
