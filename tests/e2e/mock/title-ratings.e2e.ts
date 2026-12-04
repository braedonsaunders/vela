import { expect } from 'e2e';
import { describe, test } from '@e2e-dev/web';

describe('Title ratings', () => {
  test('shows full-colour source marks in canonical order, hides TMDB when >=2 others exist, and announces states', async ({ app, browser, screen }) => {
    await app.clearState();
    await screen.getByRole('button', 'Sign in with a username instead').tap();
    await screen.getByRole('textbox', 'Username').fill('demo');
    await screen.getByRole('textbox', 'Password').fill('vela');
    await screen.getByRole('button', 'Sign in').press('Enter');
    await expect(screen.getByRole('link', 'Home')).toBeVisible({ timeout: 30_000 });
    const ratings = screen.getByTestId('title-ratings');
    const labels = () => browser.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="title-ratings"] [aria-label]'), element => element.getAttribute('aria-label')));
    const values = () => browser.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="title-ratings"] [aria-label]'), element => element.textContent?.trim() ?? ''));

    // All 6 sources provided out of order: sorted canonically, TMDB hidden.
    await app.open('/vela/title/title-1-1');
    await expect(ratings).toBeVisible({ timeout: 30_000 });
    expect(await values()).toEqual(['92%', '87%', '7.8', '83', '4.2']);
    expect(await labels()).toEqual([
      'Rotten Tomatoes critics 92 percent, fresh',
      'Rotten Tomatoes audience 87 percent, upright',
      'IMDb 7.8',
      'Metacritic 83',
      'Letterboxd 4.2',
    ]);

    // Rotten tomato + TMDB (1 other source -> TMDB shown), phone viewport.
    await browser.setViewport({ width: 390, height: 844 });
    await app.open('/vela/title/title-1-2');
    await expect(ratings).toBeVisible({ timeout: 30_000 });
    expect(await values()).toEqual(['35%', '6.3']);
    expect(await labels()).toEqual(['Rotten Tomatoes critics 35 percent, rotten', 'TMDB 6.3']);

    // Certified fresh + spilled popcorn + yellow Metacritic + Letterboxd.
    await app.open('/vela/title/title-1-3');
    await expect(ratings).toBeVisible({ timeout: 30_000 });
    expect(await values()).toEqual(['96%', '42%', '54', '3.9']);
    expect(await labels()).toEqual([
      'Rotten Tomatoes critics 96 percent, certified fresh',
      'Rotten Tomatoes audience 42 percent, spilled',
      'Metacritic 54',
      'Letterboxd 3.9',
    ]);

    // Single-source TMDB only (shown cleanly).
    await app.open('/vela/title/title-1-6');
    await expect(ratings).toBeVisible({ timeout: 30_000 });
    expect(await values()).toEqual(['7.3']);
    expect(await labels()).toEqual(['TMDB 7.3']);

    // No ratings.
    await app.open('/vela/title/title-1-4');
    await expect(screen.getByRole('heading', 'The Long Orbit')).toBeVisible();
    await expect(ratings).toHaveCount(0);
  });
});
