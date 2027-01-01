import { expect, test } from 'bun:test';
import { OutputPace } from '../web/engine/output-pace';

test('a playing output never carries pure silence, and an idle one is let go', () => {
  const sounding: { offset: { value: number } }[] = [];
  const context = {
    destination: {},
    createConstantSource() {
      const node = {
        offset: { value: 1 }, connect() {},
        start() { sounding.push(node); },
        stop() { sounding.splice(sounding.indexOf(node), 1); },
        disconnect() {},
      };
      return node;
    },
  } as unknown as AudioContext;
  const pace = new OutputPace(context);
  pace.set(true);
  pace.set(true);
  expect(sounding).toHaveLength(1);
  // Not zero as the output's own 32-bit samples, and far below the last bit of 24-bit sound.
  const [sample] = new Float32Array([sounding[0]!.offset.value]);
  expect(sample).toBeGreaterThan(0);
  expect(sample!).toBeLessThan(2 ** -23);
  pace.set(false);
  pace.set(false);
  expect(sounding).toHaveLength(0);
  pace.set(true);
  expect(sounding).toHaveLength(1);
});
