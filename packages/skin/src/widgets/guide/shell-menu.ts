import { createContext, useCallback, useMemo, useState } from 'react';
import { guidePhoneOrientation } from './phone-layout';

type PhoneEnv = Parameters<typeof guidePhoneOrientation>[0];
type Screen = Parameters<typeof guidePhoneOrientation>[1];

export function useSidewaysGuideMenu(currentLive: boolean, env: PhoneEnv, screen: Screen) {
  const available = currentLive && guidePhoneOrientation(env, screen) === 'sideways';
  const [requested, setRequested] = useState(false);
  if (!available && requested) setRequested(false);
  const toggle = useCallback(() => setRequested(open => !open), []);
  const dismiss = useCallback(() => setRequested(false), []);
  return useMemo(() => ({ available, open: available && requested, pageOnly: available && !requested, toggle, dismiss }),
    [available, requested, toggle, dismiss]);
}

export const SidewaysGuideMenu = createContext<ReturnType<typeof useSidewaysGuideMenu> | null>(null);
