/** A departing native list can still own focus during the React commit. Ask on
 * the next frame, and retry until the returning control reports focus. */
export function restoreTvPanelFocus(request: () => void, confirmed: () => boolean): () => void {
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const restore = () => {
    if (attempts && confirmed()) return;
    request();
    if (++attempts < 6) timer = setTimeout(restore, 48);
  };
  timer = setTimeout(restore, 16);
  return () => clearTimeout(timer);
}
