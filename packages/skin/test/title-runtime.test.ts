import { expect, test } from 'bun:test';
import { detailModel, withPlaybackDuration } from '@vela/core';
import type { TitleDetail } from '../../protocol/types';
import { detailWatched } from '../../core/src/discovery/progress';
import { accessor, type Env } from '../src/vocabulary';

test('the runtime and remaining time use the selected or last-played release', () => {
  const title: TitleDetail = {
    title: { id: 'bunny', kind: 'movie', name: 'Big Buck Bunny', summary: '', year: 2008, genres: [],
      durationSeconds: 480, artwork: [],
      watch: { positionSeconds: 69, played: false, favorite: false, watchlisted: false } },
    canPlay: true, extras: [], chapters: [], cast: [],
  };
  const read = (detail: ReturnType<typeof detailModel>, key: string) =>
    accessor(key)!({ index: 0 }, { detail } as Env).replace(/\u00a0/g, ' ');
  const catalogue = detailModel(title);
  const check = (model: typeof catalogue) => {
    expect(read(model, 'detail.durationLabel')).toBe('11 min');
    expect(read(model, 'detail.factsLine')).toBe('2008 · 11 min');
    expect(read(model, 'detail.playLabel')).toBe('Resume · 10 min left');
  };
  expect(read(catalogue, 'detail.playLabel')).toBe('Resume · 7 min left');
  check({ ...catalogue, title: catalogue.title.map(card => withPlaybackDuration(card, 634)) });
  check(detailWatched(catalogue, { titleId: 'bunny', positionSeconds: 69, durationSeconds: 634, finished: false }));
  title.title.watch!.durationSeconds = 634;
  check(detailModel(title));
});
