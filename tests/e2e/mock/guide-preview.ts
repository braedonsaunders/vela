import type { runningBrowserPage } from '../muted-browser';

/** The guide shows a place to tune in until a viewer picks a channel; a channel played before comes back by itself. */
export async function tuneGuideIn(page: ReturnType<typeof runningBrowserPage>, channel?: string) {
  const mute = page.getByTestId('guide-preview-mute');
  const tuneIn = page.getByRole('button', channel ? { name: `Tune in to ${channel}`, exact: true } : { name: /^Tune in to / });
  await mute.or(tuneIn).first().waitFor({ state: 'visible', timeout: 45_000 });
  if (await tuneIn.isVisible()) await tuneIn.click();
}
