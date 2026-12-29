// Live TV: a day of the channel guide, and what a channel is airing now (the player's title).
// Offered only by a server with the LiveTv capability; elsewhere every read fails honestly.
import type * as V from '../wire';
import { hasClientDeclaration, hasEventStream, hasLiveRecordings, hasLiveTv, hasMultiview, hasTileReplan } from '../adapter/capabilities';
import type { RecordingOffer, RecordingsApi } from '../live/recordings';
import { followSession } from '../protocol/events';
import { randomId } from '../protocol/id';
import { VelaError } from '../adapter/errors';
import type { Connection } from '../adapter/connection';
import type { TransportCommand } from '../adapter';
import type { Images } from '../discovery/artwork';
import { dropGuideScopes, guideFocus, liveIdentity, loadGuide, type GuideApi, type GuideModel } from '../live/guide';
import type { Playback } from './playback';
import type { Session } from './session';
import { failed, loading, ready, type Loadable, type StateBox } from './state';
import type { VelaState } from './index';

export interface LiveState {
  /** Guide days by offset from today (0: today). */
  guide: Record<number, Loadable<GuideModel>>;
}

export const initialLive: LiveState = { guide: {} };

/** The selected server's live TV, for a live controller: listings, and tuning that returns validated plans. */
import { catchUpOffer, type CatchUpOffer } from '../live/timeshift';
export interface LiveTvAccess {
  api: GuideApi & {
    startPlayback(request: V.PlaybackRequest, signal?: AbortSignal, mark?: (event: string) => void): Promise<V.PlaybackPlan | V.PlaybackPreparing>;
    command(sessionId: string, command: TransportCommand): Promise<V.PlaybackPlan>;
  };
  client: V.ClientCapabilities;
  /** The server and viewer: what listings are cached under and the remembered channel is kept by. */
  scope: string;
  images: Images;
  /** Server-owner policy. Older servers omit it and retain the original automatic preview. */
  previewMode: V.LivePreviewMode;
  /** Catch-up and timeshift (features.liveCatchUp): past programmes and Start over, and the rewind window. */
  catchUp: CatchUpOffer;
  /** Multiview groups (features.multiview); absent where the server has none. Tiles join with
   * PlaybackRequest.multiview through `api.startPlayback`. */
  multiview?: {
    maxTiles: number;
    create(): Promise<V.MultiviewGroup>;
    /** Ends every tile of the group. */
    end(groupId: string): Promise<void>;
    /** A tile's session replanned at a new height (spec B); absent on servers without it. */
    replan?(plan: V.PlaybackPlan, maxHeight: number): Promise<V.PlaybackPlan>;
  };
  /** Recording from the guide (features.liveRecording); absent where the server or viewer has none. */
  recordings?: { offer: RecordingOffer; api: RecordingsApi };
  /** Follows one live session's stream until it closes or `signal` aborts: its validated plans and the
   * live event on air. Absent where the server streams no session events. */
  follow?(sessionId: string, on: { plan(plan: V.PlaybackPlan): void; liveEvent(liveEvent: V.LiveEventRef | null): void }, signal: AbortSignal): Promise<void>;
}

export class Live {
  constructor(
    private readonly box: StateBox<VelaState>,
    private readonly session: Session,
    private readonly playback: Playback,
  ) {
    session.onReset(() => {
      dropGuideScopes();
      this.box.update('live', () => initialLive);
    });
  }

  private async tv(): Promise<{ connection: Connection; api: Connection['adapter'] & Parameters<typeof loadGuide>[0] }> {
    const connection = await this.session.ready();
    const api = connection.adapter;
    if (!hasLiveTv(api)) throw new Error('Live TV is not offered by this server');
    return { connection, api };
  }

  /** The selected server's live TV, or null when it offers none. Read again after a session change. */
  async access(): Promise<LiveTvAccess | null> {
    const epoch = this.session.epoch;
    const connection = await this.session.ready();
    if (epoch !== this.session.epoch) return null;
    const adapter = connection.adapter;
    if (!hasLiveTv(adapter)) return null;
    const viewerFeatures = this.session.features ?? await adapter.viewerLiveFeatures?.();
    if (epoch !== this.session.epoch) return null;
    const features = viewerFeatures ?? (await adapter.describe()).features;
    if (epoch !== this.session.epoch || features.liveTV?.available !== true) return null;
    const previewMode = features.livePreview?.available === false ? 'off' : features.livePreview?.mode ?? 'auto';
    if (previewMode === 'auto' && hasClientDeclaration(adapter)) {
      // Let the first guide days and client declaration start independently.
      // Playback still waits for the same declared session before sending its tune.
      void this.session.negotiate(adapter).catch(() => undefined);
    }
    const [tokens, client, images] = await Promise.all([
      this.session.tokens(connection), this.session.declared('embedded'), connection.images(),
    ]);
    if (epoch !== this.session.epoch) return null;
    const server = this.playback.server;
    const recordingFeature = features.liveRecording;
    const recordingV2 = (recordingFeature?.version ?? 0) >= 2;
    const bodylessDelete = recordingV2 && recordingFeature?.bodylessDelete === true;
    const current = <T>(read: () => Promise<T>): Promise<T> => {
      if (epoch !== this.session.epoch) return Promise.reject(new VelaError({
        class: 'transient', code: 'guide_closed', message: 'Guide closed', retry: { allowed: false },
      }, 499));
      return read();
    };
    const lineup: GuideApi['guideLineup'] = adapter.guideLineup?.bind(adapter);
    const window = adapter.guideWindow?.bind(adapter);
    return {
      api: {
        channels: (cursor, limit) => current(() => adapter.channels(cursor, limit)),
        guideLineup: lineup ? (...args) => current(() => lineup(...args)) : undefined,
        guide: query => current(() => adapter.guide(query)),
        guideWindow: window ? query => current(() => window(query)) : undefined,
        guideWindowCapacity: () => epoch === this.session.epoch ? adapter.guideWindowCapacity?.() : undefined,
        startPlayback: (request, signal, mark) => server.startPlayback(request, signal, mark),
        command: (sessionId, command) => server.command(sessionId, command),
      },
      // The guide owns one session through preview, Watch and Back. Plan it for the
      // embedded engine so the preview can render both before and after Watch.
      client,
      scope: `${connection.record.id}|${tokens?.viewer.id ?? ''}`,
      images,
      previewMode,
      catchUp: catchUpOffer(features),
      ...(hasMultiview(adapter) && features.multiview?.available ? {
        multiview: {
          maxTiles: features.multiview.maxTiles,
          create: () => adapter.createMultiview({ device: this.session.device, idempotencyKey: randomId() }),
          end: async (groupId: string) => { await adapter.endMultiview(groupId, { idempotencyKey: randomId() }); },
          ...(hasTileReplan(adapter) ? {
            replan: (plan: V.PlaybackPlan, maxHeight: number) => adapter.replanTile(plan.sessionId, {
              kind: 'replan', maxHeight, sourceGeneration: plan.sourceGeneration, seekGeneration: plan.seekGeneration, idempotencyKey: randomId(),
            }),
          } : {}),
        },
      } : {}),
      ...(hasLiveRecordings(adapter) && recordingFeature?.available ? {
        recordings: {
          offer: { series: recordingFeature.series === true },
          api: {
            list: (query: V.LiveRecordingsQuery, signal?: AbortSignal) => adapter.liveRecordings(query, signal),
            record: async (programmeId: string, series: boolean, idempotencyKey: string) => {
              if (series && recordingV2 && recordingFeature.rules === true && adapter.createRecordingRule) {
                const answer = await adapter.createRecordingRule({ programmeId, idempotencyKey });
                return { ...answer, kind: 'rule' } as const;
              }
              const answer = await adapter.recordProgramme({ programmeId, series, idempotencyKey });
              if (series && answer.rule && !answer.recording) return { kind: 'rule', rule: answer.rule } as const;
              if (!series && answer.recording && !answer.rule) return { kind: 'recording', recording: answer.recording } as const;
              throw new Error('Unexpected Live TV recording response');
            },
            cancel: async (id: string, idempotencyKey: string) => { await adapter.cancelRecording(id, { idempotencyKey }, bodylessDelete); },
            cancelRule: async (id: string, idempotencyKey: string) => { await adapter.cancelRecordingRule(id, { idempotencyKey }, bodylessDelete); },
          },
        },
      } : {}),
      ...(hasEventStream(adapter) ? {
        follow: (sessionId: string, on: { plan(plan: V.PlaybackPlan): void; liveEvent(liveEvent: V.LiveEventRef | null): void }, signal: AbortSignal) =>
          followSession(adapter, plan => connection.plan(plan), sessionId, on.plan, signal, on.liveEvent),
      } : {}),
    };
  }

  /** One day of listings, read again when asked (airing state is projected at the read). */
  async guide(day: number): Promise<void> {
    const epoch = this.session.epoch;
    const set = (value: Loadable<GuideModel>) =>
      this.box.update('live', live => ({ ...live, guide: { ...live.guide, [day]: value } }));
    const previous = this.box.get().live.guide[day];
    set(loading(previous));
    try {
      const { connection, api } = await this.tv();
      const tokens = await this.session.tokens(connection);
      const scope = `${connection.record.id}|${tokens?.viewer.id ?? ''}`;
      const model = await loadGuide(api, day, Date.now(), scope, await connection.images());
      if (epoch === this.session.epoch) set(ready(model));
    } catch (error) {
      if (epoch === this.session.epoch) set(failed(error, previous));
    }
  }

  /** The player's title for a channel: the channel, and what it is airing now. */
  async identity(channelId: string): Promise<{ title: string }> {
    const { connection, api } = await this.tv();
    const tokens = await this.session.tokens(connection);
    return liveIdentity(api, channelId, Date.now(), undefined, `${connection.record.id}|${tokens?.viewer.id ?? ''}`);
  }

  /** Where a server timestamp falls in the guide: its day offset (-1 outside the week) and minute. */
  focus(at: string): { day: number; minute: number } {
    return guideFocus(at, Date.now());
  }
}
