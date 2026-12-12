import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef, type ContextType } from 'react';
import { AppState, I18nManager, ScrollView, Text, TVFocusGuideView, View, useWindowDimensions, type GestureResponderEvent, type ViewStyle } from 'react-native';
import { msg, number, plural, type LibraryJumpBucket } from '@vela/core';
import { FocusPressable } from '../../focus';
import { useHost } from '../../host';
import { holdBack } from '../../menu-key';
import { RouteLayout, web } from '../../render-shared';
import { isTvFocus, isTvFormFactor, systemTvFocus } from '../../tv-focus';
import { useFocusedDirectionKeys, useFocusedTVKeys } from '../../tv-keys';
import { useLook } from '../common/look';
import { jumpTo, useJumpFocus } from './jump';
import { bucketAt, fitLetters, heldMoveLock, keepRowInView, letterJumpDebounce, letterFontSize, populatedLetters, stripReplacesJump, tenFootRows, tenFootUnit, type LetterRows } from './jump-model';
import { HANDLE_SLOP, handleGrab, stripDrag, type HandleTouch } from './letter-drag';
import { LetterSpace } from './letter-overlay';

type Letter = ComponentRef<typeof FocusPressable>;

const coarseQuery = () => typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : undefined;
const listenPointer = (change: () => void) => {
  const query = coarseQuery();
  query?.addEventListener?.('change', change);
  return () => query?.removeEventListener?.('change', change);
};
const readPointer = () => coarseQuery()?.matches ?? false;
const noPointer = () => () => {};
const touchPointer = () => true;

/** A mouse or trackpad on web takes compact rows; touch hosts keep finger-sized ones. */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(web ? listenPointer : noPointer, web ? readPointer : touchPointer);
}

export function LibraryLetters() {
  const space = useContext(LetterSpace);
  const layout = useContext(RouteLayout);
  const buckets = useHost().env.library?.letterStrip;
  return space && layout && buckets ? <Letters space={space} layout={layout} buckets={buckets} /> : null;
}

function Letters({ space, layout, buckets }: {
  space: NonNullable<ContextType<typeof LetterSpace>>;
  layout: NonNullable<ContextType<typeof RouteLayout>>;
  buckets: readonly LibraryJumpBucket[];
}) {
  const host = useHost();
  const look = useLook();
  const page = host.env.library;
  const tv = isTvFocus();
  const tenFoot = isTvFormFactor();
  const fontScale = Math.min(2, useWindowDimensions().fontScale);
  const coarse = useCoarsePointer();
  const unit = tenFoot ? tenFootUnit(host.viewport.width, host.viewport.height) : 1;
  const rows: LetterRows = tenFoot ? tenFootRows(unit, fontScale)
    : coarse ? { preferred: 44, minimum: 32 } : { preferred: 26, minimum: 18 };
  // A remote cannot reach a letter that is not drawn: on a ten-foot host every letter stays, in a
  // strip that scrolls with focus when even the floor is too tall.
  const { row: height, letters, scroll } = useMemo(() => fitLetters(buckets, space.height ?? 0, rows, tenFoot),
    [buckets, space.height, rows.preferred, rows.minimum, tenFoot]);
  const row = useSyncExternalStore(layout.visibleItem.listen, layout.visibleItem.get);
  const start = page?.jumpStart ?? 0;
  const loadedStart = page?.model?.startOffset ?? 0;
  const current = bucketAt(buckets, start === loadedStart && !page?.loading ? start + row : start);
  const entry = letters.find(bucket => bucket === current)
    ?? bucketAt(letters, current?.startOffset ?? 0) ?? letters[0];
  const [destination, setDestination] = useState<Letter | null>(null);
  const [focused, setFocused] = useState<LibraryJumpBucket>();
  const refs = useRef(new Map<string, Letter>());
  const focus = useRef<LibraryJumpBucket>(undefined);
  const blurFrame = useRef(0);
  const jumpFocus = useJumpFocus(page, layout);
  const debounce = useMemo(() => letterJumpDebounce(), []);
  const leaving = useRef(false);
  // Focus after a jump found no card: let Left, Back and the traps go so the viewer can leave.
  const [stuck, setStuck] = useState(false);
  const requested = useRef(start);
  const previousStart = useRef(loadedStart);
  useLayoutEffect(() => { requested.current = start; }, [start]);
  useLayoutEffect(() => {
    if (previousStart.current !== loadedStart) {
      previousStart.current = loadedStart;
      setStuck(false);
      layout.visibleItem.set(0);
      layout.scrollToTop?.();
    }
  }, [layout, loadedStart]);
  useLayoutEffect(() => {
    if (tv) setDestination(entry ? refs.current.get(entry.key) ?? null : null);
  }, [tv, entry, letters]);

  const jump = (bucket: LibraryJumpBucket, returnToGrid = false) => {
    debounce.cancel();
    const offset = bucket.startOffset;
    if (offset !== requested.current) requested.current = jumpTo(host, bucket);
    else if (offset === loadedStart) layout.scrollToTop?.();
    if (returnToGrid) {
      leaving.current = true;
      // Focus counts as moved only once the strip has lost it.
      jumpFocus.focusAfterJump(offset, focused => {
        leaving.current = false;
        if (!focused) setStuck(true);
      }, () => !focus.current);
    }
  };
  const leave = () => {
    if (!focus.current || stuck) return false;
    if (leaving.current) {
      // A second Back while the jumped window is still drawing: stop waiting and let it through.
      jumpFocus.cancel();
      leaving.current = false;
      setStuck(true);
      return false;
    }
    jump(focus.current, true);
    return true;
  };
  useEffect(() => () => {
    cancelAnimationFrame(blurFrame.current);
    debounce.cancel();
  }, [debounce]);
  // Dropped while it holds focus on ten-foot (the server refused the jump and the letters went away):
  // the route takes focus on to the first poster of whatever loads. The route clears its handoff
  // first when it is leaving too.
  const handOn = useRef(() => {});
  handOn.current = () => {
    if (tenFoot && (focus.current || leaving.current)) layout.jumpFocus?.focusAfterJump(requested.current);
  };
  useEffect(() => () => handOn.current(), []);

  const visible = letters.length > 0;
  // Jump stays until every bucket is drawn: while measuring, without a grid or toolbar, or with a subset.
  const replacesJump = stripReplacesJump(space.height, letters.length, populatedLetters(buckets).length);
  useLayoutEffect(() => {
    if (!replacesJump) return;
    layout.lettersShown.set(true);
    return () => { layout.lettersShown.set(false); };
  }, [layout, replacesJump]);
  // A grid's end-ward exit from a row's last card (the web grid, or a native grid that reports it)
  // enters at the tracked letter.
  useLayoutEffect(() => {
    if (!entry) return;
    const enter = () => {
      // The tracked letter, or while it redraws the first one still drawn: never a claimed press with
      // no letter to take it.
      const view = (refs.current.get(entry.key) ?? letters.map(bucket => refs.current.get(bucket.key)).find(Boolean)) as
        (Letter & { requestTVFocus?(): void }) | undefined;
      if (!view) return false;
      if (view.requestTVFocus) view.requestTVFocus();
      else view.focus();
      return true;
    };
    layout.enterLetters = enter;
    layout.lettersEnterable.set(true);
    return () => {
      if (layout.enterLetters !== enter) return;
      layout.enterLetters = undefined;
      layout.lettersEnterable.set(false);
    };
  }, [layout, entry, letters]);

  // tvOS: a held arrow's repeats never enter the letters; a fresh press from the last card does.
  const systemTV = tv && systemTvFocus();
  const [repeating, setRepeating] = useState(false);
  const held = useMemo(() => heldMoveLock(setRepeating), []);
  useLayoutEffect(() => {
    if (!systemTV) return;
    const moved = () => held.moved();
    const left = () => held.left();
    layout.cardFocused = moved;
    layout.cardLeft = left;
    const app = AppState.addEventListener('change', state => { if (state !== 'active') held.interrupt(); });
    return () => {
      if (layout.cardFocused === moved) layout.cardFocused = undefined;
      if (layout.cardLeft === left) layout.cardLeft = undefined;
      app.remove();
      held.cancel();
    };
  }, [layout, held, systemTV]);
  useFocusedTVKeys(systemTV, event => held.key(event));

  // A ten-foot strip sits in one scroll view whether its letters fit or not, so a change between
  // the two never remounts the letters. It keeps the focused letter, or else the current one,
  // wholly in view, and its offset inside what the letters now span.
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(0);
  const show = (bucket: LibraryJumpBucket | undefined) => {
    if (!tenFoot || !space.height) return;
    const index = bucket ? letters.indexOf(bucket) : -1;
    const max = Math.max(0, letters.length * height - space.height);
    const y = index < 0 ? Math.min(max, scrolled.current) : keepRowInView(scrolled.current, index, height, letters.length, space.height);
    if (y === scrolled.current) return;
    scrolled.current = y;
    scroller.current?.scrollTo({ y, animated: false });
  };
  const showRef = useRef(show);
  showRef.current = show;
  useLayoutEffect(() => {
    showRef.current(focus.current ?? entry);
  }, [entry, focused, scroll, height, letters, space.height]);

  const onFocus = (bucket: LibraryJumpBucket) => {
    cancelAnimationFrame(blurFrame.current);
    show(bucket);
    const previous = focus.current;
    focus.current = bucket;
    setFocused(bucket);
    jumpFocus.cancel();
    leaving.current = false;
    if (previous !== bucket) setStuck(false);
    if (tv && previous && previous !== bucket) debounce.queue(() => jump(bucket));
  };
  const onBlur = (bucket: LibraryJumpBucket, next?: unknown) => {
    cancelAnimationFrame(blurFrame.current);
    const clear = () => {
      if (focus.current !== bucket) return;
      focus.current = undefined;
      setFocused(undefined);
      debounce.cancel();
    };
    // On the web the blur names where focus goes: out of the strip (to a card, or nowhere) clears the
    // letter at once. Native focus names no next view, and a move to the next letter blurs this one
    // first, so there the letter waits a frame for that letter's focus.
    if (web && ![...refs.current.values()].includes(next as Letter)) clear();
    else blurFrame.current = requestAnimationFrame(clear);
  };

  // A resize that drops the focused letter hands focus to the nearest letter still drawn, without a jump.
  useLayoutEffect(() => {
    const was = focus.current;
    if (!was || letters.includes(was) || !letters.length) return;
    const next = bucketAt(letters, was.startOffset) ?? letters[0]!;
    debounce.cancel();
    cancelAnimationFrame(blurFrame.current);
    focus.current = next;
    setFocused(next);
    refs.current.get(next.key)?.focus();
  }, [letters, debounce]);

  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  const hasFocus = !!focused && letters.includes(focused);
  const holding = hasFocus && !stuck;
  // The strip shows wherever it applies but highlights only while the viewer is in it: a focused
  // letter, a pointer over it or a finger on it. The bucket is still tracked for entry.
  const [pointerIn, setPointerIn] = useState(false);
  const [pressing, setPressing] = useState(false);
  // A touch strip follows a finger dragged along it, as the phone's handle does: the letter under
  // the finger lights up while it moves, and release jumps once.
  const touchDrag = !tv && !tenFoot && coarse;
  const [dragged, setDragged] = useState<LibraryJumpBucket>();
  const grab = useRef<ReturnType<typeof handleGrab>>(undefined);
  const geometry = `${space.height ?? 0}:${height}:${letters.length}:${host.viewport.width}x${host.viewport.height}`;
  const geometryNow = useRef(geometry);
  geometryNow.current = geometry;
  // In the strip: a focused letter, a press or a drag. That alone is the semantic selection
  // (aria-current); a pointer resting over the strip only lights the tracked letter.
  const engaged = hasFocus || pressing || !!dragged;
  const lights = engaged || pointerIn;
  useLayoutEffect(() => {
    if (!holding) return;
    if (!web) return holdBack(() => leaveRef.current());
    const back = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && leaveRef.current()) event.preventDefault();
    };
    window.addEventListener('keydown', back);
    return () => window.removeEventListener('keydown', back);
  }, [holding]);
  // Left leaves; the guide traps it natively. Up, Down and Select move and press natively, Back is holdBack.
  useFocusedDirectionKeys(hasFocus, event => {
    if (event.eventKeyAction === 0 || leaving.current) return;
    if (event.eventType === (I18nManager.isRTL ? 'right' : 'left')) leave();
  });

  const step = (bucket: LibraryJumpBucket | undefined, delta: number) => {
    const at = bucket ? letters.indexOf(bucket) : -1;
    return letters[at < 0 ? 0 : at + delta];
  };
  const keyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!focus.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const back = getComputedStyle(event.currentTarget).direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    if (event.key === back) {
      if (leave()) event.preventDefault();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = step(focus.current, event.key === 'ArrowUp' ? -1 : 1);
      if (next) {
        refs.current.get(next.key)?.focus();
        debounce.queue(() => jump(next));
      }
    }
  };

  if (!visible) return null;
  const label = msg('library.jumpTitle');
  const paintHeight = tenFoot ? height - 2 : Math.min(28, height - 2);
  const fontSize = letterFontSize((tenFoot ? 18 * unit : 13) * fontScale, space.lane, paintHeight);
  /** The finger that touched a letter, in the responder's terms. Native touch events carry them; the
   * web hands over the DOM's TouchEvent. */
  function fingerDown(event: GestureResponderEvent): HandleTouch & { locationY: number } {
    if (!web) return event.nativeEvent as HandleTouch & { locationY: number };
    const dom = event.nativeEvent as unknown as TouchEvent;
    const finger = dom.changedTouches[0]!;
    const top = (event.currentTarget as unknown as Element).getBoundingClientRect().top;
    return {
      identifier: finger.identifier, pageY: finger.pageY, locationY: finger.clientY - top,
      touches: Array.from(dom.touches, touch => ({ identifier: touch.identifier, pageY: touch.pageY })),
    };
  }
  const buttons = letters.map(bucket => {
    // In a subset the nearest shown letter stands in for the current one.
    const tracked = bucket === (dragged ?? entry);
    const selected = engaged && tracked;
    const lit = lights && tracked;
    const on = dragged ? bucket === dragged : bucket === focused;
    const titles = msg(`library.count.${plural(bucket.count)}`, { count: number(bucket.count) });
    const accessibilityLabel = msg('library.jumpBucket', { letter: bucket.label, titles });
    return <FocusPressable key={bucket.key}
      ref={view => {
        if (view) refs.current.set(bucket.key, view);
        else refs.current.delete(bucket.key);
      }}
      testID={`library-letter-${bucket.key}`} accessibilityRole="button"
      accessibilityLabel={accessibilityLabel} accessibilityState={{ selected }}
      accessible={web || tv} importantForAccessibility={web || tv ? undefined : 'no-hide-descendants'}
      {...(web ? { 'aria-current': selected || undefined, dataSet: { velaLetterLit: lit ? 'true' : 'false' } } : {})}
      onFocus={() => onFocus(bucket)}
      onBlur={event => onBlur(bucket, (event.nativeEvent as { relatedTarget?: unknown }).relatedTarget)}
      // The grab starts with the finger, not with the press: the web registers a press only after a
      // short delay, and a flick that moves before then would lose its start.
      onTouchStart={touchDrag ? event => {
        const touch = fingerDown(event);
        grab.current = handleGrab(stripDrag(letters, bucket, touch.locationY, height), touch, geometryNow.current);
      } : undefined}
      onPressIn={() => setPressing(true)}
      onPressOut={() => setPressing(false)}
      onPress={event => {
        grab.current = undefined;
        jump(bucket, tv || (web && (tenFoot || (event.nativeEvent as { detail?: number }).detail === 0)));
      }}
      style={{ height, width: space.width }}>
      {state => <View pointerEvents="none" style={{
        position: 'absolute', end: space.inset, top: (height - paintHeight) / 2,
        width: space.lane, height: paintHeight, borderRadius: 6,
        alignItems: 'center', justifyContent: 'center',
        borderWidth: 1, borderColor: lit ? look.ui.accent : 'transparent',
        backgroundColor: on ? look.ui.accent : lit || ('hovered' in state && state.hovered) ? look.ui.control : look.ui.page,
        opacity: tenFoot && !focused && !lit ? 0.66 : 1,
      }}>
        <Text accessible={false} allowFontScaling={false}
          style={[look.text({ 'font-weight': '700' }), { fontSize, color: on ? look.ui.onAccent : lit ? look.ui.accent : look.ui.ink }]}>
          {bucket.label}
        </Text>
      </View>}
    </FocusPressable>;
  });

  const endDrag = (target?: LibraryJumpBucket) => {
    grab.current = undefined;
    setDragged(undefined);
    if (target) jump(target);
  };
  // The column takes the touch from the letter once the finger has moved past the slop, so a tap
  // still presses its letter.
  const dragging = touchDrag ? {
    onMoveShouldSetResponderCapture: (event: GestureResponderEvent) => {
      // Only the finger that pressed the letter claims the drag, not a second one moving elsewhere.
      const travel = grab.current?.travel(event.nativeEvent as HandleTouch);
      return travel !== undefined && Math.abs(travel) >= HANDLE_SLOP;
    },
    onResponderTerminationRequest: () => false,
    onResponderGrant: (event: GestureResponderEvent) => {
      const current = grab.current;
      if (!current || current.move(event.nativeEvent as HandleTouch, geometryNow.current) === 'cancel') return endDrag();
      setDragged(current.drag.bucket());
    },
    onResponderStart: (event: GestureResponderEvent) => {
      if (grab.current?.touched(event.nativeEvent as HandleTouch) === 'cancel') endDrag();
    },
    onResponderMove: (event: GestureResponderEvent) => {
      const current = grab.current;
      if (!current) return;
      const step = current.move(event.nativeEvent as HandleTouch, geometryNow.current);
      if (step === 'cancel') endDrag();
      else if (step === 'moved') setDragged(current.drag.bucket());
    },
    onResponderRelease: () => endDrag(grab.current?.release(geometryNow.current)),
    onResponderTerminate: () => endDrag(),
  } : {};
  const list = tenFoot
    ? <ScrollView ref={scroller} style={scroll ? { height: space.height } : undefined} showsVerticalScrollIndicator={false} scrollEnabled={scroll}
      scrollEventThrottle={16} onScroll={event => { scrolled.current = event.nativeEvent.contentOffset.y; }}>{buttons}</ScrollView>
    : buttons;
  const column = touchDrag
    ? <View {...dragging} style={web ? { touchAction: 'none', userSelect: 'none' } as ViewStyle : undefined}>{list}</View>
    : list;

  if (tv) return <TVFocusGuideView destinations={destination ? [destination] : []} focusable={repeating ? false : undefined}
    trapFocusLeft={!stuck} trapFocusRight={!stuck} trapFocusUp={!stuck} trapFocusDown={!stuck} style={{ height: space.height }}>{list}</TVFocusGuideView>;
  if (web) return <nav aria-label={label} onKeyDown={keyDown}
    onPointerEnter={() => setPointerIn(true)} onPointerLeave={() => setPointerIn(false)}>{column}</nav>;
  return <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
    accessibilityValue={{ text: current?.label }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={event => {
      const delta = event.nativeEvent.actionName === 'increment' ? 1 : -1;
      const next = step(entry, delta);
      if (next) jump(next);
    }}>{column}</View>;
}
