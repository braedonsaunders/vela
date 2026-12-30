import { expect, test } from 'bun:test';
import { retainedImage } from '../src/retained-image';

test('hide, show and hide again keep the painted image usable until removal', async () => {
  let releases = 0;
  let loads = 0;
  const image = { release: () => { releases++; } };
  const owner = retainedImage(async () => { loads++; return image; });
  const painted: unknown[] = [];
  const show = () => owner.connect(value => { painted.push(value); });
  const hide = show();
  await Promise.resolve();
  hide();
  show()();
  expect(painted).toEqual([image, image]);
  expect(loads).toBe(1);
  expect(releases).toBe(0);
  owner.dispose();
  owner.dispose();
  await Promise.resolve();
  expect(releases).toBe(1);
});

test('a hidden load can paint on return, but a load after removal releases itself', async () => {
  for (const removed of [false, true]) {
    let releases = 0;
    const image = { release: () => { releases++; } };
    const pending = Promise.withResolvers<typeof image>();
    const owner = retainedImage(() => pending.promise);
    const painted: unknown[] = [];
    const show = () => owner.connect(value => { painted.push(value); });
    show()();
    if (removed) owner.dispose();
    pending.resolve(image);
    await Promise.resolve();
    expect(painted).toEqual([]);
    expect(releases).toBe(removed ? 1 : 0);
    if (!removed) {
      show()();
      expect(painted).toEqual([image]);
      owner.dispose();
      await Promise.resolve();
      expect(releases).toBe(1);
    }
  }
});
