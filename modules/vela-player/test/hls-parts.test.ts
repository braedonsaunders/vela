import { expect, test } from 'bun:test';
import { alignLivePlaylist, nextPartCursor, parsePlaylist, partPlaylistURL } from '../web/engine/hls';

const url = 'http://ether.lan/menu/index.m3u8?ticket=test';
const header = `#EXTM3U
#EXT-X-TARGETDURATION:1
#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES,PART-HOLD-BACK=0.750,HOLD-BACK=3
#EXT-X-PART-INF:PART-TARGET=0.250
#EXT-X-MAP:URI="init.mp4"`;

test('parts keep their original MSN and start time through segment rolls', () => {
  const old = parsePlaylist(`${header}
#EXT-X-MEDIA-SEQUENCE:20
#EXTINF:0.500,
seg-20.m4s
#EXT-X-PART:DURATION=0.250,URI="part-21-0.m4s",INDEPENDENT=YES
#EXT-X-PART:DURATION=0.250,URI="part-21-1.m4s"
#EXTINF:0.500,
seg-21.m4s
#EXT-X-PART:DURATION=0.250,URI="part-22-0.m4s",INDEPENDENT=YES
#EXT-X-PRELOAD-HINT:TYPE=PART,URI="part-22-1.m4s"`, url);
  expect(old.lowLatency).toMatchObject({
    holdBack: 0.75, partTarget: 0.25, parts: [
      { sequence: 21, index: 0, start: 0.5, independent: true },
      { sequence: 21, index: 1, start: 0.75, independent: false },
      { sequence: 22, index: 0, start: 1, independent: true },
    ],
  });
  const parts = old.lowLatency!.parts;
  expect(nextPartCursor(old, parts[0])).toEqual({ sequence: 21, index: 1 });
  expect(nextPartCursor(old, parts[1])).toEqual({ sequence: 22, index: 0 });
  expect(nextPartCursor(old, parts[2])).toEqual({ sequence: 22, index: 1 });
  const fresh = parsePlaylist(`${header}
#EXT-X-MEDIA-SEQUENCE:21
#EXTINF:0.500,
seg-21.m4s
#EXT-X-PART:DURATION=0.250,URI="part-22-0.m4s",INDEPENDENT=YES
#EXT-X-PART:DURATION=0.250,URI="part-22-1.m4s"
#EXTINF:0.500,
seg-22.m4s`, url);
  expect(alignLivePlaylist(old, fresh)).toBe(true);
  expect(fresh.lowLatency!.parts.map(part => part.start)).toEqual([1, 1.25]);
  expect(nextPartCursor(fresh, parts[2])).toEqual({ sequence: 22, index: 1 });
  expect(partPlaylistURL(url, 22, 1)).toBe(url + '&_HLS_msn=22&_HLS_part=1');
});

test('an unsupported parts playlist retains its full-segment route', () => {
  const manifest = `${header}
#EXT-X-PART:DURATION=0.250,URI="chunk.mp4",BYTERANGE="500@0"
#EXTINF:0.500,
seg-0.m4s`;
  const playlist = parsePlaylist(manifest, url);
  expect(playlist.lowLatency).toBeUndefined();
  expect(playlist.segments.map(segment => segment.url)).toEqual(['http://ether.lan/menu/seg-0.m4s']);
});

test('a playlist that starts exactly after the last one goes on where that ended', () => {
  const list = (first: number, count: number) => parsePlaylist(
    `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${first}\n#EXT-X-MAP:URI="init-${first}.mp4"\n` +
    Array.from({ length: count }, (_, index) => `#EXTINF:2,\nseg-${first + index}.m4s\n`).join(''), url);
  const next = list(23, 2);
  expect(alignLivePlaylist(list(20, 3), next)).toBe(true);
  expect(next.segments.map(segment => segment.start)).toEqual([6, 8]);
  // Pieces nobody saw lie between them: their length is unknown.
  expect(alignLivePlaylist(list(20, 3), list(25, 2))).toBe(false);
});
