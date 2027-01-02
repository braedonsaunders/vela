// The timeline: buffered ranges, the played fill, chapter marks and a thumb. Dragging (pointer
// or touch) moves the thumb at once, with limited seeks during a drag on capable hosts.
// The final seek lands on release; the thumb stays where it was let go
// until the engine's position catches up, so it never jumps back. On TV the focused timeline
// steps with left and right. Select grabs or commits the timeline, and a swipe grabs and
// moves it. On the web the timeline is a focusable slider: the arrows use the same intervals (the chrome's shortcuts), Page Up and
// Page Down a minute, Home and End go to the start and the end. A bubble over the thumb shows the
// target time and, once a session offers trickplay, its frame: while dragging, and on TV while the
// remote steps and until the picture gets there.
import type { TrickplayFrame } from '@vela/core';
import { FocusPressable as Pressable } from '../../focus';
import { Image } from 'expo-image';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { findNodeHandle, Platform, Text, View, type GestureResponderEvent } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { msg } from '@vela/core';
import type { PlayerChromeState } from './context';
import type { PlayerLook } from './look';
import { bubbleLeft, scrubPreviewClearance, scrubberReach, seekPreviewOnSource, timecode, type PlayerView } from './present';
import { SCRUBBER_TEST_ID, type RemoteTimeline } from './remote-actions';
import { REMOTE_TRACE, traceRemoteEntry } from './remote-trace';
import { measureScrubTrack, scrubFraction, scrubPosition, scrubResult, type ScrubGesture } from './scrub-gesture';
import { playbackTimeline, scrubStep, type PlaybackTimeline } from './timeline';
import { useTimelineFocus } from './player-focus';
import type { SeekReason } from '@vela/protocol/types';

const PAGE_SECONDS = 60;
/** A released target is held until the engine reports a position this close, or this long passes. */
const CAUGHT_UP_SECONDS = 1.5;
const HOLD_MS = 5000;
/** A preview that stays in one place this long is looked at. */
const REST_MS = 300;

interface Props {
  look: PlayerLook;
  view: PlayerView;
  source: string;
  seekBack: number;
  seekForward: number;
  disabled: boolean;
  /** The controls are not on screen, though still mounted. */
  hidden?: boolean;
  routeFocused?: boolean;
  timelineOwner?: PlaybackTimeline;
  remoteTimeline: RefObject<RemoteTimeline | null>;
  /** The timeline gained or lost focus. */
  onFocusChange?(focused: boolean): void;
  liveScrubSeek?: boolean;
  onSeek(seconds: number, reason?: SeekReason): void;
  /** Dragging or stepping: the chrome stays up meanwhile. */
  onActive(active: boolean): void;
  onPreviewClearance(clearance: number): void;
  thumbnail?: PlayerChromeState['thumbnail'];
  /** TV: take focus as the chrome comes up (after a step from the remote). */
  preferred?: boolean;
  /** TV: explicit upward focus target (the single paused accessory row when mounted). */
  nextFocusUp?: number;
  /** TV: report the scrubber pressable's native view tag for paused rail Up navigation. */
  onScrubberNode?(tag: number | undefined): void;
  /** The target of a step the chrome took a moment ago, not yet reported by the engine. */
  stepFrom?(): number | null;
  /** A live rewind window: how a point reads (its distance behind live), and the live edge marked at the end. */
  live?: { start: number; label(seconds: number): string; color: string; atEdge: boolean };
}

export function Scrubber({ look, view, source, seekBack, seekForward, disabled, hidden, routeFocused, timelineOwner, remoteTimeline, onFocusChange, onSeek, onActive, onPreviewClearance, thumbnail, preferred, nextFocusUp, onScrubberNode, stepFrom, live, liveScrubSeek }: Props) {
  const say = (seconds: number) => (live ? live.label(seconds) : timecode(seconds));
  // Its focus at a reveal: one entry, which decides how the host focuses it (player-focus.ts).
  const pressRef = useRef<ComponentRef<typeof Pressable>>(null);
  const lastScrubberNode = useRef<number | undefined>(undefined);
  const attachPress = useCallback((node: ComponentRef<typeof Pressable> | null) => {
    pressRef.current = node;
    // Native view tags exist only where the TV focus engine reads them (findNodeHandle throws on web).
    const tag = node && look.tv ? (findNodeHandle(node as never) ?? undefined) : undefined;
    if (lastScrubberNode.current !== tag) {
      lastScrubberNode.current = tag;
      onScrubberNode?.(tag);
    }
  }, [look.tv, onScrubberNode]);
  useEffect(() => () => {
    if (lastScrubberNode.current !== undefined) {
      lastScrubberNode.current = undefined;
      onScrubberNode?.(undefined);
    }
  }, [onScrubberNode]);
  const focus = useTimelineFocus(pressRef as never, !!preferred);
  const box = useRef<ComponentRef<typeof View>>(null);
  const gesture = useRef<ScrubGesture | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  /** Where a mouse rests on the timeline: previewed as a drag is, without moving anything. */
  const [hovered, setHovered] = useState<number | null>(null);
  const [previewFrame, setPreviewFrame] = useState<{
    source: NonNullable<Props['thumbnail']>;
    seconds: number;
    frame: TrickplayFrame | null;
  } | null>(null);
  const [released, setHeld] = useState<{ seconds: number; at: number; source: string } | null>(null);
  const held = seekPreviewOnSource(released, source);
  const [focused, setFocused] = useState(false);
  /** The timeline's width, so the bubble can stay over it at either end. */
  const [trackWidth, setTrackWidth] = useState(0);
  const thumbX = useSharedValue(0);
  const localTimeline = useMemo(playbackTimeline, [source]);
  const timeline = timelineOwner ?? localTimeline;
  const duration = view.duration;
  /** TV: the target has moved since the timeline was grabbed. */
  const moved = useRef(false);
  const { remoteFocus } = focus;
  const remoteDisabled = disabled || duration <= 0 || routeFocused === false;
  // Let go of a released target once the engine is there (or has had its chance).
  useEffect(() => {
    if (released && !held) setHeld(null);
  }, [released, held]);
  useEffect(() => {
    if (!held) return;
    if (Math.abs(view.position - held.seconds) < CAUGHT_UP_SECONDS) setHeld(null);
    const timer = setTimeout(() => setHeld(null), Math.max(0, held.at + HOLD_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [held, view.position]);

  // A preview belongs to the release that painted it.
  const previewSource = useRef(source);
  useLayoutEffect(() => {
    if (previewSource.current === source) return;
    previewSource.current = source;
    timeline.discard();
  }, [source, timeline]);

  const commit = (seconds: number, alreadySent = false, settled = false, reason: SeekReason = 'timeline') => {
    const clamped = Math.max(0, Math.min(duration, seconds));
    if (!settled) timeline.discard('replace');
    setTarget(null);
    setHeld({ seconds: clamped, at: Date.now(), source });
    onActive(false);
    if (!alreadySent) onSeek(clamped, reason);
  };

  const cancelGesture = () => {
    gesture.current = null;
    setTarget(null);
    onActive(false);
  };

  const updateGesture = (press: ScrubGesture) => {
    const now = performance.now();
    const { preview, seek } = scrubResult(press, duration, liveScrubSeek ? now : undefined);
    if (press.released) {
      if (seek !== null || press.lastSeek) {
        gesture.current = null;
        commit(seek ?? press.lastSeek!.seconds, seek === null);
      } else if (press.bounds) {
        cancelGesture();
      }
      return;
    }
    setTarget(preview);
    if (seek !== null) {
      press.lastSeek = { seconds: seek, at: now };
      onSeek(seek);
    }
  };

  const grant = (event: GestureResponderEvent) => {
    const track = box.current;
    if (!track) return;
    timeline.discard('replace');
    const press: ScrubGesture = { pageX: event.nativeEvent.pageX, released: false };
    gesture.current = press;
    setTarget(null);
    setHovered(null);
    onActive(true);
    measureScrubTrack(track, bounds => {
      if (gesture.current !== press) return;
      press.bounds = bounds;
      updateGesture(press);
    });
  };

  const updatePointer = (event: GestureResponderEvent, released: boolean) => {
    const press = gesture.current;
    if (!press || press.released) return;
    if (!released && press.pageX !== event.nativeEvent.pageX) press.moved = true;
    press.pageX = event.nativeEvent.pageX;
    press.released = released;
    updateGesture(press);
  };

  /** A mouse over the timeline on the web. Touch has no hover, and a ten-foot page has its focus. */
  const hover = Platform.OS === 'web' && !look.tv
    ? {
        onPointerMove: (event: { nativeEvent: object }) => {
          const { pointerType, pageX } = event.nativeEvent as { pointerType?: string; pageX: number };
          const track = box.current;
          if (pointerType !== 'mouse' || !track || gesture.current) return;
          measureScrubTrack(track, bounds => setHovered(scrubPosition(pageX, bounds, duration)));
        },
        onPointerLeave: () => setHovered(null),
      }
    : {};

  /** Web keys on the focused timeline; the arrows are the chrome's own shortcuts. */
  const keys =
    Platform.OS === 'web'
      ? {
          onKeyDown: (event: { nativeEvent: object; preventDefault(): void }) => {
            if (disabled || duration <= 0) return;
            const key = (event.nativeEvent as { key?: string }).key;
            const from = held?.seconds ?? view.position;
            const to =
              key === 'Home'
                ? 0
                : key === 'End'
                  ? duration
                  : key === 'PageUp'
                    ? from + PAGE_SECONDS
                    : key === 'PageDown'
                      ? from - PAGE_SECONDS
                      : null;
            if (to === null) return;
            event.preventDefault();
            commit(to);
          },
        }
      : {};

  const base = () => timeline.offset() ?? held?.seconds ?? stepFrom?.() ?? view.position;

  const showRemotePreview = (next: number, explicit: boolean, direction?: -1 | 1, ran = false, fleeting = false) => {
    // Paint the step before React reconciles the preview bubble, thumbnail, and seek state.
    thumbX.value = scrubFraction(next, duration) * trackWidth;
    onActive(true);
    setTarget(next);
    // Live steps retain the last window. A title can shorten before settlement.
    timeline.preview(next, live?.start ?? 0,
      offset => (live ? commit : latest.current.commit)(offset, false, true,
        explicit ? 'timeline-select' : ran ? 'timeline-hold' : 'timeline'),
      () => { if (!gesture.current) cancelGesture(); }, explicit, direction, fleeting);
  };

  const step = (direction: -1 | 1, heldMs = 0, explicit = timeline.isScrubbing()) => {
    const multiplier = Math.min(10, 1 + Math.floor(heldMs / 500));
    const from = base();
    const next = scrubStep(from, multiplier * (direction > 0 ? seekForward : -seekBack), duration);
    moved.current = next !== from || (timeline.isScrubbing() && moved.current);
    // On a channel a hold that ran to the oldest moment stands there until Select.
    const ran = !!live && heldMs > 0 && next <= 0 && !explicit;
    showRemotePreview(next, explicit || ran, direction, heldMs > 0, ran || timeline.isFleeting());
  };

  const latest = useRef({ step, commit });
  useLayoutEffect(() => {
    // Source replacement drops old steps but a pointer still owns its drag.
    if (!gesture.current) {
      setTarget(null);
      setHeld(null);
    }
    return timeline.attach((direction, ms) => latest.current.step(direction, ms), !!remoteFocus);
  }, [timeline, remoteFocus]);
  useLayoutEffect(() => {
    latest.current = { step, commit };
    if (remoteDisabled) timeline.finishHold();
    const target = { ...timeline, focused, disabled: remoteDisabled,
      step: (direction: -1 | 1, explicit?: boolean) => step(direction, 0, explicit) };
    remoteTimeline.current = target;
    return () => {
      if (remoteTimeline.current === target) remoteTimeline.current = null;
    };
  });

  useLayoutEffect(() => () => { gesture.current = null; }, []);

  const boundedTarget = live || target === null ? target : Math.min(duration, target);
  const shown = boundedTarget ?? held?.seconds ?? view.position;
  const fraction = scrubFraction(shown, duration);
  const active = target !== null;
  useLayoutEffect(() => { thumbX.value = fraction * trackWidth; }, [fraction, thumbX, trackWidth]);
  const thumbScale = active || focused || look.still ? 1 : 0.85;
  const thumbMotion = useAnimatedStyle(() => ({
    transform: [{ translateX: thumbX.value }, { scale: thumbScale }],
  }));
  // The bubble: the drag or step target, and on TV where a step landed until the engine is there.
  const off = disabled || !!hidden;
  const preview = off ? null : boundedTarget ?? (look.tv && focused ? held?.seconds ?? stepFrom?.() ?? null : hovered);
  // A mouse that rests points at nothing any more once the timeline is gone or shows another film
  // or release. It points again when it moves.
  useLayoutEffect(() => { setHovered(null); }, [off, source, thumbnail]);
  // Keep the time label immediate. Wait for the preview to settle before asking
  // for a large sprite sheet, so a click or a held step can keep moving the clock.
  useEffect(() => {
    if (preview === null || !thumbnail) {
      setPreviewFrame(null);
      return;
    }
    let unsubscribe: (() => void) | undefined;
    const refresh = () => setPreviewFrame({ source: thumbnail, seconds: preview, frame: thumbnail.frame(preview) });
    const timer = setTimeout(() => {
      unsubscribe = thumbnail.subscribe(refresh);
      refresh();
    }, 120);
    return () => {
      clearTimeout(timer);
      unsubscribe?.();
    };
  }, [preview, thumbnail]);
  // Making frames costs the server and the title's source, so only a pointer that rests asks for
  // them, and on a TV only a timeline that was grabbed and then moved: a plain step seeks by
  // itself, and where it was grabbed plays already. Not a place that a seek is on its way to, nor
  // a drag that the film follows.
  const looking = look.tv ? timeline.isScrubbing() && moved.current
    : target !== null ? !(liveScrubSeek && gesture.current) : hovered !== null && !held;
  // The layout effect ends a rest as soon as the pointer is known to have gone.
  useLayoutEffect(() => {
    if (!looking || preview === null || !thumbnail?.ask) return;
    let timer: ReturnType<typeof setTimeout>;
    const rest = (ms: number) => {
      timer = setTimeout(() => {
        const wait = thumbnail.ask!(preview);
        if (wait > 0) rest(wait);
      }, ms);
    };
    rest(REST_MS);
    return () => clearTimeout(timer);
  }, [looking, preview, thumbnail]);
  const previewFraction = preview !== null && duration > 0 ? Math.max(0, Math.min(1, preview / duration)) : fraction;
  const bar = look.size(active || focused ? 6 : 4);
  const thumb = look.size(14);
  const height = look.size(look.tv ? 30 : 22);
  // On a phone or touch screen the timeline takes touches beyond its drawn row (44 points in
  // all, over the clock row below). Its bottom margin and its wrapper's top margin (in bars.tsx)
  // keep the layout as it was, and the wrapper contains the whole target.
  const reach = scrubberReach(look.tv, look.touch);
  // Under a moving mouse the last frame stays until the next one settles, so the bubble does not flicker.
  const still = previewFrame && previewFrame.source === thumbnail && (previewFrame.seconds === preview || (target === null && hovered !== null))
    ? previewFrame.frame : null;
  // The last frame drawn stays mounted (unseen) between previews, so its sheet, a large image, is
  // decoded once rather than each time the bubble comes up.
  const lastStill = useRef<{ source: Props['thumbnail']; frame: TrickplayFrame } | null>(null);
  if (still) lastStill.current = { source: thumbnail, frame: still };
  else if (lastStill.current?.source !== thumbnail) lastStill.current = null;
  const kept = still ?? lastStill.current?.frame;
  const frameWidth = look.size(look.tv ? 240 : 176);
  const bubbleWidth = Math.min(trackWidth || Infinity, still ? frameWidth : look.size(72));
  const labelLineHeight = look.size(17);
  const labelPadding = look.size(3);
  const previewGap = look.size(6);
  // The live delay notice occupies the strip directly above the track.
  const previewOffset = look.size(live ? 38 : 8);
  const clearance = preview === null ? 0 : scrubPreviewClearance(
    previewOffset, labelLineHeight + 2 * labelPadding,
    still ? bubbleWidth * still.height / still.width : 0, previewGap,
  );
  // Report the painted preview, including the focused TV bubble after a seek is committed.
  useLayoutEffect(() => { onPreviewClearance(clearance); }, [clearance, onPreviewClearance]);
  useLayoutEffect(() => () => onPreviewClearance(0), [onPreviewClearance]);
  return (
    <View
      ref={box}
      onLayout={event => setTrackWidth(event.nativeEvent.layout.width)}
      style={{
        height: height + reach.above + reach.below,
        justifyContent: 'center',
        ...(reach.above || reach.below ? { marginBottom: -reach.below, zIndex: 1 } : {}),
      }}
      {...focus.trackProps}
      {...hover}
      onStartShouldSetResponderCapture={() => !remoteFocus && !remoteDisabled}
      onMoveShouldSetResponderCapture={() => !remoteFocus && !remoteDisabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={grant}
      onResponderMove={event => updatePointer(event, false)}
      onResponderRelease={event => updatePointer(event, true)}
      onResponderTerminate={cancelGesture}
    >
      <Pressable
        accessibilityRole="adjustable"
        accessibilityLabel={msg('ui.playbackPosition')}
        accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(shown), text: say(shown) }}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={say(shown)}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={e =>
          commit(shown + (e.nativeEvent.actionName === 'increment' ? seekForward : -seekBack))
        }
        disabled={remoteDisabled}
        focusable={(remoteFocus || Platform.OS === 'web') && !remoteDisabled}
        testID={SCRUBBER_TEST_ID}
        ref={attachPress}
        hasTVPreferredFocus={focus.hasTVPreferredFocus}
        nextFocusUp={look.tv ? nextFocusUp : undefined}
        onLayout={focus.onLayout}
        {...(Platform.OS === 'web' ? { dataSet: { velaFocus: 'timeline' } } : {})}
        onFocus={() => {
          if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-scrubber', focused: true });
          setFocused(true);
          onFocusChange?.(true);
        }}
        onBlur={() => {
          if (REMOTE_TRACE) traceRemoteEntry({ src: 'js-scrubber', focused: false });
          onFocusChange?.(false);
          timeline.finishHold();
          setFocused(false);
        }}
        onPress={() => {
          if (!remoteFocus || remoteDisabled) return;
          timeline.stopHold();
          // Select twice without a move between lets go of it: the picture has played on meanwhile.
          if (timeline.isScrubbing() && !moved.current) timeline.discard();
          else if (timeline.offset() !== undefined) timeline.consume();
          else {
            moved.current = false;
            showRemotePreview(scrubStep(base(), 0, duration), true);
          }
        }}
        style={{ position: 'absolute', left: 0, right: 0, top: reach.above, bottom: reach.below, justifyContent: 'center' }}
        {...keys}
      >
        <View style={{ height: bar, borderRadius: bar / 2, backgroundColor: live ? look.trackStrong : look.track, overflow: 'hidden' }}>
          {view.buffered.map((range, i) => (
            <View
              key={i}
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${range.start * 100}%`,
                width: `${Math.max(0, range.end - range.start) * 100}%`,
                backgroundColor: look.trackStrong,
              }}
            />
          ))}
          <View
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: 0,
              width: `${fraction * 100}%`,
              backgroundColor: live || (focused && look.tv) ? look.accent : look.ink,
            }}
          />
        </View>
        {view.chapters
          .filter(c => c.at > 0)
          .map(chapter => (
            <View
              key={chapter.id}
              pointerEvents="none"
              style={{
                position: 'absolute',
                left: `${chapter.at * 100}%`,
                width: 2,
                height: bar,
                backgroundColor: look.page,
                opacity: 0.7,
              }}
            />
          ))}
        {live ? (
          // The live edge: a dot at the end of the window, lit while the picture is there.
          <View
            pointerEvents="none"
            testID="player-live-edge"
            style={{
              position: 'absolute', right: -look.size(4), width: look.size(8), height: look.size(8), borderRadius: look.size(4),
              backgroundColor: live.atEdge ? live.color : look.track, borderWidth: 1.5, borderColor: live.color,
            }}
          />
        ) : null}
        <Animated.View
          pointerEvents="none"
          style={[{
            position: 'absolute',
            left: trackWidth > 0 ? 0 : `${fraction * 100}%`,
            marginLeft: -thumb / 2,
            width: thumb,
            height: thumb,
            borderRadius: thumb / 2,
            backgroundColor: look.ink,
            boxShadow:
              active || focused ? `0px 0px 0px ${look.size(6)}px ${look.focusHalo}` : `0px 2px 10px ${look.shadow}`,
          }, thumbMotion]}
        />
      </Pressable>
      {preview !== null || kept ? (
        // One bubble, kept mounted while there is a frame to keep, unseen between previews.
        <View
          pointerEvents="none"
          testID={preview !== null ? 'player-scrub-bubble' : undefined}
          style={{
            position: 'absolute',
            bottom: reach.below + height + previewOffset,
            // Centred over the target, but kept over the timeline near either end.
            left: bubbleLeft(previewFraction, trackWidth, bubbleWidth),
            width: bubbleWidth,
            alignItems: 'center',
            gap: previewGap,
            opacity: preview !== null ? 1 : 0,
          }}
        >
          {kept ? (
            <View style={still ? undefined : { position: 'absolute', opacity: 0 }}>
              <FramePreview frame={kept} width={still ? bubbleWidth : frameWidth} radius={look.size(8)} background={look.raised} />
            </View>
          ) : null}
          {preview !== null ? (
            <Text
              numberOfLines={1}
              style={[
                look.text(13, 600),
                {
                  paddingHorizontal: look.size(8),
                  lineHeight: labelLineHeight,
                  includeFontPadding: false,
                  paddingVertical: labelPadding,
                  borderRadius: look.size(6),
                  backgroundColor: look.popover,
                  fontVariant: ['tabular-nums'],
                  overflow: 'hidden',
                },
              ]}
            >
              {say(preview)}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** One thumbnail of a trickplay sheet: the whole sheet drawn at scale, moved so that only the
 * frame's cell shows through a window the thumbnail's shape. */
function FramePreview({ frame, width, radius, background }: { frame: TrickplayFrame; width: number; radius: number; background: string }) {
  const height = (width * frame.height) / frame.width;
  // One source object per sheet, so a re-render never hands the image a new (large) source.
  const source = useMemo(() => ({ uri: frame.uri }), [frame.uri]);
  return (
    <View testID="player-scrub-frame" style={{ width, height, borderRadius: radius, overflow: 'hidden', backgroundColor: background }}>
      <Image
        source={source}
        contentFit="fill"
        cachePolicy="memory"
        transition={0}
        style={{
          position: 'absolute',
          width: width * frame.columns,
          height: height * frame.rows,
          left: -frame.column * width,
          top: -frame.row * height,
        }}
      />
    </View>
  );
}
