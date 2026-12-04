import type { TvRemoteCommandOptions } from 'agent-device';
import { expect } from 'e2e';
import { test } from '@e2e-dev/mobile';

test('TV sign-in gives the remote focus after the address keyboard and across auth steps', async ({ app, device, screen }) => {
  const target = process.env.VELA_E2E_NATIVE_TARGET;
  test.skip(!process.env.VELA_E2E_NATIVE_MOCK || (target !== 'tvos' && target !== 'android-tv'),
    'Requires a TV build with the sign-in mock fixtures enabled');
  await device.installApp(undefined, { reinstall: true });
  try {
    await app.open();
    const { client } = device.unstable_raw;
    const remote = async (button: TvRemoteCommandOptions['button']) => {
      await client.command.tvRemote({ button });
    };
    const focused = async () => {
      const { nodes } = await client.capture.snapshot();
      const node = nodes.find(entry => entry.focused);
      return (node?.identifier ?? node?.label ?? '').replace(/^.*:id\//, '');
    };
    const focus = (id: string) => expect.poll(focused).toBe(id);
    const preview = (state: string) => device.openLink(`vela://sign-in-preview?state=${state}`);

    await preview('focus-flow');
    await focus('connect-plex');
    await remote('down');
    await focus('connect-address-open');
    await remote('select');
    await focus('connect-address');
    await remote('select');
    if (target === 'android-tv') await remote('select');
    await screen.getByRole('textbox').first().fill('http://den.example.net');
    if (target === 'android-tv') {
      await device.dismissKeyboard();
      await screen.getByTestId('connect-address-keyboard-done').tap();
    } else {
      await client.command.keyboard({ action: 'enter' });
    }
    const confirmAddress = screen.getByTestId('connect-continue');
    if (await confirmAddress.isVisible()) {
      await focus('connect-address');
      await remote('down');
      await focus('connect-continue');
      await remote('select');
    }
    await focus('server-plex');
    await remote('down');
    await focus('connect-use-password');
    await remote('down');
    if (await focused() === 'auth-choose-server') await remote('left');
    await focus('connect-quick');
    await remote('right');
    await focus('auth-choose-server');
    await remote('up');
    await focus('connect-use-password');
    await remote('select');
    await focus('connect-username');
    await remote('down');
    await focus('connect-password');
    if (target === 'android-tv') {
      for (const [field, value] of [
        ['connect-username', 'demo'],
        ['connect-password', 'incorrect'],
      ] as const) {
        if (field === 'connect-username') {
          await remote('up');
          await focus(field);
          await remote('select');
        }
        await screen.getByTestId(`${field}-keyboard-line`).fill(value);
        await device.dismissKeyboard();
        await screen.getByTestId(`${field}-keyboard-done`).tap();
      }
      await expect(screen.getByTestId('auth-alert')).toBeVisible();
      await expect(screen.getByTestId('connect-password-keyboard')).not.toBeVisible();
      await focus('connect-password');
    }

    for (const state of ['signin-password', 'signin-jellyfin']) {
      await preview(state);
      await focus('connect-username');
      await remote('down');
      await focus('connect-password');
    }

    for (const [state, id] of [
      ['plex-pin', 'auth-back'],
      ['plex-expired', 'plex-start'],
      ['code', 'auth-back'],
      ['code-expired', 'connect-quick-again'],
      ['error', 'server-plex'],
      ['plex-profiles', 'plex-profile-p1'],
    ] as const) {
      await preview(state);
      await focus(id);
    }
    await remote('right');
    await focus('plex-profile-p2');
    await remote('select');
    await focus('plex-pin-1');
  } finally {
    await device.closeApp();
  }
});
