// Player typography and geometry follow the document; the video overlay uses
// a contrasting palette independent of the page behind other routes.
import { playerPalette } from './palette';
import { useMemo } from 'react';
import { Platform, type TextStyle } from 'react-native';
import { resolveUi } from '../../resolve/ui';
import { uiDefaults } from '../../resolve/ui-defaults';
import { colour, documentScale } from '../../css';
import { detailMetadataSize } from '../../resolve/vela-base/look';
import { faceRevision, fontFace } from '../../fonts';
import { useHost } from '../../host';
import { watchFrames, watchWidth } from './fold-layout';
import { phoneControlLayout } from './phone-layout';
import { sheetScale } from '../../tv-scale';
import { isTvFormFactor } from '../../tv-focus';

type Colours = {
  -readonly [K in keyof typeof uiDefaults as (typeof uiDefaults)[K] extends string ? K : never]: string;
};

export interface PlayerLook extends Omit<Colours, 'font' | 'fontDisplay'> {
  radiusControl: number;
  radiusCard: number;
  radiusPanel: number;
  /** Phones: tighter gutters, no volume slider, full-width panels. */
  small: boolean;
  /** The host's primary input is touch (`SkinHost.primaryInput`): finger-sized scrubbing, and with
   * `small` a phone's layout. */
  touch: boolean;
  /** A phone's button row (bars.tsx): a compact layout on a touch-first host. A narrow window
   * driven by a mouse keeps the compact row it had. */
  phoneRow: boolean;
  showSteps: boolean;
  stackFacts: boolean;
  frameWidth: number;
  short: boolean;
  /** Television: larger type and targets, focus instead of hover. */
  tv: boolean;
  /** Ten-foot remote UI (native TV or ten-foot web browser). */
  tenFoot: boolean;
  /** Reduced motion: no slides, no spin. */
  still: boolean;
  /** Distance from the screen's edges. */
  gutter: number;
  /** Design-unit scale (1 on phone/desktop, tvControlScale on TV). */
  scale: number;
  /** A design size (as drawn at 1440 px) in points for this screen. */
  size(px: number): number;
  /** Body text at a size and weight, in the document's text face. */
  text(px: number, weight?: number, color?: string): TextStyle;
  /** Display text (headings, the bitrate) in the document's display face. */
  display(px: number, color?: string): TextStyle;
  /** Top-bar facts match the detail metadata type scale on ten-foot hosts. */
  factLineHeight: number;
  factText(color?: string): TextStyle;
}

const COLOUR_KEYS = Object.keys(uiDefaults).filter(
  k => typeof uiDefaults[k as keyof typeof uiDefaults] === 'string' && k !== 'font' && k !== 'fontDisplay',
) as (keyof Colours)[];

/** Design sizes on a 1080-line TV, against the 1440 px desktop they are written for. */

export function usePlayerLook(): PlayerLook {
  const { doc, env, viewport, primaryInput } = useHost();
  const touch = primaryInput === 'touch';
  // A wide desktop window still uses pointer-sized controls, not remote/TV styling.
  const tv = Platform.isTV;
  const { chrome } = watchFrames(viewport);
  const width = watchWidth(viewport) - chrome.left - chrome.right;
  const { compact: small, gutter, short, showSteps, stackFacts } = phoneControlLayout(
    width, viewport.height - chrome.top - chrome.bottom, touch, tv || isTvFormFactor(), watchWidth(viewport), viewport.height,
  );
  const tenFoot = tv || isTvFormFactor();
  const stackPlayerFacts = stackFacts && !tenFoot;
  const factScale = tenFoot ? documentScale(viewport) : 1;
  const factStep = viewport.pxStep ?? 0.5;
  const scale = sheetScale(viewport.height, viewport.tvInterfaceSize), faces = faceRevision();
  return useMemo(() => {
    const ui = resolveUi(doc.document.ui);
    const colours = {} as Colours;
    for (const name of COLOUR_KEYS) colours[name] = colour(String(ui[name])) ?? uiDefaults[name];
    // Video has no page background: light-page inks disappear over black, and
    // translucent page surfaces disappear over bright footage. Keep the chrome
    // on a shared dark surface with opaque light inks, independently of the page.
    Object.assign(colours, playerPalette(colours));
    // A television is a fixed canvas seen from across the room: the chrome takes the same share
    // of it at any resolution (tvOS lays out 1080 points; Android TV 540 dp at 1080p).
    const size = (px: number) => Math.round(px * scale);
    const text = (px: number, weight = 400, color = colours.ink): TextStyle => ({
      ...fontFace(ui.font, String(weight), false),
      fontSize: size(px),
      color,
    });
    const display = (px: number, color = colours.ink): TextStyle => ({
      ...fontFace(ui.fontDisplay, '400', false),
      fontSize: size(px),
      color,
    });
    const factSize = Math.round(detailMetadataSize * factScale / factStep) * factStep;
    const factLineHeight = tenFoot ? Math.ceil((detailMetadataSize + 4) * factScale) : size(16);
    return {
      ...colours,
      radiusControl: ui.radiusControl,
      radiusCard: ui.radiusCard,
      radiusPanel: ui.radiusPanel,
      small,
      touch,
      phoneRow: small && touch,
      short,
      showSteps,
      stackFacts: stackPlayerFacts,
      frameWidth: width,
      tv,
      tenFoot,
      still: env.still,
      gutter: size(gutter),
      scale,
      size,
      text,
      display,
      factLineHeight,
      factText: (color = colours.inkQuiet) => {
        const style = text(10, 600, color);
        return tenFoot ? { ...style, fontSize: factSize, lineHeight: factLineHeight, includeFontPadding: false } : style;
      },
    };
  }, [doc, tv, tenFoot, factScale, factStep, small, touch, short, showSteps, stackPlayerFacts, width, gutter, env.still, scale, faces]);
}
