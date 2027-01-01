import { expect, test } from 'bun:test';
import { GUIDE_NAME_REST, guideNameLines, guideNameTravel, restingGuideName } from '../src/widgets/guide/name-motion';

test('guide name moves only when it overflows a positive caption width', () => {
  expect(guideNameTravel(100, 101)).toBeUndefined();
  expect(guideNameTravel(100, 100)).toBeUndefined();
  expect(guideNameTravel(100, 0)).toBeUndefined();
  expect(guideNameTravel(101, 100)).toEqual({ distance: 1, duration: 750 });
  expect(guideNameTravel(196, 100)).toEqual({ distance: 96, duration: 3000 });
  expect(GUIDE_NAME_REST).toBe(1000);
});

test('guide name waits for permitted motion and resting input', () => {
  expect(restingGuideName('hover', 'focus', false, false, false)).toBeUndefined();
  expect(restingGuideName('hover', 'focus', true, true, false)).toBeUndefined();
  expect(restingGuideName('hover', 'focus', true, false, true)).toBeUndefined();
  expect(restingGuideName('hover', 'focus', true, false, false)).toBe('hover');
});

test('guide name has one candidate when pointer and focus disagree', () => {
  expect(restingGuideName('a', 'b', true, false, false)).toBe('a');
  expect(restingGuideName('c', 'b', true, false, false)).toBe('c');
  expect(restingGuideName(undefined, 'b', true, false, false)).toBe('b');
  expect(restingGuideName(undefined, undefined, true, false, false)).toBeUndefined();
});

test('guide name replacement cancels the earlier caption timer', async () => {
  const { WebGuideNameMotion } = await import('../src/widgets/guide/web/name-motion');
  const queued = new Map<number, () => void>();
  let next = 0;
  const root = { ownerDocument: { defaultView: {
    setTimeout(run: () => void) { queued.set(++next, run); return next; },
    clearTimeout(id: number) { queued.delete(id); },
  } } } as unknown as HTMLElement;
  const motion = new WebGuideNameMotion(root);
  const started: string[] = [];
  motion.rest('first', () => { started.push('first'); return undefined; });
  motion.rest('first', () => { throw new Error('the same candidate should keep its deadline'); });
  expect([...queued.keys()]).toEqual([1]);
  motion.rest('second', () => { started.push('second'); return undefined; });
  expect([...queued.keys()]).toEqual([2]);
  const run = queued.get(2)!;
  queued.delete(2);
  run();
  expect(started).toEqual(['second']);
  motion.rest('first', () => { started.push('first'); return undefined; });
  motion.stop();
  expect(queued.size).toBe(0);
});

test('guide name glides only if the two-line rail block truncates', () => {
  const measure = (value: string) => value.length;
  expect(guideNameLines('BBC', 8, measure)).toEqual({ first: 'BBC', second: '', overflow: false });
  expect(guideNameLines('BBC News International', 13, measure)).toEqual({
    first: 'BBC News', second: 'International', overflow: false,
  });
  expect(guideNameLines('BBC News International HD', 13, measure).overflow).toBe(true);
  expect(guideNameLines('ABCDEFGHIJKLMNOP', 8, measure)).toEqual({
    first: 'ABCDEFGHIJKLMNOP', second: '', overflow: true,
  });
  expect(guideNameLines('Coastal Living', 6, measure)).toEqual({ first: 'Coastal', second: 'Living', overflow: true });
});
