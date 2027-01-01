import { msg } from '@vela/core';

/** Logo-local dimensions in dp. Points leave room inside the bounds for the rounded stroke. */
export const guideChannelStar = {
  size: 11,
  inset: 3,
  stroke: 1.6,
  edge: 0xff181410,
  points: [5.5, 0.9, 6.9, 4, 10.2, 4.3, 7.7, 6.5, 8.4, 9.9, 5.5, 8.1, 2.6, 9.9, 3.3, 6.5, 0.8, 4.3, 4.1, 4],
};
export type GuideChannelStar = typeof guideChannelStar;

export const guideChannelStarEdge = '#' + guideChannelStar.edge.toString(16).slice(2);
export const guideChannelStarPath = 'M' + guideChannelStar.points.join(' ') + 'Z';

/** The canvas mirrors the whole rail in RTL, so anchor from the logical left and unmirror the path. */
export function guideChannelStarCanvasX(left: number, width: number, mirrored: boolean): number {
  const { size, inset } = guideChannelStar;
  return left + (mirrored ? inset + size : width - inset - size);
}

export function guideChannelStarLabel(label: string, favourite: boolean): string {
  return favourite ? `${label}, ${msg('live.favourite')}` : label;
}
