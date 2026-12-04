import { expect, test } from 'bun:test';
import { commandDelivery } from '../src/embed/command-delivery';
import { nativeClientLaunchBridge } from '../src/embed/native-bridge';

test('updating a companion bundle cannot deliver the same Reset command again', () => {
  const deliver = commandDelivery();
  expect(deliver('session-a', '1')).toBe(true);
  expect(deliver('session-a', '1')).toBe(false);
  expect(deliver('session-a', '2')).toBe(true);
  expect(deliver('session-b', '2')).toBe(true);
  expect(deliver('session-b', '2')).toBe(false);
});

test.each(['android', 'ios'])('native %s relays a menu request with its nonce and checks the message source', platform => {
  const delivered: string[] = [];
  let receive: (event: { source: unknown; data: unknown }) => void = () => {};
  const transport = { postMessage: (raw: string) => delivered.push(raw) };
  const player = {
    ...(platform === 'android' ? { VelaEmbed: transport } : { webkit: { messageHandlers: { velaEmbed: transport } } }),
    addEventListener(name: string, listen: typeof receive) { if (name === 'message') receive = listen; },
  };
  new Function('window', nativeClientLaunchBridge)(player);
  const menu = JSON.stringify({ protocol: 'ether.clientLaunch', version: 1, type: 'menu', nonce: 'session-nonce' });
  receive({ source: {}, data: menu });
  receive({ source: player, data: JSON.stringify({ ...JSON.parse(menu), type: 'unknown' }) });
  receive({ source: player, data: menu });
  expect(delivered).toEqual([menu]);
});
