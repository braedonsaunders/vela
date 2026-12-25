import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

const plexId = '00000000-0000-4000-8000-000000000001';
const plexName = 'Mock Plex';

test('signing out of Plex keeps the signed-in Ether server reachable through Back', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  const plexApi = (url: URL) => url.hostname === 'plex.tv' || url.hostname.endsWith('.plex.tv')
    || (url.origin === origin && url.pathname !== '/vela' && !url.pathname.startsWith('/vela/'));
  await page.route(plexApi, route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.fulfill({ status: 403 });
    const path = url.pathname;
    const identity = { machineIdentifier: 'mock-plex', version: 'mock' };
    const container = path === '/identity' ? identity
      : path === '/' ? { ...identity, friendlyName: plexName }
      : { size: 0, Directory: [], Metadata: [] };
    return route.fulfill({ json: { MediaContainer: container } });
  });

  try {
    // Start from an already linked, fictional Plex server. Both the PMS and its
    // stored grant are fixtures, so the flow never needs to authorize with Plex.
    await page.evaluate(({ id, name }) => {
      localStorage.setItem('vela.servers', JSON.stringify({ selectedId: id, servers: [
        { id, name, kind: 'plex', origin: location.origin, basePath: '/', machineIdentifier: 'mock-plex' },
      ] }));
      localStorage.setItem('vela.server-sessions', JSON.stringify({ [id]: {
        accessToken: 'mock-pms-grant', refreshToken: '', expiresAt: '9999-12-31T23:59:59Z',
        viewer: { id: 'mock-plex-owner', name: 'Mock Plex Owner', policyRevision: 'plex' },
      } }));
    }, { id: plexId, name: plexName });
    await page.reload();
    await screen.getByTestId('profile-menu').tap();
    expect(await page.getByTestId('profile-menu-viewer').getByText('Mock Plex Owner', { exact: true }).isVisible()).toBe(true);
    await screen.getByTestId('sign-out').tap();

    const signIn = screen.getByRole('button', 'Get a code');
    const picker = screen.getByTestId('auth-add');
    const back = screen.getByTestId('auth-back');
    const plex = screen.getByTestId(`server-${plexId}`);
    const ether = screen.getByTestId('server-ether');
    await expect(signIn).toBeVisible();
    await expect(picker).toBeHidden();
    await expect(back).toBeVisible();

    await browser.keyboard.press('Escape');
    await expect(picker).toBeVisible();
    await expect(plex.getByText('Sign-in required', { exact: true })).toBeVisible();
    await expect(ether.getByText('Signed in', { exact: true })).toBeVisible();

    await plex.tap();
    await expect(signIn).toBeVisible();
    await back.tap();
    await expect(picker).toBeVisible();
    await ether.tap();
    await expect(screen.getByTestId('section-home:home')).toBeVisible({ timeout: 45_000 });
  } finally {
    await page.unroute(plexApi);
    await signInMockViewer(app, screen);
  }
});

test('signing out from a Jellyfin library and returning to Ether opens Ether Home', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const origin = new URL(await browser.url()).origin;
  const page = runningBrowserPage(origin);
  // The Jellyfin fixture lives on its own origin. Forward its Jellyfin API to the
  // mock data while keeping the Ether capabilities probe on this origin a miss.
  const jellyfinOrigin = new URL(origin);
  jellyfinOrigin.hostname = 'localhost';
  const jellyfinApi = (url: URL) => url.origin === jellyfinOrigin.origin;
  await page.route(jellyfinApi, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const cors = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (!url.pathname.startsWith('/jellyfin/')) return route.fulfill({ status: 404, headers: cors });
    const response = await route.fetch({ url: new URL(url.pathname + url.search, origin).href });
    return route.fulfill({ response, headers: { ...response.headers(), ...cors } });
  });

  try {
    await screen.getByTestId('profile-menu').tap();
    await screen.getByTestId('server-add').first().click();
    await screen.getByTestId('auth-add').click();
    await screen.getByTestId('connect-address-open').click();
    await screen.getByRole('textbox', 'Server address').fill(`${jellyfinOrigin.origin}/jellyfin`);
    await screen.getByTestId('connect-continue').click();
    await screen.getByRole('textbox', 'Username').fill('demo');
    await screen.getByRole('textbox', 'Password').fill('vela');
    await screen.getByRole('button', 'Sign in').press('Enter');

    const library = screen.getByRole('link', 'Jellyfin Movies');
    await expect(library).toBeVisible();
    await library.click();
    await expect(screen.getByTestId('section-library:jellyfin-movies')).toBeVisible();
    await expect(screen.getByText('Jellyfin Fixture Film', { exact: true }).first()).toBeVisible();

    await screen.getByTestId('profile-menu').tap();
    await screen.getByTestId('sign-out').tap();
    await screen.getByTestId('auth-back').tap();
    const ether = screen.getByTestId('server-ether');
    await expect(ether.getByText('Signed in', { exact: true })).toBeVisible();
    const wrongServerReads: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/vela/v0/libraries/jellyfin-movies/')) wrongServerReads.push(path);
    });
    await ether.tap();

    await expect(screen.getByTestId('section-home:home')).toBeVisible();
    expect(new URL(await browser.url()).pathname).toBe('/vela/');
    await expect(library).toBeHidden();

    await page.goBack();
    await expect(screen.getByTestId('section-home:home')).toBeVisible();
    await expect(screen.getByTestId('section-library:jellyfin-movies')).toBeHidden();
    await expect.poll(async () => new URL(await browser.url()).pathname).toBe('/vela/');
    expect(wrongServerReads).toEqual([]);
  } finally {
    await page.unroute(jellyfinApi);
    // Reset the context to remove the saved Jellyfin server and request listener.
    await signInMockViewer(app, screen);
  }
});
