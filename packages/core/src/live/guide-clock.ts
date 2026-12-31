import type { GuideChannel, GuideModel, GuideProgramme } from './guide';
import { guideRowById } from './guide-rows';

type ProgrammeClock = Pick<GuideProgramme, 'airing' | 'ended' | 'progress' | 'remainingLabel' | 'startsLabel' | 'startsInLabel' | 'replay' | 'archiveRange'>;
type ChannelClock = Pick<GuideChannel, 'now' | 'next' | 'nowId' | 'nowEnds' | 'nowProgress' | 'nowRemaining' | 'nextLabel' | 'nowArt' | 'nowEpisode' | 'nowGenre' | 'nowStartOver'>;
export type GuideProgrammeFacts = readonly [start: number, end: number, episode: string, season: number, episodeNumber: number, replayUntil: number];
const programmes = new WeakMap<GuideProgramme, (now: number) => ProgrammeClock>();
const rawProgrammes = new WeakMap<GuideProgramme, GuideProgrammeFacts>();
const channels = new WeakMap<GuideChannel, (now: number) => ChannelClock>();
const channelViews = new WeakMap<GuideChannel, { now: number; value: GuideChannel }>();
const snapshots = new WeakMap<GuideModel, { source: GuideModel; now: number }>();

export function trackGuideProgramme(programme: GuideProgramme, clock: (now: number) => ProgrammeClock,
  facts?: GuideProgrammeFacts): GuideProgramme {
  programmes.set(programme, clock);
  if (facts) rawProgrammes.set(programme, facts);
  return programme;
}

export function guideProgrammeFacts(programme: GuideProgramme): GuideProgrammeFacts | undefined {
  return rawProgrammes.get(programme);
}

export function trackGuideChannel(channel: GuideChannel, clock: (now: number) => ChannelClock): GuideChannel {
  channels.set(channel, clock);
  return channel;
}

export function copyGuideChannelClock(from: GuideChannel, to: GuideChannel): GuideChannel {
  const clock = channels.get(from);
  return clock ? trackGuideChannel(to, clock) : to;
}

// The timeline translates geometry across days. Carry the original absolute times with it.
export function placeGuideProgramme(programme: GuideProgramme, offset: number): GuideProgramme {
  const placed = Object.defineProperties({} as GuideProgramme, Object.getOwnPropertyDescriptors(programme));
  placed.at += offset;
  const clock = programmes.get(programme);
  return clock ? trackGuideProgramme(placed, clock, rawProgrammes.get(programme)) : placed;
}

export function placeGuideChannel(channel: GuideChannel, listed: boolean, entries: GuideProgramme[]): GuideChannel {
  const placed = Object.defineProperties({} as GuideChannel, {
    ...Object.getOwnPropertyDescriptors(channel),
    ...Object.getOwnPropertyDescriptors({ listed, programmes: entries }),
  });
  return copyGuideChannelClock(channel, placed);
}

/** Whether a programme could be replayed at a moment, without building its whole view of that moment. */
export function guideClockReplay(programme: GuideProgramme, now: number): GuideProgramme['replay'] {
  const clock = programmes.get(programme);
  return clock ? clock(now).replay : programme.replay;
}

export function guideClockProgramme(programme: GuideProgramme, now: number | undefined): GuideProgramme {
  const clock = programmes.get(programme);
  if (!clock || now === undefined) return programme;
  const current = clock(now);
  return trackGuideProgramme({
    id: programme.id, name: programme.name, summary: programme.summary,
    at: programme.at, span: programme.span, rating: programme.rating, genre: programme.genre, tone: programme.tone,
    get startLabel() { return programme.startLabel; },
    get endLabel() { return programme.endLabel; },
    get durationLabel() { return programme.durationLabel; },
    get episode() { return programme.episode; },
    get art() { return programme.art; },
    get artFit() { return programme.artFit; },
    airing: current.airing, ended: current.ended, progress: current.progress,
    get remainingLabel() { return current.remainingLabel; },
    get startsInLabel() { return current.startsInLabel; },
    get startsLabel() { return current.startsLabel; },
    replay: current.replay, seriesEligible: programme.seriesEligible, guideGap: programme.guideGap,
    archiveRange: current.archiveRange,
  }, clock, rawProgrammes.get(programme));
}

export function guideClockChannel(channel: GuideChannel, now: number | undefined): GuideChannel {
  const clock = channels.get(channel);
  if (!clock || now === undefined) return channel;
  const previous = channelViews.get(channel);
  if (previous?.now === now) return previous.value;
  let current: ChannelClock | undefined;
  let entries: GuideProgramme[] | undefined;
  const read = () => current ??= clock(now);
  const fields = {
    get now() { return read().now; },
    get next() { return read().next; },
    get nowId() { return read().nowId; },
    get nowProgress() { return read().nowProgress; },
    get nowRemaining() { return read().nowRemaining; },
    get nextLabel() { return read().nextLabel; },
    get nowArt() { return read().nowArt; },
    get nowEpisode() { return read().nowEpisode; },
    get nowEnds() { return read().nowEnds; },
    get nowGenre() { return read().nowGenre; },
    get nowStartOver() { return read().nowStartOver; },
    get programmes() { return entries ??= channel.programmes.map(programme => guideClockProgramme(programme, now)); },
  };
  const value = Object.defineProperties({} as GuideChannel, {
    ...Object.getOwnPropertyDescriptors(channel),
    ...Object.getOwnPropertyDescriptors(fields),
  });
  channelViews.set(channel, { now, value });
  return value;
}

export function guideClockEpoch(model: GuideModel | null | undefined): number | undefined {
  return model ? snapshots.get(model)?.now : undefined;
}

export function guideClockSource(model: GuideModel): GuideModel {
  return snapshots.get(model)?.source ?? model;
}

export function guideClockRows(model: GuideModel): GuideChannel[] {
  return guideClockSource(model).channels;
}

export function guideClockChannelById(model: GuideModel | null | undefined, id: string): GuideChannel | undefined {
  const channel = model && guideRowById(guideClockRows(model), id);
  return channel ? guideClockChannel(channel, guideClockEpoch(model)) : undefined;
}

/** What a channel shows at a moment (epoch milliseconds), which a rewound picture leaves in the past.
 * Undefined where the loaded listings do not reach: never the programme on air in its place. */
export function guideProgrammeAt(model: GuideModel | null | undefined, id: string, at: number): { name: string; episode: string; endLabel: string } | undefined {
  const channel = model && guideRowById(guideClockRows(model), id);
  if (!channel) return undefined;
  const airing = channels.get(channel)?.(at);
  if (airing?.now) return { name: airing.now, episode: airing.nowEpisode, endLabel: airing.nowEnds };
  const startsAt = guideClockSource(model).startsAt;
  if (startsAt === undefined) return undefined;
  const minute = (at - startsAt) / 60_000;
  const listed = channel.programmes.find(programme => programme.at <= minute && minute < programme.at + programme.span);
  return listed && { name: listed.name, episode: listed.episode, endLabel: listed.endLabel };
}

/** A new clock snapshot shares the listing geometry. Format only the rows a consumer reads. */
export function guideClockSnapshot<T extends GuideModel>(model: T, now: number, labels: Pick<GuideModel, 'nowMinute' | 'nowLabel' | 'landing'> & Partial<Pick<GuideModel, 'day' | 'dayLabel' | 'days'>>): T {
  const source = guideClockSource(model);
  const rows = source.channels;
  let projected: GuideChannel[] | undefined;
  const snapshot = Object.defineProperty({ ...source as T, ...labels }, 'channels', {
    // The native Babel preset lowers a spread with an inline getter to
    // Object.assign, which would eagerly project the whole lineup each minute.
    enumerable: true,
    configurable: true,
    get() { return projected ??= rows.map(row => guideClockChannel(row, now)); },
  });
  snapshots.set(snapshot, { source, now });
  return snapshot;
}
