import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';
import type { AndroidUpdater, AndroidUpdateState, VelaState } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import { useLiveContext, useLiveTile } from '@vela/skin/src/widgets/guide/live';
import { useVela } from './vela';
import { androidUpdater } from './data/android-updates';

const UpdateContext = createContext<AndroidUpdater | undefined>(undefined);
const noSubscription = () => () => {};
const noUpdate = () => undefined;

export function useAndroidUpdates() {
  const updater = useContext(UpdateContext);
  const state = useSyncExternalStore<AndroidUpdateState | undefined>(
    updater?.subscribe ?? noSubscription, updater?.snapshot ?? noUpdate, noUpdate,
  );
  return { updater, state };
}

function mediaIdle(state: VelaState) {
  const playback = state.playback.phase;
  const audio = state.audio.phase;
  return playback !== 'starting' && playback !== 'preparing' && playback !== 'playing' &&
    audio !== 'loading' && audio !== 'buffering' && audio !== 'playing' &&
    state.disc.status !== 'starting' && state.disc.status !== 'active' && !state.previews.url &&
    (state.downloads.hydrated || !state.downloads.supported) &&
    !state.downloads.items.some(item => item.status === 'downloading' || item.status === 'queued');
}

function liveIdle(tile?: ReturnType<typeof useLiveTile>) {
  return !tile || (tile.state !== 'connecting' && tile.state !== 'playing' && !tile.plan);
}

export function useAndroidUpdateIdle() {
  const idle = useVelaState(mediaIdle);
  const tile = useLiveTile();
  return idle && liveIdle(tile);
}

export function AndroidUpdatesProvider({ children }: { children: ReactNode }) {
  const { store } = useVela();
  const live = useLiveContext()?.controller;
  const readIdle = () => mediaIdle(store.getState()) && liveIdle(live?.view().tile);
  const latestIdle = useRef(readIdle);
  const [updater] = useState(() => androidUpdater(() => latestIdle.current()));
  useLayoutEffect(() => {
    if (!updater) return;
    latestIdle.current = () => mediaIdle(store.getState()) && liveIdle(live?.view().tile);
    const unstore = store.subscribe(updater.activityChanged);
    const unlive = live?.subscribe(updater.activityChanged);
    updater.activityChanged();
    return () => { unstore(); unlive?.(); };
  }, [store, live, updater]);
  useEffect(() => {
    if (!updater) return;
    let checkTimer: ReturnType<typeof setInterval> | undefined;
    let progressTimer: ReturnType<typeof setInterval> | undefined;
    const observeProgress = () => {
      const shouldPoll = AppState.currentState === 'active' && updater.snapshot().phase === 'downloading';
      if (shouldPoll && !progressTimer) progressTimer = setInterval(updater.progress, 300);
      if (!shouldPoll) {
        clearInterval(progressTimer);
        progressTimer = undefined;
      }
    };
    const refresh = (state: typeof AppState.currentState) => {
      clearInterval(checkTimer);
      const active = state === 'active';
      updater.foreground(active);
      if (active) checkTimer = setInterval(() => void updater.check(false), 60_000);
      observeProgress();
    };
    const subscription = AppState.addEventListener('change', refresh);
    const unsubscribe = updater.subscribe(observeProgress);
    refresh(AppState.currentState);
    return () => {
      updater.foreground(false);
      subscription.remove();
      unsubscribe();
      clearInterval(checkTimer);
      clearInterval(progressTimer);
    };
  }, [updater]);
  return <UpdateContext.Provider value={updater}>{children}</UpdateContext.Provider>;
}
