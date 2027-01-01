import type { GuideChannelIdentity } from './channel-layout';
import { guideClockChannel, msg, type GuideChannel } from '@vela/core';
import type { PhoneGuideActivation } from './phone-activation';
import { RULER } from './geometry';
import type { GuideLook } from './look';

export interface TouchGuideStyle {
  count?: string;
  nowList: boolean;
  small: boolean;
  phone: boolean;
  fixedPreview?: boolean;
  compactRows?: boolean;
  landscapeRows?: boolean;
  landscapeCell?: { top: number; height: number; title: number; detail: number; gap: number; edge: number };
  topInToolbar?: boolean;
  compactHeader?: boolean;
  identity?: GuideChannelIdentity;
  activation?: PhoneGuideActivation;
  ruler: number;
  controlRadius: number;
  bottom: number;
  leading: number;
  trailing: number;
  reserve: number;
  groupSwipe: boolean;
  reduceMotion: boolean;
  fontScale: number;
  colours: Record<string, string>;
  fonts: Record<string, string>;
  labels: { watch: string; details: string; top: string; guide: string; earlier: string; later: string; empty: string };
  rows: { id: string; favourite: boolean; group: string; now: string; airing: boolean; progress: number; remaining: string; next: string; watch: string; unavailable: boolean; empty: boolean; loading: boolean }[];
}

export function nativeTouchData(
  visible: GuideChannel[], epoch: number | undefined, look: GuideLook, small: boolean, compact: boolean, nowList: boolean,
  phone: boolean, reserve: number, fontScale: number, still: boolean, groups: boolean,
  insets?: { bottom: number; left: number; right: number },
  nativeAndroid = false,
): TouchGuideStyle {
  return {
    nowList, small: small || compact, phone, ruler: RULER, controlRadius: look.radiusControl, bottom: insets?.bottom ?? 0,
    leading: insets?.left ?? 0, trailing: insets?.right ?? 0, reserve, groupSwipe: groups,
    reduceMotion: still, fontScale,
    fonts: Object.fromEntries([400, 500, 600, 620, 640, 650, 680, 700, 750].map(w => [w, String(look.font(w).fontFamily ?? '')])),
    colours: { ruler: look.ruler, edge: look.edge, edgeStrong: look.edgeStrong, hour: look.hour, half: look.half,
      now: look.now, liveInk: look.liveInk, quiet: look.inkQuiet, secondary: look.inkSecondary, cell: look.cell,
      cellHover: look.cellHover, track: look.track, shadow: look.shadow, popover: look.ui.popover },
    labels: { earlier: msg('ui.earlierProgrammes'), later: msg('ui.laterProgrammes'), watch: msg('live.watch'), details: msg('cardMenu.openDetails'), top: msg('live.backToTop'), empty: msg('live.noListings'),
      guide: msg(nowList ? 'live.onNow' : 'ui.programmeGuideUseArrowKeysToMoveAndEnterToWatch') },
    rows: visible.map(original => {
      if (nativeAndroid && !nowList) {
        // The Android grid takes its programmes and rail facts from the grid payload.
        // Its accessibility rail only needs the channel action label from this list.
        return { id: original.id, favourite: original.favorite, group: original.group, now: '', airing: false,
          progress: 0, remaining: '', next: '', watch: msg('ui.watchChannel', { channel: original.name }),
          unavailable: false, empty: false, loading: false };
      }
      const c = guideClockChannel(original, epoch);
      return { id: c.id, favourite: c.favorite, group: !c.listingsLoaded || c.listed ? c.group : msg('live.noListings'),
        now: c.now || (!c.listingsLoaded ? '' : msg(c.listed ? 'live.nothingNow' : 'live.noListings')),
        airing: !!c.now, progress: c.nowProgress, remaining: c.nowId ? c.nowRemaining : '', next: c.nextLabel,
        watch: msg('ui.watchChannel', { channel: c.name }),
        unavailable: c.listingsUnavailable === true, empty: c.listingsUnavailable === true || (c.listingsLoaded && !c.listed), loading: !c.listingsLoaded && !c.listingsUnavailable };
    }),
  };
}
