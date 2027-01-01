// Ambient video only gets a short window after launch or genuine viewer input.
const PREVIEW_IDLE_MS = 60_000;
/** Somebody is listening to a preview with sound: it lasts like a programme's half hour. */
const PREVIEW_LISTENING_MS = 30 * 60_000;
let lastInputAt = Date.now();
let audible = false;
const listeners = new Set<(restart?: boolean) => void>();

export function notePreviewSound(next: boolean): void {
  if (audible === next) return;
  audible = next;
  for (const listener of listeners) listener(true);
}

export function notePreviewActivity(): void {
  lastInputAt = Date.now();
  for (const listener of listeners) listener();
}

/** Back can return to Live TV without delivering a preview input event. */
export function notePreviewNavigation(previousPath: string, path: string): void {
  if (previousPath.startsWith('/watch/') && path === '/live') notePreviewActivity();
}

export function watchPreviewActivity(update: (recent: boolean) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    timer = undefined;
    const remaining = lastInputAt + (audible ? PREVIEW_LISTENING_MS : PREVIEW_IDLE_MS) - Date.now();
    update(remaining > 0);
    if (remaining > 0) timer = setTimeout(check, remaining);
  };
  const wake = (restart = false) => {
    if (restart) clearTimeout(timer);
    if (restart || timer === undefined) check();
  };
  listeners.add(wake);
  check();
  return () => {
    listeners.delete(wake);
    clearTimeout(timer);
  };
}
