import { artworkPresentation } from '../../artwork-fit';
import type { PagePaintComposition, PagePaintLayer } from '../../page-paint';
import type { GuideLook } from './look';

type Colour = Pick<GuideLook, 'page' | 'aura' | 'scrimClear' | 'scrimSoft' | 'scrimMid' | 'scrimDeep'>;

export function guideHeroPaint(look: Colour, art: { uri: string; fit?: 'cover' | 'contain'; glow?: string },
  geometry: { height: number; top: number; pageHeight: number; small: boolean }): PagePaintComposition | undefined {
  if (!art.uri || geometry.height <= 0) return undefined;
  const { height, top, pageHeight, small } = geometry;
  const left = small ? 0 : 0.3;
  const layers: PagePaintLayer[] = [
    { center: [0.82, -top / height], radius: [0.49, 0.42 * pageHeight / height], colors: [look.aura, 'transparent'], stops: [0, 1] },
    { image: true, bounds: [left, 0, 1, 1], inset: artworkPresentation(art.fit).inset,
      fit: art.fit ?? 'cover', opacity: small ? 0.32 : 0.55 },
    { from: [left, 0.5], to: [left + (1 - left) * 0.5, 0.5], bounds: [left, 0, 1, 1], colors: [look.page, look.scrimClear], stops: [0, 1] },
  ];
  if (art.glow) {
    layers.push({ center: [0.22, 0.4], radius: [0.3, 1], colors: [art.glow, 'transparent'], stops: [0, 1] });
  }
  layers.push(
    { from: [0.5, 1], to: [0.5, 0], colors: [look.page, look.scrimMid, look.scrimClear], stops: [0, 0.45, 1] },
    { from: [0, 0.5], to: [1, 0.5], colors: [look.scrimDeep, look.scrimMid, look.scrimSoft], stops: [0, 0.4, 1] },
  );
  return { uri: art.uri, fill: look.page, layers };
}
