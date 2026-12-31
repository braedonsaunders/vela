import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { signInMockViewer } from './sign-in';

const cases = [
  { name: 'Calendar', path: '/vela/calendar', opener: 'calendar-event-release:episode-1-3' },
  { name: 'the TV library grid', path: '/vela/library/shows', opener: 'title-show-meridian' },
  { name: 'Search', path: '/vela/search?q=Meridian%20Station', opener: 'title-show-meridian' },
  { name: 'the Live TV guide', path: '/vela/live', opener: 'guide-series-detail' },
  { name: 'a Sports plugin page', path: '/vela/screen/sports/detail-return', opener: 'sports-series-detail' },
] as const;

type BrowserLocator = ReturnType<ReturnType<typeof runningBrowserPage>['locator']>;

function scrollPosition(opener: BrowserLocator) {
  return opener.evaluate(element => {
    const positions: [number, number][] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      if (/(auto|scroll)/.test(overflowX) || /(auto|scroll)/.test(overflowY)) positions.push([parent.scrollLeft, parent.scrollTop]);
    }
    return positions;
  });
}

function guideScrollPosition(guide: BrowserLocator) {
  return guide.evaluate(section => {
    const canvasScroll = section.querySelector<HTMLElement>('.vela-guide-canvas-scroll');
    const timeline = canvasScroll ?? Array.from(section.querySelectorAll('div')).find(node =>
      node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX));
    const rows = canvasScroll ?? Array.from(timeline?.querySelectorAll('div') ?? []).find(node =>
      node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY));
    if (!timeline || !rows) return null;
    return [timeline.scrollLeft, rows.scrollTop] as const;
  });
}

for (const origin of cases) {
  test('nested title, season and episode return to ' + origin.name, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(await browser.evaluate(() => location.origin));
    // Playback is only another detail entry here. Refuse the start so this test never alters watch progress.
    await page.route('**/vela/v0/playback', route => route.request().method() !== 'POST' ? route.fallback() : route.fulfill({
      status: 409,
      json: { error: { class: 'source', code: 'not_available', message: 'Fixture has no source', retry: { allowed: false } } },
    }));
    const locationPath = () => browser.evaluate(() => location.pathname + location.search);
    const skin = async (defaultSkinId: string, force: boolean) => {
      const response = await page.request.post(new URL('/__admin/appearance', page.url()).href, { data: { defaultSkinId, force } });
      expect(response.status()).toBe(200);
    };
    const live = origin.name === 'the Live TV guide';
    if (live) {
      await skin('detail-return-live', true);
      await browser.setViewport({ width: 1440, height: 600 });
      // Start away from midnight. At the day boundary the guide can prepend
      // yesterday after its first paint, rebasing the timeline's pixel offset.
      await page.clock.setFixedTime(await page.evaluate(() => new Date().setHours(12, 0, 0, 0)));
    }
    try {
      if (origin.name === 'Calendar') await screen.getByRole('link', 'Calendar').tap();
      else await app.open(origin.path);
      if (origin.name === 'the TV library grid') await screen.getByRole('tab', 'Library').first().tap();
      const opener = page.getByTestId(origin.opener).filter({ visible: true }).first();
      await opener.scrollIntoViewIfNeeded();
      await waitForLaunchDismissal(screen);
      await opener.focus();
      const guide = page.getByLabel('Programme guide. Use arrow keys to move and Enter to watch.', { exact: true });
      let guideScroll: Awaited<ReturnType<typeof guideScrollPosition>> = null;
      if (live) {
        // The shell opener can be visible before the guide has landed at noon.
        await expect.poll(async () => (await guideScrollPosition(guide))?.[0] ?? 0).toBeGreaterThan(0);
        // Its first page of channels can still be on the way, with nothing yet to scroll down to.
        await expect.poll(() => guide.evaluate(section => [section.querySelector('.vela-guide-canvas-scroll'), ...section.querySelectorAll('div')]
          .some(node => !!node && node.scrollHeight > node.clientHeight + 120 && /auto|scroll/.test(getComputedStyle(node).overflowY)))).toBe(true);
        const before = (await guideScrollPosition(guide))!;
        const box = (await guide.boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.65);
        await page.mouse.wheel(120, 120);
        await expect.poll(async () => (await guideScrollPosition(guide))?.[0]).toBe(before[0] + 120);
        await expect.poll(async () => (await guideScrollPosition(guide))?.[1] ?? 0).toBeGreaterThan(before[1]);
        // The canvas parks its programme buttons until it has committed the native wheel offset.
        const canvas = guide.locator('.vela-guide-canvas-scroll');
        if (await canvas.count()) {
          await canvas.locator('button[data-testid^="guide-programme-"][tabindex="0"]').first().waitFor({ state: 'visible' });
        }
        guideScroll = await guideScrollPosition(guide);
      }
      const address = await locationPath();
      const scroll = await scrollPosition(opener);
      if (origin.name === 'a Sports plugin page') expect(scroll.some(([, y]) => y > 0)).toBe(true);
      await opener.press('Enter');
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/show-meridian(?:\?|$)/);

      const season = page.getByTestId('season-season-meridian-2').filter({ visible: true });
      await season.scrollIntoViewIfNeeded();
      await season.focus();
      await season.press('Enter');
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/season-meridian-2(?:\?|$)/);
      const episode = page.getByTestId('episode-episode-2-1').filter({ visible: true });
      await episode.scrollIntoViewIfNeeded();
      await episode.focus();
      await episode.press('Enter');
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/episode-2-1(?:\?|$)/);
      await page.keyboard.press('Escape');
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/season-meridian-2(?:\?|$)/);
      await expect.poll(() => episode.evaluate(node => node === document.activeElement)).toBe(true);

      const playEpisode = page.getByTestId('play-episode-episode-2-1').filter({ visible: true });
      await playEpisode.focus();
      await playEpisode.press('Enter');
      await expect.poll(locationPath).toMatch(/^\/vela\/watch\/episode-2-1(?:\?|$)/);

      await screen.getByTestId('player-failure-close').tap();
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/season-meridian-2(?:\?|$)/);
      await expect.poll(() => playEpisode.evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/show-meridian(?:\?|$)/);
      await expect.poll(() => season.evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(locationPath).toBe(address);
      await expect.poll(() => opener.evaluate(node => node === document.activeElement)).toBe(true);
      await expect.poll(() => scrollPosition(opener)).toEqual(scroll);
      if (guideScroll) await expect.poll(() => guideScrollPosition(guide)).toEqual(guideScroll);
    } finally {
      if (live) await skin('cinematic', false);
    }
  });
}

test('a direct title link without a previous route closes to its library', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await app.open('/vela/title/show-meridian?library=shows');
  await expect(screen.getByTestId('detail-close')).toBeVisible();
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  await page.keyboard.press('Escape');
  await expect.poll(() => browser.evaluate(() => location.pathname)).toBe('/vela/library/shows');
});
