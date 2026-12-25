// Hero gestures and focus for the boxes that draw its slides and controls.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { DeviceEventEmitter, Platform, findNodeHandle, type HostInstance } from 'react-native';
import type { Focusable } from './escape';
import type { SkinHost } from './host';
import {
  androidHeroKeyDirection, androidHeroPageDirection, appleHeroInput, heroAfterTurn,
  heroFocusCarry, heroFocusUnchanged, heroHorizontalMove, type AndroidHeroKey, type HeroDirection, type HeroInput,
} from './hero-focus';
import { useHeroSwipe } from './hero-swipe';
import { systemTvFocus } from './tv-focus';
import { useFocusedTVKeys } from './tv-keys';
import { HomeHeaderDestination } from './render-shared';
import { useRemote } from './widgets/player/remote';
import { ScreenActive } from './screen-active';

interface TVHeroGroup {
  focus: ReturnType<typeof heroFocusCarry<Focusable>>;
  requests: WeakMap<Focusable, () => void>;
  step?: SkinHost['stepHero'];
  pending?: { direction: HeroDirection; inputs: HeroInput[] };
}

export function focusHeroAction(group: TVHeroGroup, target: Focusable | undefined) {
  if (!target) return;
  const request = group.requests.get(target);
  if (request) request();
  else target.requestTVFocus?.();
}

/** Native directional search can scroll to the top without finding an overlaid header.
 * Give the normal focus move a frame and hand off only if the hero still owns focus. */
export function HomeHeroUp({ group }: { group: TVHeroGroup }) {
  const header = useContext(HomeHeaderDestination);
  const active = useContext(ScreenActive);
  const frame = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
  }, [active, header, group]);
  useRemote(event => {
    // A key-up can arrive after focus has already entered the hero from the shelf.
    if (!active || !header || event.eventType !== 'up' || event.eventKeyAction !== 0 || event.repeatCount) return;
    const focused = group.focus.current();
    if (!focused) return;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      if (!heroFocusUnchanged(focused, group.focus.current())) return;
      if (header.requestTVFocus) header.requestTVFocus();
      else header.focus?.();
    });
  });
  return null;
}

export const HeroInteraction = createContext<boolean | TVHeroGroup>(false);

const androidHeroButtons = new Map<number, TVHeroGroup>();

let androidHeroKeysSubscribed = false;

export function bindAndroidHeroButton(target: Focusable, group: TVHeroGroup) {
  const tag = findNodeHandle(target as HostInstance);
  if (tag == null) return;
  androidHeroButtons.set(tag, group);
  if (!androidHeroKeysSubscribed) {
    androidHeroKeysSubscribed = true;
    DeviceEventEmitter.addListener('velaAndroidTVKey', (event: AndroidHeroKey) => {
      const direction = androidHeroKeyDirection(event);
      const owner = event.heroTag === undefined ? undefined : androidHeroButtons.get(event.heroTag);
      if (direction === undefined || !owner?.step) return;
      if (owner.pending) {
        owner.pending.inputs.push({ direction });
      } else if (androidHeroPageDirection(event)) {
        owner.pending = { direction, inputs: [] };
        owner.step(direction);
      }
    });
  }
  return () => { androidHeroButtons.delete(tag); };
}

/** The artwork fits the card's width while its height stays tied to the original poster. */

export function useBoxHero(host: SkinHost, hero: boolean | undefined) {
  // Only the hero reads the hero's count and index: every other box redraws without them. A box is the
  // hero or not for its whole life, so the others set nothing up here (a page has hundreds of them).
  const { env } = host;
  const heroParent = useContext(HeroInteraction);
  if (!hero) {
    const tvHero = typeof heroParent === 'object' ? heroParent : null;
    return { swipe: undefined, inHero: !!heroParent, ownTVHero: null, tvHero, buttonCarry: tvHero?.focus };
  }
  const swipe = useHeroSwipe(true, env.home?.hero.length ?? 0, env.heroIndex, host.dispatch);
  const ownTVHero = useMemo<TVHeroGroup | null>(() =>
    Platform.isTV && hero ? { focus: heroFocusCarry<Focusable>(), requests: new WeakMap() } : null, [hero]);
  const tvHero = ownTVHero ?? (typeof heroParent === 'object' ? heroParent : null);
  const buttonCarry = tvHero?.focus;
  const heroCount = ownTVHero ? env.home?.hero.length ?? 0 : 0;
  const heroIndex = ownTVHero ? env.heroIndex : 0;
  useLayoutEffect(() => {
    if (!ownTVHero) return;
    ownTVHero.step = heroCount > 1 ? host.stepHero : undefined;
  }, [ownTVHero, heroCount, host.stepHero]);
  useLayoutEffect(() => {
    if (ownTVHero?.pending === undefined) return;
    const frame = requestAnimationFrame(() => {
      const pending = ownTVHero.pending;
      ownTVHero.pending = undefined;
      if (!pending) return;
      ownTVHero.focus.take();
      const buttons = ownTVHero.focus.visualTargets();
      if (!buttons.length) return;
      const result = heroAfterTurn(buttons.length, pending.direction, pending.inputs);
      focusHeroAction(ownTVHero, buttons[result.focus]);
      if ('turn' in result && ownTVHero.step) {
        ownTVHero.pending = { direction: result.turn, inputs: result.remaining };
        ownTVHero.step(result.turn);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [ownTVHero, heroIndex]);
  useFocusedTVKeys(systemTvFocus() && !!ownTVHero, event => {
    const input = appleHeroInput(event);
    if (!input || !ownTVHero) return;
    if (ownTVHero.pending) {
      ownTVHero.pending.inputs.push(input);
      return;
    }
    const current = ownTVHero.focus.current()?.target;
    if (!current) return;
    const buttons = ownTVHero.focus.visualTargets();
    const index = buttons.indexOf(current);
    const move = heroHorizontalMove(index, buttons.length, input);
    if (move.turn !== undefined && ownTVHero.step) {
      ownTVHero.pending = { direction: move.turn, inputs: [] };
      ownTVHero.step(move.turn);
    } else if (move.focus !== index) {
      focusHeroAction(ownTVHero, buttons[move.focus]);
    }
  });
  return { swipe, inHero: !!heroParent || !!hero, ownTVHero, tvHero, buttonCarry };
}
