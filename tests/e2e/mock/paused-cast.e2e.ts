import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, type Browser } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { TitleDetail } from '@vela/protocol';
import { runningBrowserPage } from '../muted-browser';
import { waitForVideoPlayback, videoState } from './player-ready';
import { choiceIn, leaveSettings, openSettings } from './settings-controls';
import { signInMockViewer } from './sign-in';

const film = 'title-1-1';
const castTab = 'player-paused-tab-cast';
// The paused overlay has one row above the timeline: Info shows first and Cast is one of its tabs.
const ONE_ROW = 72;
const setting = 'Show cast when paused';
type SidecarFixture = { enabled: boolean; selected: boolean; pathId: string; versionSwitch: boolean; windowed: boolean };

async function restoreWatchState(browser: Browser, ids: string[]) {
  const before = await browser.evaluate(async titles => Promise.all(titles.map(async id => {
    const response = await fetch('/__admin/download-watch/' + id);
    if (!response.ok) throw new Error('Reading mock watch state failed');
    return response.json();
  })), ids);
  return async () => {
    const statuses = await browser.evaluate(async ({ ids, before }) => Promise.all(ids.map(async (id, index) =>
      (await fetch('/__admin/download-watch/' + id, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(before[index]),
      })).status)), { ids, before });
    expect(statuses).toEqual(ids.map(() => 200));
  };
}

for (const layout of [
  { name: 'ten-foot', width: 1920, height: 1080 },
  { name: 'tablet', width: 810, height: 600 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`scrub bubble clears paused cast on ${layout.name}`, async ({ app, browser, screen }) => {
    if (layout.name === 'ten-foot') {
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
    const restore = await restoreWatchState(browser, [film]);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.setViewportSize({ width: layout.width, height: layout.height });
    // Overflowing cards exercise the full-width, scrolling rail.
    await page.route(url => url.pathname === '/vela/v0/titles/' + film, async route => {
      const response = await route.fetch();
      const title: TitleDetail = await response.json();
      await route.fulfill({ response, json: {
        ...title,
        cast: [...title.cast, ...Array.from({ length: 12 }, (_, index) => ({
          name: `Fixture Actor ${index + 1}`,
          role: 'Crew',
        }))],
      } });
    });
    try {
      await app.open('/vela/watch/' + film + '?positionSeconds=20');
      await waitForVideoPlayback(browser, screen);
      await screen.getByTestId('player-toggle').press('Enter');
      if (layout.name === 'ten-foot') {
        // Ten-foot rows carry one tab toggle: Select steps Info → … → Cast.
        const toggle = page.getByTestId('player-paused-tab-toggle');
        for (let i = 0; i < 4 && !await page.getByTestId('player-paused-cast').isVisible(); i++) await toggle.click();
      } else {
        await page.getByTestId(castTab).click();
      }
      const strip = page.getByTestId('player-paused-cast');
      const bubble = page.getByTestId('player-scrub-bubble');
      const slider = page.getByTestId('player-scrub');
      await strip.waitFor();
      await expect.poll(() => strip.evaluate(element => {
        const scroller = element.querySelector('[aria-label]');
        return !!scroller && scroller.scrollWidth > scroller.clientWidth;
      })).toBe(true);
      await expect.poll(async () => (await videoState(browser)).paused).toBe(true);
      await slider.focus();
      expect(await slider.evaluate(element => document.activeElement === element)).toBe(true);
      const track = (await slider.boundingBox())!;
      const results = [];
      await page.mouse.move(track.x + 2, track.y + track.height / 2);
      await page.mouse.down();
      try {
        for (const fraction of [0.02, 0.5, 0.98]) {
          await page.mouse.move(track.x + track.width * fraction, track.y + track.height / 2);
          await bubble.waitFor();
          // The strip lifts and gains its backing a frame after the bubble appears: probe the settled layout.
          const probe = () => bubble.evaluate((element, { fraction, track }) => {
            const box = element.getBoundingClientRect();
            const strip = document.querySelector('[data-testid="player-paused-row"]');
            const cast = strip?.getBoundingClientRect();
            const backing = strip && getComputedStyle(strip);
            // The preview lets pointer events pass through. Make it hit-testable only for this probe.
            const bubble = element as HTMLElement;
            const pointerEvents = bubble.style.pointerEvents;
            bubble.style.setProperty('pointer-events', 'auto', 'important');
            try {
              const fractions = [[0.5, 0.5], [0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]];
              const target = track.x + track.width * fraction;
              const left = Math.min(track.x + track.width - box.width, Math.max(track.x, target - box.width / 2));
              return {
                atTarget: Math.abs(box.left - left) <= 2,
                inViewport: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
                onTop: fractions.every(([x, y]) => bubble.contains(document.elementFromPoint(
                  box.left + box.width * x, box.top + box.height * y,
                ))),
                belowCast: !!cast && cast.height > 0 && cast.bottom <= box.top,
                hasBacking: backing?.backgroundColor === 'rgba(16, 19, 24, 0.82)'
                  && backing.borderTopWidth === '1px' && backing.backdropFilter === 'blur(16px)'
                  && parseFloat(backing.borderTopLeftRadius) > 0,
              };
            } finally {
              bubble.style.pointerEvents = pointerEvents;
            }
          }, { fraction, track });
          const settled = { atTarget: true, inViewport: true, onTop: true, belowCast: true, hasBacking: true };
          await expect.poll(probe, { timeout: 45_000 }).toEqual(settled);
          await app.screenshot(`scrub-${layout.name}-${fraction}`);
          // WebKit can re-run the layout pass while the screenshot is taken: read the settled state again.
          await expect.poll(probe, { timeout: 45_000 }).toEqual(settled);
          results.push(await probe());
        }
      } finally {
        await page.mouse.up();
      }
      expect(results).toEqual(Array.from({ length: 3 }, () => ({
        atTarget: true, inViewport: true, onTop: true, belowCast: true, hasBacking: true,
      })));
    } finally {
      await app.open('/vela/');
      await restore();
    }
  });
}

test('paused film cast lays out above the scrubber, opens a person, and obeys the saved Playback choice', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restore = await restoreWatchState(browser, [film]);
  const strip = screen.getByTestId('player-paused-cast');
  const toggle = screen.getByTestId('player-toggle');
  const watch = '/vela/watch/' + film + '?positionSeconds=20';
  const sidecar = (value: Partial<SidecarFixture> | null) => browser.evaluate(async settings => {
    const response = await fetch('/__admin/sidecar', settings ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
    } : undefined);
    if (!response.ok) throw new Error('Setting the mock caption fixture failed');
    return response.json() as Promise<SidecarFixture>;
  }, value);
  const previousSidecar = await sidecar(null);
  try {
    await sidecar({ enabled: true, selected: true });
    await app.open(watch);
    await waitForVideoPlayback(browser, screen);
    await expect(strip).toBeHidden();
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    await toggle.press('Enter');
    const info = screen.getByTestId('player-paused-info');
    const times = screen.getByTestId('player-timeline-times');
    await expect(info).toBeVisible();
    await expect.poll(() => browser.evaluate(() => {
      const panel = document.querySelector('[data-testid="player-paused-info"]');
      const tabs = panel?.querySelector('[role="tablist"]');
      return !!tabs && Math.abs(panel!.getBoundingClientRect().width - tabs.getBoundingClientRect().width) <= 1;
    })).toBe(true);
    await expect(info.getByTestId('player-timeline-ends-at')).toHaveCount(0);
    await expect(times.getByTestId('player-timeline-ends-at')).toHaveText(/^Ends at \d{1,2}:\d{2}(?:\s*[AP]M)? ·$/i);
    await expect(strip).toBeHidden();
    await screen.getByTestId(castTab).tap();
    await expect(screen.getByTestId('player-paused-info')).toBeHidden();
    await expect(strip.getByText('Commander', { exact: true })).toBeVisible();
    await expect(strip.getByTestId('player-cast-photo')).toBeVisible();
    await expect(strip.getByTestId('player-cast-initials')).toHaveText('IC');
    await expect(strip.getByText('Radio operator', { exact: true })).toBeVisible();

    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const viewports = [
      { width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1024, height: 640 },
      { width: 844, height: 390 }, { width: 810, height: 600 }, { width: 760, height: 360 }, { width: 640, height: 320 },
      { width: 390, height: 844 }, { width: 320, height: 568 },
    ];
    for (const viewport of viewports) {
      await browser.setViewport(viewport);
      await expect.poll(() => page.getByTestId('player-paused-row').evaluate((element, oneRow) => {
        const row = element.getBoundingClientRect();
        const cast = document.querySelector('[data-testid="player-paused-cast"]')?.getBoundingClientRect();
        const scrub = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
        const close = document.querySelector('[data-testid="player-close"]')?.getBoundingClientRect();
        return !!scrub && !!close && !!cast && row.height > 0 && row.height <= oneRow && row.top >= close.bottom
          && row.bottom <= scrub.top && row.left >= 0 && row.right <= innerWidth
          && cast.top >= row.top - 1 && cast.bottom <= row.bottom + 1;
      }, ONE_ROW), { message: `One paused row at ${viewport.width}×${viewport.height}` }).toBe(true);
      if (viewport.width === 1920) {
        await expect.poll(() => page.getByTestId('player-paused-row').evaluate(element => {
          const cards = element.querySelectorAll('[data-testid^="player-paused-cast-card-"]');
          if (cards.length !== 2) return Infinity;
          const lastCard = cards[1];
          const inset = parseFloat(getComputedStyle(lastCard.parentElement!).paddingRight)
            + parseFloat(getComputedStyle(element).borderRightWidth);
          return Math.abs(element.getBoundingClientRect().right - lastCard.getBoundingClientRect().right - inset);
        }), { message: 'The 1920×1080 shell ends at the second cast card plus its inset' }).toBeLessThanOrEqual(24);
      }
      await expect.poll(() => page.getByTestId('player-paused-row').evaluate(element => {
        const stage = element.closest('[data-testid="watch-stage"]');
        const canvas = [...stage!.querySelectorAll('*')].map(node =>
          node.shadowRoot?.querySelector<HTMLCanvasElement>('[data-vela-subtitle]')).find(Boolean);
        const data = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
        if (!canvas || !data) return 'missing';
        for (let i = data.length - 1; i >= 0; i -= 4) {
          if (!data[i]) continue;
          const y = Math.floor(i / (4 * canvas.width)) / canvas.height;
          const bounds = canvas.getBoundingClientRect();
          return bounds.top + y * bounds.height < element.getBoundingClientRect().top ? 'above' : 'overlap';
        }
        return 'empty';
      }), { message: `Caption clearance at ${viewport.width}×${viewport.height}` }).toBe('above');
      if ([1920, 640, 390].includes(viewport.width)) {
        await app.screenshot(`paused-cast-${viewport.width}x${viewport.height}`);
      }
    }

    const credit = page.getByRole('button', { name: 'Mara Vale, Commander', exact: true });
    await page.getByTestId('player-toggle').focus();
    // The cast comes after the transport in tab order, and Shift+Tab returns to it.
    for (let i = 0; i < 30 && !await credit.evaluate(el => el === document.activeElement); i++) {
      await page.keyboard.press('Tab');
    }
    await expect.poll(() => credit.evaluate(el => el === document.activeElement)).toBe(true);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => credit.evaluate(el => el === document.activeElement)).toBe(false);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await screen.getByTestId('detail-close').tap();
    await expect(strip).toBeVisible();
    expect((await videoState(browser)).paused).toBe(true);
    if (page.context().browser()?.browserType().name() === 'chromium') {
      const input = await page.context().newCDPSession(page);
      try {
        await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        const box = (await credit.boundingBox())!;
        await input.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
        });
        await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } finally {
        await input.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await input.detach();
      }
    } else {
      await credit.click();
    }
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await screen.getByTestId('detail-close').tap();
    await expect(strip).toBeVisible();
    await toggle.press('Enter');
    await expect(strip).toBeHidden();

    await app.open('/vela/');
    await browser.setViewport({ width: 1200, height: 800 });
    await openSettings(screen);
    await expect(choiceIn(screen, setting, 'On')).toHaveAttribute('aria-checked', 'true');
    await choiceIn(screen, setting, 'Off').tap();
    await expect(choiceIn(screen, setting, 'Off')).toHaveAttribute('aria-checked', 'true');
    await leaveSettings(screen);
    await browser.reload();
    await app.open(watch);
    await waitForVideoPlayback(browser, screen);
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await expect(screen.getByTestId('player-paused-info')).toBeVisible();
    await expect(screen.getByTestId(castTab)).toHaveCount(0);
    await expect(strip).toBeHidden();
  } finally {
    await app.open('/vela/');
    await sidecar(previousSidecar);
    await restore();
  }
});

test('an episode uses its billing, falls back to the show, and an empty film has no strip', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const ids = ['episode-1-3', 'episode-1-4', 'title-1-2'];
  const restore = await restoreWatchState(browser, ids);
  const strip = screen.getByTestId('player-paused-cast');
  const toggle = screen.getByTestId('player-toggle');
  try {
    for (const [index, id] of ids.entries()) {
      await app.open(`/vela/watch/${id}?positionSeconds=20`);
      await waitForVideoPlayback(browser, screen);
      expect(await browser.evaluate(() => document.querySelector('[data-testid="player-toggle"]')?.closest('[inert]') === null)).toBe(true);
      await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      await expect(screen.getByTestId('vela-launch')).toHaveCount(0);
      if (index === 0) {
        await screen.getByTestId(castTab).tap();
        await expect(strip.getByText('Nora Pike', { exact: true })).toBeVisible();
        expect(await browser.evaluate(oneRow => {
          const row = document.querySelector('[data-testid="player-paused-row"]')?.getBoundingClientRect();
          const cast = document.querySelector('[data-testid="player-paused-cast"]')?.getBoundingClientRect();
          const scrub = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
          return !!row && !!cast && !!scrub && cast.width > 0 && row.height <= oneRow && row.bottom <= scrub.top
            && cast.top >= row.top - 1 && cast.bottom <= row.bottom + 1;
        }, ONE_ROW)).toBe(true);
        await app.screenshot('paused-episode-cast');
      } else if (index === 1) {
        await screen.getByTestId(castTab).tap();
        await expect(strip.getByText('Jules Fox', { exact: true })).toBeVisible();
      } else {
        await expect(screen.getByTestId(castTab)).toHaveCount(0);
        await expect(strip).toBeHidden();
      }
      await screen.getByTestId('player-close').tap();
    }
  } finally {
    await app.open('/vela/');
    await restore();
  }
});

test('Back from a server trailer opened through paused cast restores the film', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const restore = await restoreWatchState(browser, [film]);
  const toggle = screen.getByTestId('player-toggle');
  const strip = screen.getByTestId('player-paused-cast');
  const route = async () => new URL(await browser.url()).pathname;
  const closeDetails = screen.getByTestId('detail-close').last();
  try {
    await app.open('/vela/watch/' + film + '?positionSeconds=20');
    await waitForVideoPlayback(browser, screen);
    await toggle.press('Enter');
    await screen.getByTestId(castTab).tap();
    await expect(strip.getByText('Mara Vale', { exact: true })).toBeVisible();
    const pausedAt = (await videoState(browser)).position;

    await strip.getByRole('button', 'Mara Vale, Commander', { exact: true }).tap();
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await screen.getByTestId('title-title-1-1').tap();
    await expect(screen.getByRole('heading', 'The Last Observatory', { exact: true })).toBeVisible();
    await screen.getByTestId('detail-trailer').tap();
    await expect.poll(route).toBe('/vela/watch/extra-observatory-preview');
    await expect.poll(async () => (await videoState(browser)).hasFrame, { timeout: 45_000 }).toBe(true);
    const trailer = screen.getByTestId('watch-stage').last();
    await app.screenshot('paused-cast-server-trailer');

    await trailer.getByTestId('player-close').tap();
    await expect.poll(route).toBe('/vela/title/' + film);
    await expect(screen.getByRole('heading', 'The Last Observatory', { exact: true })).toBeVisible();
    await closeDetails.tap();
    await expect.poll(route).toBe('/vela/person');
    await expect(screen.getByRole('heading', 'Mara Vale', { exact: true })).toBeVisible();
    await closeDetails.tap();
    await expect.poll(route).toBe('/vela/watch/' + film);
    // The film returns as a fresh session: its paused row starts on Info and Cast is one tap away.
    await expect(screen.getByTestId('player-paused-info')).toBeVisible({ timeout: 45_000 });
    await screen.getByTestId(castTab).tap();
    await expect(strip.getByText('Mara Vale', { exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-label', 'Play');
    await expect(toggle).toBeEnabled();
    expect(Math.abs((await videoState(browser)).position - pausedAt)).toBeLessThan(1);
    await app.screenshot('paused-cast-film-restored');

    await toggle.press('Enter');
    await expect.poll(async () => (await videoState(browser)).position).toBeGreaterThan(pausedAt);
    await screen.getByTestId('player-close').tap();
  } finally {
    await app.open('/vela/');
    await restore();
  }
});

test('the paused overlay keeps one row above the timeline whichever tab is shown', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const episode = 'episode-1-2';
  const restore = await restoreWatchState(browser, [episode]);
  const toggle = screen.getByTestId('player-toggle');
  const panels = ['player-paused-info', 'player-paused-chapters', 'player-paused-play-queue', 'player-paused-cast'];
  const tabs = ['info', 'chapters', 'play-queue', 'cast'];
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      await browser.setViewport(viewport);
      await app.open(`/vela/watch/${episode}?positionSeconds=20`);
      await waitForVideoPlayback(browser, screen);
      await toggle.press('Enter');
      await expect(toggle).toHaveAttribute('aria-label', 'Play');
      const tabsLeft = () => browser.evaluate(() =>
        document.querySelector('[role="tablist"]')?.getBoundingClientRect().left ?? 0);
      await expect.poll(tabsLeft).toBeGreaterThan(0);
      const initialTabsLeft = await tabsLeft();
      for (const [index, tab] of tabs.entries()) {
        await screen.getByTestId(`player-paused-tab-${tab}`).tap();
        await expect(screen.getByTestId(panels[index])).toBeVisible();
        const layout = await browser.evaluate(ids => {
          const row = document.querySelector('[data-testid="player-paused-row"]')?.getBoundingClientRect();
          const scrub = document.querySelector('[data-testid="player-scrub"]')?.getBoundingClientRect();
          const visible = ids.filter(id => {
            const box = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
            return !!box && box.width > 0 && box.height > 0;
          });
          return { visible, height: row?.height ?? 0, aboveScrub: !!row && !!scrub && row.bottom <= scrub.top };
        }, panels);
        expect(layout.visible).toEqual([panels[index]]);
        expect(await tabsLeft()).toBe(initialTabsLeft);
        expect(layout.height).toBeGreaterThan(0);
        expect(layout.height).toBeLessThanOrEqual(ONE_ROW);
        expect(layout.aboveScrub).toBe(true);
        if (tab === 'info') await app.screenshot(`paused-info-${viewport.width}`);
      }
      if (viewport.width === 390) {
        await browser.setViewport({ width: 320, height: 844 });
        await expect(screen.getByTestId('player-timeline-remaining')).toBeVisible();
        await expect.poll(() => browser.evaluate(() => {
          const box = (id: string) => document.querySelector(`[data-testid="player-timeline-${id}"]`)?.getBoundingClientRect();
          const elapsed = box('elapsed');
          const remaining = box('remaining');
          const endsAt = box('ends-at');
          return !!elapsed && !!remaining && elapsed.left >= 0 && remaining.right <= window.innerWidth
            && elapsed.right <= remaining.left
            && (!endsAt || (elapsed.right <= endsAt.left && endsAt.right <= remaining.left));
        })).toBe(true);
      }
      await screen.getByTestId('player-close').tap();
    }
  } finally {
    await app.open('/vela/');
    await restore();
  }
});
