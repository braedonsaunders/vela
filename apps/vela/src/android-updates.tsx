import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';
import type { AndroidUpdater, AndroidUpdateState } from '@vela/core';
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

export function AndroidUpdatesProvider({ children }: { children: ReactNode }) {
  const [updater] = useState(androidUpdater);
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
    const refresh = (state: string) => {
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
