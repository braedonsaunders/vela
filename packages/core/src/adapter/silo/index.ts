import type { ServerAdapter, TransportCommand } from '..';
import type { TitleActions, TrackCommand, Versions } from '../capabilities';
import type * as V from '../../wire';
import { randomId } from '../../protocol/id';
import { segment, SiloCatalogue, type NativeVersion } from './catalog';
import { siloError } from './client';

interface Account { id: string; username: string }
interface Login { user: Account; access_token: string; refresh_token: string; expires_in: number }
interface TrackIdentity { id: string; index?: number }
interface NativePlan {
  plan_id: string; plan_attempt_key: string; delivery: string; effective_media_file_id: string;
  stream: { protocol: string; url: string; mime_type?: string; headers?: Record<string, string> };
  timeline: { source_start_seconds: number; timeline_offset_seconds: number; can_seek_anywhere: boolean };
  source: { duration_seconds?: number; width?: number; height?: number; video_codec?: string };
  selected_tracks: { audio?: TrackIdentity; subtitle?: TrackIdentity };
  subtitle?: { mode: string; artifact?: { url: string; format: string };
    inventory: { track_id: string; codec?: string; language?: string; label?: string; url?: string; combined_index?: number; unplayable?: boolean }[] };
}
interface Decision { session_id?: string; playback_plan?: NativePlan }
interface Playing {
  upstreamId: string; stopId: string; native: NativePlan; plan: V.PlaybackPlan; request: V.PlaybackRequest; installation: string; versions: NativeVersion[];
  sequence: number; observation: number; serial: Promise<unknown>; mutations: Map<string, V.PlaybackPlan>;
}

const accepted: V.Ack = { accepted: true };
function versionItems(files: NativeVersion[]): V.VersionItem[] {
  const labels = files.map(file => [file.resolution, file.codec_video, file.codec_audio].filter(Boolean).join(' · '));
  return files.map((file, index) => {
    const format = labels[index]!;
    const duplicate = labels.indexOf(format) !== labels.lastIndexOf(format);
    const label = duplicate && format ? `${file.file_name} · ${format}` : format || file.file_name;
    return { id: file.file_id, label, releaseName: file.file_name, sizeBytes: file.file_size, videoCodec: file.codec_video,
      recommended: index === 0, availability: 'instant', source: 'Local' };
  });
}

function declaration(client: V.ClientCapabilities, allowTranscode: boolean) {
  const hls = allowTranscode && (client.hls || client.mse);
  const delivery = (enabled: boolean, containers: string[]) => ({ enabled, supported_on_device: enabled, containers,
    video_codecs: client.videoCodecs, audio_decode_codecs: client.audioCodecs, audio_passthrough_codecs: [],
    subtitles: { sidecar_text: client.subtitleFormats.some(format => ['vtt', 'webvtt'].includes(format)),
      sidecar_bitmap: false, embedded_text: false, embedded_bitmap: false, ass_styling: false, font_attachments: false }, features: [], auth_header_refresh: false, validated_claims: [], transformations: [] });
  return {
    protocol_version: 3, client_features: ['sequenced_progress_v1', 'fixed_media_file_v1', 'seek_reanchor_v1', 'software_video_decode_v1'],
    bandwidth_cap_kbps: client.maxBitrate ? Math.max(100, Math.min(1_000_000, Math.round(client.maxBitrate / 1000))) : undefined,
    client_capabilities: { video_evidence: 'declared', audio_evidence: 'declared', codecs_video: client.videoCodecs,
      codecs_video_hardware: client.videoCodecs, codecs_audio: client.audioCodecs, containers: client.containers, hdr: false },
    client_playback_context: { protocol_version: 3, form_factor: client.device.platform === 'web' ? 'web' : 'mobile',
      app_version: client.device.appVersion, device: { platform: client.device.platform }, output: {},
      deliveries: { original_http: delivery(true, client.containers),
        progressive: delivery(allowTranscode && client.containers.includes('mp4'), ['mp4']), hls: delivery(hls, ['hls']) } },
  };
}

export class SiloAdapter extends SiloCatalogue implements ServerAdapter, Versions {
  private readonly sessions = new Map<string, Playing>();
  private readonly starts = new Map<string, Promise<V.PlaybackPlan>>();

  viewerProfiles() { return this.client.profiles(); }
  selectViewerProfile(id: string, pin?: string) { return this.client.selectProfile(id, pin); }
  validateSession(): Promise<V.Tokens | null> { return this.client.validate(); }
  async signInWithPassword(request: V.SignInRequest): Promise<V.Tokens> {
    return this.client.loginResult(await this.client.public<Login>('auth/login', 'POST', {
      username: request.username, password: request.password,
    }));
  }
  async revokeSession(): Promise<V.Ack> {
    await this.client.request('auth/logout', 'POST');
    this.resetOptionalCapabilities();
    return accepted;
  }
  resetOptionalCapabilities(): void {
    this.sessions.clear();
    this.starts.clear();
  }

  async startDeviceGrant(request: V.DeviceGrantRequest): Promise<V.DeviceGrant> {
    const result = await this.client.public<{ device_code: string; user_code: string; verification_uri: string; expires_at: string; interval: number }>(
      'auth/device/start', 'POST', { device_name: request.device.name, device_platform: request.device.platform, client_purpose: 'device_login' },
    );
    const verify = new URL(result.verification_uri, this.client.api.origin);
    if (!['http:', 'https:'].includes(verify.protocol) || verify.username || verify.password) {
      throw siloError(400, 'invalid_verification_url', 'Invalid device verification address');
    }
    return { deviceCode: result.device_code, userCode: result.user_code, verificationUrl: verify.href,
      expiresAt: result.expires_at, pollIntervalSeconds: result.interval };
  }
  async pollDeviceGrant(request: V.DevicePollRequest): Promise<V.GrantPoll> {
    const result = await this.client.public<{ status: string; tokens?: Login; profile_id?: string; profile_token?: string }>(
      'auth/device/poll', 'POST', { device_code: request.deviceCode },
    );
    if (result.status === 'approved' && result.tokens) {
      return { status: 'approved', tokens: await this.client.loginResult(result.tokens, result.profile_id, result.profile_token) };
    }
    return { status: result.status === 'expired' ? 'expired' : result.status === 'pending' ? 'pending' : 'denied' };
  }

  private async files(id: string): Promise<NativeVersion[]> {
    const result = await this.client.request<{ items: NativeVersion[] }>(`catalog/items/${segment(id)}/versions`);
    return result.items;
  }
  async titleVersions(id: string): Promise<V.TitleVersions> {
    const versions = versionItems(await this.files(id));
    return { titleId: id, selectedVersionId: versions[0]?.id ?? null, versions };
  }
  async clearVersionChoice(id: string): Promise<V.ClearVersionChoiceResponse> {
    return { ...await this.titleVersions(id), cleared: false };
  }
  async titleActions(id: string): Promise<TitleActions> {
    const item = await this.item(id);
    return { watched: true, favorite: true, watchlist: true, notInterested: true,
      removeFromContinue: item.type === 'movie' || item.type === 'episode', watch: this.watch(item),
      versions: versionItems(item.versions ?? []).map(file => ({ id: file.id, name: file.label })) };
  }
  async setTitleWatch(id: string, request: V.WatchRequest): Promise<void> {
    const key = segment(id);
    const changes = [
      ['watched', request.played, 'POST'], ['favorites', request.favorite, 'PUT'],
      ['watchlist', request.watchlisted, 'PUT'], ['not-interested', request.notInterested, 'PUT'],
    ] as const;
    for (const [path, value, method] of changes) {
      if (value !== undefined) await this.client.request(`${path}/${key}`, value ? method : 'DELETE');
    }
    if (request.continueWatching === false) await this.client.request(`progress/${key}/position`, 'DELETE');
  }

  startPlayback(request: V.PlaybackRequest): Promise<V.PlaybackPlan> {
    const known = this.starts.get(request.idempotencyKey);
    if (known) return known;
    const work = this.start(request);
    this.starts.set(request.idempotencyKey, work);
    void work.catch(() => { if (this.starts.get(request.idempotencyKey) === work) this.starts.delete(request.idempotencyKey); });
    if (this.starts.size > 32) this.starts.delete(this.starts.keys().next().value!);
    return work;
  }

  private async start(request: V.PlaybackRequest): Promise<V.PlaybackPlan> {
    if (!request.titleId) throw siloError(400, 'unsupported_playback', 'Silo playback requires a title');
    const [versions, capability, tokens] = await Promise.all([
      this.files(request.titleId), this.client.request<{ installation_id: string; protocol_versions: number[] }>('playback/capabilities'),
      this.credentials.get(),
    ]);
    const requested = request.versionId ?? request.mediaSourceId;
    const file = requested ? versions.find(item => item.file_id === requested) : versions[0];
    if (!file || !tokens || !capability.protocol_versions.includes(3)) throw siloError(422, 'no_playable_source', 'No playable Silo source');
    const decision = await this.client.request<Decision>('playback/start', 'POST', {
      ...declaration(request.client, request.allowTranscode !== false), installation_id: capability.installation_id,
      file_id: file.file_id, profile_id: tokens.viewer.id, playback_attempt_id: request.idempotencyKey,
      quality_preference: 'auto', allow_alternate_versions: !requested, subtitle_fidelity_preference: 'compatible',
      start_position: request.positionSeconds, progress_persistence: 'server',
      audio_track_index: request.audioTrackId === undefined ? undefined : trackIndex(request.audioTrackId),
      subtitle_track_index: request.subtitleTrackId === undefined ? undefined : request.subtitleTrackId === null ? -1 : trackIndex(request.subtitleTrackId),
    });
    const [sessionId, native] = this.decision(decision);
    const plan = this.plan(sessionId, native, request.titleId, versions);
    this.sessions.set(sessionId, { upstreamId: sessionId, stopId: randomId(), native, plan, request, installation: capability.installation_id, versions,
      sequence: 0, observation: -1, serial: Promise.resolve(), mutations: new Map() });
    if (this.sessions.size > 32) this.sessions.delete(this.sessions.keys().next().value!);
    return structuredClone(plan);
  }

  private decision(answer: Decision): [string, NativePlan] {
    const id = answer.session_id, plan = answer.playback_plan;
    if (!id || !plan?.stream?.url) throw siloError(422, 'no_playable_source', 'Silo could not prepare a playable source');
    if (Object.keys(plan.stream.headers ?? {}).length) throw siloError(422, 'unsupported_media_headers', 'Silo returned a media route requiring additional headers');
    return [id, plan];
  }

  private plan(id: string, native: NativePlan, titleId: string, versions: NativeVersion[], previous?: V.PlaybackPlan): V.PlaybackPlan {
    const sourceId = native.effective_media_file_id;
    const file = versions.find(item => item.file_id === sourceId);
    const transport = native.stream.protocol === 'hls' ? 'hls' : 'file';
    const original = native.delivery === 'original_http';
    const path: V.PlaybackPath = {
      id: native.plan_id, sourceId, timelineId: sourceId, readiness: 'ready', url: this.client.media(native.stream.url), transport,
      original, range: transport === 'file', byteLength: original ? file?.file_size : undefined,
      kind: original ? 'direct' : native.delivery === 'server_transcode_hls' ? 'transcode' : 'remux',
      mimeType: native.stream.mime_type || (transport === 'hls' ? 'application/vnd.apple.mpegurl' : 'video/mp4'),
      timelineOriginSeconds: native.timeline.timeline_offset_seconds,
      originalVideo: original ? { codec: native.source.video_codec, width: native.source.width, height: native.source.height } : undefined,
      qualities: [], boundaries: [],
    };
    const audioTracks: V.Track[] = (file?.audio_tracks ?? []).map((track, index) => ({
      id: `audio:${index}`, kind: 'audio', language: track.language || 'und', name: track.language || track.title || `Audio ${index + 1}`,
      codec: track.codec ?? '', channels: track.channels, default: track.default,
    }));
    const subtitleTracks: V.Track[] = (native.subtitle?.inventory ?? []).filter(track => !track.unplayable).map((track, index) => {
      const artifact = track.track_id === native.selected_tracks.subtitle?.id ? native.subtitle?.artifact : undefined;
      const url = artifact?.url ?? track.url;
      return { id: `subtitle:${track.combined_index ?? index}`, kind: 'subtitle', language: track.language ?? 'und',
        name: track.label || track.language || `Subtitle ${index + 1}`, codec: artifact?.format || track.codec || '',
        url: url ? this.client.media(url) : undefined };
    });
    const selectedSubtitle = native.subtitle?.inventory.findIndex(track => track.track_id === native.selected_tracks.subtitle?.id) ?? -1;
    const audioIndex = native.selected_tracks.audio?.index ?? Number(native.selected_tracks.audio?.id.split(':').at(-1));
    return { sessionId: id, titleId, state: previous?.state ?? 'ready', revision: (previous?.revision ?? 0) + 1,
      sourceGeneration: previous ? previous.sourceGeneration + 1 : 0, seekGeneration: previous?.seekGeneration ?? 0,
      positionSeconds: native.timeline.source_start_seconds, durationSeconds: native.source.duration_seconds ?? file?.duration,
      paths: [path], selectedPathId: path.id, audioTracks, subtitleTracks,
      selectedAudioTrackId: !Number.isInteger(audioIndex) ? audioTracks.find(track => track.default)?.id ?? audioTracks[0]?.id : `audio:${audioIndex}`,
      selectedSubtitleTrackId: selectedSubtitle < 0 ? null : `subtitle:${native.subtitle?.inventory[selectedSubtitle]?.combined_index ?? selectedSubtitle}`,
      chapters: [], fallback: { state: 'unsupported' }, selectedVersionId: sourceId, versions: versionItems(versions) };
  }

  private session(id: string): Playing {
    const session = this.sessions.get(id);
    if (!session) throw siloError(404, 'session_not_found', 'Unknown playback session');
    return session;
  }
  private serialize<T>(session: Playing, run: () => Promise<T>): Promise<T> {
    const work = session.serial.then(run);
    session.serial = work.catch(() => undefined);
    return work;
  }
  private mutation(session: Playing, command: V.Mutation & V.Generations, run: () => Promise<V.PlaybackPlan>): Promise<V.PlaybackPlan> {
    return this.serialize(session, async () => {
      const previous = session.mutations.get(command.idempotencyKey);
      if (previous) return structuredClone(previous);
      if (session.plan.state === 'ended') return structuredClone(session.plan);
      if (session.plan.sourceGeneration !== command.sourceGeneration || session.plan.seekGeneration !== command.seekGeneration) {
        throw siloError(409, 'stale_playback_generation', 'Playback has already advanced');
      }
      const result = await run();
      session.mutations.set(command.idempotencyKey, result);
      if (session.mutations.size > 32) session.mutations.delete(session.mutations.keys().next().value!);
      return structuredClone(result);
    });
  }
  private async progress(session: Playing, position: number, paused: boolean): Promise<void> {
    await this.client.request(`playback/${segment(session.upstreamId)}/progress`, 'POST', {
      installation_id: session.installation, sequence: ++session.sequence, position, is_paused: paused,
    });
  }
  private async stop(session: Playing, position = session.plan.positionSeconds): Promise<void> {
    await this.client.request(`playback/${segment(session.upstreamId)}`, 'DELETE', {
      installation_id: session.installation, stop_id: session.stopId, sequence: ++session.sequence,
      position, is_paused: session.plan.state === 'paused',
    });
    session.plan = { ...session.plan, state: 'ended', positionSeconds: position, revision: session.plan.revision + 1 };
  }
  async reportObservation(id: string, observation: V.PlayerObservation): Promise<V.Ack> {
    const session = this.session(id);
    return this.serialize(session, async () => {
      if (session.plan.state === 'ended' || observation.sequence <= session.observation
        || observation.sourceGeneration !== session.plan.sourceGeneration || observation.seekGeneration !== session.plan.seekGeneration) return accepted;
      const position = Math.max(0, observation.positionSeconds);
      if (observation.state === 'ended') await this.stop(session, position);
      else {
        await this.progress(session, position, observation.state === 'paused');
        session.plan = { ...session.plan, positionSeconds: position, state: observation.state === 'paused' ? 'paused' : 'playing' };
      }
      session.observation = observation.sequence;
      return accepted;
    });
  }
  async command(id: string, command: TransportCommand): Promise<V.PlaybackPlan> {
    const session = this.session(id);
    return this.mutation(session, command, async () => {
      if (command.kind === 'stop') await this.stop(session);
      else if (command.kind === 'seek') {
        if (!session.native.timeline.can_seek_anywhere) await this.replan(session, command.idempotencyKey, 'seek_reanchor', command.positionSeconds);
        session.plan = { ...session.plan, positionSeconds: command.positionSeconds, seekGeneration: session.plan.seekGeneration + 1,
          revision: session.plan.revision + 1 };
      } else {
        await this.progress(session, session.plan.positionSeconds, command.kind === 'pause');
        session.plan = { ...session.plan, state: command.kind === 'pause' ? 'paused' : 'playing', revision: session.plan.revision + 1 };
      }
      return structuredClone(session.plan);
    });
  }

  private async replan(session: Playing, key: string, operation: 'track_change' | 'seek_reanchor', position: number,
    selected = session.native.selected_tracks): Promise<void> {
    const native = session.native;
    const resource = `playback/${segment(session.upstreamId)}/replan`;
    const next = await this.client.request<Decision>(resource, 'POST', {
      ...declaration(session.request.client, session.request.allowTranscode !== false), installation_id: session.installation,
      operation, playback_attempt_id: session.request.idempotencyKey, replan_request_id: key,
      failed_plan_id: native.plan_id, plan_attempt_id: key, plan_attempt_key: native.plan_attempt_key,
      attempted_plan_keys: [], attempt_count: 1, quality_preference: 'auto', position_seconds: position, selected_tracks: selected,
    });
    const [id, plan] = this.decision(next);
    if (id !== session.upstreamId) throw siloError(409, 'session_changed', 'Silo replaced the playback session');
    session.plan = this.plan(session.plan.sessionId, plan, session.plan.titleId!, session.versions, session.plan);
    session.native = plan;
  }

  async changeTracks(id: string, command: TrackCommand, cursor?: import('../capabilities').TrackCursor): Promise<V.PlaybackPlan> {
    const session = this.session(id);
    return this.mutation(session, command, async () => {
      const selected = { ...session.native.selected_tracks };
      if (command.audioTrackId !== undefined) {
        const index = trackIndex(command.audioTrackId);
        if (index === undefined || !session.plan.audioTracks.some(track => track.id === command.audioTrackId)) throw siloError(400, 'invalid_track', 'Unknown audio track');
        selected.audio = { id: `file:${session.native.effective_media_file_id}:audio:${index}`, index };
      }
      if (command.subtitleTrackId !== undefined) {
        const index = command.subtitleTrackId === null ? -1 : trackIndex(command.subtitleTrackId);
        const track = session.native.subtitle?.inventory.find((item, i) => (item.combined_index ?? i) === index);
        if (command.subtitleTrackId !== null && !track) throw siloError(400, 'invalid_track', 'Unknown subtitle track');
        selected.subtitle = track ? { id: track.track_id, index } : undefined;
      }
      await this.replan(session, command.idempotencyKey, 'track_change', cursor?.positionSeconds ?? session.plan.positionSeconds, selected);
      if (cursor) session.plan.state = cursor.paused ? 'paused' : 'playing';
      return structuredClone(session.plan);
    });
  }

  async switchVersion(id: string, command: Extract<V.SessionCommand, { kind: 'version' }>): Promise<V.PlaybackPlan> {
    const session = this.session(id);
    return this.mutation(session, command, async () => {
      const next = await this.startPlayback({ ...session.request, idempotencyKey: command.idempotencyKey, versionId: command.versionId,
        audioTrackId: undefined, subtitleTrackId: undefined, positionSeconds: command.positionSeconds ?? session.plan.positionSeconds });
      const replacement = this.session(next.sessionId);
      if (replacement === session) return structuredClone(session.plan);
      this.sessions.delete(next.sessionId);
      const previousId = session.upstreamId, previousStopId = session.stopId;
      Object.assign(session, { upstreamId: replacement.upstreamId, stopId: replacement.stopId, request: replacement.request, native: replacement.native,
        versions: replacement.versions, installation: replacement.installation, sequence: 0,
        plan: this.plan(id, replacement.native, session.plan.titleId!, replacement.versions, session.plan) });
      // A version switch opens a new upstream session. Keep Vela's session and
      // generations stable across the change and close the old route without a final position.
      await this.client.request(`playback/${segment(previousId)}`, 'DELETE', {
        installation_id: replacement.installation, stop_id: previousStopId,
      }).catch(() => {});
      return structuredClone(session.plan);
    });
  }

  async sessionSnapshot(id: string): Promise<V.SessionSnapshot> {
    const { plan, observation } = this.session(id);
    return { cursor: String(plan.revision), revision: plan.revision, plan: structuredClone(plan), publishedRanges: [],
      lastObservationSequence: observation < 0 ? undefined : observation };
  }

  mediaURL(url: string): string { return this.client.media(url); }
}

function trackIndex(id: string): number | undefined {
  const match = /^(?:audio|subtitle):(\d+)$/.exec(id);
  return match ? Number(match[1]) : undefined;
}
