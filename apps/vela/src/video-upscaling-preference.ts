import { VelaPlayer } from '@vela/player';
import { videoUpscalingRow } from '@vela/skin/src/widgets/playback-settings';
import { useEffect, useState } from 'react';

export function useVideoUpscalingPreference(active: boolean) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const preference = VelaPlayer.videoUpscalingPreference;
  useEffect(() => {
    if (!active || !preference) {
      setEnabled(null);
      return;
    }
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void preference(null).then(
        value => { if (revision === request) setEnabled(value); },
        () => { if (revision === request) setEnabled(null); },
      );
    };
    const unsubscribe = VelaPlayer.onVideoUpscalingChanged?.(refresh);
    refresh();
    return () => { revision++; unsubscribe?.(); };
  }, [active, preference]);

  if (!active || !preference) return;
  return videoUpscalingRow(enabled, next => {
    setPending(true);
    void preference(next).catch(() => {}).finally(() => setPending(false));
  }, !pending);
}
