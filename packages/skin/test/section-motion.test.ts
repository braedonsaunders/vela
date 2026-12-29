import { expect, test } from 'bun:test';
import { sectionDirection, sectionFrames, sceneMotion, slideSection } from '../../../apps/vela/src/section-motion';
import { sectionNavigation } from '../src/section-navigation';
import { resolveDocument } from '../src/resolve';
import type { Env } from '../src/vocabulary';
import type { SkinDocument } from '@vela/protocol/skin';
import starlit from '../../protocol/fixtures/skins/starlit/document';
import gallery from '../../protocol/fixtures/skins/gallery/document';
import prism from '../../protocol/fixtures/skins/prism/document';
import ribbon from '../../protocol/fixtures/skins/ribbon/document';
import hubline from '../../protocol/fixtures/skins/hubline/document';
import broadcast from '../../protocol/fixtures/skins/broadcast/document';

function navigation(doc: SkinDocument, width: number, isTV = false) {
  const { shell } = resolveDocument(doc, width, 'en', undefined, { tv: isTV });
  // Breakpoint styles resolve against the document width, while landmark visibility reads env.width.
  const env: Pick<Env, 'width' | 'viewer' | 'flags' | 'canLive' | 'small' | 'tv' | 'isTV'> = {
    width, viewer: 'Viewer', flags: [], canLive: true, small: width < 640, tv: isTV || width >= 1600, isTV,
  };
  return sectionNavigation(shell, env as Env);
}

test('the visible rail determines the axis across breakpoints and alternative navigation landmarks', () => {
  expect(navigation(starlit, 979).axis).toBe('x');
  expect(navigation(starlit, 980)).toEqual({ axis: 'y', liveFirst: true });
  for (const doc of [gallery, prism]) {
    expect(navigation(doc, 979).axis).toBe('x');
    for (const width of [980, 1280, 1599, 1600, 1920]) expect(navigation(doc, width).axis).toBe('y');
    expect(navigation(doc, 1280, true).axis).toBe('y');
  }
  for (const doc of [ribbon, hubline]) {
    expect(navigation(doc, 1920).axis).toBe('x');
    expect(navigation(doc, 1280, true).axis).toBe('y');
  }
  expect(navigation(broadcast, 1440).axis).toBe('x');
});

test('moving down a rail brings the next page from below and moving up reverses both slides', () => {
  const axis = navigation(starlit, 1200).axis;
  for (const direction of [sectionDirection(3, 1), sectionDirection(1, 3)]) {
    expect(sectionFrames(axis, true, direction).from.transform).toEqual([{ translateY: direction === 1 ? '100%' : '-100%' }]);
    expect(sectionFrames(axis, false, direction).to.transform).toEqual([{ translateY: direction === 1 ? '-100%' : '100%' }]);
  }
  expect(sectionFrames('x', true, 1).from.transform).toEqual([{ translateX: '100%' }]);
});

test('section motion follows the destination order in either direction', () => {
  expect(sectionDirection(3, 1)).toBe(1);
  expect(sectionDirection(1, 3)).toBe(-1);
});

test('section motion treats a stable or unknown order as forward', () => {
  expect(sectionDirection(2, 2)).toBe(1);
  expect(sectionDirection(-1, -1)).toBe(1);
});

test('a retained scene returns to zero without borrowing another scene’s value', () => {
  const home = { section: 'home', current: true, visible: true, extent: 1280 };
  expect(sceneMotion({ ...home, section: 'movies', current: false, visible: false }, home, true, -1)).toEqual({ from: -1280, to: 0 });
  expect(sceneMotion(home, { ...home, extent: 800 }, true, 1)).toEqual({ from: 0, to: 0 });
  expect(sceneMotion(home, home, true, 1)).toEqual({ from: 0, to: 0 });
  expect(sceneMotion(null, home, false, 1)).toEqual({ from: 0, to: 0 });
});

test('crossing the guide changes section content in the same commit as the shell', () => {
  expect(slideSection('home:home', 'live:live', false)).toBe(false);
  expect(slideSection('live:live', 'home:home', false)).toBe(false);
  expect(slideSection('library:movies', 'live:live', false)).toBe(false);
  expect(slideSection('home:home', 'library:movies', false)).toBe(true);
  expect(slideSection('home:home', 'library:movies', true)).toBe(false);
});
