import { guideRulerLabelStride, guideRulerShowsLabel, guideRulerTickText, guideRulerLabelOffset } from './channel-layout';
// The time ruler over the grid: half-hour ticks with labels, hours stronger, and the now pill.
// It follows the timeline's horizontal scroll; the corner above the rail names the day.
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withDelay, withTiming, type SharedValue } from 'react-native-reanimated';
import { guideCalendarDays, localeContext, msg, type GuideModel } from '@vela/core';
import { RULER, guidePaints, nowPillOffset, rulerLabelVisible, rulerTimesOffset, type GuidePaintWindow } from './geometry';
import type { GuideLook } from './look';
import { Line, Press } from './parts';
import { useGuideMinute } from './clock';
import { nativeTouchChannelCount } from './native-data';
import { useLiveContext } from './live';

interface RulerProps {
  look: GuideLook;
  height?: number;
  model: GuideModel;
  scale: number;
  rail: number;
  viewportWidth: number;
  small: boolean;
  separateLabels?: boolean;
  onNow?(): void;
  viewportDay?: number;
  channelCount?: number;
  scrollX: SharedValue<number>;
  window: GuidePaintWindow;
  /** An upright phone: the chosen programme's times, beside the clock while that is in view and the timeline rests. */
  times?: string;
}

const PILL_WIDTH = 88;
const REST_MS = 450;

export function Ruler({ look, model, scale, rail, small, viewportDay, scrollX, window, viewportWidth, channelCount, separateLabels, onNow, times = '', height = RULER }: RulerProps) {
  const width = model.minutes * scale;
  const { fontScale } = useWindowDimensions();
  const slimLabels = separateLabels === true && small;
  const programmeTimes = slimLabels ? '' : times;
  const labelStride = separateLabels ? guideRulerLabelStride(scale, fontScale, slimLabels ? 44 : 82) : 1;
  const follow = useAnimatedStyle(() => ({ transform: [{ translateX: -scrollX.value }] }));
  const day = viewportDay ?? model.day;
  const locale = localeContext();
  const dayName = useMemo(() => {
    if (small) return model.days.find(d => d.offset === day)?.label ?? model.dayLabel;
    return day === model.day ? model.dayLabel : guideCalendarDays(Date.now(), day, day, locale)[0]!.label;
  }, [small, model.days, model.day, model.dayLabel, day, locale]);
  const minute = useGuideMinute(model);
  const [clockWidth, setClockWidth] = useState(PILL_WIDTH);
  const slimCorner = small && channelCount !== undefined;
  const rested = useSharedValue(1);
  const timesWidth = useSharedValue(0);
  useAnimatedReaction(() => scrollX.value, (at, before) => {
    if (before === null || Math.abs(at - before) < 0.5) return;
    rested.value = 0;
    rested.value = withDelay(REST_MS, withTiming(1, { duration: 160 }));
  });

  return (
    <View
      style={{
        flexDirection: 'row',
        height,
        backgroundColor: look.ruler,
        borderBottomWidth: 1,
        borderBottomColor: look.edge,
        zIndex: 6,
      }}
    >
      <View
        style={{
          width: rail,
          height,
          justifyContent: 'center',
          paddingLeft: slimCorner ? 6 : small ? 12 : 20,
          flexShrink: 0,
          backgroundColor: look.rail,
          borderRightWidth: 1,
          borderRightColor: look.edge,
          zIndex: 2,
        }}
      >
        <Line
          look={look}
          size={slimCorner ? 11 : 12}
          weight={650}
          color={look.inkSecondary}
          style={channelCount === undefined ? { letterSpacing: 1.6, textTransform: 'uppercase' } : undefined}
        >
          {channelCount === undefined || slimCorner ? dayName
            : `${dayName} · ${nativeTouchChannelCount(channelCount)}`}
        </Line>
      </View>
      <View
        style={{ flex: 1, overflow: 'hidden' }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Animated.View style={[{ width, height }, follow]}>
          {model.ticks.filter(tick => guidePaints(window, tick.minute, tick.minute + 30)).map(tick => {
            const x = tick.minute * scale;
            // A label the now pill would cover fades out rather than colliding with it.

            return (
              <View
                key={tick.id}
                style={{
                  position: 'absolute',
                  left: x,
                  top: 0,
                  bottom: 0,
                  width: 30 * scale,
                  justifyContent: 'center',
                }}
              >
                <View
                  style={{
                    position: 'absolute',
                    left: 0,
                    bottom: 0,
                    width: 1,
                    height: tick.hour ? 10 : 6,
                    backgroundColor: tick.hour ? look.edgeStrong : look.edge,
                  }}
                />
                {guideRulerShowsLabel(tick.minute, labelStride) ? <TickLabel look={look} label={guideRulerTickText(tick.label, scale, fontScale, separateLabels === true)}
                  slim={slimLabels} fontScale={fontScale} hour={tick.hour} tick={tick.minute} step={30 * scale * labelStride}
                  now={minute} scale={scale} viewportWidth={viewportWidth} scrollX={scrollX}
                  rested={rested} timesWidth={timesWidth} clockWidth={separateLabels || programmeTimes ? clockWidth : PILL_WIDTH} /> : null}
              </View>
            );
          })}
          <NowPill look={look} model={model} minute={minute} scale={scale} scrollX={scrollX} viewportWidth={viewportWidth}
            width={clockWidth} setWidth={setClockWidth} />
        </Animated.View>
        {programmeTimes ? <ChosenTimes look={look} times={programmeTimes} now={minute} scale={scale} viewportWidth={viewportWidth}
          scrollX={scrollX} rested={rested} width={timesWidth} clockWidth={clockWidth} /> : null}
      </View>
      {onNow ? <Press label={msg('live.jumpToNow')} onPress={onNow}
        style={() => [StyleSheet.absoluteFill, { left: rail, zIndex: 4 }]}>{null}</Press> : null}
    </View>
  );
}

function ChosenTimes({ look, times, now, scale, viewportWidth, scrollX, rested, width, clockWidth }: {
  look: GuideLook; times: string; now: number; scale: number; viewportWidth: number;
  scrollX: SharedValue<number>; rested: SharedValue<number>; width: SharedValue<number>; clockWidth: number;
}) {
  useEffect(() => () => { width.value = 0; }, [width]);
  const beside = useAnimatedStyle(() => {
    const pill = now * scale - scrollX.value;
    const clock = now >= 0 && pill >= 0 && pill <= viewportWidth ? nowPillOffset(pill, viewportWidth, clockWidth) : null;
    const at = rulerTimesOffset(clock, clockWidth, width.value, viewportWidth);
    return { opacity: at !== null && width.value > 0 ? rested.value : 0, transform: [{ translateX: at ?? 0 }] };
  });
  return <Animated.View testID="guide-ruler-times" onLayout={event => { width.value = event.nativeEvent.layout.width; }}
    style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, justifyContent: 'center', paddingHorizontal: 6 }, beside]}>
    <Line look={look} size={12} weight={650} color={look.ink} tabular>{times}</Line>
  </Animated.View>;
}

function TickLabel({ look, label, hour, tick, step, now, scale, viewportWidth, scrollX, rested, timesWidth, clockWidth, slim, fontScale }: {
  look: GuideLook; label: string; hour: boolean; tick: number; step: number; now: number; scale: number;
  viewportWidth: number; scrollX: SharedValue<number>; rested: SharedValue<number>; timesWidth: SharedValue<number>; clockWidth: number; slim: boolean; fontScale: number;
}) {
  const collision = useAnimatedStyle(() => {
    const tickLeft = tick * scale - scrollX.value;
    const labelWidth = slim && 30 * scale < 82 * fontScale + 12 ? 44 * fontScale : 82;
    const nowPosition = now * scale - scrollX.value;
    const clock = now >= 0 && nowPosition >= 0 && nowPosition <= viewportWidth
      ? nowPillOffset(nowPosition, viewportWidth, clockWidth) : null;
    const labelLeft = slim ? guideRulerLabelOffset(tickLeft, labelWidth, viewportWidth, clock ?? 0, clock === null ? 0 : clockWidth,
      tickLeft < step ? undefined : tickLeft - step + 10 + labelWidth) : tickLeft + 10;
    if (labelLeft === null || labelLeft < 0 || labelLeft + labelWidth > viewportWidth) return { opacity: 0 };
    const transform = [{ translateX: labelLeft - tickLeft - 10 }];
    // The chosen programme's times take a label's place only while the timeline rests.
    const times = timesWidth.value > 0 ? rulerTimesOffset(clock, clockWidth, timesWidth.value, viewportWidth) : null;
    const free = times === null || rulerLabelVisible(labelLeft, labelWidth, times, timesWidth.value);
    const open = free ? 1 : 1 - rested.value;
    if (slim || now < 0) return { opacity: open, transform };
    const pillLeft = nowPillOffset(nowPosition, viewportWidth, clockWidth);
    return { opacity: rulerLabelVisible(labelLeft, labelWidth, pillLeft, clockWidth) ? open : 0, transform };
  });
  return <Animated.View style={collision}>
    <Line look={look} size={12} weight={hour ? 650 : 500} color={hour ? look.ink : look.inkQuiet} tabular style={{ paddingLeft: 10 }}>
      {label}
    </Line>
  </Animated.View>;
}

function NowPill({ look, model, minute, scale, scrollX, viewportWidth, width, setWidth }: {
  look: GuideLook; model: GuideModel; minute: number; scale: number; scrollX: SharedValue<number>; viewportWidth: number;
  width: number; setWidth(width: number): void;
}) {
  const live = useLiveContext();
  const pin = useAnimatedStyle(() => {
    const position = minute * scale - scrollX.value;
    return { transform: [{ translateX: scrollX.value + nowPillOffset(position, viewportWidth, width) - minute * scale }], opacity: position >= 0 && position <= viewportWidth ? 1 : 0 };
  });
  if (minute < 0) return null;
  return (
    <Animated.View
      onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={[{
        position: 'absolute', left: minute * scale, bottom: 7, flexDirection: 'row', alignItems: 'center',
        paddingVertical: 3, paddingHorizontal: 8, borderRadius: 999,
        backgroundColor: look.now, boxShadow: `0px 4px 18px ${look.nowGlow}`,
      }, pin]}
    >
      <Line look={look} size={12} weight={700} color={look.liveInk} tabular>
        {live?.controller.view().guide?.nowLabel ?? model.nowLabel}
      </Line>
    </Animated.View>
  );
}
