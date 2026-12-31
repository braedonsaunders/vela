import { expect, test } from 'bun:test';
import { checkRouteFocusOnEntry } from '../src/route-focus-recovery';

function fixture() {
  const checks = new Map<number, () => void>();
  const requests: boolean[] = [];
  const schedule = (delay: number, check: () => void) => {
    checks.set(delay, check);
    return () => { checks.delete(delay); };
  };
  return {
    checks,
    requests: () => requests,
    enter: (active: boolean, transitionMs: number) => checkRouteFocusOnEntry(active, transitionMs, schedule, settled => { requests.push(settled); }),
  };
}

test('inactive routes stay idle and an immediate switch checks once', () => {
  const route = fixture();
  route.enter(false, 250);
  expect(route.checks.size).toBe(0);
  route.enter(true, 0);
  expect([...route.checks.keys()]).toEqual([0]);
  route.checks.get(0)?.();
  expect(route.requests()).toEqual([true]);
});

test('an active route rechecks after an outgoing scene finishes', () => {
  const route = fixture();
  route.enter(true, 250);
  route.checks.get(0)?.();
  expect(route.requests()).toEqual([false]);
  route.checks.get(250)?.();
  expect(route.requests()).toEqual([false, true]);
});

test('leaving cancels both pending checks', () => {
  const route = fixture();
  const leave = route.enter(true, 250);
  leave?.();
  expect(route.checks.size).toBe(0);
});
