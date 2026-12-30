import { expect } from 'e2e';
import type { Locator } from 'playwright-core';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { waitForVideoReady } from './player-ready';
import { signInMockViewer } from './sign-in';

// A descendant can override inherited visibility. Check ancestor opacity as well.
const paints = (locator: Locator) => locator.evaluateAll(elements => elements.some(element => {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.opacity === '0' || style.display === 'none') return false;
  }
  return getComputedStyle(element).visibility === 'visible';
}));

describe('Sports deterministic release gate', () => {
  test('opening Sports paints a shelf while its screen document is pending', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const delay = (screenDocumentDelayMs: number) => browser.evaluate(async screenDocumentDelayMs => {
      const response = await fetch('/__admin/faults', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ screenDocumentDelayMs }),
      });
      return response.status;
    }, screenDocumentDelayMs);
    expect(await delay(15_000)).toBe(200);
    try {
      await screen.getByRole('link', 'Sports', { exact: true }).press('Enter');
      await expect(screen.getByTestId('screen-document-loading')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('sports-screen-sports')).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByTestId('screen-document-loading')).toHaveCount(0);
    } finally {
      expect(await delay(0)).toBe(200);
    }
  });

  test('leaving a live preview keeps guide artwork off Sports and its controls clickable', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1891, height: 950 });
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const setArtwork = (guideProgrammeArtwork: boolean) => browser.evaluate(async guideProgrammeArtwork => {
      const response = await fetch('/__admin/faults', { method: 'POST',
        // Anchor the guide half an hour back so channel-1 is on air whatever the wall clock says.
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ guideProgrammeArtwork,
          guideMidnightEpochMinute: guideProgrammeArtwork ? Math.floor(Date.now() / 60_000) - 30 : 0 }) });
      return (await response.json() as { guideProgrammeArtwork: boolean }).guideProgrammeArtwork;
    }, guideProgrammeArtwork);
    // Start the preview explicitly, then exercise the route change with motion enabled.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    try {
      expect(await setArtwork(true)).toBe(true);
      await app.open('/vela/live');
      await waitForLaunchDismissal(screen);
      const guide = page.getByTestId('section-live:live');
      // The timeline retains near-viewport cells with a zero-width clipped frame.
      const programme = guide.getByTestId(/^guide-programme-channel-1\|/).filter({ visible: true }).first();
      await programme.waitFor({ state: 'visible', timeout: 45_000 });
      await expect.poll(() => paints(programme)).toBe(true);
      await app.screenshot('live-guide-before-sports');
      await programme.focus();
      const artwork = guide.getByTestId('guide-programme-art').locator('img');
      await artwork.waitFor({ state: 'visible', timeout: 45_000 });
      await expect.poll(() => artwork.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      const picture = guide.getByTestId('live-preview-picture');
      await guide.getByRole('button', { name: 'Tune in to World News', exact: true }).click();
      await picture.waitFor({ state: 'visible', timeout: 45_000 });
      await picture.locator('canvas, video').first().waitFor({ state: 'attached' });
      const bounds = await picture.boundingBox();
      // The picture fills the tile inside its border, including behind the speaker.
      const interior = await guide.getByTestId('guide-tile-container').evaluate(el => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const left = parseFloat(style.borderLeftWidth);
        const right = parseFloat(style.borderRightWidth);
        const top = parseFloat(style.borderTopWidth);
        const bottom = parseFloat(style.borderBottomWidth);
        return { x: rect.x + left, y: rect.y + top, width: rect.width - left - right, height: rect.height - top - bottom };
      });
      expect(bounds).toEqual(interior);
      expect(bounds?.width).toBeGreaterThan(0);
      expect(await picture.evaluate(el => getComputedStyle(el).overflow)).toBe('hidden');

      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.getByRole('link', { name: 'Sports', exact: true }).click();
      for (const id of ['sports-hero-watch', 'sports-hero-multiview', 'sports-hero-details', 'sports-hide-scores']) {
        const button = page.getByTestId(id);
        await button.waitFor({ state: 'visible' });
        await button.click({ trial: true });
      }
      await expect.poll(() => paints(artwork)).toBe(false);
      await app.screenshot('sports-after-live-preview');

      await page.getByRole('link', { name: 'Live TV', exact: true }).click();
      await programme.waitFor({ state: 'visible', timeout: 45_000 });
      await expect.poll(() => paints(programme)).toBe(true);
      await programme.click({ trial: true });
      await app.screenshot('live-guide-after-sports');
    } finally {
      expect(await setArtwork(false)).toBe(false);
      await page.emulateMedia({ reducedMotion: 'reduce' });
    }
  });

  test('choosing a day keeps the rest of Sports in place and a failed day offers its own retry', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const failSchedule = (times: number) => browser.evaluate(async times => (await fetch('/__admin/screens', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ timeout: { source: 'schedule', times } }),
    })).status, times);
    await app.open('/vela/screen/sports');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const rows = [/^sports-live-sports:/, /^sports-team-/].map(id => page.getByTestId(id).first());
    for (const row of rows) await row.waitFor({ state: 'attached', timeout: 45_000 });
    const days = page.getByTestId(/^sports-day-\d{4}-\d{2}-\d{2}$/);
    // A mark on the element itself is lost when the section is built again.
    const mark = () => Promise.all(rows.map(row => row.evaluate(el => { (el as HTMLElement & { kept?: true }).kept = true; })));
    const kept = () => Promise.all(rows.map(row => row.evaluate(el => (el as HTMLElement & { kept?: true }).kept === true)));
    await mark();
    await days.nth(0).click();
    await expect.poll(async () => new URL(page.url()).searchParams.get('date')).toBeTruthy();
    await page.waitForTimeout(1000);
    expect(await kept()).toEqual([true, true]);
    try {
      expect(await failSchedule(10)).toBe(200);
      await days.nth(2).click();
      const retry = page.getByTestId('screen-retry');
      await retry.waitFor({ state: 'visible', timeout: 45_000 });
      expect(await retry.count()).toBe(1);
      expect(await kept()).toEqual([true, true]);
      await retry.scrollIntoViewIfNeeded();
      await app.screenshot('sports-failed-day');
      expect(await failSchedule(1)).toBe(200);
      await retry.click();
      await retry.waitFor({ state: 'detached', timeout: 45_000 });
    } finally {
      expect(await failSchedule(0)).toBe(200);
    }
  });

  test('mouse arrows page overflowing Sports rows', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await app.open('/vela/screen/sports');
    await expect(screen.getByTestId('sports-screen-sports')).toBeVisible({ timeout: 45_000 });
    const page = runningBrowserPage(new URL(await browser.url()).origin);

    for (const [name, width, itemId] of [
      ['live', 960, /^sports-live-sports:/],
      ['schedule', 960, /^sports-day-\d{4}-\d{2}-\d{2}-sports:/],
      ['dates', 520, /^sports-day-\d{4}-\d{2}-\d{2}$/],
    ] as const) {
      await browser.setViewport({ width, height: 900 });
      const items = page.getByTestId(itemId);
      const row = page.getByTestId('paged-row').filter({ has: items });
      const scroll = row.locator(':scope > :first-child');
      const next = row.getByTestId('row-page-next');
      const prev = row.getByTestId('row-page-prev');

      await row.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      expect(await next.count()).toBe(0);
      const initial = await scroll.evaluate(el => ({ x: el.scrollLeft, width: el.clientWidth, end: el.scrollWidth - el.clientWidth }));
      expect(initial.x).toBe(0);
      expect(initial.end).toBeGreaterThan(0);

      const visibleItems = () => row.evaluate((el, pattern) => {
        const viewport = el.firstElementChild!.getBoundingClientRect();
        return Array.from(el.querySelectorAll('[data-testid]')).flatMap(item => {
          const id = item.getAttribute('data-testid')!;
          if (!new RegExp(pattern).test(id)) return [];
          const card = item.getBoundingClientRect();
          return card.width > 0 && card.left >= viewport.left - 1 && card.right <= viewport.right + 1 ? [id] : [];
        });
      }, itemId.source);
      const before = await visibleItems();

      if (name === 'live') {
        await items.first().focus();
        for (let i = 0; i < before.length; i++) await page.keyboard.press('Tab');
        const focusedId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
        expect(focusedId).toBe(await items.nth(before.length).getAttribute('data-testid'));
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
        await expect.poll(visibleItems).toContain(focusedId);
        await scroll.evaluate(el => { el.scrollLeft = 0; });
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBe(0);
      }

      await row.hover();
      await expect.poll(() => next.isVisible()).toBe(true);
      expect(await prev.count()).toBe(0);
      await app.screenshot(`sports-${name}-hover`);
      await next.click();
      await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(initial.x);
      await expect.poll(async () => (await visibleItems()).some(id => !before.includes(id))).toBe(true);

      for (let step = 1; step < Math.ceil(initial.end / initial.width); step++) {
        await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(step * initial.width - 2);
        await next.click();
      }
      await expect.poll(() => scroll.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(1);
      await expect.poll(() => next.count()).toBe(0);
      expect(await prev.isVisible()).toBe(true);
      await prev.click();
      await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeLessThan(initial.end);
    }
  });

  test('the phone Sports landing link uses the section menu and can return Home', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 402, height: 874 });

    // The fully qualified landing address must enter the same shell as /screen/sports.
    await app.open('/vela/screen/sports/index?teamsLeague=nhl');
    await expect(screen.getByTestId('sports-screen-sports')).toBeVisible({ timeout: 45_000 });
    expect(await browser.evaluate(() => location.pathname)).toBe('/vela/screen/sports');
    expect(await browser.evaluate(() => new URLSearchParams(location.search).get('teamsLeague'))).toBe('nhl');
    const menu = screen.getByTestId('mobile-navigation');
    await expect(menu).toBeVisible();
    await expect(screen.getByTestId('profile-menu')).toBeVisible();

    await screen.getByTestId('sports-hero-details').tap();
    await expect(screen.getByTestId('sports-game')).toBeVisible({ timeout: 45_000 });
    const back = screen.getByTestId('detail-close');
    await expect(back).toBeVisible();
    await back.tap();
    await expect(back).toBeHidden();
    await expect(menu).toBeVisible();

    await menu.tap();
    const home = screen.getByRole('link', 'Home');
    await expect(home).toBeVisible();
    await home.tap();
    await expect(screen.getByTestId('section-home:home')).toBeVisible();
    expect(await browser.evaluate(() => location.pathname)).toBe('/vela/');
  });

  test('a plugin page and a title share the same detail frame and outside dismissal', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport({ width: 1440, height: 900 });
    await app.open('/vela/screen/sports');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const documentPath = '**/vela/v0/screens/sports/pages/game/document*';
    await page.route(documentPath, async route => {
      const source = await route.fetch();
      const document = await source.json();
      document.tree.children.unshift({
        type: 'box', label: 'Open fixture title', testId: 'fixture-title-from-plugin',
        press: { action: 'navigate', args: { route: 'title', id: 'title-1-1' } },
        style: { height: '44px', width: '160px' },
        children: [{ type: 'text', text: 'Open fixture title' }],
      });
      await route.fulfill({ response: source, json: document });
    });
    const modals = page.getByTestId('detail-modal');
    const modal = modals.last();
    const frame = modal.getByTestId('detail-route').getByTestId('detail-frame');
    const close = frame.getByTestId('detail-close');
    const geometry = async () => {
      await frame.waitFor({ state: 'visible' });
      await close.waitFor({ state: 'visible' });
      await expect.poll(() => frame.evaluate(element => [element, element.closest('[data-testid="detail-modal"]')!]
        .every(layer => getComputedStyle(layer).opacity === '1'))).toBe(true);
      return { frame: await frame.boundingBox(), close: await close.boundingBox() };
    };
    // Keep sampling the same link after the modal removes it from the accessibility tree.
    await expect(screen.getByTestId('sports-hero-details')).toBeVisible();
    const homeLink = page.getByRole('navigation').getByRole('link', { name: 'Home', exact: true });
    await homeLink.waitFor({ state: 'visible' });
    const homeBounds = (await homeLink.boundingBox())!;
    const x = Math.floor(homeBounds.x);
    const y = Math.floor(homeBounds.y);
    const clip = { x, y, width: Math.ceil(homeBounds.x + homeBounds.width) - x, height: Math.ceil(homeBounds.y + homeBounds.height) - y };
    const navPixels = async () => {
      const screenshot = await page.screenshot({ clip });
      return page.evaluate(async encoded => {
        const picture = new Image();
        picture.src = 'data:image/png;base64,' + encoded;
        await picture.decode();
        const canvas = document.createElement('canvas');
        canvas.width = picture.width;
        canvas.height = picture.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(picture, 0, 0);
        return Array.from(context.getImageData(0, 0, picture.width, picture.height).data);
      }, screenshot.toString('base64'));
    };
    const peak = (pixels: number[]) => Math.max(...pixels.filter((_, position) => position % 4 !== 3));
    // The section can be ready while WebKit is still painting the navigation after reload.
    let naked: number[] = [];
    await expect.poll(async () => {
      naked = await navPixels();
      return peak(naked);
    }).toBeGreaterThan(96);
    const dismissOutside = async (remaining: number) => {
      const bounds = await frame.boundingBox();
      expect(bounds?.x).toBeGreaterThan(2);
      await page.mouse.click(2, 450);
      await expect.poll(() => modals.count()).toBe(remaining);
    };

    await screen.getByTestId('sports-hero-details').tap();
    await expect(screen.getByTestId('sports-game')).toBeVisible({ timeout: 45_000 });
    const plugin = await geometry();
    expect(await frame.getByRole('button', { name: 'Close', exact: true }).count()).toBe(1);
    await page.mouse.click(plugin.frame!.x + 8, plugin.frame!.y + plugin.frame!.height / 2);
    expect(await modal.isVisible()).toBe(true);
    await app.screenshot('sports-detail-modal');
    const single = await navPixels();
    expect(peak(naked)).toBeGreaterThan(peak(single));
    await page.getByTestId('fixture-title-from-plugin').click();
    await expect(screen.getByTestId('detail-play')).toBeVisible({ timeout: 45_000 });
    expect(await geometry()).toEqual(plugin);
    await app.screenshot('title-detail-modal');
    // Chromium can round separate compositing layers by two levels.
    await expect.poll(async () => (await navPixels()).every((value, index) => Math.abs(value - single[index]!) <= 2)).toBe(true);
    await dismissOutside(1);
    await expect.poll(async () => (await navPixels()).every((value, index) => Math.abs(value - single[index]!) <= 2)).toBe(true);
    await dismissOutside(0);
    await expect(screen.getByTestId('sports-hero-details')).toBeVisible();
    await page.unroute(documentPath);
  });

  test('a game external link opens its authorized URL in a new tab', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const event = 'sports:sports:nfl-nyg-phi';
    const href = 'https://example.invalid/sports/' + encodeURIComponent(event);
    const origin = await browser.evaluate(() => location.origin);
    const page = runningBrowserPage(origin);
    const context = page.context();
    const setPlainLink = (plainGameLink: boolean) => browser.evaluate(async plainGameLink => {
      const response = await fetch('/__admin/sports', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plainGameLink }) });
      return (await response.json() as { plainGameLink: boolean }).plainGameLink;
    }, plainGameLink);
    await context.route(href, route => route.fulfill({ contentType: 'text/html', body: '<title>Game centre stub</title>' }));
    try {
      expect(await setPlainLink(true)).toBe(true);
      await app.open('/vela/screen/sports/game?event=' + encodeURIComponent('event:' + event));
      const link = screen.getByRole('button', 'Game centre');
      await expect(link).toBeVisible({ timeout: 45_000 });
      await expect(screen.getByRole('button', 'Box Score')).toBeHidden();
      const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 45_000 }), link.tap()]);
      try {
        await tab.waitForURL(href);
        expect(tab.url()).toBe(href);
        expect(await tab.title()).toBe('Game centre stub');
        await expect(screen.getByTestId('sports-game')).toBeVisible();
      } finally {
        await tab.close();
      }
    } finally {
      await context.unroute(href);
      expect(await setPlainLink(false)).toBe(false);
    }
  });

  test('the game header keeps Back clear of the venue and close-score badge', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const appearance = (defaultSkinId: string, force: boolean) =>
      page.request.post(new URL('/__admin/appearance', page.url()).href, { data: { defaultSkinId, force } });
    try {
      expect((await appearance('lounge', true)).status()).toBe(200);
      await app.open('/vela/screen/sports/game?event=event%3Asports%3Asports%3Anfl-nyg-phi');
      const meta = screen.getByTestId('sports-game-meta');
      await expect(meta).toHaveText('NFL · Lincoln Financial Field, Philadelphia');
      await expect(screen.getByTestId('sports-game-close-score')).toHaveText('Close game');
      const back = page.getByTestId('detail-back');
      await expect(screen.getByTestId('detail-back')).toBeVisible();
      await expect.poll(async () => {
        const [button, venue, badge] = await Promise.all([
          back.boundingBox(),
          page.getByTestId('sports-game-meta').boundingBox(),
          page.getByTestId('sports-game-close-score').boundingBox(),
        ]);
        return !!button && !!venue && !!badge && button.y + button.height <= Math.min(venue.y, badge.y)
          && venue.x + venue.width <= badge.x;
      }).toBe(true);
      await waitForLaunchDismissal(screen);
      await app.screenshot('sports-game-header-spacing');
      const before = await back.boundingBox();
      const bottom = page.getByTestId('sports-game').locator('[data-testid^="sports-table-"]').last();
      await bottom.scrollIntoViewIfNeeded();
      await expect.poll(async () => (await back.boundingBox())?.y).toBe(before?.y);
    } finally {
      expect((await appearance('cinematic', false)).status()).toBe(200);
    }
  });

  test('Tonight opens a game and its stream starts only once', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const tonight = screen.getByTestId('sports-tonight');
    await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 45_000 });
    await browser.mouse.move(720, 700);
    await expect.poll(async () => {
      if (await tonight.isVisible()) return true;
      await browser.mouse.wheel(0, 1_600);
      return false;
    }, { timeout: 45_000 }).toBe(true);
    await expect(tonight).toBeVisible({ timeout: 45_000 });
    await expect(screen.getByRole('heading', 'Tonight')).toBeVisible();

    await expect(screen.getByTestId(/^sports-tonight-/).first()).toBeVisible();

    await app.open('/vela/screen/sports');
    await expect(screen.getByTestId('sports-screen-sports')).toBeVisible({ timeout: 45_000 });
    await expect(screen.getByTestId('sports-hero')).toBeVisible();

    // The teams picker pins its default into history after the hero renders.
    await expect.poll(() => browser.evaluate(() => new URLSearchParams(location.search).get('teamsLeague'))).toBe('nfl');

    // The mock exercises the strict ref contract: game pages accept record refs,
    // while the index fixture's $key is deliberately a bare entity id.
    await app.open('/vela/screen/sports/game?event=event%3Asports%3Asports%3Anfl-nyg-phi');
    await expect(screen.getByTestId('sports-game')).toBeVisible({ timeout: 45_000 });
    await expect(screen.getByTestId('sports-game-centre')).toBeVisible();
    await expect(screen.getByTestId('sports-watch-row')).toBeVisible();
    await app.screenshot('sports-game-deep-link');

    let starts = 0;
    const playback = '**/vela/v0/playback';
    await browser.route(playback, route => {
      if (route.request.method === 'POST') starts += 1;
      return route.continue();
    });
    await screen.getByTestId('sports-watch-0').tap();
    await expect(screen.getByTestId('player-toggle')).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
    await browser.evaluate(() => new Promise<null>(resolve => setTimeout(() => resolve(null), 10_000)));
    expect(starts).toBe(1);
    await screen.getByTestId('watch-stage').tap();
    await expect(screen.getByTestId('player-failure-close')).toBeHidden();
    await screen.getByTestId('player-close').tap();
    await expect(screen.getByTestId('sports-game')).toBeVisible({ timeout: 45_000 });
    await browser.unroute(playback);
  });
});

describe('Sports catch-up release gate', () => {
  test('Watch from start shows only scores available at the picture time', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const setFixture = (enabled: boolean) => browser.evaluate(async catchUpFixture => {
      const reply = await fetch('/__admin/faults', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ catchUpFixture }) });
      return (await reply.json() as { catchUpFixture: boolean }).catchUpFixture;
    }, enabled);
    expect(await setFixture(true)).toBe(true);
    const scoreBug = screen.getByTestId('player-score-bug');
    const start = screen.getByTestId('sports-watch-from-start');
    const stage = screen.getByTestId('player-stage-input');
    const close = screen.getByTestId('player-close');
    const toggle = screen.getByTestId('player-toggle');
    const closeWatch = async () => {
      if (!await stage.isVisible()) return;
      if (await toggle.getAttribute('aria-label') === 'Pause') {
        await stage.press('k');
        await expect(toggle).toHaveAttribute('aria-label', 'Play');
      }
      await close.tap();
      await expect(stage).toBeHidden();
    };
    try {
      for (const [event, channel] of [
        ['nfl-nyg-phi', 'channel-7'], ['nhl-tor-mtl', 'channel-29'], ['nba-gsw-lal', 'channel-56'],
      ] as const) {
        await app.open('/vela/screen/sports/game?event=' + encodeURIComponent('event:sports:sports:' + event));
        await expect(start).toBeVisible({ timeout: 45_000 });
        await app.screenshot('sports-watch-from-start-' + event);
        await start.tap();
        await expect(screen.getByTestId('player-live-timeline')).toBeVisible({ timeout: 45_000 });
        const request = await browser.evaluate(async () => (await fetch('/__e2e/last-playback')).json()) as {
          kind: string; channelId: string; from: string; programmeId: string;
        };
        expect(request).toMatchObject({ kind: 'channel', channelId: channel, from: 'start' });
        expect(request.programmeId).toMatch(/^catchup:/);
        await expect(scoreBug).toBeVisible({ timeout: 45_000 });
        if (event === 'nfl-nyg-phi') {
          await expect(scoreBug.getByText(/^17$/)).toBeVisible();
          await expect(scoreBug.getByText(/^24$/)).toBeVisible();
          await expect(scoreBug.getByText(/^27$/)).toBeHidden();
        } else {
          await expect(screen.getByTestId('player-scores-hidden')).toHaveText('Scores hidden while behind live');
          await expect(screen.getByTestId('score-bug-reveal')).toBeHidden();
          if (event === 'nba-gsw-lal') {
            await expect(scoreBug.getByText('P3 · 5:46')).toBeVisible();
            await expect(scoreBug.getByText(/^0$|^66$|^88$/)).toBeHidden();
          }
        }
        await waitForVideoReady(browser, screen);
        await expect(toggle).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
        await stage.press('k');
        await expect(toggle).toHaveAttribute('aria-label', 'Play');
        await app.screenshot('sports-score-' + event);
        await closeWatch();
        await expect(start).toBeVisible({ timeout: 45_000 });
      }
    } finally {
      try { await closeWatch(); }
      finally { expect(await setFixture(false)).toBe(false); }
    }
  });
});
