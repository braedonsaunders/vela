// What the route asked to play decides whether the chrome is live, as much as the plan does:
// a channel or a live library is live from the first frame, before a plan arrives and when
// none ever does (a refused start).
import type { PlaybackPlan } from '@vela/player-api';
import { guideClockEpoch, guideClockRows, guideRowById, type GuideChannel, type GuideModel } from '@vela/core';
import type { LiveView } from '../guide/controller';
import type { ChromeTarget } from './context';

/** Watch reads the listings for one channel and whether its keypad is dialling. */
export function watchGuideSnapshot(channelId: string, current: () => Pick<LiveView, 'guide' | 'watchZap'> | undefined) {
  let previousGuide: GuideModel | null = null;
  let previousChannel: GuideChannel | undefined;
  let snapshot: { guide: GuideModel | null; dialled: boolean } = { guide: null, dialled: false };
  return () => {
    const view = current();
    const guide = view?.guide ?? null;
    const dialled = Boolean(view?.watchZap);
    if (previousGuide === guide && snapshot.dialled === dialled) return snapshot;
    const channel = previousGuide === guide ? previousChannel : guide && channelId
      ? guideRowById(guideClockRows(guide), channelId) : undefined;
    if (guide?.tuneOrder !== previousGuide?.tuneOrder || channel !== previousChannel || snapshot.dialled !== dialled ||
      (channel && (guide?.startsAt !== previousGuide?.startsAt || guideClockEpoch(guide) !== guideClockEpoch(previousGuide)))) {
      snapshot = { guide, dialled };
    }
    previousGuide = guide;
    previousChannel = channel;
    return snapshot;
  };
}

export function isLiveTarget(target: ChromeTarget | undefined): boolean {
  return target?.kind === 'channel' || target?.kind === 'library-live';
}

/** Whether the chrome is live, and the channel it zaps from. */
export function liveWatchOf(plan: PlaybackPlan | null, target: ChromeTarget | undefined): { live: boolean; channelId: string } {
  const channelId = plan?.channelId || (target?.kind === 'channel' ? target.id : '');
  return { live: !!channelId || !!plan?.live || target?.kind === 'library-live', channelId };
}

/**
 * A programme from the channel's archive: Start over (the programme on air from its beginning, still
 * growing) or a catch-up (one that has ended), and the channel Back to live returns to.
 */
export function catchUpWatchOf(plan: PlaybackPlan | null, target: ChromeTarget | undefined): { kind: 'startOver' | 'catchUp'; channelId: string } | null {
  const channelId = plan?.catchUp?.channelId || (!plan && (target?.kind === 'programme' ? target.channelId ?? '' : ''));
  if (!channelId) return null;
  const startOver = plan ? plan.live?.mode === 'startOver' : target?.kind === 'programme' && target.from === 'start';
  return { kind: startOver ? 'startOver' : 'catchUp', channelId };
}
