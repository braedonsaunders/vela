// What Live TV needs from the server: the lineup and listings (the adapter's LiveTv capability),
// and a channel session for the preview tile, which it must also be able to stop. The app builds
// one from its adapter; nothing under widgets/ issues a request of its own.
import { VelaError, type GuideApi } from '@vela/core';
import type * as V from '@vela/protocol/types';
import { previewTiming } from './diagnostics';

export interface LiveSource extends GuideApi {
  /** A playback plan for a channel. The app adds its device and client capabilities. */
  tune(channelId: string, signal?: AbortSignal): Promise<V.PlaybackPlan>;
  /** Ends the plan's session at the server. Resolves only once the server confirmed it. */
  stop(plan: V.PlaybackPlan): Promise<void>;
}

/** The adapter operations a LiveSource is made of (core's ServerAdapter and LiveTv shapes). */
export interface LiveAdapter extends GuideApi {
  startPlayback(request: V.PlaybackRequest, signal?: AbortSignal, mark?: (event: string) => void): Promise<V.PlaybackPlan | V.PlaybackPreparing>;
  command(
    sessionId: string,
    command: Extract<V.SessionCommand, { kind: 'seek' | 'pause' | 'resume' | 'stop' }>,
  ): Promise<V.PlaybackPlan>;
}

const key = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const previewStartGates = new Set([
  'sign_in_wait', 'sign_in_ready', 'validation_wait', 'validation_ready',
  'session_credentials_wait', 'session_credentials_ready', 'capabilities_wait', 'capabilities_ready',
  'client_declare', 'http_auth_wait', 'http_auth_ready', 'http_auth_refresh',
]);

/** A LiveSource over an adapter. A channel that answers "preparing" has no picture to preview. */
export function liveSource(adapter: LiveAdapter, client: V.ClientCapabilities): LiveSource {
  return {
    channels: (cursor, limit) => adapter.channels(cursor, limit),
    guideLineup: adapter.guideLineup?.bind(adapter),
    guide: query => adapter.guide(query),
    guideWindow: adapter.guideWindow?.bind(adapter),
    guideWindowCapacity: adapter.guideWindowCapacity?.bind(adapter),
    async tune(channelId, signal) {
      const mark = process.env.EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS === '1' ? (event: string) => {
        if (event === 'http_dispatch') previewTiming('dispatched', channelId);
        else if (previewStartGates.has(event)) previewTiming(`gate ${event}`, channelId);
      } : undefined;
      const answer = await adapter.startPlayback({ channelId, client, idempotencyKey: key('tune') }, signal, mark);
      if ('state' in answer && answer.state === 'preparing')
        throw new Error(`Channel ${channelId} is not ready to play`);
      return answer as V.PlaybackPlan;
    },
    async stop(plan) {
      const stop = ({ sourceGeneration, seekGeneration }: V.Generations, idempotencyKey: string) =>
        adapter.command(plan.sessionId, { kind: 'stop', sourceGeneration, seekGeneration, idempotencyKey });
      try {
        // The player can stop this session too. A server refuses one key with two bodies, so the guide has its own.
        await stop(plan, `guide-stop-${plan.sessionId}-${plan.sourceGeneration}-${plan.seekGeneration}`);
      } catch (error) {
        if (!(error instanceof VelaError)) throw error;
        // Ended, expired or unknown: the server holds nothing for this session any more.
        if (error.status === 404 || error.status === 410 || error.detail.code === 'session_ended') return;
        // A stop can race a server-side generation change; it names the current ones.
        const current = error.detail.code === 'stale_generation' ? error.detail.currentGenerations : undefined;
        if (!current) throw error;
        try { await stop(current, key('stop')); } catch (retryError) {
          if (retryError instanceof VelaError && (retryError.status === 404 || retryError.status === 410 || retryError.detail.code === 'session_ended')) return;
          throw retryError;
        }
      }
    },
  };
}
