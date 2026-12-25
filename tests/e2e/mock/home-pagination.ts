import { expect, type Screen } from 'e2e';
import type { Browser } from '@e2e-dev/web';

export async function reachHomeCollection(browser: Browser, target: ReturnType<Screen['getByTestId']>) {
  await expect.poll(async () => {
    if (await target.isVisible()) return true;
    await browser.evaluate(() => {
      let scroller = document.querySelector('[data-testid="hero-more"]')?.parentElement;
      while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) {
        scroller = scroller.parentElement;
      }
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      return null;
    });
    return false;
  }, { timeout: 45_000 }).toBe(true);
}
