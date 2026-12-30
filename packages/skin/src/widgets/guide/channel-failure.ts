import { msg, type GuideChannel } from '@vela/core';
import { uiDefaults, type UiTokens } from '../../resolve/ui-defaults';
import { hexColour, parseColour } from '../../screen/colour';
import { guideRailSurfaces, guideReadableColour, readableInk } from './contrast';

const failures = {
  recently: { message: 'live.failedRecently', tone: 'highlight' },
  for_a_day: { message: 'live.downOverADay', tone: 'live' },
} as const satisfies Record<NonNullable<GuideChannel['failing']>, { message: string; tone: 'highlight' | 'live' }>;

type Failure = keyof typeof failures;
type FailureColours = Pick<UiTokens, 'highlight' | 'live'>;

export const GUIDE_COMPACT_PILL_SIZE = 9;

export function guidePillMetrics(size = 12) {
  return { size, weight: 750, paddingY: size < 9 ? 1 : 2, paddingX: size < 9 ? 4 : 7, radius: size < 9 ? 4 : 6 };
}

const compactPill = guidePillMetrics(GUIDE_COMPACT_PILL_SIZE);
const signMetrics = { minSize: 12, tileFraction: 1 / 3, inset: 3 };

function failureBadge(failing: Failure, ui: FailureColours, surfaces: ReturnType<typeof guideRailSurfaces>) {
  const { message, tone } = failures[failing];
  const colour = parseColour(ui[tone]);
  let fill: string = uiDefaults[tone];
  // An opaque badge must read on channel art. Some palettes use green for live shows or a
  // cool highlight, so keep warm colours in the corresponding yellow and red hue ranges.
  if (colour && colour.a > 0 && colour.r >= Math.max(colour.g, colour.b)) {
    const chroma = colour.r - Math.min(colour.g, colour.b);
    const hue = 60 * (colour.g - colour.b) / chroma;
    const fits = tone === 'live' ? Math.abs(hue) < 30 : hue >= 30;
    if (chroma >= 24 && fits) fill = hexColour({ ...colour, a: 1 });
  }
  const label = msg(message);
  return {
    label, text: `! ${label}`, fill, ink: readableInk(fill, '#ffffff', '#000000'), sign: '!',
    railInk: guideReadableColour(fill, surfaces.normal), railOnInk: guideReadableColour(fill, surfaces.highlighted),
    pill: compactPill, ...signMetrics,
  };
}

export type GuideChannelFailure = ReturnType<typeof failureBadge>;
export type GuideChannelFailures = Record<Failure, GuideChannelFailure>;

export function guideChannelFailure(failing: unknown, statuses: GuideChannelFailures | undefined) {
  return failing === 'recently' || failing === 'for_a_day' ? statuses?.[failing] : undefined;
}

export function guideChannelFailures(ui: FailureColours, rail: string, railOn: string, page = rail): GuideChannelFailures {
  const surfaces = guideRailSurfaces(rail, railOn, page);
  return { recently: failureBadge('recently', ui, surfaces), for_a_day: failureBadge('for_a_day', ui, surfaces) };
}

export function guideFailureSignSize(status: GuideChannelFailure, tileHeight: number): number {
  return Math.max(status.minSize, tileHeight * status.tileFraction);
}

export function guideRailSubtitle(status: GuideChannelFailure | undefined, progress: number | null | undefined,
  group: string | undefined, emptyLabel: string | undefined, empty: boolean) {
  return status?.label ?? (progress != null ? undefined : empty ? emptyLabel : group);
}

export function guideChannelFailureLabel(label: string, status?: GuideChannelFailure): string {
  return status ? `${label}, ${status.label}` : label;
}
