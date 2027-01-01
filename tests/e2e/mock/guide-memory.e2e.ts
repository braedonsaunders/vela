import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

type Page = ReturnType<typeof runningBrowserPage>;
type App = { open(path: string): Promise<unknown> };

const settle = (page: Page) => page.getByTestId('vela-launch').waitFor({ state: 'detached' });

async function chooseGuideScale(app: App, page: Page, name: 'Automatic' | 'Wider' | 'Closer') {
  await app.open('/vela/settings');
  await settle(page);
  const choice = page.getByRole('radiogroup', { name: 'Guide scale' }).getByRole('radio', { name });
  await choice.click();
  await expect.poll(() => choice.getAttribute('aria-checked')).toBe('true');
}

/** The drawn width of one whole programme, which follows the scale. */
async function programmeWidth(app: App, page: Page): Promise<number> {
  await app.open('/vela/live');
  await settle(page);
  const programme = page.locator('[data-testid^="guide-programme-channel-1|"]').nth(1);
  await programme.waitFor();
  return (await programme.boundingBox())!.width;
}

const storedViews = (page: Page) => page.evaluate(() => Object.keys(localStorage)
  .filter(key => key.includes('guide-views')).map(key => localStorage.getItem(key)).join());

test('the guide remembers its scale and favourites filter across visits', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1200, height: 800 });
  const automatic = await programmeWidth(app, page);
  await chooseGuideScale(app, page, 'Closer');
  const closer = await programmeWidth(app, page);
  expect(closer).toBeGreaterThan(automatic * 1.1);
  const favourites = page.getByRole('button', { name: 'Favourites', exact: true });
  await favourites.click();
  await expect.poll(() => favourites.getAttribute('aria-pressed')).toBe('true');

  if (process.env.VELA_E2E_SHOTS) await page.screenshot({ path: `${process.env.VELA_E2E_SHOTS}/guide-memory.png` });

  // A fresh load of the app.
  await app.open('/vela/');
  expect(Math.abs(await programmeWidth(app, page) - closer)).toBeLessThan(2);
  await expect.poll(() => favourites.getAttribute('aria-pressed')).toBe('true');

  // The defaults again leave nothing stored.
  await favourites.click();
  await chooseGuideScale(app, page, 'Automatic');
  await expect.poll(() => storedViews(page)).toBe('{}');
});

test('a remembered filter that matches nothing shows every channel, also after a scale change', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1200, height: 800 });
  await app.open('/vela/live');
  await page.getByRole('button', { name: 'Favourites', exact: true }).click();
  await expect.poll(() => storedViews(page)).toContain('favourites');
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter(key => key.includes('guide-views'))) {
      localStorage.setItem(key, localStorage.getItem(key)!.replace('favourites', 'group:Gone'));
    }
  });
  try {
    const empty = page.getByText('No channels match this filter.');
    const before = await programmeWidth(app, page);
    expect(await empty.count()).toBe(0);
    await chooseGuideScale(app, page, 'Closer');
    expect(await programmeWidth(app, page)).toBeGreaterThan(before);
    expect(await empty.count()).toBe(0);
  } finally {
    await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes('guide-views')).forEach(key => localStorage.removeItem(key)));
  }
});
