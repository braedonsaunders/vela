import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import type { SkinHost } from './host';
import { homeArtworkQueue, homePageWarmup, homeWarmArtwork } from './home-heat';

export function HomeWarmup({ host, warmArtwork = true }: { host: SkinHost; warmArtwork?: boolean }) {
  const rows = host.env.home?.rows;
  const cursor = host.env.home?.nextCursor;
  const width = host.viewport.width;
  const { image: resolve, loadMore } = host;
  const [advance] = useState(homePageWarmup);
  useEffect(() => {
    if (advance(cursor)) loadMore('home', '');
  }, [advance, cursor, loadMore]);
  const [queue] = useState(() => homeArtworkQueue(host.tileArtwork?.download ?? (url => Image.prefetch(url, 'disk'))));
  useEffect(() => {
    if (!warmArtwork) return;
    const urls: string[] = [];
    for (const path of homeWarmArtwork(rows ?? [], width)) {
      const source = resolve(path);
      if (typeof source === 'object' && source.uri && /^https?:\/\//i.test(source.uri)) urls.push(source.uri);
    }
    queue.update(urls);
    return queue.stop;
  }, [queue, rows, resolve, width, warmArtwork]);
  return null;
}
