import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';

const failureCopy = "Your library couldn't be reached. Check your server connection.";

test('Home keeps the launch cover through two refused bootstrap reads and recovers', async ({ app, browser, screen }) => {
  await app.clearState();
  await screen.getByRole('button', 'Sign in with a username instead').tap();
  await screen.getByRole('textbox', 'Username').fill('demo');
  await screen.getByRole('textbox', 'Password').fill('vela');
  await screen.getByRole('button', 'Sign in').press('Enter');
  const content = screen.getByRole('heading', 'Continue Watching');
  await expect(content).toBeVisible();

  const origin = await browser.evaluate(() => location.origin);
  const page = runningBrowserPage(origin);
  await page.addInitScript(copy => {
    let showedFailure = false;
    const check = (node: Node) => { showedFailure ||= node.textContent?.includes(copy) ?? false; };
    new MutationObserver(records => {
      for (const record of records) {
        check(record.target);
        for (const node of record.addedNodes) check(node);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
    Object.defineProperty(window, 'velaSawHomeFailure', { get: () => showedFailure });
  }, failureCopy);

  const arm = (reads: number) => page.request.post(new URL('/__admin/faults', origin).href, { data: { bootstrapChangedReads: reads } });
  let refusals = 0;
  const collect = (response: { url(): string; status(): number }) => {
    if (new URL(response.url()).pathname === '/vela/v0/bootstrap' && response.status() === 409) {
      refusals++;
    }
  };
  expect((await arm(2)).status()).toBe(200);
  page.on('response', collect);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect.poll(() => refusals).toBe(2);
    await expect(screen.getByTestId('vela-launch')).toBeVisible();
    await app.screenshot('home-bootstrap-retrying');

    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    await expect(screen.getByTestId('vela-content-loader')).toBeHidden();
    await expect(screen.getByRole('heading', 'The Last Observatory')).toBeVisible();
    await expect(content).toBeVisible();
    expect(refusals).toBe(2);
    expect(await browser.evaluate(() => Reflect.get(window, 'velaSawHomeFailure'))).toBe(false);
    await app.screenshot('home-bootstrap-recovered');
  } finally {
    page.off('response', collect);
    await arm(0);
  }
});
