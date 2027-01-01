// A plugin's video title with the role `station` is a radio station: its card plays on press
// instead of opening a details page, while the card menu still offers Details.
import { isStationCard, type Card } from '@vela/core';

/** The station id a card press plays, or undefined when the press keeps its usual action. */
export function stationPlayTarget(card: Pick<Card, 'id' | 'videoRole'> | undefined, action: string | undefined, arg: string): string | undefined {
  if (!card || !isStationCard(card) || action !== 'select') return undefined;
  return arg.split('|')[0] === card.id ? card.id : undefined;
}
