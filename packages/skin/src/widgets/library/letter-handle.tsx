// A phone's letter jump: a slim handle at the grid's end edge that shows while the grid scrolls,
// with a bubble naming the letter at the top. Dragging it scrubs by letter; release jumps once.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Dimensions, Text, View, type ViewStyle } from 'react-native';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import type { LibraryJumpBucket } from '@vela/core';
import { useHost } from '../../host';
import { web, type RouteLayoutValue } from '../../render-shared';
import { useLook } from '../common/look';
import { jumpTo, useWindowReset } from './jump';
import { bucketAt, currentTitle, handleEnd, handleFraction, handlePresence, handleShowing, type LetterSpaceValue } from './jump-model';
import { handleDrag, handleGrab, type HandleTouch } from './letter-drag';

/** A finger-sized grab area around the slim pill; the rest of the edge still scrolls the grid. */
const GRAB = { width: 44, height: 76 };
const PILL = { width: 6, height: 44, edge: 4 };
const BUBBLE = { scrolling: 44, dragging: 56, gap: 8 };
const FADE_MS = 150;

type Drag = { fraction: number; bucket?: LibraryJumpBucket };

export function LetterHandle({ space, layout, buckets }: {
  space: NonNullable<LetterSpaceValue>;
  layout: RouteLayoutValue;
  buckets: readonly LibraryJumpBucket[];
}) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const still = host.env.still;
  const row = useSyncExternalStore(layout.visibleItem.listen, layout.visibleItem.get);
  const large = useSyncExternalStore(layout.fastLetter.listen, layout.fastLetter.get);
  const start = page?.jumpStart ?? 0;
  const loadedStart = page?.model?.startOffset ?? 0;
  const loading = !!page?.loading;
  const title = currentTitle(page, row);
  const [drag, setDrag] = useState<Drag>();
  const grab = useRef<ReturnType<typeof handleGrab>>(undefined);
  // The letter just released on, until the page asks for its window.
  const [pending, setPending] = useState<LibraryJumpBucket>();
  useLayoutEffect(() => setPending(undefined), [start]);

  const [shown, setShown] = useState(false);
  const showing = useMemo(() => handleShowing(setShown), []);
  useEffect(() => showing.cancel, [showing]);
  useEffect(() => showing.hold(!!drag || loading || !!pending), [showing, drag, loading, pending]);
  // A drag is measured on the track it started on: a rotation, the keyboard or the toolbar measuring
  // again gives it up, with no jump (also when the track goes and the grip with it).
  // The window is read live: a release can arrive after a rotation but before it is drawn. A
  // browser reports a resize only at its next frame, so there the window's own size is read.
  const drawn = `${space.height ?? 0}:${host.viewport.width}x${host.viewport.height}`;
  const geometry = () => {
    const window = web ? { width: globalThis.innerWidth, height: globalThis.innerHeight } : Dimensions.get('window');
    return `${drawn}:${window.width}x${window.height}`;
  };
  useLayoutEffect(() => {
    if (!grab.current || grab.current.geometry === geometry()) return;
    grab.current = undefined;
    setDrag(undefined);
    showing.hold(loading || !!pending);
  });
  // The new window's own scroll to the top is no viewer scroll.
  const resetting = useRef(false);
  useWindowReset(layout, loadedStart, () => { resetting.current = true; });
  useEffect(() => layout.scrollY.listen(() => {
    if (resetting.current) {
      resetting.current = false;
      if (layout.scrollY.get() === 0) return;
    }
    showing.scrolled();
  }), [layout, showing]);

  const opacity = useSharedValue(0);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  // The route's scroll indicator gives way only while the grip is visible or takes input: from a
  // scroll until its fade-out has finished on the UI thread. A handle at rest, faded to nothing,
  // leaves the indicator.
  const height = space.height ?? 0;
  const usable = height > 0;
  const presence = useMemo(() => handlePresence(present => layout.handleMounted.set(present)), [layout]);
  const faded = presence.faded;
  // One effect starts the fade and takes its token, so the completion that gives the indicator back
  // belongs to this fade. A fade cut short (a new scroll) reports finished false, and a late one is
  // stale. A track that lost its height (a rotation mid-fade) draws nothing at once, and Reduce
  // Motion draws no fade: both give the indicator back at once.
  useLayoutEffect(() => {
    if (!usable) presence.cancel();
    const token = usable ? presence.shown(shown, still) : undefined;
    if (still) {
      opacity.value = shown ? 1 : 0;
      return;
    }
    opacity.value = withTiming(shown ? 1 : 0, { duration: FADE_MS }, token === undefined ? undefined : finished => {
      'worklet';
      if (finished) runOnJS(faded)(token);
    });
  }, [presence, faded, opacity, usable, shown, still]);
  useLayoutEffect(() => presence.cancel, [presence]);

  if (!usable) return null;
  const track = Math.max(1, height - GRAB.height);
  const bucket = drag ? drag.bucket : pending ?? bucketAt(buckets, title) ?? buckets[0];
  const fraction = drag ? drag.fraction : handleFraction(buckets, pending ? pending.startOffset : title);
  const top = fraction * track;
  const bubble = drag ? BUBBLE.dragging : BUBBLE.scrolling;

  // The hold is released here, not only by the effect on `drag`: a grab and its end can land in
  // one batch, and then `drag` never changes.
  const cancel = () => {
    grab.current = undefined;
    setDrag(undefined);
    showing.hold(loading || !!pending);
  };
  const release = () => {
    const end = handleEnd(grab.current?.release(geometry()), { start, loadedStart, loading, pending: !!pending });
    grab.current = undefined;
    setDrag(undefined);
    showing.hold(end.hold);
    if (end.jump) {
      setPending(end.jump);
      jumpTo(host, end.jump);
    } else if (end.top) layout.scrollToTop?.();
  };

  const grip = <View collapsable={false} testID="library-letter-handle-grip" pointerEvents={shown ? 'box-only' : 'none'}
      onStartShouldSetResponderCapture={() => shown}
      onResponderTerminationRequest={() => false}
      onResponderGrant={event => {
        const next = handleDrag(buckets, bucket, fraction, track);
        grab.current = handleGrab(next, event.nativeEvent as HandleTouch, geometry());
        // Held now, so the hide timer cannot fire before the drag's state lands.
        showing.hold(true);
        setDrag({ fraction: next.fraction(), bucket: next.bucket() });
        return true;
      }}
      onResponderMove={event => {
        const current = grab.current;
        if (!current) return;
        const step = current.move(event.nativeEvent as HandleTouch, geometry());
        if (step === 'cancel') cancel();
        else if (step === 'moved') setDrag({ fraction: current.drag.fraction(), bucket: current.drag.bucket() });
      }}
      onResponderStart={event => {
        if (grab.current?.touched(event.nativeEvent as HandleTouch) === 'cancel') cancel();
      }}
      onResponderRelease={release}
      onResponderTerminate={cancel}
      style={[{ position: 'absolute', end: 0, top, width: GRAB.width, height: GRAB.height },
        web ? { touchAction: 'none', userSelect: 'none' } as ViewStyle : null]} />;
  const body = <>
    <View style={{ position: 'absolute', end: PILL.edge, top: top + (GRAB.height - PILL.height) / 2,
      width: PILL.width, height: PILL.height, borderRadius: PILL.width / 2,
      backgroundColor: drag ? look.ui.accent : look.ui.inkSecondary }} />
    {bucket && (!large || drag || pending) && <View testID="library-letter-bubble" pointerEvents="none" style={{
      position: 'absolute', end: GRAB.width + BUBBLE.gap, top: top + (GRAB.height - bubble) / 2,
      width: bubble, height: bubble, borderRadius: bubble / 2,
      alignItems: 'center', justifyContent: 'center', backgroundColor: look.ui.accent,
    }}>
      <Text accessible={false} allowFontScaling={false}
        style={[look.text({ 'font-weight': '700' }), { fontSize: drag ? 24 : 18, color: look.ui.onAccent }]}>
        {bucket.label}
      </Text>
    </View>}
  </>;

  // Hidden from screen readers and focus: the toolbar's Jump stays their way to a letter.
  // Only the grip takes input, and only while shown; the column and the bubble pass it to the grid.
  return <View testID="library-letter-handle" pointerEvents="box-none"
    accessible={false} aria-hidden importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
    {...(web ? { dataSet: { velaHandle: shown ? 'shown' : 'hidden' } } : {})}
    style={{ width: space.width, height: space.height }}>
    {still
      // Reduce Motion: a plain view, shown or hidden in the same frame.
      ? <View pointerEvents="none" style={{ flex: 1, opacity: shown ? 1 : 0 }}>{body}</View>
      : <Animated.View pointerEvents="none" style={[{ flex: 1 }, fade]}>{body}</Animated.View>}
    {/* Keep the native hit target out of the opacity animation so UIKit can hit it as soon as it is shown. */}
    {grip}
  </View>;
}
