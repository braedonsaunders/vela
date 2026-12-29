import { expect, test } from 'bun:test';
import { screenPageFeed } from '../src/screens/page-feed';
import type { ScreenPageState } from '../src/screens/types';
import { StateBox } from '../src/store/state';

test('screen answer bursts publish the latest snapshot and clear on removal', async () => {
  const page: ScreenPageState = { href: 'h', key: 'k', params: {}, sources: {}, pending: {}, errors: {}, load: 'loading', rev: 0 };
  const box = new StateBox<{ page?: ScreenPageState }>({ page });
  const feed = screenPageFeed(() => box.get().page, box.subscribe);
  const drawn: (ScreenPageState | undefined)[] = [];
  const stop = feed.subscribe(() => drawn.push(feed.snapshot()));
  try {
    const first = { ...page, load: 'ready' as const, rev: 1 };
    const latest = { ...first, rev: 2 };
    box.replace({ page: first });
    box.replace({ page: latest });
    expect(feed.snapshot()).toBe(page);
    await Bun.sleep(25);
    expect(drawn).toEqual([latest]);
    box.replace({ page: { ...latest, rev: 3 } });
    box.replace({});
    expect(drawn).toEqual([latest, undefined]);
  } finally { stop(); }
});
