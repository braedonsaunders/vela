import { expect, test } from 'bun:test';
import { sectionBodyGuide, sectionBodyGuideKey, sectionGuideAcceptsFocus } from '../src/section-focus-guides';

const scenes = ['home:home', 'library:movies', 'live:live', 'library:shows'];

test('the active scene is the only Down destination after repeated section switches', () => {
  for (const activeKey of scenes) {
    const facts = { focused: true, activeKey };
    expect(sectionBodyGuideKey(scenes, facts)).toBe(activeKey);
    for (const sceneKey of scenes) {
      expect(sectionGuideAcceptsFocus(sceneKey, facts)).toBe(sceneKey === activeKey);
    }
  }
});

test('an inactive retained scene is never a destination, even when its guide is registered', () => {
  const guides = new Map(scenes.map(key => [key, `guide:${key}`]));
  const facts = { focused: true, activeKey: 'live:live' };
  expect(sectionBodyGuide(guides, facts)).toBe('guide:live:live');
  // Every other retained guide stays registered (its own focus history), but none is returned.
  expect(sectionBodyGuideKey([...guides.keys()], { focused: true, activeKey: 'library:movies' })).toBe('library:movies');
});

test('the outgoing scene does not accept focus while it is still visible', () => {
  const facts = { focused: true, activeKey: 'library:shows', outgoingKey: 'home:home' };
  expect(sectionGuideAcceptsFocus('home:home', facts)).toBe(false);
  expect(sectionGuideAcceptsFocus('library:shows', facts)).toBe(true);
  expect(sectionBodyGuideKey(scenes, facts)).toBe('library:shows');
  // An outgoing key can never be the active destination at the same time.
  expect(sectionBodyGuideKey(scenes, { focused: true, activeKey: 'home:home', outgoingKey: 'home:home' })).toBeUndefined();
});

test('no scene is a destination while the sections page is not focused', () => {
  const guides = new Map(scenes.map(key => [key, `guide:${key}`]));
  expect(sectionBodyGuide(guides, { focused: false, activeKey: 'home:home' })).toBeUndefined();
  for (const sceneKey of scenes) {
    expect(sectionGuideAcceptsFocus(sceneKey, { focused: false, activeKey: sceneKey })).toBe(false);
  }
});

test('a not-yet-mounted active scene has no destination until its guide registers', () => {
  const guides = new Map([['home:home', 'guide:home:home']]);
  expect(sectionBodyGuide(guides, { focused: true, activeKey: 'library:movies' })).toBeUndefined();
  guides.set('library:movies', 'guide:library:movies');
  expect(sectionBodyGuide(guides, { focused: true, activeKey: 'library:movies' })).toBe('guide:library:movies');
  // Removing the active guide (scene trimmed) leaves no stale destination behind.
  guides.delete('library:movies');
  expect(sectionBodyGuide(guides, { focused: true, activeKey: 'library:movies' })).toBeUndefined();
});

test('returning to a visited section selects that section guide again, preserving its history slot', () => {
  const guides = new Map(scenes.map(key => [key, { key }]));
  const visit = (activeKey: string) => sectionBodyGuide(guides, { focused: true, activeKey });
  expect(visit('home:home')).toBe(guides.get('home:home'));
  expect(visit('library:movies')).toBe(guides.get('library:movies'));
  expect(visit('live:live')).toBe(guides.get('live:live'));
  // The same guide object comes back, so its remembered focus target is the section's own.
  expect(visit('home:home')).toBe(guides.get('home:home'));
  expect(visit('library:movies')).toBe(guides.get('library:movies'));
});
