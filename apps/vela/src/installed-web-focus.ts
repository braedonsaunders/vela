import type { Direction } from '@vela/skin/src/web-direction';

export type { Direction };

export function isDirection(key: string): key is Direction {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
}

type Point = { x: number; y: number };

/** Prefer a nearby control in the same row or column. */
export function nextDirectionalTarget<T>(
  from: Point, direction: Direction, candidates: readonly T[], position: (target: T) => Point,
): T | undefined {
  const horizontal = direction === 'ArrowLeft' || direction === 'ArrowRight';
  const sign = direction === 'ArrowLeft' || direction === 'ArrowUp' ? -1 : 1;
  let best: T | undefined;
  let distance = Infinity;
  for (const target of candidates) {
    const { x, y } = position(target);
    const dx = x - from.x;
    const dy = y - from.y;
    const forward = sign * (horizontal ? dx : dy);
    if (forward <= 0) continue;
    const cross = Math.abs(horizontal ? dy : dx);
    const score = forward + cross * 3;
    if (score < distance) {
      best = target;
      distance = score;
    }
  }
  return best;
}

export { textKeepsDirection } from '@vela/skin/src/web-direction';
