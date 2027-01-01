import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

for (const source of ['Search', 'Search context menu', 'Home', 'Person'] as const) {
  test(source + ' retains its state through playback', async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    const path = () => new URL(page.url()).pathname;
    // Enter the actual player route without changing watch state.
    await page.route('**/vela/v0/playback', route => route.request().method() !== 'POST' ? route.fallback() : route.fulfill({
      status: 409,
      json: { error: { class: 'source', code: 'not_available', message: 'Fixture has no source', retry: { allowed: false } } },
    }));

    const field = screen.getByRole('textbox', 'Search your library', { exact: true });
    const query = 'The Last Observatory';
    const results = page.getByRole('heading', { name: 'Results for “The Last Observatory”', exact: true });
    const result = page.getByTestId('title-title-1-1').filter({ visible: true }).first();
    const setSkin = async (defaultSkinId: string, force: boolean) => {
      const response = await page.request.post(new URL('/__admin/appearance', page.url()).href, { data: { defaultSkinId, force } });
      expect(response.status()).toBe(200);
    };
    const search = source === 'Search' || source === 'Search context menu';
    try {
      if (search) {
        await screen.getByRole('link', 'Search', { exact: true }).press('Enter');
        await expect(field).toBeFocused();
        await field.fill(query);
        await expect.poll(() => results.count()).toBe(1);
      } else if (source === 'Person') {
        await app.open('/vela/person?id=person-activity&name=Activity%20Performer');
        await screen.getByRole('button', 'Show more', { exact: true }).tap();
      } else {
        // This fixture uses vela-base's flag-driven header veil.
        await setSkin('detail-return-live', true);
        await app.open('/vela/');
        await expect(screen.getByTestId('hero-primary').first()).toBeVisible();
      }

      const hero = page.getByTestId('hero-primary').first();
      const homeScroll = () => hero.evaluate(button => {
        let scroller = button.parentElement;
        while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        if (!scroller) return 0;
        return scroller.scrollTop;
      });
      const scrolled = screen.getByTestId('home-scrolled-flag');
      let offset = 0;
      if (source === 'Home') {
        await hero.hover();
        const scrollDistance = 160;
        const targetOffset = await homeScroll() + scrollDistance;
        await page.mouse.wheel(0, scrollDistance);
        // WebKit can report the scrolled flag while the wheel gesture is still in flight.
        await expect.poll(homeScroll).toBe(targetOffset);
        await expect(scrolled).toBeVisible();
        offset = await homeScroll();
        expect(offset).toBeGreaterThan(24);
        await hero.evaluate(button => (button as HTMLElement).click());
      } else if (source === 'Search context menu') {
        await result.focus();
        await result.click({ button: 'right' });
        await screen.getByTestId('card-context-play').tap();
        await expect(screen.getByTestId('card-context-menu')).not.toBeVisible();
      } else {
        await result.press('Enter');
        await expect.poll(path).toBe('/vela/title/title-1-1');
        await screen.getByTestId('detail-play').press('Enter');
      }
      await expect.poll(path).toBe('/vela/watch/title-1-1');
      await screen.getByTestId('player-failure-close').tap();
      if (source === 'Search' || source === 'Person') {
        await expect.poll(path).toBe('/vela/title/title-1-1');
        await page.keyboard.press('Escape');
      }

      if (search) {
        await expect.poll(path).toBe('/vela/search');
        await expect(field).toHaveValue(query);
        await expect.poll(() => results.count()).toBe(1);
        await expect.poll(() => result.evaluate(card => card === document.activeElement)).toBe(true);
        await app.screenshot('search-after-playback');
        await page.goBack();
        await expect.poll(path).toBe('/vela/');
        await screen.getByRole('link', 'Search', { exact: true }).press('Enter');
        await expect(field).toHaveValue('');
      } else if (source === 'Person') {
        await expect.poll(path).toBe('/vela/person');
        await expect(screen.getByTestId('title-title-1-1')).toBeVisible();
      } else {
        await expect.poll(path).toBe('/vela/');
        await expect.poll(() => homeScroll()).toBe(offset);
        await expect(scrolled).toBeVisible();
        await app.screenshot('home-header-after-playback');
      }
    } finally {
      if (source === 'Home') await setSkin('cinematic', false);
    }
  });
}

test('Escape during a card-menu handoff leaves Details open and Back restores the card', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const card = page.getByTestId('title-title-1-1').filter({ visible: true }).first();
  const details = page.getByTestId('card-context-details');
  await card.focus();
  await card.click({ button: 'right' });
  await details.waitFor({ state: 'visible' });

  // Keep the second input in the same turn, before the browser can deliver onDismiss.
  expect(await details.evaluate(row => {
    (row as HTMLElement).click();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escape);
    return escape.defaultPrevented;
  })).toBe(true);
  const path = () => new URL(page.url()).pathname;
  await expect.poll(path).toBe('/vela/title/title-1-1');
  await expect(screen.getByTestId('card-context-menu')).toBeHidden();
  // Expo Router can update the URL while the Details route is still loading.
  // Press Back once the screen that owns it is actually open.
  await expect(screen.getByRole('dialog', 'The Last Observatory', { exact: true })).toBeVisible();
  await app.screenshot('card-details-after-handoff-escape');
  await page.keyboard.press('Escape');
  await expect.poll(path).toBe('/vela/');
  await expect.poll(() => card.evaluate(element => element === document.activeElement)).toBe(true);
  await app.screenshot('home-card-after-details-back');
});
