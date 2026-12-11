import { msg, number } from '@vela/core';
import type { PlaybackPlan, Snapshot } from '@vela/player-api';
import { rangeLabel } from './format';

type Delivery = NonNullable<Snapshot['strategy']>;
type OutputFact = { kind: 'resolution' | 'range' | 'audio'; label: string };

export interface BarFacts {
  delivery?: { kind: Delivery; label: string };
  output: OutputFact[];
}

const deliveryKeys = {
  direct: 'player.delivery.directPlay',
  remux: 'data.remux',
  transcode: 'player.info.transcode',
} satisfies Record<Delivery, string>;

/** A snapshot belongs to the plan when it names its session and generations. */
export function belongs(snapshot: Snapshot | null, plan: PlaybackPlan | null): snapshot is Snapshot {
  return (
    !!snapshot &&
    !!plan &&
    snapshot.sessionId === plan.sessionId &&
    snapshot.sourceGeneration === plan.sourceGeneration &&
    snapshot.seekGeneration === plan.seekGeneration
  );
}

/** Keep a scope or anamorphic size's class unless its shorter side exceeds that class. */
export function resolutionClass(video: { width: number; height: number } | null | undefined): string {
  if (!video || !(video.width > 0 && video.height > 0)) return '';
  const longer = Math.max(video.width, video.height);
  const shorter = Math.min(video.width, video.height);
  const standard = longer >= 3800 || shorter >= 2000 ? 2160
    : longer >= 2500 || shorter >= 1300 ? 1440
      : longer >= 1900 || shorter >= 1000 ? 1080
        : longer >= 1260 || shorter >= 700 ? 720
          : longer >= 840 || shorter >= 470 ? 480 : 0;
  if (shorter > standard) return `${number(shorter, { useGrouping: false })}p`;
  return standard === 2160 ? '4K' : `${standard}p`;
}

export function barFacts(plan: PlaybackPlan | null, snapshot: Snapshot | null): BarFacts {
  const output: OutputFact[] = [];
  if (plan?.sourceFailure || !belongs(snapshot, plan)) return { output };

  const resolution = resolutionClass(snapshot.video);
  if (resolution) output.push({ kind: 'resolution', label: resolution });
  const range = snapshot.format?.videoOut?.range;
  const hdr = range === 'sdr' ? '' : rangeLabel(range);
  if (hdr) output.push({ kind: 'range', label: hdr });
  const immersive = snapshot.format?.audioOut?.immersive;
  if (immersive === 'atmos') output.push({ kind: 'audio', label: 'Dolby Atmos' });
  if (immersive === 'dtsx') output.push({ kind: 'audio', label: 'DTS:X' });

  const kind = snapshot.strategy;
  return kind ? { delivery: { kind, label: msg(deliveryKeys[kind]) }, output } : { output };
}

/** Fit a prefix in priority order. Only the delivery tag can exceed the available width. */
export function fitBarFacts(widths: readonly number[], available: number, gap: number, hasDelivery = true): number {
  let used = 0;
  let count = 0;
  for (const width of widths) {
    used += (count ? gap : 0) + width;
    if (used > available && (count > 0 || !hasDelivery)) break;
    count++;
  }
  return count;
}
