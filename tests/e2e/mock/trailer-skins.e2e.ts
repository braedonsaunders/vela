import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { expectSeatedInRow, paintedPicture, restingGap } from './expanded-card';
import { signInMockViewer } from './sign-in';

// Index is a text list: its Home cards have no picture for a trailer to take.
const SKINS = { 'cinematic-doc': 'Cinematic', mochi: 'Mochi', marquee: 'Marquee', jellytwin: 'Jelly Twin', lounge: 'Lounge', latenight: 'Late Night',
  kids: 'Kids', broadcast: 'Broadcast', ribbon: 'Ribbon', hubline: 'Hubline', gallery: 'Gallery', prism: 'Prism', starlit: 'Starlit' };

for (const [id, skin] of Object.entries(SKINS)) {
  test(`${skin}: a hovered card widens in its place, plays its trailer and names the film`, async ({ app, browser, screen }) => {
    await browser.setViewport({ width: 1440, height: 900 });
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    await screen.getByTestId('profile-menu').tap();
    await screen.getByTestId('skin-picker').tap();
    await page.getByRole('button', { name: skin, exact: true }).click();
    // The choice is kept per server and viewer, and the reload draws it.
    const saved = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('vela.pref.skin')).map(key => localStorage.getItem(key)).join());
    await expect.poll(async () => (await saved()).includes(id)).toBe(true);
    await page.reload();
    const row = page.locator('[data-vela-row^="row-1~"]');
    const card = row.getByTestId('title-title-1-3'), left = row.getByTestId('title-title-1-2'), right = row.getByTestId('title-title-1-4');
    await expect.poll(async () => {
      if (await card.count() === 1) return true;
      await browser.mouse.move(700, 720);
      await browser.mouse.wheel(0, 380);
      return false;
    }, { timeout: 45_000 }).toBe(true);
    await browser.mouse.move(5, 5);
    await card.scrollIntoViewIfNeeded();
    const gap = await restingGap(left, card);
    const title = row.getByTestId('card-preview-title');
    expect(await title.count()).toBe(0);
    const width = async () => { const { left, right } = await paintedPicture(card); return right - left; };
    const resting = await width();
    await card.hover();
    await expect.poll(() => title.evaluateAll(all => all.length === 1 && getComputedStyle(all[0]!).opacity === '1'), { timeout: 45_000 }).toBe(true);
    expect(await row.locator('video').evaluate((video: HTMLVideoElement) => video.muted && !video.paused)).toBe(true);
    expect(await title.innerText()).toBe('Signal from Europa');
    await expect.poll(async () => await width() > resting * 1.7).toBe(true);
    let settled = 0;
    await expect.poll(async () => { const before = settled; settled = await width(); return settled === before; }, { interval: 150 }).toBe(true);
    await expectSeatedInRow(card, left, right, gap);
    if (process.env.VELA_E2E_SHOTS) await page.screenshot({ path: `${process.env.VELA_E2E_SHOTS}/${skin.replace(' ', '')}.png` });
    await browser.mouse.move(5, 5);
    await expect.poll(() => title.count()).toBe(0);
  });
}
