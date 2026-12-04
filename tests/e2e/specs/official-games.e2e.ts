import { expect, secrets } from 'e2e';
import { test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';

test('the installed Games plugin starts a licensed cartridge and saves through Ether', async ({ app, browser }) => {
  const fixtureUrl = process.env.VELA_E2E_OFFICIAL_GAMES_URL;
  test.skip(!fixtureUrl, 'Requires an isolated Ether provisioned with the pinned official Games package and 2048gb fixture');
  const fixture = new URL(fixtureUrl!);
  if (!['http:', 'https:'].includes(fixture.protocol) || !fixture.pathname.startsWith('/vela/')) {
    throw new Error('VELA_E2E_OFFICIAL_GAMES_URL must identify an isolated Ether Vela web export');
  }
  await app.open('/vela/');
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => {
    // Also silence Web Audio in the plugin frame.
    const connect = AudioNode.prototype.connect;
    const outputs = new WeakMap<BaseAudioContext, GainNode>();
    AudioNode.prototype.connect = function (destination: AudioNode | AudioParam, output?: number, input?: number) {
      if (destination instanceof AudioDestinationNode) {
        let silent = outputs.get(this.context);
        if (!silent) {
          silent = this.context.createGain();
          silent.gain.value = 0;
          Reflect.apply(connect, silent, [destination]);
          outputs.set(this.context, silent);
        }
        return Reflect.apply(connect, this, [silent, output ?? 0, 0]);
      }
      return Reflect.apply(connect, this, [destination, output ?? 0, ...(destination instanceof AudioNode ? [input ?? 0] : [])]);
    } as typeof connect;
  });
  // Launch tickets bind the parent origin. Use Ether directly for this test.
  await page.goto(new URL('/vela/', fixture).href);
  const username = page.getByTestId('connect-username');
  const useUsername = page.getByText('Sign in with a username instead', { exact: true });
  await username.or(useUsername).first().waitFor({ timeout: 30_000 });
  if (await useUsername.isVisible()) await useUsername.click();
  await username.fill(secrets.get('viewerUsername'));
  await page.getByTestId('connect-password').fill(secrets.get('viewerPassword'));
  await page.getByTestId('connect-sign-in').click();
  await page.getByRole('navigation').waitFor();
  await page.goto(fixture.href);
  await page.getByRole('button', { name: 'Game Boy', exact: true }).click();
  await page.getByRole('button', { name: '2048gb', exact: true }).click();
  await page.getByRole('heading', { name: '2048gb', exact: true }).waitFor();
  const play = page.getByTestId('detail-play');
  const menu = page.getByRole('button', { name: 'App menu', exact: true });
  await play.click();
  const frame = page.getByTestId('interactive-display-frame');
  const player = frame.contentFrame();
  const activate = player.getByRole('button', { name: 'Continue', exact: true });
  try {
    await Promise.any([
      menu.waitFor({ timeout: 90_000 }),
      activate.waitFor({ timeout: 90_000 }).then(() => activate.click()),
    ]);
    await menu.waitFor();
    expect(await frame.getAttribute('sandbox')).toBe('allow-scripts');
    const canvas = player.locator('canvas').first();
    await canvas.waitFor();
    await menu.click();
    await page.getByRole('button', { name: 'Close menu', exact: true }).click();
    const before = await canvas.screenshot();
    await page.keyboard.press('Enter', { delay: 300 });
    await page.keyboard.press('ArrowDown', { delay: 300 });
    await expect.poll(async () => Buffer.compare(await canvas.screenshot(), before) !== 0).toBe(true);
    await menu.click();
    const saved = page.waitForResponse(response => response.request().method() === 'PUT' &&
      new URL(response.url()).pathname.endsWith('/states/1') && response.status() === 204);
    await page.getByRole('button', { name: 'Save state', exact: true }).click();
    await saved;
    await page.getByRole('button', { name: 'Load state', exact: true }).click();
    await expect.poll(() => page.getByTestId('interactive-status').textContent()).toBe('State loaded.');
  } finally {
    if (await menu.isVisible()) {
      const quit = page.getByRole('button', { name: 'Quit app', exact: true });
      if (!await quit.isVisible()) await menu.click();
      await quit.click();
      await play.waitFor();
    }
  }
});
