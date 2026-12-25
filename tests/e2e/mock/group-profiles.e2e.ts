import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

for (const scenario of [
  { name: 'one group', groups: 1, username: 'demo', active: 'Demo Viewer', offered: ['Second Viewer'] },
  { name: 'two groups', groups: 2, username: 'demo', active: 'Demo Viewer', offered: ['Second Viewer', 'Library Viewer'] },
  { name: 'no shared profiles', groups: 2, username: 'outsider', active: 'Outside Viewer', offered: [] },
]) {
  test(`fresh sign-in scopes Who's watching to ${scenario.name}`, async ({ app, browser, screen }) => {
    await app.clearState();
    const configure = (profileGroups: number) => browser.evaluate(async value => (await fetch('/__admin/faults', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileGroups: value }),
    })).status, profileGroups);
    expect(await configure(scenario.groups)).toBe(200);
    const picker = screen.getByRole('dialog', "Who's watching?");
    const open = async () => {
      await screen.getByRole('button', 'Profile and appearance').click();
      await screen.getByTestId('switch-profile').first().click();
      await expect(picker).toBeVisible();
    };
    const profile = (name: string) => picker.getByRole('button', name, { exact: true });
    try {
      await screen.getByRole('button', 'Sign in with a username instead').tap();
      await screen.getByRole('textbox', 'Username').fill(scenario.username);
      await screen.getByRole('textbox', 'Password').fill('vela');
      await screen.getByRole('button', 'Sign in').press('Enter');
      await expect(screen.getByRole('navigation')).toBeVisible({ timeout: 45_000 });

      if (!scenario.offered.length) {
        await expect(picker).toBeHidden();
        await open();
        await expect(profile('Outside Viewer, Current')).toBeVisible();
        for (const name of ['Demo Viewer', 'Second Viewer', 'Library Viewer']) await expect(profile(name)).toBeHidden();
        await app.screenshot('group-picker-no-shared-profiles');
        return;
      }

      await expect(picker).toBeVisible();
      await expect(profile(`${scenario.active}, Current`)).toBeVisible();
      for (const name of scenario.offered) await expect(profile(name === 'Second Viewer' ? 'Second Viewer, PIN required' : name)).toBeVisible();
      await expect(profile('Outside Viewer')).toBeHidden();
      if (scenario.groups === 1) {
        await expect(screen.getByRole('link', 'TV Shows', { exact: true })).toBeVisible();
        await expect(profile('Library Viewer')).toBeHidden();
        await profile('Second Viewer, PIN required').click();
        const pin = picker.getByRole('textbox', 'PIN for Second Viewer');
        await expect(pin).toBeVisible();
        await pin.fill('1235');
        await picker.getByTestId('viewer-unlock').click();
        await expect(picker.getByText('That PIN is incorrect.', { exact: true })).toBeVisible();
        await app.screenshot('group-picker-pin');
        await pin.fill('1234');
        await picker.getByTestId('viewer-unlock').click();
        await expect(picker).toBeHidden();
        await expect(screen.getByRole('link', 'Home')).toBeVisible();
        await expect(screen.getByRole('link', 'TV Shows', { exact: true })).toBeHidden();
      } else {
        await app.screenshot('group-picker-two-groups');
        await profile('Library Viewer').click();
        await expect(picker).toBeHidden();
        await expect(screen.getByRole('link', 'Home')).toBeVisible();
      }

      await open();
      const switched = scenario.groups === 1 ? 'Second Viewer' : 'Library Viewer';
      await expect(profile(`${switched}, Current`)).toBeVisible();
      if (scenario.groups === 2) await expect(profile('Second Viewer, PIN required')).toBeHidden();
      await profile('Demo Viewer').click();
      await expect(picker).toBeHidden();
      await expect(screen.getByRole('link', 'Home')).toBeVisible();
      await open();
      await expect(profile('Demo Viewer, Current')).toBeVisible();
      await expect(profile('Outside Viewer')).toBeHidden();
    } finally {
      expect(await configure(0)).toBe(200);
      await app.clearState();
    }
  });
}
