import { createContext } from 'react';

export interface SectionChoiceBounds {
  measureLayout(
    ancestor: unknown,
    success: (x: number, y: number, width: number, height: number) => void,
  ): void;
}

export const SectionChoice = createContext<((bounds: SectionChoiceBounds) => void) | null>(null);

/** Keep the chip at the same viewport Y, including when either edge of the new page would clamp the scroll. */
export function sectionChoicePlacement(chipTop: number, chipViewportY: number, viewportHeight: number) {
  const delta = chipTop - chipViewportY;
  const offset = Math.max(0, delta);
  return { offset, leadingSpace: Math.max(0, -delta), minimumContentHeight: Math.ceil(offset + viewportHeight) };
}
