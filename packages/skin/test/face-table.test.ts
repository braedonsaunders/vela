import { expect, test } from 'bun:test';
import { FaceTable } from '../src/face-table';

const regular = { name: 'Marker-400', weight: 400, italic: false };
const bold = { name: 'Marker-700', weight: 700, italic: false };

test('a face is not named until it can be drawn with', async () => {
  const table = new FaceTable();
  let land = () => {};
  const loaded = table.add('Marker', regular, () => new Promise<void>(resolve => { land = resolve; }));
  expect(table.of('marker')).toEqual([]);
  land();
  await loaded;
  expect(table.of('MARKER')).toEqual([regular]);
  expect(table.revision).toBe(1);
});

test('a second request waits for the load under way, and a listed face is not loaded again', async () => {
  const table = new FaceTable();
  let loads = 0, land = () => {};
  const load = () => { loads++; return new Promise<void>(resolve => { land = resolve; }); };
  const first = table.add('Marker', regular, load);
  let second = false;
  const again = table.add('Marker', regular, load).then(() => { second = true; });
  await Promise.resolve();
  expect(second).toBe(false);
  land();
  await Promise.all([first, again]);
  await table.add('Marker', regular, load);
  expect(loads).toBe(1);
  expect(table.of('Marker')).toEqual([regular]);
});

test('a face that fails to load leaves its family as it was and can be asked for again', async () => {
  const table = new FaceTable();
  await table.add('Marker', regular, async () => {});
  await table.add('Marker', bold, async () => { throw new Error('offline'); });
  expect(table.of('Marker')).toEqual([regular]);
  await table.add('Marker', bold, async () => {});
  expect(table.of('Marker')).toEqual([regular, bold]);
});
