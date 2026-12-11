/** Delay renderer tasks while the browser's native video clock keeps playing. */
export function blockAfterNextSeek() {
  const stage = document.querySelector('[data-testid="watch-stage"]');
  const video = Array.from(stage?.querySelectorAll('*') ?? [])
    .map(element => element.shadowRoot?.querySelector('video')).find(Boolean);
  if (!video) throw new Error('The mock needs a native video element');

  video.addEventListener('seeked', () => {
    const landed = video.currentTime;
    video.addEventListener('loadstart', () => {
      document.documentElement.dataset.mockSeekReopened = 'true';
    }, { once: true });
    // Cross the first stall deadline before queued position reports can run.
    const start = performance.now();
    while (performance.now() - start < 13_000) { /* deterministic renderer delay */ }
    document.documentElement.dataset.mockSeekLanded = String(landed);
  }, { once: true });
  return null;
}
