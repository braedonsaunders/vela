import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

const NOTE = 'Movie night is Friday at 8';

test('Home draws the owner note above the hero artwork, and it scrolls away with the page', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1280, height: 800 });
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.route('**/vela/v0/appearance', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), announcement: NOTE } });
  });
  await app.open('/vela/?skin=cinematic-doc');
  await expect(screen.getByTestId('hero-primary').first()).toBeVisible();
  const note = page.getByText(NOTE, { exact: true }).filter({ visible: true }).first();
  await note.waitFor({ state: 'visible' });

  // The artwork layers let presses through, so ask what is painted on top with that turned off.
  const onTop = () => note.evaluate(element => {
    const style = document.createElement('style');
    style.textContent = '* { pointer-events: auto !important; }';
    document.head.append(style);
    try {
      const box = element.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
      return top === element || element.contains(top);
    } finally {
      style.remove();
    }
  });
  await expect.poll(onTop).toBe(true);

  const scrolled = await note.evaluate(element => {
    let scroller = element.parentElement;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller) return null;
    const before = element.getBoundingClientRect().top;
    scroller.scrollTop = 200;
    return Math.round(before - element.getBoundingClientRect().top);
  });
  expect(scrolled).toBe(200);
});
