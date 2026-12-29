import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import type { Channel, Page } from '@vela/protocol/types';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

const relaunchClock = `
(() => {
  for (const hidden of [true, false]) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  }
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(document, 'hidden');
})()
`;

for (const action of ['Enter', 'click'] as const) {
  test(`a removed rail button cannot watch its replacement on ${action}`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    let replace = false;
    await page.route(/\/v0\/live\/channels(?:\?|$)/, async route => {
      if (!replace) return route.continue();
      const upstream = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } });
      const lineup: Page<Channel> = await upstream.json();
      lineup.items = lineup.items.filter(channel => channel.id !== 'channel-2').map(channel =>
        channel.id === 'channel-3' ? { ...channel, name: 'Replacement channel' } : channel);
      await route.fulfill({ response: upstream, json: lineup });
    });

    await app.open('/vela/live');
    const rail = page.getByTestId('guide-rail-channel-2');
    await rail.waitFor();
    // The guide still settles its opening focus and rows here: hold on to the button once it keeps focus.
    const held: { button?: Awaited<ReturnType<typeof rail.elementHandle>> } = {};
    await expect.poll(async () => {
      await rail.focus();
      await held.button?.dispose();
      held.button = await rail.elementHandle();
      return held.button?.evaluate(node => new Promise<boolean>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(node === document.activeElement)))));
    }).toBe(true);
    const old = held.button!;

    replace = true;
    await page.evaluate(relaunchClock);
    await page.getByRole('button', { name: /Watch Replacement channel/ }).waitFor();
    await old.evaluate((node, action) => {
      if (action === 'click') (node as HTMLButtonElement).click();
      else node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }, action);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(new URL(page.url()).pathname).toBe('/vela/live');
    await old.dispose();
  });
}

test('Enter opens the same programme from the archive if it ended after paint', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const from = Math.floor(Date.now() / 60_000) - 141;
  const start = from * 60_000;
  const end = start + 140 * 60_000;
  const fixture = (minute: number) => page.evaluate(value => fetch('/__admin/faults', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guideMidnightEpochMinute: value }),
  }).then(response => response.ok), minute);
  expect(await fixture(from)).toBe(true);
  await page.clock.setFixedTime(end - 60_000);
  try {
    await app.open('/vela/live');
    const id = `channel-1:${start}`;
    const cell = page.getByTestId(`guide-programme-channel-1|${encodeURIComponent(id)}`);
    await cell.waitFor();
    await cell.focus();
    await page.clock.setFixedTime(end + 60_000);
    // Deliver Enter in the same browser task as the clock projection, before
    // React and requestAnimationFrame can replace the painted button.
    await cell.evaluate((button, changeVisibility) => {
      Function(changeVisibility)();
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }, relaunchClock);
    await page.waitForURL(url => url.pathname.startsWith('/vela/watch/'));
    const url = new URL(page.url());
    expect(url.searchParams.get('kind')).toBe('programme');
    expect(decodeURIComponent(url.pathname.split('/').at(-1)!)).toBe(id);
    expect(url.searchParams.get('channelId')).toBe('channel-1');
  } finally {
    expect(await fixture(0)).toBe(true);
  }
});
