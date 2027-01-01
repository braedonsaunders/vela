import { expect, test } from 'bun:test';
import { toolbarFit, bottomBarPadding, bottomBarReach, compactChromeRow, compactPlayWidth, fitChromeRow, fitTransportControls, focusOutline, insetMargin, phoneControlLayout, phoneRowFit, PLAYER_BUTTON_WIDTH, watchSideInsets } from '../src/widgets/player/phone-layout';

test('touch rows move volume then audio into More and keep native PiP with the essential controls', () => {
  const required = [44, 44, 44, 44, 44]; // play, seek steps, subtitles and More
  const optional = { volume: [44], audio: [44], pip: [44] };
  expect([...fitTransportControls(340, required, optional, 116, 8, true).inMore]).toEqual(['volume']);
  for (const width of [320, 360]) {
    const result = fitTransportControls(width - 24, required, optional, 116, 8, true);
    expect([...result.inMore]).toEqual(width === 320 ? ['volume', 'audio'] : ['volume']);
    expect(result.wrap).toBe(false);
    expect(result.showSlider).toBe(false);
  }
});

test('the full touch targets fit on one row from 320 through 669 points', () => {
  for (const width of [320, 360, 375, 390, 430, 466, 669]) {
    for (const native of [true, false]) {
      const layout = phoneControlLayout(width, 844, native, false);
      expect(layout.compact).toBe(true);
      expect(layout.showSteps).toBe(true);
      expect(layout.rowWidth + layout.gutter * 2).toBeLessThanOrEqual(width);
    }
  }
});

test('native phone landscape uses a compact row even on the wide Duo display', () => {
  expect(phoneControlLayout(951 - 84, 669 - 34, true, false, 951, 669).compact).toBe(true);
  expect(phoneControlLayout(844 - 59 * 2, 390 - 21, true, false, 844, 390).short).toBe(true);
  expect(phoneControlLayout(1280, 800, false, false).compact).toBe(false);
  expect(phoneControlLayout(540, 480, true, true).compact).toBe(false);
});

test('player facts stack only in portrait compact layouts or when there is no room for a controls row', () => {
  expect(phoneControlLayout(400, 844, true, false).stackFacts).toBe(true);
  expect(phoneControlLayout(844, 390, true, false).stackFacts).toBe(false);
  expect(phoneControlLayout(667, 375, true, false).stackFacts).toBe(false);
  expect(phoneControlLayout(768, 1024, false, false).stackFacts).toBe(false);
  expect(phoneControlLayout(1440, 900, false, false).stackFacts).toBe(false);
  expect(phoneControlLayout(200, 180, true, false).stackFacts).toBe(true);
  expect(phoneControlLayout(400, 844, true, true).stackFacts).toBe(false);
});

test('narrow safe areas or book panes move both seek buttons into the menu', () => {
  const layout = phoneControlLayout(260, 800, true, false);
  expect(layout.showSteps).toBe(false);
  expect(layout.rowWidth + layout.gutter * 2).toBeLessThanOrEqual(260);
});

test('portrait iPhone watch discards the side status strip and landscape keeps its cutout', () => {
  expect(watchSideInsets(466, 678, true, 0, 84)).toEqual({ left: 0, right: 0 });
  expect(watchSideInsets(669, 951, true, 0, 84)).toEqual({ left: 0, right: 0 });
  expect(watchSideInsets(951, 669, true, 0, 84)).toEqual({ left: 0, right: 84 });
  expect(watchSideInsets(360, 800, false, 12, 8)).toEqual({ left: 12, right: 8 });
});

test('measured chrome width moves optional transport controls into More before wrapping', () => {
  expect(compactChromeRow(288)).toMatchObject({ showSteps: true, wrap: false });
  expect(compactChromeRow(287)).toMatchObject({ showSteps: false, wrap: false });
  expect(compactChromeRow(192)).toMatchObject({ showSteps: false, wrap: false });
  expect(compactChromeRow(191)).toMatchObject({ showSteps: false, wrap: true });
});

test('the measured toolbar yields its slider before moving secondary controls into More', () => {
  expect(fitChromeRow(1000, 884, 116)).toBe('full');
  expect(fitChromeRow(999, 884, 116)).toBe('volume-menu');
  expect(fitChromeRow(884, 884, 116)).toBe('volume-menu');
  expect(fitChromeRow(883, 884, 116)).toBe('overflow');
  expect(fitChromeRow(288, 884, 116)).toBe('overflow');
});

test('the remote row reserves Info before fitting the seek steps', () => {
  expect(compactChromeRow(336, true)).toMatchObject({ showSteps: true, rowWidth: 336 });
  expect(compactChromeRow(335, true).showSteps).toBe(false);
});

test('a bottom inset counts toward the bottom bar\'s margin instead of adding to it', () => {
  const size = (px: number) => px;
  const phone = { small: true, short: false, size };
  const shortPhone = { small: true, short: true, size };
  const tablet = { small: false, short: false, size };
  const tv = { small: false, short: false, size: (px: number) => Math.round(px * 1.5) };
  // No inset: the margins as before.
  expect(bottomBarPadding(phone, 0)).toBe(18);
  expect(bottomBarPadding(shortPhone, 0)).toBe(6);
  expect(bottomBarPadding(tablet, 0)).toBe(30);
  expect(bottomBarPadding(tv, 0)).toBe(45);
  // The row ends the larger of the inset and the margin above the screen's edge.
  const fromEdge = (look: typeof phone, inset: number) => inset + bottomBarPadding(look, inset);
  // Landscape iPhone: 21 under a short frame (440 - 21 < 420), 20 under a 420 frame.
  expect(phoneControlLayout(956 - 62 * 2, 440 - 21, true, false, 956, 440).short).toBe(true);
  expect(bottomBarPadding(shortPhone, 21)).toBe(0);
  expect(fromEdge(shortPhone, 21)).toBe(21);
  expect(phoneControlLayout(956 - 62 * 2, 440 - 20, true, false, 956, 440).short).toBe(false);
  expect(bottomBarPadding(phone, 20)).toBe(0);
  expect(fromEdge(phone, 20)).toBe(20);
  // Portrait iPhone: 34.
  expect(bottomBarPadding(phone, 34)).toBe(0);
  expect(fromEdge(phone, 34)).toBe(34);
  // Off phones the margin stays on top of the inset: a tablet's row keeps its place (only its fade
  // reaches the edge, fold-layout.ts).
  expect(bottomBarPadding(tablet, 20)).toBe(30);
  expect(fromEdge(tablet, 20)).toBe(50);
  // An inset smaller than the margin.
  expect(fromEdge(phone, 12)).toBe(18);
});

test('a phone\'s Play is an ordinary 44 pt target, and the one-row fit counts that width', () => {
  expect(compactPlayWidth(true)).toBe(PLAYER_BUTTON_WIDTH);
  expect(compactPlayWidth(false)).toBe(48);
  // Six controls with the steps, four without; the row is Play plus 48 pt per other control.
  expect(compactChromeRow(284, false, 44)).toMatchObject({ showSteps: true, wrap: false, rowWidth: 284 });
  expect(compactChromeRow(283, false, 44)).toMatchObject({ showSteps: false, wrap: false, rowWidth: 188 });
  expect(compactChromeRow(188, false, 44)).toMatchObject({ showSteps: false, wrap: false });
  expect(compactChromeRow(187, false, 44)).toMatchObject({ showSteps: false, wrap: true });
  // The phone layout's own fit uses the phone's Play; other compact rows keep 48.
  expect(phoneControlLayout(284 + 32, 844, true, false).rowWidth).toBe(284);
  expect(compactChromeRow(288)).toMatchObject({ showSteps: true, rowWidth: 288 });
});

test('a phone\'s row never reaches into the bottom inset and its disc ends where the padding asks', () => {
  // Play's 40 pt disc in its 44 pt target leaves 2 pt under it: the row sinks by that much, never
  // further than the padding left above the inset.
  expect(phoneRowFit(true, 18)).toEqual({ sink: 2, start: 2, end: 6 });
  expect(phoneRowFit(true, 1).sink).toBe(1);
  expect(phoneRowFit(true, 0).sink).toBe(0);
  // Other rows keep their place.
  expect(phoneRowFit(false, 18)).toEqual({ sink: 0, start: 0, end: 0 });
  const size = (px: number) => px;
  for (const [name, width, height, top, sides] of [['landscape', 956, 440, 0, 62], ['portrait', 440, 956, 62, 0]] as const) {
    for (const inset of [0, 4, 6, 16, 20, 21, 34, 48]) {
      const { short } = phoneControlLayout(width - sides * 2, height - top - inset, true, false, width, height);
      const look = { small: true, short, size };
      const padding = bottomBarPadding(look, inset);
      // Above the safe line (the inset's top edge): on A, the row's 48 pt disc ended at its padding.
      const before = padding;
      const target = padding - phoneRowFit(true, padding).sink;
      const disc = target + 2;
      const label = `${name}, inset ${inset}`;
      expect(target, label).toBeGreaterThanOrEqual(0);
      expect(disc, label).toBeGreaterThanOrEqual(0);
      // The disc ends where it did on A, or 2 pt higher where the inset took all the padding: the row
      // would have to reach into the inset to put it lower.
      expect(disc, label).toBe(padding >= 2 ? before : before + 2 - padding);
    }
  }
});

test('a narrow mouse window keeps the compact row it had', () => {
  // Compact (under 720 pt) but not a touch-first handheld: Play stays 48 and the fit as before.
  const mouse = phoneControlLayout(640, 480, false, false);
  expect(mouse.compact).toBe(true);
  expect(mouse.rowWidth).toBe(288);
  expect(phoneControlLayout(284 + 32, 844, false, false)).toMatchObject({ showSteps: false, rowWidth: 192 });
  expect(phoneControlLayout(284 + 32, 844, true, false)).toMatchObject({ showSteps: true, rowWidth: 284 });
});

test('in a phone\'s row a focused control\'s outline stays inside its touch target', () => {
  const size = (px: number) => px;
  // A face as large as its target (the seek buttons): drawn inside it, so not below the safe line.
  expect(focusOutline(false, size, 44, 44, true)).toEqual({ width: 2, offset: -2 });
  // Play's 40 disc and the 32 compact faces leave room for it outside the face.
  expect(focusOutline(false, size, 40, 44, true)).toEqual({ width: 2, offset: 0 });
  expect(focusOutline(false, size, 32, 44, true)).toEqual({ width: 2, offset: 0 });
  // Elsewhere as before, TV included.
  expect(focusOutline(false, size, 44, 44, false)).toEqual({ width: 2, offset: 0 });
  const tv = (px: number) => Math.round(px * 1.5);
  expect(focusOutline(true, tv, 66, 66, false)).toEqual({ width: 5, offset: 5 });
  expect(focusOutline(true, tv, 66, 66, true)).toEqual({ width: 5, offset: 5 });
});

test('what clears the bottom bar is right on the frame a rotation changes its fade and padding', () => {
  const size = (px: number) => px;
  // The bottom fade on phones (bars.tsx): 48 on a short frame, 80 on a tall one.
  const fade = (short: boolean) => (short ? 48 : 80);
  // The timeline and the row; a rotation does not change them, and the chrome holds the last measure.
  const controls = 96;
  const frame = (width: number, height: number, sides: number, top: number, inset: number) => {
    const { short } = phoneControlLayout(width - sides * 2, height - top - inset, true, false, width, height);
    const padding = bottomBarPadding({ small: true, short, size }, inset);
    return { short, padding, box: fade(short) + controls + padding };
  };
  const cases = [
    // An iPhone: landscape with a 21 pt inset (short), portrait with 34.
    ['iPhone short to tall', frame(844, 390, 47, 0, 21), frame(390, 844, 0, 47, 34)],
    ['iPhone tall to short', frame(390, 844, 0, 47, 34), frame(844, 390, 47, 0, 21)],
    // No inset: the padding changes with the fade (6 short, 18 tall).
    ['no inset short to tall', frame(740, 360, 0, 0, 0), frame(360, 740, 0, 0, 0)],
    ['no inset tall to short', frame(360, 740, 0, 0, 0), frame(740, 360, 0, 0, 0)],
  ] as const;
  for (const [name, from, to] of cases) {
    expect(from.short, name).not.toBe(to.short);
    // On the rotation frame the chrome still holds the old frame's measure; settled, the new one's.
    const onRotation = bottomBarReach(controls, to.padding);
    const settled = to.box - fade(to.short);
    expect(onRotation, name).toBe(settled);
    // A measure that held the old fade would be off by the change in fade (32 pt) until layout.
    expect(Math.abs(from.box - from.padding + to.padding - fade(to.short) - settled), name).toBe(32);
  }
  // Nothing is reserved before the controls are measured.
  expect(bottomBarReach(0, 18)).toBe(0);
});

test('an iPad\'s button row stays where it was above its home indicator', () => {
  const size = (px: number) => px;
  // iPads (the 11 inch in both orientations, the mini upright) are not compact, so not phones.
  for (const [width, height] of [[1180, 820], [820, 1180], [744, 1133], [1133, 744]] as const) {
    const { compact, short } = phoneControlLayout(width, height - 24 - 20, true, false, width, height);
    expect(compact, `${width}x${height}`).toBe(false);
    const look = { small: compact, short, size };
    // The 30 pt margin above the 20 pt inset, as before the inset counted on phones.
    expect(bottomBarPadding(look, 20)).toBe(30);
  }
  // The live notice follows the same rule.
  expect(insetMargin(false, 30, 20)).toBe(30);
  expect(insetMargin(true, 18, 20)).toBe(0);
  expect(insetMargin(true, 18, 12)).toBe(6);
});

test('the phone row is a compact layout on a host whose primary input is touch', () => {
  // usePlayerLook: phoneRow = small (the compact layout) && touch (SkinHost.primaryInput).
  const phoneRow = (width: number, height: number, touch: boolean) => phoneControlLayout(width, height, touch, false).compact && touch;
  // Phones in both orientations.
  expect(phoneRow(390, 844, true)).toBe(true);
  expect(phoneRow(844, 390, true)).toBe(true);
  // A 600 dp touch tablet is compact (its shorter side is under 720) in both orientations, as it is
  // for the rest of the player's phone layout, so it takes the phone row too.
  expect(phoneRow(600, 960, true)).toBe(true);
  expect(phoneRow(960, 600, true)).toBe(true);
  // iPads (the mini's shorter side is 744) are not compact.
  expect(phoneRow(744, 1133, true)).toBe(false);
  expect(phoneRow(1180, 820, true)).toBe(false);
  // A narrow window driven by a mouse is compact but keeps its row; a remote never gets it.
  expect(phoneRow(640, 480, false)).toBe(false);
  expect(phoneControlLayout(640, 480, false, true).compact).toBe(false);
});

test('what clears a phone\'s bar is right on the frame its row\'s sink changes', () => {
  // The row sinks into the padding by up to 2 pt; a rotation can take a padding of 0 to 18 or back.
  const content = 96; // the timeline and the row as laid out, without any sink
  for (const [from, to] of [[0, 18], [18, 0], [1, 6]] as const) {
    const old = phoneRowFit(true, from).sink;
    // The bar reports its controls with the sink of the frame it laid out in added back.
    const reported = content - old + old;
    const sink = phoneRowFit(true, to).sink;
    // Settled on the new frame: the controls' box less the new sink, and the new padding.
    expect(bottomBarReach(reported, to - sink), `${from} to ${to}`).toBe(content - sink + to);
  }
});

test('More fits in the former twelve-button budget with and without the slider', () => {
  const targets = 52 + 12 * 44;
  const before = 52 + 11 * 52;
  expect(toolbarFit(before - 1, targets, 12, 116, 8, false).fit).toBe('overflow');
  expect(toolbarFit(before, targets, 12, 116, 8, false)).toEqual({ fit: 'volume-menu', gap: 3 });
  expect(toolbarFit(before + 116, targets, 12, 116, 8, false)).toEqual({ fit: 'full', gap: 3 });
  expect(toolbarFit(1200, targets, 12, 116, 8, false)).toEqual({ fit: 'full', gap: 8 });
  expect(toolbarFit(before, targets, 12, 0, 8, true).fit).toBe('overflow');
});
test('a phone keeps both seek buttons beside Next by moving Volume into More first', () => {
  expect(compactChromeRow(336, false, 44, true)).toMatchObject({
    showSteps: true, volumeInMore: true, wrap: false, rowWidth: 296,
  });
  expect(compactChromeRow(344, false, 44, true)).toMatchObject({
    showSteps: true, volumeInMore: false, wrap: false, rowWidth: 344,
  });
  expect(compactChromeRow(250, false, 44, true)).toMatchObject({
    showSteps: false, volumeInMore: true, wrap: false,
  });
});

const liveControls = {
  ticker: [44], picture: [44], multiview: [44], pip: [44], quality: [44],
  channels: [44, 44], audio: [44], volume: [44], liveMark: [140], startOver: [144],
};
const requiredTransport = [44, 44, 44, 44, 44]; // Play, seek pair, subtitles and More.

test('overflow restores controls in order as measured width grows, keeping the channel pair together', () => {
  let previous = new Set(Object.keys(liveControls));
  for (let width = 320; width <= 1000; width++) {
    const fit = fitTransportControls(width - 32, requiredTransport, liveControls, 116, 8);
    expect(fit.wrap).toBe(false);
    expect([...fit.inMore].every(control => previous.has(control)), `width ${width}`).toBe(true);
    previous = fit.inMore;
  }
  expect([...fitTransportControls(440, requiredTransport, liveControls, 116, 8).inMore])
    .toEqual(['liveMark', 'startOver', 'ticker', 'picture', 'multiview', 'pip', 'quality']);
  expect([...fitTransportControls(392, requiredTransport, liveControls, 116, 8).inMore]).toContain('channels');
});

test('both Fold inner-screen widths keep the 13 live controls from the reference pictures', () => {
  const reference = { ...liveControls, ticker: undefined };
  for (const pixels of [1856, 2160]) {
    // The screenshots' 44 dp targets are about 121 physical pixels, with 16 dp side gutters.
    const available = pixels / 2.75 - 32;
    const fit = fitTransportControls(available, requiredTransport, reference, 116, 8);
    expect([...fit.inMore].filter(control => control !== 'liveMark' && control !== 'startOver')).toEqual([]);
    expect(fit.wrap).toBe(false);
  }
});
