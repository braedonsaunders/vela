import { guideClockChannelById } from '@vela/core';
// Multiview for the signed-in server: one MultiviewController per server and viewer with live TV,
// disposed when either changes. "Add to multiview" anywhere adds a channel and opens /multiview.
import { quietPlayback } from '@vela/skin/src/quiet-playback';
import { router } from './router';
import { useEffect, useMemo, useState } from 'react';
import type { Vela as Store } from '@vela/core';
import type { LiveController } from '@vela/skin/src/widgets/guide';
import { MultiviewController, type MultiviewSource } from '@vela/skin/src/widgets/multiview';
import type { MultiviewOpenOptions } from '@vela/skin/src/widgets/multiview/context';
import { liveSource } from '@vela/skin/src/widgets/guide';
import { registerMultiview } from './multiview-registry';
import { watchViewerVisibility } from './data/viewer-visibility';
import type * as V from '@vela/protocol/types';

const key = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** The live access's operations as a multiview source. A server without multiview groups (or with
 * none offered) plays tiles as ordinary live sessions. */
function multiviewSource(access: NonNullable<Awaited<ReturnType<Store['live']['access']>>>): MultiviewSource {
  const live = liveSource(access.api, access.client);
  const groups = access.multiview;
  return {
    open: async () => (groups ? await groups.create() : { groupId: '', maxTiles: 4 }),
    close: async groupId => { if (groups && groupId) await groups.end(groupId); },
    async tune(channelId, multiview) {
      const request: V.PlaybackRequest = { channelId, client: access.client, idempotencyKey: key('tile'), ...(multiview.groupId ? { multiview } : {}) };
      const answer = await access.api.startPlayback(request);
      if ('state' in answer && answer.state === 'preparing') throw new Error(`Channel ${channelId} is not ready to play`);
      return answer as V.PlaybackPlan;
    },
    stop: plan => live.stop(plan),
    ...(groups?.replan ? { replan: groups.replan } : {}),
    ...(access.follow ? { follow: access.follow } : {}),
  };
}

export function useMultiviewController(store: Store, session: number | null, live: LiveController | null) {
  const [controller, setController] = useState<MultiviewController | null>(null);
  useEffect(() => {
    if (session === null || !live) return;
    let made: MultiviewController | null = null;
    let current = true;
    let unwatch: (() => void) | undefined;
    store.live.access().then(access => {
      if (!current || !access) return;
      made = new MultiviewController({
        source: multiviewSource(access),
        channelName: id => guideClockChannelById(live.view().guide, id)?.name ?? '',
        report: (operation, error) => { if (__DEV__) console.warn(`[vela-multiview] ${operation}`, error instanceof Error ? error.message : error); },
        startSilent: quietPlayback(),
        livePictureLog: message => store.diagnostics.ring.log('warn', 'playback', message),
      });
      unwatch = watchViewerVisibility(away => made?.setViewerVisible(!away));
      setController(made);
    }, () => undefined);
    return () => {
      current = false;
      unwatch?.();
      made?.dispose();
      setController(null);
    };
  }, [store, session, live]);
  const value = useMemo(() => controller ? {
    controller,
    open(channelId?: string, options?: MultiviewOpenOptions) {
      if (channelId) controller.add(channelId, options?.muted);
      if (options?.replace) router.replace('/multiview');
      else router.push('/multiview');
    },
  } : null, [controller]);
  // Plugin screens offer "Add to multiview" for a Live TV channel.
  useEffect(() => value ? registerMultiview(channelId => value.open(channelId)) : undefined, [value]);
  return value;
}
