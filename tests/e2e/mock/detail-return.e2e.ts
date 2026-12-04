import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { Locator } from 'playwright';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

const cases = [
  { name: 'Calendar', path: '/vela/calendar', opener: 'calendar-event-release:episode-1-3' },
  { name: 'the TV library grid', path: '/vela/library/shows', opener: 'title-show-meridian' },
  { name: 'Search', path: '/vela/search?q=Meridian%20Station', opener: 'title-show-meridian' },
  { name: 'the Live TV guide', path: '/vela/live', opener: 'guide-series-detail' },
  { name: 'a Sports plugin page', path: '/vela/screen/sports/detail-return', opener: 'sports-series-detail' },
] as const;

function scrollPosition(opener: Locator) {
  return opener.evaluate(element => {
    const positions: [number, number][] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      if (/(auto|scroll)/.test(overflowX) || /(auto|scroll)/.test(overflowY)) positions.push([parent.scrollLeft, parent.scrollTop]);
    }
    return positions;
  });
}

function guideTimeline(guide: Locator, advance = false) {
  return guide.evaluate((section, advance) => {
    const timeline = Array.from(section.querySelectorAll<HTMLElement>('div'))
      .filter(node => /auto|scroll/.test(getComputedStyle(node).overflowX))
      .sort((a, b) => (b.scrollWidth - b.clientWidth) - (a.scrollWidth - a.clientWidth))[0];
    if (!timeline || timeline.scrollWidth <= timeline.clientWidth) throw new Error('The guide timeline must be scrollable');
    if (advance) timeline.scrollLeft += 120;
    return timeline.scrollLeft;
  }, advance);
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
    if (live) await skin('detail-return-live', true);
    try {
      if (origin.name === 'Calendar') await screen.getByRole('link', 'Calendar').tap();
      else await app.open(origin.path);
      if (origin.name === 'the TV library grid') await screen.getByRole('tab', 'Library').first().tap();
      const opener = page.getByTestId(origin.opener).filter({ visible: true }).first();
      await opener.scrollIntoViewIfNeeded();
      await opener.focus();
      const guide = page.getByTestId('section-live:live');
      const timeline = live ? await guideTimeline(guide, true) : undefined;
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
      await expect.poll(locationPath).toMatch(/^\/vela\/watch\/episode-2-1(?:\?|$)/);

      await screen.getByTestId('player-failure-close').tap();
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/season-meridian-2(?:\?|$)/);
      await expect.poll(() => episode.evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(locationPath).toMatch(/^\/vela\/title\/show-meridian(?:\?|$)/);
      await expect.poll(() => season.evaluate(node => node === document.activeElement)).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(locationPath).toBe(address);
      await expect.poll(() => opener.evaluate(node => node === document.activeElement)).toBe(true);
      await expect.poll(() => scrollPosition(opener)).toEqual(scroll);
      if (timeline !== undefined) await expect.poll(() => guideTimeline(guide)).toBe(timeline);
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
