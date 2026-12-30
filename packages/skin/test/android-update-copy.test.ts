import { describe, expect, test } from 'bun:test';
import type { AndroidUpdate, AndroidUpdateState } from '@vela/core';
import { updateAction, type UpdateAction } from '../src/widgets/android-update-copy';

const update = { version: '9.9.9' } as AndroidUpdate;
const walk = (states: AndroidUpdateState[]) => {
  let shown: UpdateAction | undefined;
  return states.map(state => {
    const row = updateAction(state, shown);
    shown = row.action;
    return [row.action, row.working];
  });
};

describe('the update button', () => {
  test('stays from Update until Android asks for permission', () => {
    expect(walk([
      { phase: 'available', update }, { phase: 'verifying', update }, { phase: 'downloading', update, percent: 0 },
      { phase: 'downloading', update, percent: 80 }, { phase: 'ready', update }, { phase: 'permission', update },
    ])).toEqual([
      ['updates.update', false], ['updates.update', true], ['updates.update', true],
      ['updates.update', true], ['updates.install', false], ['updates.openSettings', false],
    ]);
  });

  test('stays while Android installs and when that is declined', () => {
    expect(walk([{ phase: 'ready', update }, { phase: 'installing', update }, { phase: 'ready', update, reason: 'install' }]))
      .toEqual([['updates.install', false], ['updates.install', true], ['updates.install', false]]);
  });

  test('stays through a check it started or stood beside', () => {
    expect(walk([{ phase: 'failed', reason: 'expired', retry: 'check', update }, { phase: 'checking' }, { phase: 'available', update }]))
      .toEqual([['ui.tryAgain', false], ['ui.tryAgain', true], ['updates.update', false]]);
  });

  test('is absent when there is nothing to update', () => {
    expect(walk([{ phase: 'idle' }, { phase: 'checking' }, { phase: 'current' }, { phase: 'failed', reason: 'network', retry: 'check' }]))
      .toEqual([[undefined, false], [undefined, true], [undefined, false], [undefined, false]]);
  });
});
