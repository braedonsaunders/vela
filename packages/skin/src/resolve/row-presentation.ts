import { libraryCardRatio } from '@vela/core';
import type { BoxNode, Node, Style } from '@vela/protocol/skin';

/** Only explicit shapes override a skin's choice of frame. */
export function rowCardAspect(card: unknown): string | undefined {
  if (card === 'poster' || card === 'landscape' || card === 'square') return libraryCardRatio(card);
  return undefined;
}

function hasCardArt(node: Node): boolean {
  if (node.type === 'image') return node.src === '{card.poster}' || node.src === '{card.backdrop}';
  return node.type === 'box' && !!node.children?.some(hasCardArt);
}

/** Skin shelves put the aspect on the artwork box, sometimes with an inner layer for motion. */
export function isRowCardFrame(node: BoxNode, style: Style): boolean {
  return !!style['aspect-ratio'] && !!node.children?.some(hasCardArt);
}

const missingArt = (node: Node) => !!node.when?.some(test => test.not && (test.test === 'card.poster' || test.test === 'card.backdrop'));

function writesOnlyName(node: Node): boolean {
  if (node.type === 'text') return node.text === '{card.name}';
  return node.type === 'box' && !!node.children?.length && node.children.every(writesOnlyName);
}

/** A name a skin writes over its card's picture stays away from a picture that has the title on it
 * already, and comes back when that picture cannot be shown. */
export function withPictureTitle(children: Node[]): Node[] {
  return children.flatMap(child => writesOnlyName(child) && !missingArt(child) ? [
    { ...child, when: [...child.when ?? [], { test: 'card.artTitled', not: true }] },
    { ...child, when: [...child.when ?? [], { test: 'card.artTitled' }, { test: 'card.backdrop', not: true }] },
  ] as Node[] : [child]);
}
