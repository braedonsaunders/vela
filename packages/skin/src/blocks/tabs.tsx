// The `tabs` layout block (`docs/plugin-screens.md` §6): horizontal tab / chip selector bound to
// either a page parameter (`bind.param`, clearing any `bind.clear` parameters) or a local view-state
// flag (`bind.state`), with an optional leading `all` tab, `default` fallback value, and optional
// trailing `after` nodes inside the same horizontal ScrollView (such as the Hide-scores switch).
// Renders each option using W1's resolved kit template `node.chip` (`vela:tab` by default, or
// `vela:chip`) with `$tab` bound via `bindTabCtx` and `role: 'tab'` / `press` cloned onto the root box.
import { useEffect, useMemo, useRef, type ComponentRef } from 'react';
import { Platform, ScrollView, View, type ViewStyle } from 'react-native';
import { measure, useHost } from '../host';
import { selectEnv } from '../host-source';
import { fill, type RNode, type RPress, type Template } from '../resolve';
import { boxStyle } from '../translate';
import type { Ctx, Env } from '../vocabulary';
import { PagedFocusBand } from './paged-focus-band';
import { parsePoints, pinnedParamValue, resolveActiveTabValue } from './layout-math';
import { useBlockLook } from './look';
import { useScreenBlockRuntime, type TabsBlockNode } from './types';
import { pickerWaitsForRow, screenSourceName } from '../screen/scope';
import { isTvFocus } from '../tv-focus';

function literalTemplate(text: string): Template {
  return text;
}

function splitTabsStyle(node: RNode, ctx: Ctx, env: Env, host: ReturnType<typeof useHost>, defaultGutter: number, defaultGap: number): {
  outerStyle: ViewStyle;
  contentStyle: ViewStyle;
} {
  const raw: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.base.style ?? {})) {
    raw[k] = fill(v, ctx, env);
  }
  const translated = boxStyle(raw, measure(host.viewport, 16)).style as Record<string, unknown>;
  const outer: Record<string, unknown> = {};
  const content: Record<string, unknown> = { alignItems: 'center' };
  for (const [k, v] of Object.entries(translated)) {
    if (k.startsWith('margin')) {
      outer[k] = v;
    } else {
      content[k] = v;
    }
  }
  const hasPadding =
    content.padding !== undefined ||
    content.paddingHorizontal !== undefined ||
    content.paddingVertical !== undefined ||
    content.paddingLeft !== undefined ||
    content.paddingRight !== undefined ||
    content.paddingTop !== undefined ||
    content.paddingBottom !== undefined;
  if (!hasPadding) {
    content.paddingHorizontal = defaultGutter;
  }
  if (content.gap === undefined) {
    content.gap = raw.gap ? parsePoints(raw.gap, n => n, defaultGap) : defaultGap;
  }
  return { outerStyle: outer as ViewStyle, contentStyle: content as ViewStyle };
}

interface TabEntry {
  key: string;
  value: string;
  label: string;
  count: string;
  itemCtx: Ctx | undefined;
}

export function TabsBlock({ node, ctx }: { node: TabsBlockNode; ctx: Ctx }) {
  const host = useHost();
  const look = useBlockLook();
  const runtime = useScreenBlockRuntime();
  const { px } = look;
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);

  const source = screenSourceName(node.items.path);
  const screenScope = ctx.screen;
  const waiting = pickerWaitsForRow(screenScope, node.bind.param, node.items.path);
  const pickerCtx = source && screenScope && screenScope.page.changing?.includes(source)
    ? { ...ctx, screen: { ...screenScope, pickerSource: source } } : ctx;
  const rawItems = runtime ? runtime.evalItems(node, pickerCtx, host.env) : [];
  const allLabel = node.all ? fill(node.all as Template, ctx, host.env).trim() : '';
  const hasAllOption = Boolean(node.all && allLabel);

  const options: TabEntry[] = useMemo(() => {
    const list: TabEntry[] = [];
    if (hasAllOption) {
      list.push({
        key: '__all__',
        value: '',
        label: allLabel,
        count: '',
        itemCtx: undefined,
      });
    }
    const values = new Set<string>(hasAllOption ? [''] : []);
    for (let i = 0; i < rawItems.length; i++) {
      const itemCtx = rawItems[i]!;
      const val = fill(node.value as Template, itemCtx, host.env).trim();
      const lbl = fill(node.label as Template, itemCtx, host.env).trim();
      const cnt = node.count ? fill(node.count as Template, itemCtx, host.env).trim() : '';
      if ((!lbl && !val) || values.has(val)) continue;
      values.add(val);
      list.push({
        key: `value:${val}`,
        value: val,
        label: lbl || val,
        count: cnt && cnt !== '0' ? cnt : '',
        itemCtx,
      });
    }
    return list;
  }, [hasAllOption, allLabel, rawItems, node.value, node.label, node.count, host.env]);

  // `pin`: once shown, an empty bound param takes the shown default (history replaces), so the row
  // does not move when the default later changes (the team picker's opening league after an unfollow).
  const pinned = useRef(false);
  const pinParam = node.bind.param;
  const pinParamValue = pinParam ? (screenScope?.page?.params?.[pinParam] ?? '') : '';
  const pinDefault = node.default ? fill(node.default as Template, ctx, host.env).trim() : '';
  const pinValue = pinnedParamValue({ pin: node.pin, param: pinParam, paramValue: pinParamValue, defaultValue: pinDefault,
    optionValues: options.filter(o => o.key !== '__all__').map(o => o.value) });
  useEffect(() => {
    if (pinned.current || pinValue === undefined || !pinParam) return;
    pinned.current = true;
    const screenPress = (host as { screenPress?: (p: { action: string; arg: string; args: Record<string, string>; control: string }) => void }).screenPress;
    if (screenPress) screenPress({ action: 'setParam', arg: pinParam, args: { name: pinParam, param: pinParam, value: pinValue }, control: `pin-${pinParam}` });
    else host.dispatch('setParam', `${pinParam}=${pinValue}`);
  }, [pinValue, pinParam, host]);

  if (!runtime || !options.length) return null;

  const paramName = node.bind.param;
  const stateName = node.bind.state;
  const currentParamValue = paramName
    ? (screenScope?.page?.params?.[paramName] ?? '')
    : stateName
      ? (screenScope?.state?.[stateName] ?? selectEnv(host.env, 'flags', `state:${stateName}`, flags => flags.find(f => f.startsWith(`${stateName}:`))?.slice(stateName.length + 1)) ?? '')
      : '';
  const defaultValue = node.default ? fill(node.default as Template, ctx, host.env).trim() : '';

  const activeValue = resolveActiveTabValue({
    paramValue: currentParamValue,
    defaultValue,
    hasAllOption,
    optionValues: options.filter(o => o.key !== '__all__').map(o => o.value),
  });

  const clearStr = node.bind.clear?.length ? node.bind.clear.join(',') : '';
  const afterNodes = Array.isArray(node.after) ? node.after : [];
  const alias = node.items?.as ?? 'item';
  const { outerStyle, contentStyle } = splitTabsStyle(node, ctx, host.env, host, look.gutter, px(8));

  return (
    <PagedFocusBand scroller={scroller} style={outerStyle} compact trapFocusDown={isTvFocus() && waiting}>
      <ScrollView
        ref={scroller}
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole={Platform.OS === 'web' ? ('tablist' as 'header') : undefined}
        // Keep Android's measured scroll content wide enough for all chips.
        contentContainerStyle={[contentStyle, Platform.OS === 'android' && { flexShrink: 0 }]}
      >
        {options.map(opt => {
          const on = opt.value === activeValue;
          const tabCtx = runtime.bindTabCtx(
            ctx,
            opt.itemCtx,
            {
              label: opt.label,
              count: opt.count,
              on,
            },
            alias,
          );
          const press: RPress | undefined = paramName
            ? {
                action: 'setParam',
                arg: literalTemplate(paramName),
                args: {
                  name: literalTemplate(paramName),
                  param: literalTemplate(paramName),
                  value: literalTemplate(opt.value),
                  ...(clearStr ? { clear: literalTemplate(clearStr) } : {}),
                },
              }
            : stateName
              ? {
                  action: 'open',
                  arg: literalTemplate(`${stateName}=${opt.value}`),
                }
              : undefined;
          const chipObj =
            node.chip && typeof node.chip === 'object'
              ? (node.chip as unknown as Record<string, unknown>)
              : null;
          const chipWithPress = chipObj
            ? {
                ...chipObj,
                role: 'tab',
                ...(press ? { press } : {}),
              }
            : node.chip;
          return <View key={opt.key}>{runtime.renderNode(chipWithPress, tabCtx)}</View>;
        })}
        {afterNodes.map((trailing, idx) => (
          <View key={`after-${idx}`}>
            {runtime.renderNode(trailing, ctx)}
          </View>
        ))}
      </ScrollView>
    </PagedFocusBand>
  );
}
