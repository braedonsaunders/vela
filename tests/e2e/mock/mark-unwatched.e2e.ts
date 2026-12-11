import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('an in-progress episode can be marked unwatched from its card or title page', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  const id = 'episode-1-2';
  const path = '/vela/title/' + id;
  const watchPath = '/__admin/download-watch/' + id;
  const original = await page.evaluate(async url => (await fetch(url)).json(), watchPath);
  const seed = (value: unknown) => page.evaluate(async ({ url, value }) => (await fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  })).status, { url: watchPath, value });
  const persisted = () => page.evaluate(async url => {
    const { played, positionSeconds } = await (await fetch(url)).json();
    return { played, positionSeconds };
  }, watchPath);
  const continueCard = page.getByRole('heading', { name: 'Continue Watching', exact: true })
    .locator('xpath=ancestor::*[.//a[contains(@href, "/vela/title/")]][1]')
    .getByTestId('title-' + id);

  try {
    expect(await seed({ ...original, played: false, positionSeconds: 68 })).toBe(200);
    await app.open('/vela/');
    await continueCard.click({ button: 'right' });
    const menuAction = screen.getByRole('menuitem', { name: 'Mark unwatched', exact: true });
    await expect(screen.getByRole('menuitem', { name: 'Mark watched', exact: true })).toBeVisible();
    await expect(menuAction).toBeVisible();
    await expect(screen.getByTestId('card-context-restart')).toBeVisible();
    await app.screenshot('in-progress-card-menu');
    await menuAction.tap();
    await expect.poll(() => continueCard.count()).toBe(0);
    await expect.poll(persisted).toEqual({ played: false, positionSeconds: 0 });

    expect(await seed({ ...original, played: false, positionSeconds: 68 })).toBe(200);
    await app.open(path);
    const clear = screen.getByRole('button', { name: 'Mark unwatched', exact: true });
    await expect(screen.getByTestId('detail-play')).toHaveAttribute('aria-label', 'Resume S1 · E2');
    await expect(screen.getByTestId('detail-resume-progress')).toBeVisible();
    await expect(screen.getByRole('button', { name: 'Mark watched', exact: true })).toBeVisible();
    await clear.tap();
    await expect(screen.getByTestId('detail-play')).toHaveAttribute('aria-label', 'Play S1 · E2');
    await expect(clear).toHaveCount(0);
    await expect(screen.getByTestId('detail-resume-progress')).toHaveCount(0);
    await expect.poll(persisted).toEqual({ played: false, positionSeconds: 0 });
  } finally {
    expect(await seed(original)).toBe(200);
  }
});

test('marking a season unwatched resets its watched and in-progress episodes', async ({ app, browser, screen }) => {
  // The season header's actions row is out until it fits short screens (3b4b0701); re-enable with it.
  test.skip(true, 'Season header actions are temporarily removed');
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(await browser.evaluate(() => location.origin));
  const seasonURL = '/vela/title/season-meridian-1';
  const ids = ['season-meridian-1', 'episode-1-1', 'episode-1-2', 'episode-2-2'];
  const watch = () => page.evaluate(async ids => Promise.all(ids.map(async id =>
    (await fetch('/__admin/download-watch/' + id)).json())), ids);
  const original = await watch();
  const continueCard = (id: string) => page.getByRole('heading', { name: 'Continue Watching', exact: true })
    .locator('xpath=ancestor::*[.//a[contains(@href, "/vela/title/")]][1]').getByTestId('title-' + id);
  try {
    await app.open(seasonURL);
    await expect(screen.getByRole('button', { name: 'Mark show watched', exact: true })).toBeVisible();
    await screen.getByRole('button', { name: 'Mark show unwatched', exact: true }).tap();
    await expect(screen.getByRole('button', { name: 'Mark show unwatched', exact: true })).toHaveCount(0);
    await expect.poll(async () => (await watch()).slice(1).map(({ played, positionSeconds }) => [played, positionSeconds]))
      .toEqual([[false, 0], [false, 0], [false, 68]]);
    await screen.getByTestId('detail-close').tap();
    await expect.poll(() => continueCard('episode-1-2').count()).toBe(0);
    await expect.poll(() => continueCard('episode-2-2').count()).toBe(1);
  } finally {
    const statuses = await page.evaluate(async values => Promise.all(values.map(async ([id, value]) => (await fetch('/__admin/download-watch/' + id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    })).status)), ids.map((id, index) => [id, original[index]]));
    expect(statuses).toEqual([200, 200, 200, 200]);
  }
});
