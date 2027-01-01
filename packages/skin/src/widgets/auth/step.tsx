// One step of the signed-out flow on the stage's water: a confident title and a line of help,
// the step's body, and its actions in the thumb's reach at the bottom. Steps dissolve into each
// other: the outgoing one fades and drifts while the incoming one's blocks rise in turn. The
// step tells the stage its natural height, so the horizon can make room for it.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { animation } from '../../motion';
import { isTvFocus } from '../../tv-focus';
import { Words } from '../common/controls';
import { useLook } from '../common/look';
import { blockEntrance, exitDrift, STEP_EXIT_MS, type StepDirection } from './connect/steps';
import { DISPLAY_LINE_HEIGHT } from './layout';
import { useStage } from './stage';

interface StepState {
  direction: StepDirection;
  /** The stage's first step, entering after the mark has drawn. */
  first: boolean;
  /** Dissolving away: it no longer reports its size. */
  leaving: boolean;
  /** The stage is showing: until then blocks wait, unseen, to enter. */
  ready: boolean;
  /** When the step began showing. */
  since: number;
}
const StepContext = createContext<StepState>({ direction: 'forward', first: false, leaving: false, ready: true, since: 0 });
/** A block mounting this long after its step began arrived later (servers found): it comes at once. */
const LATE_MS = 450;

/** The current step, keyed by `id`; when the id changes the previous one dissolves over it. */
export function Steps({ id, direction, children }: { id: string; direction: StepDirection; children: ReactNode }) {
  const stage = useStage();
  const { still } = useLook();
  const last = useRef<ReactNode>(children);
  const [shown, setShown] = useState<{ id: string; leaving: { id: string; node: ReactNode; direction: StepDirection } | null }>({ id, leaving: null });
  // A new step: the previous one's last drawing leaves; the new one enters.
  const since = useRef(Date.now());
  if (shown.id !== id) { setShown({ id, leaving: { id: shown.id, node: last.current, direction } }); since.current = Date.now(); }
  else last.current = children;
  useEffect(() => {
    if (!shown.leaving) return;
    const timer = setTimeout(() => setShown(s => ({ ...s, leaving: null })), STEP_EXIT_MS + 40);
    return () => clearTimeout(timer);
  }, [shown.leaving]);
  const leaving = !still && !isTvFocus() && !stage?.immersive && !stage?.layout.compact ? shown.leaving : null;
  const first = !!stage?.first && !shown.leaving;
  const entering = useRef(first);
  if (!first) entering.current = false;
  return (
    <View style={{ flexGrow: 1 }}>
      {leaving ? (
        <Animated.View key={leaving.id} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }, exit(leaving.direction)]}>
          <StepContext.Provider value={{ direction: leaving.direction, first: false, leaving: true, ready: true, since: 0 }}>{leaving.node}</StepContext.Provider>
        </Animated.View>
      ) : null}
      <Animated.View key={id} style={{ flexGrow: 1 }}>
        <StepContext.Provider value={{ direction, first: entering.current, leaving: false, ready: stage?.ready ?? true, since: since.current }}>{children}</StepContext.Provider>
      </Animated.View>
    </View>
  );
}

function exit(direction: StepDirection): ViewStyle {
  return {
    animationName: { from: { opacity: 1, transform: [{ translateY: 0 }] }, to: { opacity: 0, transform: [{ translateY: exitDrift(direction) }] } },
    animationDuration: STEP_EXIT_MS,
    animationTimingFunction: 'ease-in',
    animationFillMode: 'both',
  } as unknown as ViewStyle;
}

/** A block of a step, rising into place `index` beats after the step begins. */
export function Rise({ index, children, style }: { index: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const look = useLook();
  const stage = useStage();
  const { direction, first, leaving, ready, since } = useContext(StepContext);
  const from = useContext(StepIndex);
  // The entrance is chosen once, when the stage first shows the block: re-renders never restart it.
  const entrance = useRef<ViewStyle | null>(null);
  if (!entrance.current && (ready || leaving)) {
    const late = !first && since > 0 && Date.now() - since > LATE_MS;
    entrance.current = (leaving ? {} : animation(blockEntrance(late ? Math.max(0, index - from) : index, direction, first, late), {}, look.still, 0) ?? {}) as ViewStyle;
  }
  // TV focus engines skip transparent or moving targets. Keep controls settled even as the scenery moves.
  return <Animated.View style={[style, !isTvFocus() && !stage?.layout.compact && (entrance.current ?? { opacity: 0 })]}>{children}</Animated.View>;
}

/** Centred lines of even length (the web balances them; native copy breaks by hand). */
const BALANCED = { textAlign: 'center', ...(Platform.OS === 'web' ? { textWrap: 'balance' } : {}) } as TextStyle;

/** The step's title in the display face, its line box tall enough for the face's ascenders. */
export function Title({ children, accessibilityLabel }: { children: string; accessibilityLabel?: string }) {
  const stage = useStage();
  const size = stage?.layout.headingSize ?? 40;
  return (
    <Words rows={{ 'font-family': '$ui.fontDisplay', 'font-weight': '400', 'font-size': `${size}px`, 'line-height': String(DISPLAY_LINE_HEIGHT), 'letter-spacing': '-0.005em' }}
      lines={2} accessibilityRole="header" accessibilityLabel={accessibilityLabel} style={BALANCED} maxScale={1.4}>
      {children}
    </Words>
  );
}

export function Subtitle({ children }: { children: string }) {
  const stage = useStage();
  return (
    <Words rows={{ 'font-size': stage?.layout.compact ? '16px' : '17px', 'line-height': '1.45', color: '$ui.inkSecondary' }} style={BALANCED} maxScale={1.6}>
      {children}
    </Words>
  );
}

/** A step: heading (a title and subtitle, or a drawn heading such as the wordmark), body and
 * actions. `spread` keeps the actions at the bottom of the water, within a thumb's reach on a phone and
 * close under the heading on anything larger; `centre` floats the heading and
 * body in the optical centre of the space (a code to read). */
export function StepFrame({ title, subtitle, heading, body, actions, align = 'spread' }: {
  title?: string;
  subtitle?: string;
  heading?: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
  align?: 'spread' | 'centre' | 'low';
}) {
  const stage = useStage();
  const { leaving } = useContext(StepContext);
  const sizes = useRef({ top: 0, bottom: 0 });
  const gap = stage?.layout.gap ?? 16;
  const between = stage?.layout.compressed ? gap : stage?.layout.compact ? 28 : 36;
  const report = () => {
    if (leaving || !stage) return;
    const { top, bottom } = sizes.current;
    if (top > 0) stage.reportContent(Math.ceil(top + (bottom ? bottom + between : 0)));
  };
  const split = !!stage?.plan.split;
  const near = align === 'spread' && !!actions && !split && !stage?.layout.compact;
  const minimal = !!stage?.layout.minimal;
  if (!actions) sizes.current.bottom = 0;
  let index = 0;
  return (
    <View style={{ flexGrow: split ? 0 : 1 }}>
      {align !== 'spread' && !split ? <View style={{ flexGrow: align === 'low' ? 1.4 : 1 }} /> : null}
      <View style={{ gap: gap + 4 }} onLayout={event => { sizes.current.top = event.nativeEvent.layout.height; report(); }}>
        {(heading || title || subtitle) && !minimal ? (
          <View style={{ gap: 8 }}>
            {heading ? <Rise index={index++} style={{ alignItems: 'center' }}>{heading}</Rise> : title ? <Rise index={index++}><Title>{title}</Title></Rise> : null}
            {subtitle ? <Rise index={index++}><Subtitle>{subtitle}</Subtitle></Rise> : null}
          </View>
        ) : null}
        {/* The body enters as one block; lists inside it then arrive row by row. */}
        {body ? <StepIndex.Provider value={index + 1}><Rise index={index} style={{ gap: gap + 4 }}>{body}</Rise></StepIndex.Provider> : null}
      </View>
      {!split ? <View style={{ flexGrow: align === 'centre' ? 1.6 : 1, minHeight: actions ? between : 0, maxHeight: near ? between * 2 : undefined }} /> : actions ? <View style={{ height: gap + 8 }} /> : null}
      {actions ? (
        <View onLayout={event => { sizes.current.bottom = event.nativeEvent.layout.height; report(); }}>
          <Rise index={index + 3} style={{ gap: gap - 4 }}>{actions}</Rise>
        </View>
      ) : null}
      {near ? <View style={{ flexGrow: 1 }} /> : null}
    </View>
  );
}

/** The index the step's body blocks count from, after its heading. */
export const StepIndex = createContext(0);
export const useStepIndex = () => useContext(StepIndex);
