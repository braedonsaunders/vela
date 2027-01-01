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

const drawsArt = (node: Node, art: 'poster' | 'backdrop') => node.type === 'image' && node.src === `{card.${art}}`;

/** A skin whose cards are wide draws the wide picture first and the poster only without one. In a row
 * set to tall or square cards the poster fits the frame, so there it comes first. */
export function withFramePicture(children: Node[]): Node[] {
  const poster = children.find(child => drawsArt(child, 'poster') && child.when?.some(test => test.not && test.test === 'card.backdrop'));
  if (!poster || !children.some(child => drawsArt(child, 'backdrop'))) return children;
  const tall = { test: 'row.tallCards' }, wide = { ...tall, not: true };
  return children.flatMap(child => child === poster ? [
    { ...child, when: [...child.when ?? [], wide] },
    { ...child, when: [tall, { test: 'card.poster' }] },
  ] as Node[] : drawsArt(child, 'backdrop') ? [
    { ...child, when: [...child.when ?? [], wide] },
    { ...child, when: [...child.when ?? [], tall, { test: 'card.poster', not: true }] },
  ] as Node[] : [child]);
}

/** A name a skin writes over its card's picture stays away from a picture that has the title on it
 * already, and comes back when that picture cannot be shown. */
export function withPictureTitle(children: Node[]): Node[] {
  return children.flatMap(child => writesOnlyName(child) && !missingArt(child) ? [
    { ...child, when: [...child.when ?? [], { test: 'card.artTitled', not: true }] },
    { ...child, when: [...child.when ?? [], { test: 'card.artTitled' }, { test: 'row.tallCards', not: true }, { test: 'card.backdrop', not: true }] },
    { ...child, when: [...child.when ?? [], { test: 'card.artTitled' }, { test: 'row.tallCards' }, { test: 'card.poster', not: true }] },
  ] as Node[] : [child]);
}
