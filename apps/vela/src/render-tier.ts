import { Dimensions, Platform } from 'react-native';
import { deviceProfile } from '@vela/player';
import { artworkWidthForDevice, deviceFacts, renderTier, setLiteRender, type RenderTier } from '@vela/skin/src/device-tier';

let profile: Record<string, unknown> | null | undefined;
/** Measurement builds may force a tier (tools/perf); release builds never set it. */
const FORCED = process.env.EXPO_PUBLIC_VELA_RENDER_TIER;

function screenFacts() {
  const screen = Dimensions.get('screen');
  if (profile === undefined) {
    try { profile = deviceProfile(); } catch { profile = null; }
  }
  const facts = deviceFacts(Platform.isTV, profile, { width: Math.round(screen.width * screen.scale), height: Math.round(screen.height * screen.scale) });
  return { screen, facts };
}

export function appDeviceFacts() {
  return screenFacts().facts;
}

export function appHasDisplayHinge(): boolean {
  screenFacts();
  return profile?.hingedPhone === true;
}

export function screenArtWidth(): number {
  const { screen: { width, height, scale }, facts } = screenFacts();
  const displayWidth = Math.min(3840, Math.ceil(Math.max(width, height, 960) * Math.min(2, scale)));
  return artworkWidthForDevice(displayWidth, facts);
}

export function appRenderTier(): RenderTier {
  const { facts } = screenFacts();
  const chosen: RenderTier = FORCED === 'lite' || FORCED === 'full' ? FORCED
    : renderTier(facts);
  setLiteRender(chosen === 'lite');
  return chosen;
}
