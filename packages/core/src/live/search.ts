import type { ArtworkRef, LiveSearchResults, Programme } from '../wire';
import { artworkURL, type Images } from '../discovery/artwork';
import { localeContext, msg, number, numeral, time } from '../i18n';

function image(refs: ArtworkRef[], kinds: ArtworkRef['kind'][], images: Images, width: number, height: number): string {
  const ref = kinds.map(kind => refs.find(item => item.kind === kind)).find(Boolean);
  if (!ref) return '';
  try { return artworkURL(ref, width, height, images) ?? ''; } catch { return ''; }
}
function dates(p: Programme) { return { start: Date.parse(p.start), end: Date.parse(p.end) }; }
function active(p: Programme, now: number) { const { start, end } = dates(p); return start <= now && now < end; }
function progress(p: Programme, now: number): number { const { start, end } = dates(p); return end > start && active(p, now) ? Math.max(0, Math.min(1, (now - start) / (end - start))) : 0; }

/** Project only facts returned by the fast lane, using the query's supplied time. */
export function liveSearch(data: LiveSearchResults | undefined, images: Images, now: number) {
  const channels = data?.channels ?? [], programmes = data?.programmes ?? [];
  const byId = new Map([...channels, ...(data?.programmeChannels ?? [])].map(channel => [channel.id, channel]));
  let startTime: Intl.DateTimeFormat | undefined;
  const makeStartTime = () => new Intl.DateTimeFormat(localeContext().formatLocale, { timeZone: localeContext().timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return {
    liveChannels: channels.map(channel => {
      const current = programmes.find(p => p.channelId === channel.id && active(p, now));
      return { id: channel.id, name: channel.name, number: channel.number, logo: image(channel.artwork, ['channel', 'logo'], images, 160, 90), nowTitle: current?.name ?? '', nowProgress: current ? progress(current, now) : 0, nowEndLabel: current ? time(Date.parse(current.end)) : '' };
    }),
    liveProgrammes: programmes.filter(p => { const { start, end } = dates(p); return Number.isFinite(start) && Number.isFinite(end) && end > now && end > start; }).map(p => {
      const channel = byId.get(p.channelId), { start, end } = dates(p), airing = active(p, now);
      const episode = [p.seasonNumber !== undefined && p.episodeNumber !== undefined ? msg('live.seasonEpisode', { season: numeral(p.seasonNumber), episode: numeral(p.episodeNumber) }) : '', p.episodeTitle ?? ''].filter(Boolean).join(' · ');
      return { id: p.id, channelId: p.channelId, channelName: channel?.name ?? '', channelLogo: channel ? image(channel.artwork, ['channel', 'logo'], images, 160, 90) : '', name: p.name,
        startLabel: (startTime ??= makeStartTime()).format(start), endLabel: time(end), airing, progress: progress(p, now), startsInLabel: airing || start - now > 3600000 ? '' : msg('live.startsIn', { minutes: number(Math.max(0, Math.ceil((start - now) / 60000))) }),
        episode, artwork: image(p.artwork, ['still', 'backdrop', 'poster'], images, 600, 338), startISO: p.start, endISO: p.end, startMs: start, endMs: end, navigable: airing || start - now <= 6 * 86400000 };
    }),
  };
}
