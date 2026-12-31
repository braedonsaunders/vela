// Run with VELA_STATION_HEART_E2E=1 bun test apps/vela/test/e2e/station-heart.test.ts.
import { expect, test } from 'bun:test';
import { chromium } from 'playwright-core';
import type { fixture } from './station-heart-player';

declare global { interface Window { stationHeart: typeof fixture } }

test.skipIf(process.env.VELA_STATION_HEART_E2E !== '1')('tapping a station heart does not follow the card link', async () => {
  const build = await Bun.build({
    entrypoints: [`${import.meta.dir}/station-heart-player.ts`], target: 'browser',
  });
  const script = await build.outputs[0]!.text();
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.route('**/station-heart', route => route.fulfill({
      contentType: 'text/html', body: '<main></main><script type="module" src="/station-heart.js"></script>',
    }));
    await page.route('**/station-heart.js', route => route.fulfill({ contentType: 'application/javascript', body: script }));
    await page.goto('http://127.0.0.1:9/station-heart');
    await page.evaluate(() => window.stationHeart.open());
    await page.locator('#heart').click();
    expect(page.url()).toBe('http://127.0.0.1:9/station-heart');
    expect(await page.evaluate(() => window.stationHeart.favorited())).toBe(true);
    await page.close();
  } finally {
    await browser.close();
  }
});
