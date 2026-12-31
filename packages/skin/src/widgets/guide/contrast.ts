import { hexColour, luminance, parseColour, towards, withAlpha, type Rgba } from '../../screen/colour';
import type { UiTokens } from '../../resolve/ui-defaults';

export const GUIDE_TEXT_CONTRAST = 4.5;

function over(foreground: Rgba, background: Rgba): Rgba {
  const a = foreground.a + background.a * (1 - foreground.a);
  const channel = (name: 'r' | 'g' | 'b') => a === 0 ? 0
    : (foreground[name] * foreground.a + background[name] * background.a * (1 - foreground.a)) / a;
  return { r: channel('r'), g: channel('g'), b: channel('b'), a };
}

/** The colour seen where a translucent surface lies on another. */
export function composite(foreground: string, background: string): string {
  const ink = parseColour(foreground);
  const paper = parseColour(background);
  return ink && paper ? hexColour(over(ink, paper)) : foreground;
}

export function guideTextContrast(ink: string, background: string): number {
  const solid = composite(background, '#000000');
  const foreground = luminance(composite(ink, solid));
  const surface = luminance(solid);
  return (Math.max(foreground, surface) + 0.05) / (Math.min(foreground, surface) + 0.05);
}

export function readableInk(background: string, light: string, dark: string): string {
  return guideTextContrast(light, background) >= guideTextContrast(dark, background) ? light : dark;
}

/** Move a status colour only as far toward black or white as the surface requires. */
export function guideReadableColour(colour: string, background: string): string {
  if (guideTextContrast(colour, background) >= GUIDE_TEXT_CONTRAST) return colour;
  const source = parseColour(colour);
  const endpoint = readableInk(background, '#ffffff', '#000000');
  if (!source) return endpoint;
  const target = endpoint === '#ffffff' ? 255 : 0;
  let low = 0, high = 1, ink = endpoint;
  for (let step = 0; step < 10; step++) {
    const fraction = (low + high) / 2;
    const mix = (channel: number) => channel + (target - channel) * fraction;
    const candidate = hexColour({ r: mix(source.r), g: mix(source.g), b: mix(source.b), a: 1 });
    if (guideTextContrast(candidate, background) >= GUIDE_TEXT_CONTRAST) {
      high = fraction;
      ink = candidate;
    } else low = fraction;
  }
  return ink;
}

export function guideRailSurfaces(rail: string, railOn: string, page: string) {
  const normal = composite(rail, page);
  return { normal, highlighted: composite(railOn, normal) };
}

type GuideColours = Pick<UiTokens, 'page' | 'raised' | 'ink' | 'inkSecondary' | 'inkQuiet' | 'inkInverse' | 'accent' | 'onAccent' | 'live' | 'control' | 'controlHover'>;

function readableOn(backgrounds: readonly string[], ...inks: string[]) {
  const score = (ink: string) => Math.min(...backgrounds.map(background => guideTextContrast(ink, background)));
  const preferred = inks.find(ink => score(ink) >= GUIDE_TEXT_CONTRAST);
  return preferred ?? (score('#ffffff') >= score('#000000') ? '#ffffff' : '#000000');
}

/** The guide and its document validator share the colours used on every programme surface. */
export function guideProgrammeColours(ui: GuideColours) {
  const cell = withAlpha(ui.ink, 0.065);
  const cellHover = withAlpha(ui.ink, 0.09);
  const live = withAlpha(ui.accent, 0.1);
  const liveFill = withAlpha(ui.accent, 0.055);
  const railOn = towards(ui.raised, ui.ink, 0.03);
  const ruler = withAlpha(towards(ui.page, ui.raised, 0.35), 0.94);
  const media = '#000000';
  const previewShade = 'rgba(0, 0, 0, 0.76)';
  const previewRange = [media, composite(previewShade, '#ffffff')];
  const surface = [ui.page, composite(cell, ui.page), composite(cellHover, ui.page), ui.raised];
  const liveBackground = composite(live, ui.page);
  const liveSurfaces = [liveBackground, composite(liveFill, liveBackground), ...surface];
  const quietSurfaces = [ui.page, composite(ruler, ui.page), composite(railOn, ui.page),
    composite(ui.control, ui.page), composite(ui.controlHover, ui.page)];
  const programmeInk = readableOn(liveSurfaces, ui.ink, ui.inkInverse);
  const programmeSecondary = readableOn(liveSurfaces, ui.inkSecondary, programmeInk);
  const programmeLiveInk = readableOn(liveSurfaces, ui.accent, ui.inkSecondary, programmeInk);
  const inkQuiet = readableOn(quietSurfaces, ui.inkQuiet, ui.inkSecondary, ui.ink, ui.inkInverse);
  const inkInverse = readableOn([programmeInk], ui.inkInverse, ui.page);
  const onAccent = readableOn([ui.accent], ui.onAccent, programmeInk, inkInverse);
  const liveInk = readableOn([ui.live], readableInk(ui.live, ui.ink, ui.inkInverse));
  const rulerNow = readableOn([programmeInk], ui.live, ui.accent, ui.page, inkInverse);
  const previewInk = readableOn(previewRange, ui.ink, ui.inkInverse);
  const pairs = [
    { name: 'programme title', ink: programmeInk, backgrounds: liveSurfaces },
    { name: 'programme details', ink: programmeSecondary, backgrounds: liveSurfaces },
    { name: 'live programme details', ink: programmeLiveInk, backgrounds: liveSurfaces },
    { name: 'ruler and channel details', ink: inkQuiet, backgrounds: quietSurfaces },
    { name: 'selected controls', ink: inkInverse, backgrounds: [programmeInk] },
    { name: 'watch action', ink: onAccent, backgrounds: [ui.accent] },
    { name: 'live badge', ink: liveInk, backgrounds: [ui.live] },
    { name: 'ruler time', ink: programmeInk, backgrounds: [rulerNow] },
    { name: 'preview title', ink: previewInk, backgrounds: previewRange },
  ];
  return { cell, cellHover, live, liveFill, railOn, ruler, rulerNow, media, previewShade, programmeInk, programmeSecondary,
    programmeLiveInk, inkQuiet, inkInverse, onAccent, liveInk, previewInk, pairs };
}
