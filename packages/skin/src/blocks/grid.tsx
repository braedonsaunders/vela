// The `grid` layout block (`docs/plugin-screens.md` §6): wrapping grid of `columns` per class,
// arranged in aligned rows. Each cell reads its own records.
import { useMemo, useRef, useState } from 'react';
import { TVFocusGuideView, View, useWindowDimensions, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { ScreenRetry } from '../screen/retry';
import { retryItemIndex } from '../widgets/common/retry-policy';
import { sourcePageCursor } from '../../../core/src/screens/paging';
import { measure, useHost } from '../host';
import { fill, type RNode } from '../resolve';
import { boxStyle } from '../translate';
import type { Ctx, Env } from '../vocabulary';
import { chunkGridRows, parsePoints } from './layout-math';
import { useBlockLook } from './look';
import { useScreenBlockRuntime, type GridBlockNode } from './types';
import { isTvFocus, type TvFocusGuideRef } from '../tv-focus';
import { PageFocusGroup } from '../escape';
import { screenSourceName } from '../screen/scope';
import { ContentLoader } from '../widgets/common/loading';
import { ScrollSentinel } from '../widgets/common/sentinel';
import { LARGE_CARD_TEXT_SCALE, titleGridColumns } from '../title-text';

function translateOwnStyle(node: RNode, ctx: Ctx, env: Env, host: ReturnType<typeof useHost>): ViewStyle {
  const raw: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.base.style ?? {})) {
    raw[k] = fill(v, ctx, env);
  }
  return boxStyle(raw, measure(host.viewport, 16)).style as ViewStyle;
}

export function GridBlock({ node, ctx }: { node: GridBlockNode; ctx: Ctx }) {
  const host = useHost();
  const look = useBlockLook();
  const runtime = useScreenBlockRuntime();
  const { px } = look;

  const { fontScale } = useWindowDimensions();
  const gap = parsePoints(node.gap, px, px(14));
  const [width, setWidth] = useState(host.viewport.width - look.gutter * 2);
  const measureRow = (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
  const columns = titleGridColumns(node.columns, fontScale, width, gap);

  const rawItems = runtime ? runtime.evalItems(node, ctx, host.env) : [];
  const rows = useMemo(() => {
    if (!runtime) return [];
    const keyed = rawItems.map((itemCtx, idx) => ({
      key: runtime.evalItemKey(node, itemCtx, host.env) || String(idx),
      ctx: itemCtx,
    }));
    return chunkGridRows(keyed, columns);
  }, [runtime, node, rawItems, columns, host.env]);

  const [beforeRetry, setBeforeRetry] = useState<number>();
  const retryGuide = useRef<TvFocusGuideRef>(null);
  if (!runtime) return null;
  const paging = node.paging;
  const page = ctx.screen?.page;
  const cursor = paging && !page?.pending[paging.source] && rawItems.length < node.items.limit
    ? sourcePageCursor(page?.sources[paging.source], paging.spec) : undefined;
  const continuation = paging ? page?.continuations?.[paging.source] : undefined;
  const loadMore = () => paging ? runtime.loadNextPage?.(paging.source) : undefined;
  const retryIndex = beforeRetry === undefined || continuation ? -1 : retryItemIndex(beforeRetry, rawItems.length);
  const source = screenSourceName(node.items.path);
  if (!rows.length && !cursor) {
    return source && page?.pending[source] && page.changing?.includes(source) ? <ContentLoader inline /> : null;
  }

  const ownStyle = translateOwnStyle(node, ctx, host.env, host);
  const hasOwnPadding =
    ownStyle.padding !== undefined ||
    ownStyle.paddingHorizontal !== undefined ||
    ownStyle.paddingVertical !== undefined ||
    ownStyle.paddingLeft !== undefined ||
    ownStyle.paddingRight !== undefined ||
    ownStyle.paddingTop !== undefined ||
    ownStyle.paddingBottom !== undefined;

  const containerStyle: ViewStyle = hasOwnPadding
    ? { gap, ...ownStyle }
    : { paddingHorizontal: look.gutter, gap, ...ownStyle };

  const content = (
    <View style={containerStyle}>
      {rows.map((row, rIdx) => (
        // A row-level focus guide sends vertical moves to its remembered or first child.
        // Plain rows let the TV focus engine follow the aligned cells across rows.
        <View key={row[0]?.key ?? `row-${rIdx}`} style={{ flexDirection: 'row', gap }}
          onLayout={rIdx === 0 && fontScale >= LARGE_CARD_TEXT_SCALE ? measureRow : undefined}>
          {row.map((cell, index) => rIdx * columns + index === retryIndex
            ? <TVFocusGuideView key={cell.key} ref={retryGuide} autoFocus style={{ flex: 1 }}>{runtime.renderNode(node.item, cell.ctx)}</TVFocusGuideView>
            : <View key={cell.key} style={{ flex: 1 }}>{runtime.renderNode(node.item, cell.ctx)}</View>)}
          {row.length < columns
            ? Array.from({ length: columns - row.length }, (_, filler) => (
                <View key={`empty-${filler}`} style={{ flex: 1 }} pointerEvents="none" />
              ))
            : null}
        </View>
      ))}
      <ScreenRetry host={host} testID="screen-grid-retry" visible={continuation === 'failed'}
        working={continuation === 'loading'} target={() => retryGuide.current}
        retry={() => { if (isTvFocus()) setBeforeRetry(rawItems.length); return loadMore(); }} />
      {cursor && (continuation === 'loading' && beforeRetry === undefined
        ? <ContentLoader inline /> : !continuation && <ScrollSentinel onReach={loadMore} revision={cursor} />)}
    </View>
  );
  return isTvFocus() ? <PageFocusGroup kind="row">{content}</PageFocusGroup> : content;
}
