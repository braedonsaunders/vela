import type { PlaybackPlan } from '@vela/player-api';
import { parseTextSubtitles, SubtitleCueIndex } from '../../web/engine/universal/subtitles/text';
import { mediaReference, mediaRequest } from './media-access';

export function vegaCaptionDocument(plan?: PlaybackPlan) {
  const track = plan?.subtitleTracks.find(track => track.id === plan.selectedSubtitleTrackId);
  const delivery = track?.delivery;
  if (delivery?.kind === 'external') {
    if (delivery.format !== 'webvtt' && delivery.format !== 'webvtt-window') return;
    return { url: delivery.url, format: delivery.format };
  }
  if (delivery?.kind !== 'burn-in' && track?.url) return { url: track.url, format: 'webvtt' as const };
}

export function vegaCaptionTime(titleTime: number, delay: number): number {
  return titleTime - delay;
}

export function needsVegaCaptionWindow(start: number, time: number): boolean {
  return Math.max(0, time) < start - 1 || time >= start + 60;
}

/** Window cursors and cue timestamps are both on the title timeline. */
export async function readCaptionWindow(url: string, fromSeconds: number | null, signal: AbortSignal) {
  const target = mediaReference(url);
  if (fromSeconds !== null) {
    target.searchParams.set('ether_window', '1');
    target.searchParams.set('from_ms', String(Math.round(fromSeconds * 1000)));
  }
  const response = await mediaRequest(target.href, { signal });
  if (response.status === 503) return null;
  if (!response.ok) throw new Error('Subtitle request failed');
  const document = await response.text();
  if (signal.aborted) return null;
  if (document.length > 8 * 1024 * 1024) throw new Error('Subtitle document exceeds size bound');
  return {
    index: new SubtitleCueIndex(parseTextSubtitles(document, 'webvtt')),
    complete: fromSeconds === null || /^(1|true)$/.test(response.headers.get('X-Ether-Subtitle-Complete') ?? ''),
  };
}
