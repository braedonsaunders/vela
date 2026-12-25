// The pictures of chapter cards that have none of their own from the server: the thumbnail of the
// chapter's very start, never one from before it.
import { useEffect, useMemo, useState } from 'react';
import type { TrickplayFrame } from '@vela/core';
import type { PlayerChromeState } from './context';
import { chapterThumbnailOrder, MAX_CHAPTER_THUMB_SHEETS } from './paused-rails-model';
import type { ChapterMark } from './present';

type Frames = ReadonlyMap<string, TrickplayFrame>;
const NONE: Frames = new Map();

/**
 * Chapter thumbnails by chapter id, outward from the playing chapter. Sheets are read one after the
 * other, at most `MAX_CHAPTER_THUMB_SHEETS`, so that TrickplayCache keeps them. A chapter without a
 * thumbnail is passed over, and so is one whose sheet could not be read; both are looked at again
 * whenever thumbnails change. A sheet that is held anyway costs nothing.
 */
export function useChapterThumbnails(
  chapters: readonly ChapterMark[],
  current: number,
  thumbnail: PlayerChromeState['thumbnail'] | undefined,
): Frames {
  const [shown, setShown] = useState<{ source: PlayerChromeState['thumbnail']; frames: Frames }>({ source: undefined, frames: NONE });
  const order = useMemo(() => chapterThumbnailOrder(chapters.length, current), [chapters.length, current]);

  useEffect(() => {
    if (!thumbnail || !chapters.length) return;
    const frames = new Map<string, TrickplayFrame>();
    const read = new Set<number>();
    const look = () => {
      const before = frames.size;
      let reading = false;
      for (const index of order) {
        const chapter = chapters[index]!;
        if (chapter.thumbnail || frames.has(chapter.id)) continue;
        let own = thumbnail.own(chapter.seconds, false);
        if (own && !own.frame && !reading && (read.has(own.sheet) || read.size < MAX_CHAPTER_THUMB_SHEETS)) {
          own = thumbnail.own(chapter.seconds, true);
          reading = !!own?.reading;
          if (own && reading) read.add(own.sheet);
          else if (own && !own.frame) read.delete(own.sheet);
        }
        if (own?.frame) frames.set(chapter.id, own.frame);
      }
      if (frames.size > before) setShown({ source: thumbnail, frames: new Map(frames) });
    };
    const unsubscribe = thumbnail.subscribe(look);
    look();
    return unsubscribe;
  }, [chapters, order, thumbnail]);

  return shown.source === thumbnail ? shown.frames : NONE;
}
