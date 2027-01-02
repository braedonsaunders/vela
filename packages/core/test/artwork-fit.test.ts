import { expect, test } from 'bun:test';
import { card, detailModel, entry } from '../src/discovery/models';
import { localeContext, withLocale } from '../src/i18n';
import { freshCard } from '../src/discovery/progress';
import { libraryCardArtwork } from '../src/library-presentation';
import type { ArtworkRef, Title } from '../src/wire';

function art(kind: ArtworkRef['kind'], fit?: ArtworkRef['fit']): ArtworkRef {
  return { id: kind, kind, tag: 'fixture', fit, sizes: [{ width: 640, height: 160, url: `/${kind}` }] };
}

const episode: Title = { id: 'episode', name: 'Episode', kind: 'episode', summary: '', genres: [], artwork: [] };

test('Home Networks select a measured wordmark and request a density-sized image', () => {
  const targetId = '0000000000000001' + (6_850_000_000_000_000).toString(16).padStart(16, '0');
  const network = { id: targetId, targetId, name: 'Harbor TV', kind: 'collection' as const, receiptToken: '' };
  const images = { origin: 'https://ether.example', fitProxyWidth: true };
  const logo = { ...art('logo'), color: '#1ce783' };
  const square = { width: 800, height: 800, url: '/square.jpg' };
  const unknown = { width: 0, height: 0, url: '/unknown.jpg' };
  expect(entry({ ...network, artwork: [{ ...logo, sizes: [square, unknown] }] }, images, 390))
    .toMatchObject({ network: true, logo: '', accent: '#1ce783' });
  const wide = { width: 1280, height: 480, url: '/vela/v0/images/logo?w=1280' };
  expect(entry({ ...network, artwork: [{ ...logo, sizes: [square, wide] }] }, images, 390).logo)
    .toBe('https://ether.example/vela/v0/images/logo?w=640');
  const unmeasured = { ...logo, sizes: [{ ...unknown, url: '/vela/v0/images/logo?w=0' }] };
  expect(entry({ ...network, logoIsWordmark: true, artwork: [unmeasured] }, images))
    .toMatchObject({ network: true, networkLogoIsWordmark: true, logo: 'https://ether.example/vela/v0/images/logo?w=640' });
  expect(entry({ ...network, logoIsWordmark: false, brandColor: '#112233', artwork: [unmeasured] }, images))
    .toMatchObject({ networkLogoIsWordmark: false, accent: '#112233', logo: 'https://ether.example/vela/v0/images/logo?w=256' });
  expect(entry({ ...network, logoIsWordmark: false, brandColor: '#123', artwork: [{ ...unmeasured, color: undefined }] }, images))
    .toMatchObject({ networkLogoIsWordmark: false, accent: '', logo: 'https://ether.example/vela/v0/images/logo?w=256' });
});

test('On Now channel entries preserve each artwork slot and accept older artwork', () => {
  const model = entry({ id: 'entry', kind: 'channel', receiptToken: '', channel: {
    id: 'station', number: '1', name: 'Station', kind: 'tv', favorite: false,
    artwork: [art('poster'), art('backdrop', 'contain'), art('thumb', 'cover'), art('channel', 'contain')],
  } });
  expect(model).toMatchObject({
    poster: '/poster', backdrop: '/backdrop', backdropFit: 'contain', thumbnail: '/thumb', thumbnailFit: 'cover', logo: '/channel',
  });
  expect(model.posterFit).toBeUndefined();

  const explicitLogo = entry({ id: 'entry', kind: 'channel', receiptToken: '', channel: {
    id: 'station', number: '1', name: 'Station', kind: 'tv', favorite: false,
    artwork: [art('logo'), art('channel')],
  } });
  expect(explicitLogo.logo).toBe('/logo');

  const start = '2099-01-01T12:00:00Z';
  const end = '2099-01-01T12:30:00Z';
  const withCurrent = withLocale({ ...localeContext(), timeZone: 'America/New_York', formatLocale: 'en-US' }, () =>
    entry({ id: 'entry', kind: 'channel', receiptToken: '', channel: {
      id: 'station', number: '1', name: 'USA Network', kind: 'tv', favorite: false,
      artwork: [art('logo')],
      current: {
        title: 'Premier League Goal Zone',
        start,
        end,
        summary: 'Leeds United vs. Everton',
      },
    } }));
  expect(withCurrent.contextParts).toEqual([{ label: 'Premier League Goal Zone', select: '' }]);
  expect(withCurrent.facts).toBe('7:00 AM – 7:30 AM');
  expect(withCurrent.summary).toBe('Leeds United vs. Everton');

  const withEpisodeTitle = withLocale({ ...localeContext(), timeZone: 'America/New_York', formatLocale: 'en-US' }, () =>
    entry({ id: 'entry', kind: 'channel', receiptToken: '', channel: {
      id: 'station', number: '1', name: 'USA Network', kind: 'tv', favorite: false,
      artwork: [art('logo')],
      current: {
        title: 'Premier League Soccer',
        episodeTitle: 'Brighton & Hove Albion vs. Manchester United',
        start,
        end,
      },
    } }));
  expect(withEpisodeTitle.contextParts).toEqual([{ label: 'Premier League Soccer', select: '' }]);
  expect(withEpisodeTitle.facts).toBe('7:00 AM – 7:30 AM · Brighton & Hove Albion vs. Manchester United');

  const withDuplicateEpisode = withLocale({ ...localeContext(), timeZone: 'America/New_York', formatLocale: 'en-US' }, () =>
    entry({ id: 'entry', kind: 'channel', receiptToken: '', channel: {
      id: 'station', number: '1', name: 'USA Network', kind: 'tv', favorite: false,
      artwork: [art('logo')],
      current: {
        title: 'Premier League Soccer',
        episodeTitle: 'premier league soccer',
        start,
        end,
      },
    } }));
  expect(withDuplicateEpisode.facts).toBe('7:00 AM – 7:30 AM');

  const ended = entry({ id: 'entry', kind: 'channel', receiptToken: '', channel: {
    id: 'station', number: '1', name: 'USA Network', kind: 'tv', favorite: false,
    artwork: [art('logo')],
    current: {
      title: 'Old Match',
      start: '2020-01-01T12:00:00Z',
      end: '2020-01-01T12:30:00Z',
      summary: 'Already finished',
    },
  } });
  expect(ended.contextParts).toEqual([]);
  expect(ended.facts).toBe('');
  expect(ended.summary).toBe('');
});

test('a landscape fallback carries the fit of the artwork actually selected', () => {
  const thumb = art('thumb', 'contain');
  const missing = { ...art('still', 'cover'), sizes: [] };
  const model = card({ ...episode, artwork: [missing, thumb] });
  expect(model).toMatchObject({ backdrop: '/thumb', backdropFit: 'contain' });
  expect(libraryCardArtwork(model, 'landscape')).toMatchObject({ poster: '/thumb', posterFit: 'contain' });
  expect(card({ ...episode, presentation: { cardShape: 'landscape' }, artwork: [thumb] }))
    .toMatchObject({ poster: '/thumb', posterFit: 'contain' });
});

test('episode shelves keep the still fit and title pages use the backdrop fit', () => {
  const title = { ...episode, artwork: [art('backdrop', 'contain'), art('still', 'cover')] };
  expect(card(title)).toMatchObject({ backdrop: '/still', backdropFit: 'cover' });
  expect(detailModel({ title, extras: [], chapters: [], cast: [] }).title[0])
    .toMatchObject({ backdrop: '/backdrop', backdropFit: 'contain' });
});

test('a card refresh keeps the fit of the image already on screen', () => {
  const shown = card({ ...episode, artwork: [art('poster', 'contain')] });
  const fresh = card({ ...episode, artwork: [art('poster', 'cover'), art('still', 'contain')] });
  expect(freshCard(shown, fresh)).toMatchObject({
    poster: '/poster', posterFit: 'contain', backdrop: '/still', backdropFit: 'contain',
  });
});
