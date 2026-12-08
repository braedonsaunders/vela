import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('keeps Live TV selected and shows only channels and programmes', async ({ app, browser, screen }) => {
  await app.open('/vela/');
  const origin = new URL(await browser.url()).origin;
  const setGuideOnly = (noLiveLibrary: boolean) => fetch(new URL('/__admin/faults', origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ noLiveLibrary }),
  });
  expect((await setGuideOnly(true)).status).toBe(200);
  try {
    await signInMockViewer(app, screen);
    await screen.getByRole('link', 'Search', { exact: true }).tap();

    const page = runningBrowserPage(origin);
    const library = page.getByTestId('search-library');
    const title = screen.getByText('A Room with Music', { exact: true });
    const field = screen.getByRole('textbox', 'Search your library', { exact: true });
    const channel = screen.getByTestId('hit-channel-channel-11');
    const hasProgrammes = async () => (await page.locator('[data-testid^="hit-programme-"]').count()) > 0;

    await field.fill('music');
    await expect(title).toBeVisible();
    await expect(channel).toBeVisible();
    await library.selectOption({ label: 'Live TV' });
    await expect(screen.getByTestId('search-library')).toHaveValue('vela:live-tv');
    await expect(channel).toBeVisible();
    await expect(title).not.toBeVisible();
    await expect.poll(hasProgrammes).toBe(true);
    await app.screenshot('live-tv-search');

    await field.fill('A Room with Music');
    await expect(screen.getByText('0 results for A Room with Music', { exact: true })).toBeVisible();
    await expect(screen.getByTestId('search-library')).toHaveValue('vela:live-tv');
    await expect(title).not.toBeVisible();
    await library.selectOption('');
    await expect(title).toBeVisible();
  } finally {
    expect((await setGuideOnly(false)).status).toBe(200);
  }
});
