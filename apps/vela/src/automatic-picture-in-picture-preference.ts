import { VelaPlayer } from '@vela/player';
import { automaticPictureInPictureRow } from '@vela/skin/src/widgets/playback-settings';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

const preference = VelaPlayer.automaticPictureInPicturePreference;
const listeners = new Set<() => void>();
let enabled: boolean | null = null;
let revision = 0;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const read = () => enabled;

async function update(value: boolean | null) {
  const request = ++revision;
  const next = await preference?.(value) ?? null;
  if (revision !== request || next === enabled) return;
  enabled = next;
  for (const listener of listeners) listener();
}

function useAutomaticPictureInPicture(active: boolean) {
  const current = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (!active || !preference) return;
    const refresh = () => { void update(null).catch(() => {}); };
    refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active' && enabled === null) refresh();
    });
    return () => sub.remove();
  }, [active]);
  return current;
}

export function useAutomaticPreviewPictureInPicture(): boolean | null {
  return useAutomaticPictureInPicture(true);
}

export function useAutomaticPictureInPicturePreference(active: boolean) {
  const current = useAutomaticPictureInPicture(active);
  const [pending, setPending] = useState(false);
  if (!active || !preference) return;
  return automaticPictureInPictureRow(current, pending, next => {
    setPending(true);
    void update(next).catch(() => {}).finally(() => setPending(false));
  });
}
