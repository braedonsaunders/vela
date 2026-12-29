import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Modal, PanResponder, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { msg } from '@vela/core';
import { hexColour, parseColour } from '../../screen/colour';
import { focusElement } from '../../escape';
import { holdBack } from '../../menu-key';
import { channelFilterOptions, GuideMenuItems, IconButton } from './controls-bar';
import type { ChannelFilter } from './geometry';
import type { GuideLook } from './look';
import { groupSwipeClaim, groupSwipeOpen } from './phone-layout';
import { Line, Press } from './parts';

/** The guide shows through very slightly, whatever the skin's own popover paint. */
function panelBackground(paint: string): string {
  const colour = parseColour(paint);
  return colour && colour.a > 0 ? hexColour({ ...colour, a: 0.92 }) : paint;
}

export const GUIDE_GROUP_TRIGGER = 'guide-group-trigger';

export function useGuideGroupPanel(enabled: boolean, width: number, still: boolean) {
  const [open, setOpen] = useState(false);
  const progress = useSharedValue(0);
  const settled = useRef(false);
  const latest = useRef({ enabled, width, still });
  // The panel is often narrower than its room: the finger moves what is drawn.
  const drawn = useRef(width);
  latest.current = { enabled, width, still };
  const settle = useCallback((next: boolean) => {
    settled.current = next;
    setOpen(next);
    progress.value = latest.current.still ? Number(next) : withTiming(Number(next), { duration: 180 });
  }, [progress]);
  useEffect(() => {
    if (enabled) return;
    settled.current = false;
    setOpen(false);
    progress.value = 0;
  }, [enabled, progress]);
  useEffect(() => {
    if (!open || !enabled) return;
    const close = () => { settle(false); return true; };
    const release = holdBack(close);
    if (typeof document === 'undefined') return release;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      release();
      document.removeEventListener('keydown', onKey, true);
      if (latest.current.enabled) focusElement(GUIDE_GROUP_TRIGGER);
    };
  }, [enabled, open, settle]);

  const gestures = useMemo(() => {
    const responder = (closing: boolean) => {
      let startX = 0;
      let vertical = false;
      let capturedX = 0;
      return PanResponder.create({
        onStartShouldSetPanResponderCapture: event => {
          startX = event.nativeEvent.pageX;
          vertical = false;
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_event, gesture) => {
          if (!latest.current.enabled || settled.current !== closing || gesture.numberActiveTouches !== 1) return false;
          const { dx, dy } = gesture;
          if (Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)) vertical = true;
          if (vertical || !groupSwipeClaim(closing, startX, dx, dy)) return false;
          capturedX = dx;
          return true;
        },
        onPanResponderGrant: () => {
          progress.value = Math.max(0, Math.min(1, Number(closing) + capturedX / drawn.current));
        },
        onPanResponderMove: (_event, gesture) => {
          // PanResponder zeroes the distance at grant.
          progress.value = Math.max(0, Math.min(1, Number(closing) + (capturedX + gesture.dx) / drawn.current));
        },
        onPanResponderRelease: (_event, gesture) => {
          settle(groupSwipeOpen(closing, capturedX + gesture.dx, gesture.vx, drawn.current));
        },
        onPanResponderTerminate: () => settle(closing),
      }).panHandlers;
    };
    return { rail: responder(false), panel: responder(true) };
  }, [progress, settle]);

  return { open: enabled && open, progress, gestures, settle, drawn };
}

export function GuideGroupPanel({ look, filter, groups, onPick, width, top, bottom, left, panel }: {
  look: GuideLook; filter: ChannelFilter; groups: string[]; onPick(filter: ChannelFilter): void;
  width: number; top: number; bottom: number; left: number;
  panel: ReturnType<typeof useGuideGroupPanel>;
}) {
  const { open, progress, gestures, settle, drawn: moved } = panel;
  const dim = useAnimatedStyle(() => ({ opacity: progress.value }));
  // As wide as its longest name, up to `width`; a longer name wraps.
  const [drawn, setDrawn] = useState(width);
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: (progress.value - 1) * drawn }] }), [drawn]);
  const sheet = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const node = sheet.current as unknown as HTMLElement | null;
    node?.querySelector<HTMLElement>('[role="button"]')?.focus({ preventScroll: true });
  }, [open]);

  const content = (
    <View pointerEvents={open ? 'box-none' : 'none'} aria-hidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      {...{ inert: !open }} style={[StyleSheet.absoluteFill, { zIndex: 30, overflow: 'hidden', touchAction: 'pan-y pinch-zoom' } as ViewStyle]}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: look.scrimMid }, dim]} {...gestures.panel}>
        <Press testID="guide-group-panel-backdrop" label={msg('ui.close')} focusable={false}
          onPress={() => settle(false)} style={() => StyleSheet.absoluteFill}>{null}</Press>
      </Animated.View>
      <Animated.View onLayout={event => {
        moved.current = event.nativeEvent.layout.width;
        setDrawn(moved.current);
      }} style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, maxWidth: width, minWidth: 200,
        backgroundColor: panelBackground(look.ui.popover), paddingTop: top, paddingBottom: bottom, paddingLeft: left,
        borderRightWidth: 1, borderColor: look.edge }, slide]} {...gestures.panel}>
        <View ref={sheet} testID="guide-group-panel" role="dialog" aria-modal={open} accessibilityViewIsModal={open}
          accessibilityLabel={msg('live.filter')} onAccessibilityEscape={() => settle(false)} style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 6 }}>
            <Line look={look} size={16} heading={2} weight={650} style={{ flex: 1 }}>{msg('live.filter')}</Line>
            <IconButton look={look} label={msg('ui.close')} glyph="close" onPress={() => settle(false)} />
          </View>
          <GuideMenuItems look={look} lines={3} active={open} maxWidth={width} room={Number.MAX_SAFE_INTEGER} onClose={() => settle(false)} options={channelFilterOptions(groups)} selected={filter} onPick={value => {
            settle(false);
            onPick(value);
          }} />
        </View>
      </Animated.View>
    </View>
  );
  return open ? <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent
    supportedOrientations={['portrait', 'landscape']} onRequestClose={() => settle(false)}>{content}</Modal> : content;
}
