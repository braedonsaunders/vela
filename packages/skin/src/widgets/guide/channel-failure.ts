import { msg, type GuideChannel } from '@vela/core';
import { uiDefaults, type UiTokens } from '../../resolve/ui-defaults';
import { hexColour, parseColour } from '../../screen/colour';
import { readableInk } from './contrast';

const failures = {
  recently: { message: 'live.failedRecently', tone: 'highlight' },
  for_a_day: { message: 'live.downOverADay', tone: 'live' },
} as const satisfies Record<NonNullable<GuideChannel['failing']>, { message: string; tone: 'highlight' | 'live' }>;

type Failure = keyof typeof failures;
type FailureColours = Pick<UiTokens, 'highlight' | 'live'>;

function failureBadge(failing: Failure, ui: FailureColours) {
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
  return { label: msg(message), fill, ink: readableInk(fill, '#ffffff', '#000000'), sign: '!', size: 12, inset: 3 };
}

export type GuideChannelFailure = ReturnType<typeof failureBadge>;

export function guideChannelFailure(failing: unknown, ui: FailureColours) {
  return failing === 'recently' || failing === 'for_a_day' ? failureBadge(failing, ui) : undefined;
}

export function guideChannelFailures(ui: FailureColours) {
  return { recently: failureBadge('recently', ui), for_a_day: failureBadge('for_a_day', ui) };
}

export function guideChannelFailureLabel(label: string, status?: GuideChannelFailure): string {
  return status ? `${label}, ${status.label}` : label;
}
