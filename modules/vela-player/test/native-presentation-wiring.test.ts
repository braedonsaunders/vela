import { expect, test } from 'bun:test';

test.each([
  ['ios/PlaybackSession.swift', 'private func applyPlan(', 'func stop()', 'state = PlayerState()'],
  ['android/src/main/java/app/ether/vela/player/PlayerController.kt', 'fun setPlan(', 'private fun stop()', 'state = PlayerState()'],
])('%s clears the outgoing state before adopting a preparing session', async (file, adoption, stop, reset) => {
  const source = await Bun.file(new URL(`../${file}`, import.meta.url)).text();
  expect(source.slice(source.indexOf(adoption), source.indexOf('plan = next', source.indexOf(adoption)))).toContain('stop()');
  const teardown = source.slice(source.indexOf(stop));
  expect(teardown.indexOf(reset)).toBeGreaterThanOrEqual(0);
  expect(teardown.indexOf(reset)).toBeLessThan(teardown.indexOf('return'));
});

test('a reused Apple engine cannot establish video evidence by polling the previous load', async () => {
  const source = await Bun.file(new URL('../ios/PlaybackClient.swift', import.meta.url)).text();
  expect(source.slice(source.indexOf('private func reportVideoFrame('), source.indexOf('private func startPresentationTimer'))).not.toContain('engine.hasFirstFrameReadyForDisplay');
});

test('Vega file preroll must reach the requested resume position before reporting a frame', async () => {
  const source = await Bun.file(new URL('../src/vega/view.tsx', import.meta.url)).text();
  const noteFrame = source.slice(source.indexOf('function noteFrame('), source.indexOf('let inputSound'));
  expect(noteFrame).toContain('!ready');
  expect(noteFrame).toContain('seekTarget');
});
