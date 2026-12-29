import { guideClockEpoch, guideClockProgramme, type GuideModel, type GuideProgramme } from '@vela/core';
import { useMemo, useSyncExternalStore } from 'react';
import { useLiveContext } from './live';

import { guideMinute, shownGuideMinute } from './content';

/** Subscribe at the marker, so clock changes never invalidate the grid or its rows. */
export function useGuideMinute(shown: number | GuideModel, enabled = true): number {
  const live = useLiveContext();
  const read = () => {
    const guide = live?.controller.view().guide;
    return guideMinute(typeof shown === 'number' ? guide?.nowMinute ?? shown : shownGuideMinute(guide, shown));
  };
  return useSyncExternalStore(enabled ? live?.controller.subscribe ?? noClock : noClock, read, read);
}

const noClock = () => () => {};

/** Only mounted cells and channel rows subscribe to elapsed time. */
export function useGuideClockEpoch(enabled = true): number | undefined {
  const controller = useLiveContext()?.controller;
  const read = () => guideClockEpoch(controller?.view().guide);
  return useSyncExternalStore(enabled ? controller?.subscribe ?? noClock : noClock, read, read);
}

export function useGuideCellClock(programme: GuideProgramme, fallback: number) {
  const controller = useLiveContext()?.controller;
  const read = useMemo(() => {
    let epoch: number | undefined;
    let previous = { programme, minute: fallback };
    return () => {
      const model = controller?.view().guide;
      const now = guideClockEpoch(model);
      if (now === epoch) return previous;
      epoch = now;
      const current = guideClockProgramme(programme, now);
      const minute = guideMinute(model?.nowMinute ?? fallback);
      const before = previous.programme;
      if (current.airing !== before.airing || current.ended !== before.ended || current.replay !== before.replay
        || current.airing && minute !== previous.minute) previous = { programme: current, minute };
      return previous;
    };
  }, [controller, programme, fallback]);
  return useSyncExternalStore(controller?.subscribe ?? noClock, read, read);
}
