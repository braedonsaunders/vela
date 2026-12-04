export function watchViewerVisibility(away: (value: boolean) => void): () => void {
  const visibility = () => away(document.hidden);
  const pagehide = () => away(true);
  visibility();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', pagehide);
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', pagehide);
  };
}
