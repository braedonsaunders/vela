import type { SectionAxis } from '@vela/skin/src/section-navigation';
import { LIVE_GUIDE_SECTION } from './section-cache';

// The same directional slide is used for section tabs and library views.
export const SECTION_SLIDE_MS = 260;
export type SectionDirection = 1 | -1;

export function sectionDirection(next: number, previous: number): SectionDirection {
  return next >= previous ? 1 : -1;
}

// Guide and its shell have a shared destination title. Sliding an old section under that
// title shows the previous content after the header has already changed.
export function slideSection(from: string, to: string, reducedMotion: boolean): boolean {
  return !reducedMotion && from !== LIVE_GUIDE_SECTION && to !== LIVE_GUIDE_SECTION;
}

export interface ScenePosition { section: string; current: boolean; visible: boolean; extent: number }

/** Resize/keyboard updates settle in place; only a section change starts a slide. */
export function sceneMotion(previous: ScenePosition | null, next: ScenePosition, animated: boolean, direction: SectionDirection) {
  const changed = !previous || previous.section !== next.section || previous.current !== next.current || previous.visible !== next.visible;
  if (!next.visible || !changed || !animated) return { from: 0, to: 0 };
  return slideOffsets(next.current, direction, next.extent);
}

function slideOffsets(current: boolean, direction: SectionDirection, extent: number) {
  return current ? { from: direction * extent, to: 0 } : { from: 0, to: -direction * extent };
}

export function sectionTranslation<T>(axis: SectionAxis, offset: T) {
  return axis === 'y' ? { translateY: offset } : { translateX: offset };
}

export function sectionFrames(axis: SectionAxis, current: boolean, direction: SectionDirection) {
  const frame = (percent: number) => ({ transform: [sectionTranslation(axis, `${percent}%`)] });
  const { from, to } = slideOffsets(current, direction, 100);
  return { from: frame(from), to: frame(to) };
}
