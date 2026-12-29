import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { msg } from '@vela/core';
import { isTvFocus } from '../../tv-focus';
import type { GridHandle } from './grid';
import type { ChannelFilter } from './geometry';
import type { GuideLook } from './look';
import { channelFilterOptions } from './controls-bar';
import { TvLivePanel } from './tv-panel';

export function useTvGuidePanels(visible: boolean, grid: React.RefObject<GridHandle | null>) {
  const [open, setOpen] = useState(false);
  const restore = useRef(false);
  const enabled = isTvFocus() && visible;
  const close = useCallback(() => { restore.current = true; setOpen(false); }, []);
  const show = useCallback(() => { if (enabled) setOpen(true); }, [enabled]);
  useLayoutEffect(() => {
    if (!enabled) { restore.current = false; setOpen(false); return; }
    if (!open && restore.current) {
      restore.current = false;
      grid.current?.focusGrid();
    }
  }, [enabled, grid, open]);
  return { open: enabled && open, close, show };
}

export function TvGuideGroups({ look, filter, groups, still, close }: {
  look: GuideLook; filter: ChannelFilter; groups: string[]; still: boolean; close(): void;
}) {
  const rows = useMemo(() => channelFilterOptions(groups).map(({ value, label }) => ({
    id: value, title: label, testID: 'guide-tv-group',
  })), [groups]);
  return <TvLivePanel {...{ look, rows, still }} title={msg('live.filter')} selected={filter} onPick={close} onClose={close} />;
}
