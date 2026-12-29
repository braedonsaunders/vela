// Ambient video only gets a short window after launch or genuine viewer input.
const PREVIEW_IDLE_MS = 60_000;
let lastInputAt = Date.now();
const listeners = new Set<() => void>();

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
    const remaining = lastInputAt + PREVIEW_IDLE_MS - Date.now();
    update(remaining > 0);
    if (remaining > 0) timer = setTimeout(check, remaining);
  };
  const wake = () => {
    if (timer === undefined) check();
  };
  listeners.add(wake);
  check();
  return () => {
    listeners.delete(wake);
    clearTimeout(timer);
  };
}
