import { describe, expect, test } from 'bun:test';
import type { Source, Track } from '../web/engine/model';
import { SubtitleHTTPError, SubtitleWindowPoll } from '../web/engine/universal/subtitles/external';
import type { HostContext } from '../web/engine/host/state';
import { requiresServerSubtitleSelection, selectSubtitleFromCommand } from '../web/engine/host/command-tracks';

const source = (strategy: Source['strategy']) => ({ strategy });
const track = (delivery: Track['delivery'], url?: string): Track => ({
  id: delivery?.kind ?? 'legacy',
  label: 'Subtitle',
  delivery,
  ...(url ? { url } : {}),
});

describe('server subtitle selection', () => {
  test('routes embedded text and image subtitles through an active transcode', () => {
    for (const delivery of [{ kind: 'embedded' }, { kind: 'burn-in' }] as const) {
      expect(requiresServerSubtitleSelection(true, source('transcode'), track(delivery))).toBe(true);
    }
  });

  test('recognizes the current transcoded subtitle when turning it off or replacing it', () => {
    const current = track({ kind: 'embedded' });
    expect(requiresServerSubtitleSelection(true, source('transcode'), current)).toBe(true);
  });

  test('keeps external WebVTT and ASS documents local on a transcode', () => {
    for (const format of ['webvtt', 'ass'] as const) {
      expect(
        requiresServerSubtitleSelection(
          true,
          source('transcode'),
          track({ kind: 'external', format, url: `https://media.example/sub.${format}` }),
        ),
      ).toBe(false);
    }
    expect(requiresServerSubtitleSelection(true, source('transcode'), track(undefined, 'https://media.example/sub.vtt'))).toBe(false);
  });

  test('leaves embedded tracks local on an original file and never commands an unmanaged session', () => {
    const embedded = track({ kind: 'embedded' });
    expect(requiresServerSubtitleSelection(true, source('direct'), embedded)).toBe(false);
    expect(requiresServerSubtitleSelection(false, source('transcode'), embedded)).toBe(false);
  });
});

test('four consecutive current-window refusals exhaust the subtitle budget', async () => {
  const poll = new SubtitleWindowPoll();
  const refused = async () => { throw new SubtitleHTTPError(503); };
  let lookAheadAttempts = 0;
  const ahead = async () => { lookAheadAttempts++; };
  for (const delay of [1000, 2000, 4000])
    expect(await poll.read(refused, ahead)).toBe(delay);
  await expect(poll.read(refused, ahead)).rejects.toThrow('Subtitle document HTTP 503');
  expect(lookAheadAttempts).toBe(0);
});

test('successful current windows reset backoff even when look-ahead keeps returning 503', async () => {
  const poll = new SubtitleWindowPoll();
  const refused = async () => { throw new SubtitleHTTPError(503); };
  let currentLoaded = 0, lookAheadAttempts = 0;
  const current = async () => { currentLoaded++; };
  const ahead = async () => { lookAheadAttempts++; await refused(); };
  expect(await poll.read(refused, ahead)).toBe(1000);
  expect(await poll.read(refused, ahead)).toBe(2000);
  for (let i = 0; i < 5; i++) expect(await poll.read(current, ahead)).toBeUndefined();
  expect(currentLoaded).toBe(5);
  expect(lookAheadAttempts).toBe(5);
  expect(await poll.read(refused, ahead)).toBe(1000);
});

test('re-picking a healthy overlay or burned track leaves the current renderer in place', async () => {
  const command = { id: 1, type: 'subtitle', trackId: 'sub' } as const;
  const passes = [
    { track: { ...track({ kind: 'external', format: 'webvtt', url: 'https://media.example/text.vtt' }), id: 'sub' },
      overlay: { selected: 'sub', select: () => { throw new Error('Selection would reload the overlay'); } } },
    { track: { ...track({ kind: 'burn-in' }), id: 'sub' }, overlay: undefined },
  ];
  for (const { track, overlay } of passes) {
    const context = {
      media: { source: source('transcode') },
      session: { current: { serverControlled: true, subtitleTracks: [track] } },
      tracks: { subtitle: 'sub', overlay },
    } as unknown as HostContext;
    expect(await selectSubtitleFromCommand(context, command)).toBe(true);
  }
});
