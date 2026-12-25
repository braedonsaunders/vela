import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';
import { runningBrowserPage } from '../muted-browser';

// The music search's Top result for an artist: its Play plays the artist's popular tracks, as the
// artist page's own Play does. An artist's children are albums, which are not audio themselves, so
// the card used to queue nothing and the button did nothing.
// Vela Test Signals: its popular tracks are gapless-sweep parts, the music CI generates (make-gapless-media).
describe('Music search artist release gate', { session: 'mock-music', serial: true }, () => {
  test("an artist's Top result Play starts its popular tracks", async ({ app, browser, screen }) => {
    const query = 'Vela Test Signals';
    const artistId = 'artist-vela-test-signals';
    await app.open('/vela/library/music');
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    // Open the overlay from the mounted music shell. On a cold deep link WebKit can
    // find the search field while the router is still replacing it.
    await page.getByTestId('music-library').getByRole('link', { name: 'Search', exact: true }).click();
    const input = page.getByTestId('music-search').locator('[data-testid="music-search-input"]:visible').last();
    await input.click();
    await page.locator('[data-testid="music-search-input"]:focus').waitFor();
    const [response] = await Promise.all([
      page.waitForResponse(response => {
        const request = response.request();
        return new URL(response.url()).pathname === '/vela/v0/search'
          && request.method() === 'POST' && request.postDataJSON().query === query;
      }),
      page.keyboard.insertText(query),
    ]);
    expect(response.ok()).toBe(true);
    expect((await response.json()).items.map((item: { id: string }) => item.id)).toContain(artistId);

    const artist = screen.getByTestId(`music-search-top-${artistId}`).last();
    await expect(artist).toBeVisible({ timeout: 45_000 });
    await artist.hover();
    const play = screen.getByRole('button', { name: `Play ${query}`, exact: true });
    await expect(play).toBeVisible();
    await play.tap();
    await expect(screen.getByTestId('now-playing-bar')).toBeVisible({ timeout: 45_000 });
    await expect(screen.getByTestId('bar-title')).toHaveText('Sweep, part 1');
    await expect(screen.getByTestId('bar-toggle')).toHaveAttribute('aria-label', 'Pause', { timeout: 45_000 });
    await screen.getByTestId('bar-toggle').tap();
    await expect(screen.getByTestId('bar-toggle')).toHaveAttribute('aria-label', 'Play');
  });
});
