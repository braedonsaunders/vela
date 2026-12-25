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
 * Chapter thumbnails by chapter id, outward from the playing chapter and from at most
 * `MAX_CHAPTER_THUMB_SHEETS` distinct sheets, so that TrickplayCache keeps them. A chapter without
 * one is passed over, and looked at again whenever thumbnails change.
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
    const look = () => {
      const before = frames.size;
      const sheets = new Set([...frames.values()].map(frame => frame.sheet));
      for (const index of order) {
        if (sheets.size >= MAX_CHAPTER_THUMB_SHEETS) break;
        const chapter = chapters[index]!;
        if (chapter.thumbnail || frames.has(chapter.id)) continue;
        const own = thumbnail.own(chapter.seconds);
        if (!own) continue;
        sheets.add(own.sheet);
        if (own.frame) frames.set(chapter.id, own.frame);
      }
      if (frames.size > before) setShown({ source: thumbnail, frames: new Map(frames) });
    };
    const unsubscribe = thumbnail.subscribe(look);
    look();
    return unsubscribe;
  }, [chapters, order, thumbnail]);

  return shown.source === thumbnail ? shown.frames : NONE;
}
