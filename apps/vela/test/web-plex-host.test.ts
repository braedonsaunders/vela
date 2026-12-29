import { expect, test } from 'bun:test';
import { webPlexForeground } from '../src/data/web-app-host';

test('only ten-foot web hosts without an approval window resume Plex polling on visibility', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const plain = { tvFocus: 'none' as const, tvKeyboard: false };
  const tenFoot = { ...plain, tvFormFactor: true };
  const guided = { ...plain, tvFocus: 'guided' as const };
  expect(webPlexForeground(undefined, page)).toBeUndefined();
  expect(webPlexForeground({ externalAuthPopup: false, tv: plain }, page)).toBeUndefined();
  expect(webPlexForeground({ externalAuthPopup: true, tv: tenFoot }, page)).toBeUndefined();
  expect(webPlexForeground({ externalAuthPopup: false, tv: guided }, page)).toBeDefined();

  let polls = 0;
  const subscribe = webPlexForeground({ externalAuthPopup: false, tv: tenFoot }, page)!;
  const remove = subscribe(() => { polls++; });
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(polls).toBe(0);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(polls).toBe(1);
  remove();
  page.dispatchEvent(new Event('visibilitychange'));
  expect(polls).toBe(1);
});
