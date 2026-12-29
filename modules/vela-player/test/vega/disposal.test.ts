import { expect, test } from 'bun:test';
import { trackVegaDisposal, vegaDisposalOf } from '../../src/vega/disposal';

test('moving a live session to another view waits for the SDK teardown for that session', async () => {
  const watch = Promise.withResolvers<void>();
  const preview = Promise.withResolvers<void>();
  trackVegaDisposal('live-a', watch.promise);
  trackVegaDisposal('live-a', preview.promise);
  expect(vegaDisposalOf('live-b')).toBeUndefined();
  let released = false;
  const pending = vegaDisposalOf('live-a')!.then(() => { released = true; });
  watch.resolve();
  await Promise.resolve();
  expect(released).toBe(false);
  preview.resolve();
  await pending;
  expect(vegaDisposalOf('live-a')).toBeUndefined();
});
