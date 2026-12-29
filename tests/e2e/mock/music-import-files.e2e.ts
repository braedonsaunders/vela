import { expect } from 'e2e';
import { test } from '@e2e-dev/web';
import { readFile } from 'node:fs/promises';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

test('two files picked together show separate automatic and review results', async ({ app, browser, screen }) => {
  await signInMockViewer(app, screen);
  await app.open('/vela/library/music');
  await screen.getByTestId('music-library-tools').tap();
  await screen.getByTestId('music-tools-import').tap();
  // The library view slides between its scenes; the form is drawn in both until that ends.
  await expect(screen.getByTestId('music-import-form')).toHaveCount(1);
  await screen.getByRole('radio', 'M3U, CSV, or JSON file').tap();
  await expect(screen.getByText('Unpack your download and choose JSON or CSV files. Matched music is added automatically.',
    { exact: true })).toBeVisible();

  const page = runningBrowserPage(new URL(await browser.url()).origin);
  const folder = new URL('../../../mock-server/fixtures/import/', import.meta.url);
  const json = JSON.parse(await readFile(new URL('Library Export.json', folder), 'utf8'));
  const tracks = [...json.tracks, ...Array.from({ length: 98 }, () => ({ track: 'Paper Boats', artist: 'The Hollow Lanterns' }))];
  const csv = await readFile(new URL('Corner Booth.csv', folder));
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('radio', { name: 'Choose files…', exact: true }).click();
  const picker = await chooser;
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles([
    { name: 'Library Export.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ tracks })) },
    { name: 'Corner Booth.csv', mimeType: 'text/csv', buffer: csv },
  ]);

  await expect(screen.getByText('Library Export.json', { exact: true })).toBeVisible();
  await expect(screen.getByText('Corner Booth.csv', { exact: true })).toBeVisible();
  await page.getByTestId('music-import-file-start').click();
  const current = screen.getByTestId('music-import-current-file');
  await expect(current.getByText('File 1 of 2 · Library Export.json', { exact: true })).toBeVisible();
  await expect(current.getByText('50 / 100', { exact: true })).toBeVisible();
  await expect(current.getByTestId('music-import-applied')).toHaveText('Added: 49');

  const automatic = screen.getByTestId('music-import-file-result-1');
  await expect(automatic.getByTestId('music-import-applied')).toHaveText('Added: 99');
  await expect(automatic.getByText('Unmapped Path', { exact: true })).toBeVisible();
  await expect(automatic.getByText('From another album', { exact: true })).toBeVisible();
  await expect(automatic.getByText('Lanterns', { exact: true })).toBeVisible();
  await expect(automatic.getByText('Clouds → Windows', { exact: true })).toBeVisible();
  await expect(automatic.getByTestId('music-import-save-name')).toHaveCount(0);
  await expect(automatic.getByTestId('music-import-save')).toHaveCount(0);

  const review = screen.getByTestId('music-import-file-result-2');
  await expect(review.getByText('File 2 of 2 · Corner Booth.csv', { exact: true })).toBeVisible();
  await expect(review.getByTestId('music-import-applied')).toHaveCount(0);
  await expect(review.getByTestId('music-import-save-name')).toHaveValue('Corner Booth');
  await expect(review.getByTestId('music-import-ambiguous-toggle-0')).toBeVisible();
  await review.getByTestId('music-import-ambiguous-toggle-0').tap();
  await expect(review.getByTestId('music-import-picker-0')).toBeVisible();
});
