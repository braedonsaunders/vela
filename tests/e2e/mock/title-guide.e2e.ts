import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { waitForLaunchDismissal } from './launch-controls';
import { signInMockViewer } from './sign-in';

type Page = ReturnType<typeof runningBrowserPage>;
const path = '/vela/title/title-1-1';
const detailPath = '/vela/v0/titles/title-1-1';
const watchPath = '/__admin/download-watch/title-1-1';
const action = 'title-guide-action';

async function fixture(page: Page, mode: number) {
  const response = await page.request.post(new URL('/__admin/faults', page.url()).href, { data: { titleGuideFixture: mode } });
  expect(response.status()).toBe(200);
}

/** The film as the mock server starts it, part-way through. An earlier suite may have played it to
 * its end, which changes its buttons and moves its card. Returns the state found, to put back. */
async function partWatched(page: Page): Promise<unknown> {
  const found = await (await page.request.get(new URL(watchPath, page.url()).href)).json();
  await putWatch(page, { positionSeconds: 12, played: false, favorite: true, watchlisted: false });
  return found;
}

async function putWatch(page: Page, watch: unknown) {
  const response = await page.request.put(new URL(watchPath, page.url()).href, { data: watch });
  expect(response.status()).toBe(200);
}

function detailResponse(page: Page, pending: boolean) {
  return page.waitForResponse(async response => new URL(response.url()).pathname === detailPath
    && response.ok() && ((await response.json()).titleDetailsPending === true) === pending);
}

test('TV remote enters the named plugin sheet, discloses spoilers in order, and returns focus', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const entry = fileURLToPath(new URL('../../../apps/vela-webos/host.ts', import.meta.url));
  const content = execFileSync(process.env.VELA_E2E_BUN ?? 'bun', ['build', entry, '--target=browser'], { encoding: 'utf8' });
  await page.addInitScript({ content });
  await page.goto('about:blank');
  await app.open('/vela/');
  await page.getByTestId('connect-address-open').click();
  await page.getByTestId('connect-address').fill(new URL(page.url()).origin);
  await page.getByTestId('connect-continue').click();
  await page.getByRole('button', { name: 'Sign in with a username instead' }).click();
  await page.getByRole('textbox', { name: 'Username' }).fill('demo');
  await page.getByRole('textbox', { name: 'Password' }).fill('vela');
  await page.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await page.getByRole('navigation').waitFor();
  const found = await partWatched(page);
  await fixture(page, 2);
  try {
    await app.open(path);
    await waitForLaunchDismissal(screen);
    const trigger = screen.getByTestId(action);
    await expect(trigger).toBeVisible();
    await expect(screen.getByText('Mock plugin guide', { exact: true })).toHaveCount(0);
    // The title frame gives Play focus after the entrance transition.
    await expect(screen.getByTestId('detail-play')).toBeFocused();
    for (let step = 0; step < 8; step++) {
      if (await page.getByTestId(action).evaluate(node => node === document.activeElement)) break;
      await page.keyboard.press('ArrowRight');
    }
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = screen.getByRole('dialog', 'Plugin details');
    const story = screen.getByRole('button', 'Story', { exact: true });
    const hidden = screen.getByRole('button', 'Show spoiler', { exact: true });
    await expect(dialog).toBeVisible();
    await expect(story).toBeFocused();
    await expect(screen.getByText('Second mock plugin guide')).toBeVisible();
    await expect(hidden).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(hidden).toHaveCount(2);
    await page.keyboard.press('ArrowDown');
    await expect(hidden.first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(screen.getByRole('button', 'The pilot returns.')).toBeFocused();
    await expect(screen.getByText('The antenna is destroyed.')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(hidden).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(screen.getByRole('button', 'Action', { exact: true })).toBeFocused();
    await app.screenshot('title-guide-remote');
    await page.evaluate(() => {
      for (const name of ['keydown', 'keyup']) {
        const event = new KeyboardEvent(name, { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'keyCode', { value: 461 });
        document.activeElement?.dispatchEvent(event);
      }
    });
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(story).toBeFocused();
    await expect(screen.getByText('The pilot returns.')).toHaveCount(0);
  } finally {
    await fixture(page, 0);
    await putWatch(page, found);
  }
});

test('a cold plugin lookup settles on the visible title, and a refresh keeps new spoilers hidden', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await fixture(page, 1);
  try {
    await Promise.all([detailResponse(page, true), app.open(path)]);
    await expect(screen.getByTestId(action)).toHaveCount(0);
    await fixture(page, 5);
    const button = screen.getByTestId(action);
    await expect(button).toBeVisible();
    await button.tap();
    await screen.getByRole('button', 'Story', { exact: true }).tap();
    await screen.getByRole('button', 'Show spoiler', { exact: true }).first().tap();
    await expect(screen.getByText('The pilot returns.')).toBeVisible();
    await Promise.all([detailResponse(page, false), fixture(page, 4)]);
    await expect(screen.getByText('The pilot returns.')).toHaveCount(0);
    await expect(screen.getByText('The antenna is destroyed.')).toHaveCount(0);
    await expect(screen.getByText('The signal is a decoy.')).toHaveCount(0);
    await expect(screen.getByRole('button', 'Show spoiler', { exact: true })).toHaveCount(2);
  } finally {
    await fixture(page, 0);
  }
});

test('a cold lookup that settles empty leaves the action absent and stops refreshing', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await waitForLaunchDismissal(screen);
  const found = await partWatched(page);
  // Home as it is from the start with that state: no card moves while it is being pressed.
  await app.open('/vela/');
  await waitForLaunchDismissal(screen);
  await fixture(page, 1);
  const reads: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === detailPath) reads.push(request.url());
  });
  try {
    const card = page.getByTestId('title-title-1-1').filter({ visible: true }).first();
    await Promise.all([detailResponse(page, true), card.click()]);
    await expect.poll(() => new URL(page.url()).pathname).toBe(path);
    await expect(screen.getByTestId('detail-play')).toBeVisible();
    const [empty] = await Promise.all([detailResponse(page, false), fixture(page, 3)]);
    const settled = await empty.json();
    expect(settled.titleDetailsPending).toBeUndefined();
    expect(settled.titleDetails).toBeUndefined();
    await expect(screen.getByTestId(action)).toHaveCount(0);
    const count = reads.length;
    await fixture(page, 2);
    await page.waitForTimeout(2500);
    expect(reads).toHaveLength(count);
    await expect(screen.getByTestId(action)).toHaveCount(0);
    await app.open('/vela/title/title-1-2');
    await expect(screen.getByTestId('detail-play')).toBeVisible();
    await expect(screen.getByTestId(action)).toHaveCount(0);
  } finally {
    await fixture(page, 0);
    await putWatch(page, found);
  }
});
