import { expect, test } from 'bun:test';
import { VelaError } from '@vela/core';
import { clientLaunchFailure, clientLaunchRetryDelay } from '../src/interactive/launch-failure';

test('a structured launch refusal gives the viewer the available reason', () => {
  const refusal = new VelaError({
    class: 'source', code: 'asset_unavailable', message: 'The selected file could not be read. Choose another source.',
    retry: { allowed: false },
  }, 422);
  expect(clientLaunchFailure(refusal)).toBe('The selected file could not be read. Choose another source.');
});

test('a preparing launch honors Retry-After and stops retrying outside its budget', () => {
  const now = Date.UTC(2026, 11, 3, 20);
  const preparing = (header: string | null, status = 503) => new VelaError({
    class: 'transient', code: 'preparing', message: 'Preparing', retry: { allowed: true, afterSeconds: 3 },
  }, status, header);
  expect(clientLaunchRetryDelay(preparing('18'), 0, now)).toBe(18_000);
  expect(clientLaunchRetryDelay(preparing(new Date(now + 7_000).toUTCString()), 0, now)).toBe(7000);
  expect(clientLaunchRetryDelay(preparing(null), 0, now)).toBe(3000);
  expect(clientLaunchRetryDelay(preparing('61'), 0, now)).toBeUndefined();
  expect(clientLaunchRetryDelay(preparing('1'), 30, now)).toBeUndefined();
  expect(clientLaunchRetryDelay(preparing('1', 409), 0, now)).toBeUndefined();
});

test('preparing and transport failures tell the viewer how to retry', () => {
  const preparing = new VelaError({
    class: 'transient', code: 'preparing', message: 'Preparing',
    retry: { allowed: true },
  }, 503);
  expect(clientLaunchFailure(preparing)).toContain('still preparing');
  expect(clientLaunchFailure(new TypeError('Failed to fetch'))).toContain('Check the connection and try again');
});
