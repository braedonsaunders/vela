import type { Card } from '@vela/core';
import { eventStartText } from './screen/pipes';

/** A coming live event as cards and pages draw it: its start stands where a film's year does. Written when it is
 * drawn, so "Tomorrow" is not a day old on a Home that stayed open. */
export function eventCard(card: Card): Card {
  if (!card.event) return card;
  const start = eventStartText(card.event.startsAt);
  return { ...card, yearLabel: start, facts: [start, card.rating, card.durationLabel].filter(Boolean).join(' · ') };
}
