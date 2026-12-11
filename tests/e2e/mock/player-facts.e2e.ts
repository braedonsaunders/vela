import type { Snapshot } from '@vela/player-api';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, type App, type Screen } from 'e2e';
import { test, type Browser } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { videoState, waitForVideoPlayback } from './player-ready';
import { signInMockViewer } from './sign-in';

const watch = '/__admin/download-watch/title-1-1';
const sidecar = '/__admin/sidecar';
type Page = ReturnType<typeof runningBrowserPage>;

type NativeFacts = Pick<Snapshot, 'video' | 'format'> & Partial<Pick<Snapshot, 'state' | 'failure' | 'strategy'>>;

const shortTitleFacts: NativeFacts = {
  strategy: 'direct',
  video: { width: 3840, height: 2160, codec: 'hevc', dynamicRange: 'hdr10' },
  format: { video: null, videoOut: { range: 'hdr10' }, audio: null, audioOut: { delivery: 'passthrough', immersive: 'atmos' } },
};

async function installNativeFacts(page: Page, initial: NativeFacts | null) {
  await page.addInitScript(value => {
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = query => {
      const result = matchMedia(query);
      if (query === '(pointer: coarse)') Object.defineProperty(result, 'matches', { value: true });
      if (query === '(pointer: fine)') Object.defineProperty(result, 'matches', { value: false });
      return result;
    };
    type Identity = Pick<Snapshot, 'sessionId' | 'sourceGeneration' | 'seekGeneration'>;
    const listeners = new Set<(event: { data: object }) => void>();
    const emit = (data: object) => { for (const listener of listeners) listener({ data }); };
    let mounted: { id: string; identity: Identity } | undefined;
    const publish = (facts: NativeFacts) => {
      if (mounted) emit({
        kind: 'event', event: 'snapshot', id: mounted.id,
        value: { ...mounted.identity, state: 'paused', videoPresented: true, ...facts },
      });
    };
    Object.assign(window, {
      publishPlayerFacts: publish,
      __VELA_NATIVE_PLAYER__: {
        version: 1,
        addEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.add(listener),
        removeEventListener: (_type: string, listener: (event: { data: object }) => void) => listeners.delete(listener),
        postMessage(message: { kind: string; id: string; requestId?: string; props?: { plan?: Identity } }) {
          if (message.kind === 'capabilities') {
            queueMicrotask(() => emit({ kind: 'capabilities', requestId: message.requestId, error: true }));
          }
          const plan = message.props?.plan;
          if (!plan || (message.kind !== 'mount' && message.kind !== 'update')) return;
          const { sessionId, sourceGeneration, seekGeneration } = plan;
          if (mounted?.id === message.id && mounted.identity.sessionId === sessionId &&
              mounted.identity.sourceGeneration === sourceGeneration && mounted.identity.seekGeneration === seekGeneration) return;
          mounted = { id: message.id, identity: { sessionId, sourceGeneration, seekGeneration } };
          if (value) queueMicrotask(() => publish(value));
        },
      },
    });
  }, initial);
  await page.reload();
}

async function setup(app: App, browser: Browser, screen: Screen, tenFoot: boolean, pathId: string, title?: string, nativeFacts?: NativeFacts | null) {
  if (tenFoot) {
    await app.open('/vela/');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
    const host = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
    await page.addInitScript({ content: host });
    await page.reload();
    await page.getByTestId('connect-address-open').click();
    await page.getByTestId('connect-address').fill(new URL(page.url()).origin);
    await page.getByTestId('connect-continue').click();
    await page.getByRole('button', { name: 'Sign in with a username instead' }).click();
    await page.getByRole('textbox', { name: 'Username' }).fill('demo');
    await page.getByRole('textbox', { name: 'Password' }).fill('vela');
    await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
    await page.getByRole('navigation').waitFor();
  } else {
    await signInMockViewer(app, screen);
  }
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  if (nativeFacts !== undefined) await installNativeFacts(page, nativeFacts);
  const before = await page.evaluate(async ({ watch, sidecar }) => {
    const saved = await fetch(watch);
    const fixture = await fetch(sidecar);
    return { watchStatus: saved.status, watch: await saved.json(), sidecarStatus: fixture.status, sidecar: await fixture.json() };
  }, { watch, sidecar });
  expect(before.watchStatus).toBe(200);
  expect(before.sidecarStatus).toBe(200);
  const setSidecar = (value: unknown) => page.evaluate(async ({ sidecar, value }) => (await fetch(sidecar, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  })).status, { sidecar, value });
  const titleDetail = (url: URL) => url.pathname === '/vela/v0/titles/title-1-1';
  const restore = async () => {
    if (title) await page.unroute(titleDetail);
    await app.open('/vela/');
    expect(await setSidecar(before.sidecar)).toBe(200);
    expect(await page.evaluate(async ({ watch, value }) => (await fetch(watch, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    })).status, { watch, value: before.watch })).toBe(200);
  };
  try {
    if (title) await page.route(titleDetail, async route => {
      const response = await route.fetch();
      const detail = await response.json();
      await route.fulfill({ response, json: { ...detail, title: { ...detail.title, name: title } } });
    });
    if (pathId !== 'direct') expect(await setSidecar({ enabled: true, selected: false, pathId })).toBe(200);
    await app.open('/vela/watch/title-1-1?positionSeconds=0');
    if (nativeFacts === undefined) await waitForVideoPlayback(browser, screen);
    await waitForLaunchDismissal(screen);
    if (nativeFacts !== undefined) return { page, restore };
    const play = page.getByTestId('player-toggle');
    await play.focus();
    await play.press('Enter');
    await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
  } catch (error) {
    await restore();
    throw error;
  }
  return { page, restore };
}

function labels(page: Page) {
  return page.locator('[data-testid="player-bar-facts"] [data-testid="player-delivery"], [data-testid="player-output-fact"]').allTextContents();
}

function factsFit(page: Page) {
  return page.getByTestId('player-bar-facts').evaluate(row => {
    const { left, right, top, bottom } = row.getBoundingClientRect();
    let end = left;
    const chips = Array.from(row.querySelectorAll('[data-testid]'), chip => chip.getBoundingClientRect())
      .sort((first, second) => first.left - second.left);
    return chips.every(bounds => {
      const fits = bounds.width > 0 && bounds.left >= end - 0.5 && bounds.right <= Math.min(right, window.innerWidth) + 0.5
        && bounds.top >= top - 0.5 && bounds.bottom <= bottom + 0.5;
      end = bounds.right;
      return fits;
    });
  });
}

for (const [pathId, delivery] of [['direct', 'Direct Play'], ['remux', 'Remux'], ['transcode', 'Transcode']] as const) {
  test(`the player bar shows confirmed ${pathId} facts`, async ({ app, browser, screen }) => {
    const { page, restore } = await setup(app, browser, screen, false, pathId);
    try {
      const tag = page.getByTestId('player-delivery');
      await expect(screen.getByTestId('player-delivery')).toHaveText(delivery);
      if (pathId !== 'transcode') await expect.poll(() => labels(page)).toEqual([delivery, '720p']);
      for (const [name, width, height] of [
        ['desktop', 1440, 900], ['portrait', 400, 844], ['landscape', 844, 390], ['compact', 667, 375],
      ] as const) {
        await page.setViewportSize({ width, height });
        await expect.poll(() => factsFit(page)).toBe(true);
        if (pathId !== 'remux' && name !== 'compact') await app.screenshot(`${name}-${pathId}`);
      }
      if (pathId === 'direct') {
        const close = page.getByTestId('player-close');
        await close.focus();
        await tag.click();
        const info = screen.getByTestId('player-info');
        await expect(info).toBeVisible();
        await expect.poll(() => page.getByTestId('player-info').getByText('Direct Play', { exact: true }).count()).toBe(1);
        await expect(screen.getByTestId('player-close')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(info).toBeHidden();
        if (page.context().browser()?.browserType().name() === 'chromium') {
          const input = await page.context().newCDPSession(page);
          try {
            await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
            await close.focus();
            const bounds = await tag.boundingBox();
            if (!bounds) throw new Error('Delivery tag has no touch bounds');
            await input.send('Input.dispatchTouchEvent', {
              type: 'touchStart', touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }],
            });
            await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await expect(info).toBeVisible();
            await expect(screen.getByTestId('player-close')).toBeFocused();
          } finally {
            await input.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            await input.detach();
          }
        }
      }
    } finally {
      await restore();
    }
  });
}

for (const [pathId, delivery] of [['direct', 'Direct Play'], ['transcode', 'Transcode']] as const) {
  test(`ten-foot ${pathId} facts preserve the bottom row's Up behavior`, async ({ app, browser, screen }) => {
    const { page, restore } = await setup(app, browser, screen, true, pathId);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      const play = page.getByTestId('player-toggle');
      await play.focus();
      await page.keyboard.press('ArrowUp');
      await expect(screen.getByTestId('player-toggle')).toBeFocused();
      await expect(screen.getByTestId('player-delivery')).toHaveText(delivery);
      expect(await page.getByTestId('player-delivery').getAttribute('tabindex')).toBeNull();
      if (pathId === 'direct') await expect.poll(() => labels(page)).toEqual([delivery, '720p']);
      await expect.poll(() => factsFit(page)).toBe(true);
      await expect.poll(() => page.getByTestId('player-top-bar').evaluate(bar => {
        const row = bar.querySelector('[data-testid="player-bar-facts"]')!;
        return Math.round(bar.getBoundingClientRect().right - row.getBoundingClientRect().right);
      })).toBe(40);
      expect(await page.getByTestId('player-top-bar').getByTestId('player-info-button').count()).toBe(0);
      await app.screenshot(`ten-foot-${pathId}`);
      await page.setViewportSize({ width: 1920, height: 1080 });
      await expect.poll(() => factsFit(page)).toBe(true);
      await expect(screen.getByTestId('player-delivery')).toHaveText(delivery);
      await app.screenshot(`ten-foot-${pathId}-1080`);
    } finally {
      await restore();
    }
  });
}

function publishNativeFacts(page: Page, facts: NativeFacts) {
  return page.evaluate(value => {
    (window as unknown as { publishPlayerFacts(value: NativeFacts): void }).publishPlayerFacts(value);
  }, facts);
}

const layouts = [
  { name: 'desktop', width: 1440, height: 900, gutter: 40, gap: 20, top: 30, bottom: 140 },
  { name: 'portrait', width: 400, height: 844, gutter: 16, gap: 14, top: 18, bottom: 92 },
  { name: 'landscape', width: 844, height: 390, gutter: 16, gap: 14, top: 4, bottom: 44 },
  { name: 'compact', width: 667, height: 375, gutter: 16, gap: 14, top: 4, bottom: 44 },
] as const;
type Layout = Omit<typeof layouts[number], 'width' | 'height'> & { width: number; height: number };
const directions = ['ltr', 'rtl'] as const;
const fullSet = ['Direct Play', '4K', 'HDR10', 'Dolby Atmos'];
const longTitle = 'A very long episode title that uses all of the space available in the player header '.repeat(4);

async function setLayout(page: Page, layout: Layout) {
  const { width, height, gutter, top, bottom } = layout;
  await page.setViewportSize({ width, height });
  await expect.poll(() => page.getByTestId('player-top-bar').evaluate(bar => {
    const style = getComputedStyle(bar);
    return [Math.round(bar.getBoundingClientRect().width), parseFloat(style.paddingLeft), parseFloat(style.paddingTop), parseFloat(style.paddingBottom)];
  })).toEqual([width, gutter, top, bottom]);
}

function direction(page: Page, dir: typeof directions[number]) {
  return page.getByTestId('player-top-bar').evaluate((bar, value) => { bar.style.direction = value; }, dir);
}

function headerBoxes(page: Page, stacked: boolean) {
  return page.getByTestId('player-top-bar').evaluate((bar, fullTitle) => {
    const box = (id: string) => {
      const el = bar.querySelector(`[data-testid="${id}"]`);
      if (!el) return null;
      const { left, right, y, width, height } = el.getBoundingClientRect();
      const start = getComputedStyle(bar).direction === 'rtl' ? right : left;
      return { start, y, width, height };
    };
    const { start, y, width, height } = box('player-title')!;
    return {
      title: { start, y, height, width: fullTitle ? width : undefined },
      back: box('player-close'),
      info: box('player-info-button'),
      height: bar.getBoundingClientRect().height,
    };
  }, stacked);
}

async function checkPlacement(page: Page, layout: Layout, dir: typeof directions[number], withInfo: boolean) {
  const stacked = layout.name === 'portrait';
  await direction(page, dir);
  await expect.poll(() => factsFit(page)).toBe(true);
  await expect.poll(() => page.getByTestId('player-top-bar').evaluate((bar, { stacked, withInfo }) => {
    const element = (id: string) => bar.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const title = element('player-title').getBoundingClientRect();
    const back = element('player-close').getBoundingClientRect();
    const button = element('player-info-button');
    const facts = element('player-bar-facts').getBoundingClientRect();
    const tag = element('player-delivery');
    const header = bar.getBoundingClientRect();
    const rtl = getComputedStyle(bar).direction === 'rtl';
    const anchor = button?.getBoundingClientRect();
    const middle = (bounds: DOMRect) => (bounds.top + bounds.bottom) / 2;
    const start = (bounds: DOMRect) => rtl ? -bounds.right : bounds.left;
    const end = (bounds: DOMRect) => rtl ? -bounds.left : bounds.right;
    const chips = Array.from(element('player-bar-facts').querySelectorAll('[data-testid]'), chip => chip.getBoundingClientRect());
    const headerBottom = header.bottom - parseFloat(getComputedStyle(bar).paddingBottom) + (stacked ? facts.height + 4 : 0);
    const hit = document.elementFromPoint((tag.getBoundingClientRect().left + tag.getBoundingClientRect().right) / 2, headerBottom + 2);
    return {
      infoPresent: !!anchor,
      inset: Math.round(anchor ? end(header) - end(anchor) : end(header) - end(facts)),
      infoGap: anchor ? Math.round(start(anchor) - end(facts)) : null,
      titleClears: stacked ? facts.top > Math.max(back.bottom, title.bottom, anchor?.bottom ?? 0)
        && Math.abs(start(title) - start(facts)) < 0.5
        : start(facts) >= end(title) && title.width >= 160,
      rowAligned: stacked || Math.abs(middle(facts) - middle(anchor ?? back)) < 0.5,
      ordered: chips.slice(1).every((chip, index) => start(chip) >= end(chips[index]!)),
      fitToRow: stacked || Math.abs(end(facts) - end(chips.at(-1)!)) < 0.5,
      pressWithinHeader: !withInfo || (tag.parentElement!.getBoundingClientRect().bottom <= headerBottom + 0.5
        && hit !== tag.parentElement && !tag.parentElement!.contains(hit)),
    };
  }, { stacked, withInfo })).toEqual({
    infoPresent: withInfo, inset: layout.gutter, infoGap: withInfo ? layout.gap : null,
    titleClears: true, rowAligned: true, ordered: true, fitToRow: true, pressWithinHeader: true,
  });
}

for (const name of ['Up', longTitle]) {
  test(`four facts follow the layout with a ${name === 'Up' ? 'short' : 'long'} title`, async ({ app, browser, screen }) => {
    const { page, restore } = await setup(app, browser, screen, false, 'direct', name, null);
    const top = page.getByTestId('player-top-bar');
    const row = screen.getByTestId('player-bar-facts');
    const info = screen.getByTestId('player-info-button');
    const eyebrow = top.getByText('Now playing', { exact: true });
    const eyebrowVisible = () => eyebrow.evaluate(label => Number(getComputedStyle(label).opacity) > 0);
    const baseline = new Map<string, Awaited<ReturnType<typeof headerBoxes>>>();
    try {
      await page.getByTestId('player-title').waitFor();
      await expect.poll(eyebrowVisible).toBe(true);
      await expect(row).toHaveCount(0);
      for (const layout of layouts) {
        await setLayout(page, layout);
        for (const dir of directions) {
          await direction(page, dir);
          baseline.set(`${layout.name}-${dir}`, await headerBoxes(page, layout.name === 'portrait'));
        }
      }
      await publishNativeFacts(page, shortTitleFacts);
      await expect.poll(() => labels(page)).toEqual(fullSet);
      await expect(row).toHaveAttribute('role', 'group');

      const rotation = await top.evaluateHandle(bar => {
        const row = bar.querySelector('[data-testid="player-bar-facts"]');
        const reads = () => bar.querySelectorAll('[data-testid="player-bar-facts"]').length === 1
          && bar.querySelector('[data-testid="player-bar-facts"]') === row
          && row?.querySelectorAll('[data-testid="player-delivery"]').length === 1;
        const frames: boolean[] = [];
        const observer = new MutationObserver(() => frames.push(reads()));
        observer.observe(bar, { attributes: true, childList: true, subtree: true });
        return () => { observer.disconnect(); return frames; };
      });

      for (const [index, layout] of [...layouts, layouts[1]].entries()) {
        await setLayout(page, layout);
        for (const dir of directions) {
          await checkPlacement(page, layout, dir, true);
          await expect.poll(() => labels(page)).toEqual(fullSet);
          await expect.poll(() => page.getByTestId('player-delivery').evaluate(chip => getComputedStyle(chip).fontSize)).toBe('10px');
          await expect.poll(() => headerBoxes(page, layout.name === 'portrait')).toEqual(baseline.get(`${layout.name}-${dir}`));
          await expect.poll(eyebrowVisible).toBe(true);
          if (name === 'Up' && dir === 'ltr' && index < layouts.length) await app.screenshot(`short-${layout.name}`);
        }
        if (layout.name === 'portrait' || layout.name === 'landscape' || layout.name === 'compact') {
          await info.tap();
          await expect(screen.getByTestId('player-info')).toBeVisible();
          await expect.poll(() => page.getByTestId('player-info').evaluate(card => {
            const facts = document.querySelector('[data-testid="player-bar-facts"]')!;
            const scrubber = document.querySelector('[data-testid="player-scrub"]')!;
            const bounds = card.getBoundingClientRect();
            return bounds.top >= facts.getBoundingClientRect().bottom && bounds.bottom <= scrubber.getBoundingClientRect().top;
          })).toBe(true);
          await page.keyboard.press('Escape');
          await expect(screen.getByTestId('player-info')).toBeHidden();
        }
      }
      const frames = await rotation.evaluate(read => read());
      await rotation.dispose();
      expect(frames.length).toBeGreaterThan(0);
      expect(frames.every(frame => frame)).toBe(true);
    } finally {
      await restore();
    }
  });

  test(`four ten-foot facts trail a ${name === 'Up' ? 'short' : 'long'} title without a focus stop`, async ({ app, browser, screen }) => {
    const { page, restore } = await setup(app, browser, screen, true, 'direct', name, shortTitleFacts);
    try {
      for (const [layout, suffix] of [
        [layouts[0], ''],
        [{ ...layouts[0], width: 1920, height: 1080 }, '-1080'],
      ] as const) {
        await setLayout(page, layout);
        await expect.poll(() => labels(page)).toEqual(fullSet);
        await expect.poll(() => page.getByTestId('player-bar-facts').evaluate(row => {
          const clock = Array.from(document.querySelectorAll('[data-testid="player-chrome"] div'))
            .find(node => !node.childElementCount && /^-\d+:\d\d$/.test(node.textContent ?? ''));
          return {
            text: Array.from(row.querySelectorAll('[data-testid]'), chip => getComputedStyle(chip).fontSize),
            clock: clock && getComputedStyle(clock).fontSize,
            height: Math.round(row.getBoundingClientRect().height),
          };
        })).toEqual({ text: ['14px', '14px', '14px', '14px'], clock: '12px', height: 18 });
        for (const dir of directions) {
          await checkPlacement(page, layout, dir, false);
          if (name === 'Up' && dir === 'ltr') await app.screenshot(`short-ten-foot${suffix}`);
        }
      }
      const play = page.getByTestId('player-toggle');
      await play.focus();
      await page.keyboard.press('ArrowUp');
      await expect(screen.getByTestId('player-toggle')).toBeFocused();
      expect(await page.getByTestId('player-delivery').getAttribute('tabindex')).toBeNull();
    } finally {
      await restore();
    }
  });
}

test('resizing and remeasuring keep only the facts still confirmed', async ({ app, browser, screen }) => {
  const { page, restore } = await setup(app, browser, screen, false, 'direct', 'Up', shortTitleFacts);
  const top = page.getByTestId('player-top-bar');
  const info = screen.getByTestId('player-info-button');
  try {
    await setLayout(page, layouts[0]);
    await expect.poll(() => labels(page)).toEqual(fullSet);
    const watchFacts = await top.evaluateHandle(bar => {
      const frames: string[][] = [];
      const read = () => Array.from(bar.querySelectorAll('[data-testid="player-delivery"], [data-testid="player-output-fact"]'),
        chip => chip.textContent ?? '');
      const observer = new MutationObserver(() => frames.push(read()));
      observer.observe(bar, { attributes: true, characterData: true, childList: true, subtree: true });
      frames.push(read());
      return () => { observer.disconnect(); return frames; };
    });
    const next = {
      ...shortTitleFacts, video: { ...shortTitleFacts.video!, width: 1920, height: 1080 },
      format: { ...shortTitleFacts.format!, audioOut: { delivery: 'decoded' as const } },
    };
    await publishNativeFacts(page, next);
    const retained = ['Direct Play', 'HDR10'];
    const newLabels = ['Direct Play', '1080p', 'HDR10'];
    await expect.poll(() => labels(page)).toEqual(newLabels);
    const frames = await watchFacts.evaluate(read => read());
    await watchFacts.dispose();
    expect(frames[0]).toEqual(['Direct Play', '4K', 'HDR10', 'Dolby Atmos']);
    expect(frames.some(frame => frame.join(',') === retained.join(','))).toBe(true);
    expect(frames.at(-1)).toEqual(newLabels);
    const changed = frames.findIndex(frame => frame.includes('Dolby Atmos') === false);
    expect(frames.slice(changed).every(frame => frame.includes('Direct Play') && !frame.includes('Dolby Atmos'))).toBe(true);

    await page.setViewportSize({ width: 350, height: 300 });
    await expect.poll(() => labels(page)).toEqual(['Direct Play']);
    await expect.poll(() => factsFit(page)).toBe(true);
    await expect.poll(() => top.evaluate(bar => {
      const title = bar.querySelector('[data-testid="player-title"]')!;
      return title.getBoundingClientRect().width >= 100;
    })).toBe(true);

    await page.setViewportSize({ width: 148, height: 844 });
    await expect.poll(() => labels(page)).toEqual(['Direct Play']);
    for (const dir of ['ltr', 'rtl'] as const) {
      await direction(page, dir);
      await expect.poll(() => factsFit(page)).toBe(true);
      await expect.poll(() => top.evaluate(bar => {
        const row = bar.querySelector('[data-testid="player-bar-facts"]')!.getBoundingClientRect();
        const button = bar.querySelector('[data-testid="player-info-button"]')!.getBoundingClientRect();
        return getComputedStyle(bar).direction === 'rtl' ? row.left >= button.right : row.right <= button.left;
      })).toBe(true);
      await info.tap();
      await expect(screen.getByTestId('player-info')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(screen.getByTestId('player-info')).toBeHidden();
    }

    await setLayout(page, layouts[2]);
    const message = 'The source stopped reporting video';
    await publishNativeFacts(page, { ...next, state: 'failed', failure: { kind: 'decoder', message, recoverable: false } });
    await expect(screen.getByText(message, { exact: true })).toBeVisible();
    await expect(info).toHaveCount(0);
    await expect.poll(() => labels(page)).toEqual(newLabels);
    for (const dir of ['ltr', 'rtl'] as const) await checkPlacement(page, layouts[2], dir, false);
    await setLayout(page, layouts[1]);
    await expect.poll(async () => Math.round((await page.getByTestId('player-bar-facts').boundingBox())!.width)).toBe(308);
  } finally {
    await restore();
  }
});
