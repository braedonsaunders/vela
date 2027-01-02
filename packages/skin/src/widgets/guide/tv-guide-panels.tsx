import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { msg } from '@vela/core';
import { isTvFormFactor } from '../../tv-focus';
import type { GridHandle } from './grid';
import type { ChannelFilter } from './geometry';
import type { GuideLook } from './look';
import { channelFilterOptions } from './controls-bar';
import { guidePanelAction } from './tv-guide-keys';
import { restoreTvPanelFocus } from './tv-panel-focus';
import { TvLivePanel } from './tv-panel';

export function useTvGuidePanels(visible: boolean, grid: React.RefObject<GridHandle | null>) {
  const [choice, setChoice] = useState<{ filter: ChannelFilter }>();
  const [revision, setRevision] = useState(0);
  const origin = useRef<ReturnType<NonNullable<GridHandle['tvPlace']>>>(undefined);
  const destination = useRef<'' | string | undefined>(undefined);
  const enabled = isTvFormFactor() && visible;
  const [options, setOptions] = useState(false);
  const [settings, setSettings] = useState(false);
  const showSettings = useCallback(() => setSettings(true), []);
  const closeSettings = useCallback(() => setSettings(false), []);
  const show = useCallback((filter: ChannelFilter) => {
    if (!enabled) return;
    origin.current = grid.current?.tvPlace?.();
    setChoice({ filter });
  }, [enabled, grid]);
  const showOptions = useCallback(() => {
    if (!enabled) return;
    origin.current = grid.current?.tvPlace?.();
    setOptions(true);
  }, [enabled, grid]);
  const finish = useCallback((channel = '') => {
    destination.current = channel;
    setChoice(undefined);
    setSettings(false);
    setOptions(false);
    setRevision(value => value + 1);
  }, []);
  const preview = useCallback((filter: ChannelFilter) => {
    setChoice(old => old && old.filter !== filter ? { filter } : old);
  }, []);
  useLayoutEffect(() => {
    if (!enabled) {
      destination.current = undefined;
      origin.current = undefined;
      setChoice(undefined);
      setSettings(false);
      setOptions(false);
      return;
    }
    if (choice || options || destination.current === undefined) return;
    const channel = destination.current;
    destination.current = undefined;
    const place = origin.current;
    origin.current = undefined;
    return restoreTvPanelFocus(() => {
      if (place && grid.current?.returnTvPlace) grid.current.returnTvPlace({ ...place, channel: channel || place.channel, topRow: channel ? 0 : place.topRow });
      else grid.current?.focusGrid(channel || undefined);
    }, () => grid.current?.tvHasFocus?.() ?? true);
  }, [enabled, grid, choice, options, revision]);
  return { open: enabled && !!choice, filter: enabled ? choice?.filter : undefined, finish, show, preview, options: enabled && options, showOptions, settings: enabled && settings, showSettings, closeSettings };
}

export function TvGuideGroups({ look, filter, groups, still, inset, top, close, preview, commit, settings, favourites }: {
  look: GuideLook; filter: ChannelFilter; groups: string[]; still: boolean; inset: number; top: number; favourites: boolean; close(): void;
  preview(filter: ChannelFilter): void; commit(filter: ChannelFilter): void; settings(): void;
}) {
  const rows = useMemo(() => channelFilterOptions(groups).filter(({ value }) => value !== 'listed' && (favourites || value !== 'favourites')).map(({ value, label }) => ({
    id: value, title: label, testID: 'guide-tv-group',
  })), [groups, favourites]);
  return <TvLivePanel {...{ look, rows, still, inset, top }} title={msg('live.filter')} initialFocus={filter} selected={filter}
    onPick={id => commit(id as ChannelFilter)} onFocus={id => preview(id as ChannelFilter)}
    onSide={side => { if (guidePanelAction('groups', side) === 'commit') commit(filter); else settings(); }} onClose={close} />;
}
