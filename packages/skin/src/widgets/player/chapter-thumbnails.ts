// The pictures of chapter cards that have none of their own from the server: the thumbnail of the
// chapter's very start, never one from before it.
import { useEffect, useMemo, useState } from 'react';
import type { TrickplayFrame } from '@vela/core';
import type { PlayerChromeState } from './context';
import { chapterThumbnailOrder, MAX_CHAPTER_THUMB_SHEETS } from './paused-rails-model';
import type { ChapterMark } from './present';

type Thumbnails = NonNullable<PlayerChromeState['thumbnail']>;
type Frames = ReadonlyMap<string, TrickplayFrame>;
const NONE: Frames = new Map();

/** What was read for the cards around one playing chapter. */
interface Cards {
  playing: number;
  /** By the chapter's start: another plan can bring another list of the same chapters. */
  frames: Map<number, TrickplayFrame>;
  sheets: Set<number>;
  /** The start of the chapter whose sheet was last asked for. */
  last?: number;
}

/** Kept with the thumbnails themselves, so for as long as the session and release play and offer them. */
const cardsOf = new WeakMap<Thumbnails, Cards>();

/** Takes the pictures that are held, and has at most one sheet read. */
function look(thumbnail: Thumbnails, cards: Cards, chapters: readonly ChapterMark[], order: readonly number[]): Frames {
  const found = new Map<string, TrickplayFrame>();
  const last = cards.last === undefined ? null : thumbnail.own(cards.last, false);
  let reading = !!last?.reading;
  // One that could not be read leaves its place to another, unless a card shows it.
  if (last && !reading && !last.frame && ![...cards.frames.values()].some(frame => frame.sheet === last.sheet)) cards.sheets.delete(last.sheet);
  for (const index of order) {
    const { id, seconds, thumbnail: picture } = chapters[index]!;
    if (picture) continue;
    let frame = cards.frames.get(seconds);
    if (!frame) {
      let own = thumbnail.own(seconds, false);
      if (own && !own.frame && !reading && (cards.sheets.has(own.sheet) || cards.sheets.size < MAX_CHAPTER_THUMB_SHEETS)) {
        own = thumbnail.own(seconds, true);
        reading = !!own?.reading;
        if (own && reading) {
          cards.sheets.add(own.sheet);
          cards.last = seconds;
        }
      }
      if (!own?.frame) continue;
      frame = own.frame;
      cards.frames.set(seconds, frame);
    }
    found.set(id, frame);
  }
  return found;
}

const same = (a: Frames, b: Frames) => a.size === b.size && [...a].every(([id, frame]) => b.get(id) === frame);

/**
 * Chapter thumbnails by chapter id, outward from the playing chapter. Sheets are read one after the
 * other, at most `MAX_CHAPTER_THUMB_SHEETS` around one playing chapter, so that TrickplayCache keeps
 * them. A chapter without a thumbnail is passed over, and so is one whose sheet could not be read;
 * both are looked at again whenever thumbnails change. A sheet that is held anyway costs nothing.
 */
export function useChapterThumbnails(
  chapters: readonly ChapterMark[],
  current: number,
  thumbnail: Thumbnails | undefined,
): Frames {
  const [shown, setShown] = useState<{ source: Thumbnails | undefined; frames: Frames }>({ source: undefined, frames: NONE });
  const order = useMemo(() => chapterThumbnailOrder(chapters.length, current), [chapters.length, current]);

  useEffect(() => {
    if (!thumbnail || !chapters.length) return;
    let cards = cardsOf.get(thumbnail);
    if (cards?.playing !== current) {
      cards = { playing: current, frames: new Map(), sheets: new Set(), last: cards?.last };
      cardsOf.set(thumbnail, cards);
    }
    const kept = cards;
    const refresh = () => {
      const frames = look(thumbnail, kept, chapters, order);
      setShown(before => before.source === thumbnail && same(before.frames, frames) ? before : { source: thumbnail, frames });
    };
    const unsubscribe = thumbnail.subscribe(refresh);
    refresh();
    return unsubscribe;
  }, [chapters, current, order, thumbnail]);

  return shown.source === thumbnail ? shown.frames : NONE;
}
