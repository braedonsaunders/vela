import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import type { Title } from '@vela/protocol';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

// Ether #1888: a coming game is a title without anything to play. It was called "Film" and showed no time of its own.
test('a coming game is named by its league and starts in the viewer\'s own time, on Home and on its page', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  const id = 'title-1-2';
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const start = await page.evaluate(() => {
    const at = new Date();
    at.setDate(at.getDate() + 1);
    at.setHours(19, 30, 0, 0);
    return at.toISOString();
  });
  const event = (title: Title): Title => {
    const { year: _year, durationSeconds: _length, rating: _rating, ratings: _ratings, ...rest } = title;
    return { ...rest, name: 'Texans at Eagles', summary: 'National Football League', genres: [],
      event: { label: 'NFL', league: 'National Football League', startsAt: start } };
  };
  const rewrite = (value: unknown): unknown => Array.isArray(value) ? value.map(rewrite)
    : value && typeof value === 'object'
      ? (value as Title).id === id && 'kind' in value && 'name' in value ? event(value as Title)
        : Object.fromEntries(Object.entries(value).map(([key, part]) => [key, rewrite(part)]))
      : value;
  const asked: string[] = [];
  const answers = (url: URL) => /^\/vela\/v0\/(bootstrap|rows.*|titles\/title-1-2)$/.test(url.pathname);
  await page.route(answers, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(id)) asked.push(url.searchParams.get('timezone') ?? '');
    const answer = await route.fetch();
    if (!answer.ok() || !(answer.headers()['content-type'] ?? '').includes('json')) { await route.fulfill({ response: answer }); return; }
    const body = rewrite(await answer.json()) as { title?: Title; canPlay?: boolean };
    if (url.pathname.endsWith(id)) body.canPlay = false;
    await route.fulfill({ response: answer, json: body });
  });
  try {
    await app.open('/vela/');
    await expect(screen.getByRole('link', /Open Texans at Eagles, Tomorrow 7:30\sPM/).or(screen.getByRole('button', /Open Texans at Eagles, Tomorrow 7:30\sPM/)).first()).toBeVisible({ timeout: 45_000 });
    await app.screenshot('event-home');
    await app.open('/vela/title/' + id);
    await expect(screen.getByRole('heading', 'Texans at Eagles')).toBeVisible();
    await expect(screen.getByText('NFL', { exact: true })).toBeVisible();
    await expect(screen.getByText(/Tomorrow 7:30\sPM/).first()).toBeVisible();
    await expect(screen.getByText('Film', { exact: true })).toHaveCount(0);
    // Nothing to play, and nothing to do with a game nobody has played yet.
    for (const action of ['detail-play', 'detail-watch-played', 'detail-watch-favourite', 'detail-watch-watchlist', 'detail-add-playlist', 'detail-download']) {
      await expect(screen.getByTestId(action)).toHaveCount(0);
    }
    expect(asked.length).toBeGreaterThan(0);
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(new Set(asked)).toEqual(new Set([zone]));
    await app.screenshot('event-page');
  } finally {
    await page.unroute(answers);
    await app.open('/vela/');
  }
});
