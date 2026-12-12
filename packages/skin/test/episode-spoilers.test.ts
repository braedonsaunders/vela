import { expect, test } from 'bun:test';
import { card, storedPlayerSettings } from '@vela/core';
import { episodeSpoilerCard, playbackSuccessorSpoilerCard } from '../src/episode-spoilers';
import { accessor, type Env } from '../src/vocabulary';

const choices = { hideEpisodeStills: true, hideEpisodeSummaries: true, hideEpisodeNames: true };
const episode = {
  ...card({ id: 'e3', kind: 'episode', episodeNumber: 3, name: 'Pressure Drop', summary: '', genres: [], artwork: [] }, '', undefined, 800),
  summary: 'A surprise in the control room.',
  poster: '/poster', backdrop: '/backdrop', thumbnail: '/still', logo: '/logo',
};

test('spoiler choices default off and older or malformed settings keep that default', () => {
  for (const value of [null, { autoplayNext: true }, { episodeSpoilers: { hideEpisodeStills: 'true' } }]) {
    expect(storedPlayerSettings(value).episodeSpoilers).toEqual({
      hideEpisodeStills: false, hideEpisodeSummaries: false, hideEpisodeNames: false,
    });
  }
  expect(storedPlayerSettings({ episodeSpoilers: choices }).episodeSpoilers).toEqual(choices);
});

test('each spoiler choice filters its own display fields', () => {
  const defaults = storedPlayerSettings(null).episodeSpoilers;
  expect(episodeSpoilerCard(episode, defaults)).toBe(episode);
  expect(episodeSpoilerCard(episode, { ...defaults, hideEpisodeNames: true })).toEqual({ ...episode, name: 'Episode 3' });
  expect(episodeSpoilerCard(episode, { ...defaults, hideEpisodeSummaries: true })).toEqual({ ...episode, summary: '' });
  expect(episodeSpoilerCard(episode, { ...defaults, hideEpisodeStills: true })).toEqual({
    ...episode, poster: '', backdrop: '', thumbnail: '', logo: '', accent: '',
  });
});

test('played and in-progress episodes, and other title kinds, retain their original metadata', () => {
  for (const item of [{ ...episode, played: true }, { ...episode, progressSeconds: 1 }, { ...episode, kind: 'movie' }]) {
    expect(episodeSpoilerCard(item, choices)).toBe(item);
  }
});

test('a card caption hides an unwatched episode name, and a season label still wins (#125)', () => {
  const env = { episodeSpoilers: choices } as Env;
  expect(accessor('card.name')!({ index: 0, card: episode } as never, env)).toBe('Episode 3');
  expect(accessor('card.name')!({ index: 0, card: { ...episode, played: true } } as never, env)).toBe('Pressure Drop');
  expect(accessor('card.name')!({ index: 0, card: episode, seasonLabel: 'Season 1' } as never, env)).toBe('Season 1');
});

test('the hero pager announces the same episode name as the hero', () => {
  const env = { home: { hero: [episode] }, episodeSpoilers: choices } as Env;
  const ctx = { index: 0, hero: episode, heroAct: { reasonLabel: 'Next episode' } } as never;
  expect(accessor('hero.name')!(ctx, env)).toBe('Episode 3');
  expect(accessor('hero.slideLabel')!(ctx, env)).toBe('Slide 1 of 1: Episode 3 (Next episode)');
});

test('a film is masked in Up Next until it has its own playback progress', () => {
  const film = { ...episode, kind: 'movie' };
  expect(playbackSuccessorSpoilerCard(film, choices)).toEqual({
    ...film, name: 'Film', summary: '', poster: '', backdrop: '', thumbnail: '', logo: '', accent: '',
  });
  for (const item of [{ ...film, played: true }, { ...film, progressSeconds: 12 }]) {
    expect(playbackSuccessorSpoilerCard(item, choices)).toBe(item);
  }
  expect(playbackSuccessorSpoilerCard(episode, choices)).toEqual(episodeSpoilerCard(episode, choices));
});
