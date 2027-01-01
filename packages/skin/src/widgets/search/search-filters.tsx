import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, View } from 'react-native';
import { msg } from '@vela/core';
import { useVela } from '@vela/core/react';
import { focusOn, focusTarget } from '../../escape';
import { useHost } from '../../host';
import { useNativeMixedList } from '../../native-list';
import { useSheetLength } from '../../sheet-styles';
import { LibraryChoices, Panel, PanelHeader, PanelList, Section, type Anchor } from '../common/choice-panel';
import { Button } from '../library/toolbar-controls';
import { searchFilters, type SearchFilterSection } from './filter-model';
import { useSearchRowNavigation } from './navigation';

const FILTERS_ID = 'search-filters';

export function SearchFilters({ frame, iconOnly, nextFocusLeft, onTag, standalone }: {
  frame: { height: number; borderRadius: number }; iconOnly?: boolean; nextFocusLeft?: number; standalone?: boolean;
  onTag?(button: ComponentRef<typeof Button> | null): void;
}) {
  const host = useHost();
  const { sections, count } = searchFilters(host.env);
  const px = useSheetLength();
  const [panel, setPanel] = useState<{ open: boolean; anchor?: Anchor }>();
  const button = useRef<ComponentRef<typeof Button>>(null);
  const release = useRef<() => void>(undefined);
  const bind = useCallback((node: ComponentRef<typeof Button> | null) => {
    release.current?.();
    button.current = node;
    release.current = focusTarget(FILTERS_ID)(node);
    onTag?.(node);
  }, [onTag]);
  const hasFilters = sections.length > 0;
  useEffect(() => { if (!hasFilters) setPanel(undefined); }, [hasFilters]);
  const { nextFocusDown } = useSearchRowNavigation();
  if (!hasFilters) return null;

  const label = msg('library.filters');
  const show = () => {
    const target = button.current;
    Keyboard.dismiss();
    const open = (anchor?: Anchor) => {
      if (!target || target !== button.current) return;
      focusOn(target);
      setPanel({ open: true, anchor });
    };
    if (target?.measureInWindow) target.measureInWindow((x, y, width, height) => open({ x, y, width, height }));
    else open();
  };
  const close = () => setPanel(current => current && { ...current, open: false });
  return <View style={standalone ? { alignSelf: 'flex-start', marginHorizontal: px(36) } : { flexShrink: 0 }}>
    <Button ref={bind} id={FILTERS_ID} testID={FILTERS_ID} label={label} icon="filter" iconOnly={iconOnly}
      frame={iconOnly ? frame : { ...frame, paddingLeft: Math.round(frame.height * 0.36), paddingRight: Math.round(frame.height * 0.36) }}
      accessibilityLabel={count ? msg('library.filtersActive', { count }) : label}
      badge={count} expanded={!!panel?.open} nextFocusLeft={nextFocusLeft} nextFocusDown={nextFocusDown}
      progress={host.env.search?.filtering ? { label: msg('search.filtering'), testID: 'search-filter-progress' } : undefined}
      onPress={show} />
    {panel && <SearchFilterPanel {...panel} label={label} sections={sections} count={count} onClose={close} />}
  </View>;
}

function SearchFilterPanel({ label, anchor, open, sections, count, onClose }: {
  label: string; anchor?: Anchor; open: boolean; sections: SearchFilterSection[]; count: number; onClose(): void;
}) {
  const host = useHost();
  const store = useVela();
  const NativeList = useNativeMixedList();
  const px = useSheetLength();
  const clear = () => {
    store.search.clearFilters();
    onClose();
  };
  return <Panel label={label} anchor={anchor} open={open} onClose={onClose} returnFocus={FILTERS_ID}>
    <PanelHeader title={label} onDone={onClose} />
    {NativeList ? <LibraryChoices onClose={onClose} items={sections.flatMap(({ title, action, choices, selected }) => [
      { id: action, title, kind: 'heading' as const },
      ...choices.map(choice => ({
        id: `${action}:${choice.id}`, title: choice.label, kind: 'choice' as const, testID: choice.testID,
        checked: choice.id === selected, choose: () => host.dispatch(action, choice.id),
      })),
    ])} /> : <PanelList contentStyle={{ gap: px(18), paddingVertical: px(2) }}>
      {sections.map(({ title, action, choices, selected }) => <Section key={action} title={title}>
        {choices.map(choice => <Button key={choice.id} role="radio" wrapLabel label={choice.label} testID={choice.testID}
          selected={choice.id === selected} onPress={() => host.dispatch(action, choice.id)} />)}
      </Section>)}
    </PanelList>}
    <View style={{ flexDirection: 'row', justifyContent: 'flex-start' }}>
      <Button label={msg('library.clearFilters')} quiet disabled={!count} onPress={clear} />
    </View>
  </Panel>;
}
