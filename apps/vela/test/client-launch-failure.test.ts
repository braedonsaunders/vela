import { expect, test } from 'bun:test';
import { VelaError } from '@vela/core';
import { clientLaunchFailure } from '../src/interactive/launch-failure';

test('a structured launch refusal gives the viewer the available reason', () => {
  const refusal = new VelaError({
    class: 'source', code: 'asset_unavailable', message: 'The selected file could not be read. Choose another source.',
    retry: { allowed: false },
  }, 422);
  expect(clientLaunchFailure(refusal)).toBe('The selected file could not be read. Choose another source.');
});

test('preparing and transport failures tell the viewer how to retry', () => {
  const preparing = new VelaError({
    class: 'transient', code: 'preparing', message: 'Preparing',
    retry: { allowed: true },
  }, 503);
  expect(clientLaunchFailure(preparing)).toContain('still preparing');
  expect(clientLaunchFailure(new TypeError('Failed to fetch'))).toContain('Check the connection and try again');
});
