import { msg } from '@vela/core';
import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import { Platform, Pressable, View, type ViewProps, type ViewStyle } from 'react-native';
import { pagerArrowHover, pagerArrowIconSize, pagerArrowStyle, pagerArrowSymbol } from '../pager-appearance';
import { pagerEnds, pagerStep, type PagerState } from '../pager-book';
import { mixColours } from '../resolve/colour-mix';
import { Glyph } from '../widgets/common/controls';
import { useLook } from '../widgets/common/look';
import { isTvFocus } from '../tv-focus';
import { PageFocusGroup } from '../escape';
import { FocusBand } from './focus';

const atBothEnds = { atStart: true, atEnd: true };

export function PagedFocusBand({ children, scroller, style, compact = false, trapFocusDown = false }: {
  children: ReactNode;
  scroller: RefObject<{ getScrollableNode(): unknown } | null>;
  style?: ViewStyle;
  compact?: boolean;
  trapFocusDown?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const [ends, setEnds] = useState<PagerState>(atBothEnds);

  useEffect(() => {
    if (!hover) return;
    const element = scroller.current?.getScrollableNode();
    if (!(element instanceof HTMLElement)) return;
    const update = () => {
      const next = pagerEnds(element.scrollLeft, element.clientWidth, element.scrollWidth);
      setEnds(old => old.atStart === next.atStart && old.atEnd === next.atEnd ? old : next);
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    // The inner flex row can resize independently when its data or the size of its cards changes.
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    element.addEventListener('scroll', update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, [hover, scroller]);

  if (Platform.OS !== 'web' || Platform.isTV) return <FocusBand style={style} trapFocusDown={trapFocusDown}>{isTvFocus() ? <PageFocusGroup kind="row">{children}</PageFocusGroup> : children}</FocusBand>;

  const revealFocus: ViewProps['onFocus'] = event => {
    const element = scroller.current?.getScrollableNode();
    const target = event.target;
    if (!(element instanceof HTMLElement) || !(target instanceof HTMLElement) || !element.contains(target)) return;
    const viewport = element.getBoundingClientRect();
    const item = target.getBoundingClientRect();
    // Chrome can focus a card that is only a sliver inside the row without revealing the rest.
    const delta = item.left < viewport.left ? item.left - viewport.left : Math.max(0, item.right - viewport.right);
    if (delta) element.scrollLeft += delta;
  };

  const page = (direction: -1 | 1) => {
    const element = scroller.current?.getScrollableNode();
    if (!(element instanceof HTMLElement)) return;
    element.scrollBy({ left: direction * pagerStep(element.clientWidth), behavior: 'smooth' });
  };

  const pointer: Pick<ViewProps, 'onPointerEnter' | 'onPointerLeave' | 'onPointerDown'> = {
    onPointerEnter: event => {
      if (event.nativeEvent.pointerType === 'mouse') setHover(true);
    },
    onPointerLeave: () => {
      setHover(false);
      setEnds(atBothEnds);
    },
    onPointerDown: event => {
      if (event.nativeEvent.pointerType === 'touch') setHover(false);
    },
  };

  return (
    <View style={[style, { position: 'relative' }]} testID="paged-row" onFocus={revealFocus} {...pointer}>
      {children}
      {hover && !ends.atStart ? <PagerArrow direction={-1} compact={compact} onPress={() => page(-1)} /> : null}
      {hover && !ends.atEnd ? <PagerArrow direction={1} compact={compact} onPress={() => page(1)} /> : null}
    </View>
  );
}

function PagerArrow({ direction, compact, onPress }: { direction: -1 | 1; compact: boolean; onPress(): void }) {
  const look = useLook();
  const [hover, setHover] = useState(false);
  const previous = direction < 0;
  const style = pagerArrowStyle(direction);
  const background = mixColours(style['background-color'].replace('$ui.page', look.ui.page));
  const { position, left, right, zIndex, ...button } = look.box({
    ...style,
    'background-color': background,
    ...(compact ? { height: style.width } : {}),
    ...(hover ? pagerArrowHover : {}),
    cursor: 'pointer',
  });
  return (
    <View pointerEvents="box-none"
      style={{ position, [previous ? 'left' : 'right']: 0, zIndex, top: 0, bottom: 0, width: 64,
        alignItems: previous ? 'flex-start' : 'flex-end', justifyContent: 'center' }}>
      <View pointerEvents="none" style={{
        position: 'absolute', top: 0, bottom: 0, left: 0, right: 0,
        backgroundImage: `linear-gradient(to ${previous ? 'right' : 'left'}, ${look.ui.page} 25%, transparent)`,
      }} />
      <Pressable onPress={onPress} onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
        accessibilityRole="button" accessibilityLabel={msg(previous ? 'ui.scrollBack' : 'ui.scrollOn')}
        focusable={false} tabIndex={-1} testID={previous ? 'row-page-prev' : 'row-page-next'}
        {...{ onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() }}
        style={[button, { marginLeft: left, marginRight: right }]}>
        <View style={previous ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <Glyph inPoints symbol={pagerArrowSymbol} size={pagerArrowIconSize} color={look.ui.ink} />
        </View>
      </Pressable>
    </View>
  );
}
