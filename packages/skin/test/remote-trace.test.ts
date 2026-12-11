import { expect, test } from 'bun:test';

test('the remote trace keeps entries off the press path and prints them with a bracketed clock line', async () => {
  const previous = process.env.EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE;
  const warn = console.warn;
  const lines: unknown[][] = [];
  process.env.EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE = '1';
  console.warn = (...args: unknown[]) => { lines.push(args); };
  try {
    const trace = await import(`../src/widgets/player/remote-trace?on=${Date.now()}`);
    trace.setRemoteTraceClock(() => 5000);
    trace.traceRemoteEntry({ src: 'js-arrival', type: 'right' });
    trace.traceRemoteEntry({ src: 'js-router', at: 12, type: 'right' });
    expect(lines).toEqual([]);
    trace.flushRemoteTrace();
    expect(lines.map(line => line[0])).toEqual(['[vela-player-remote]', '[vela-player-remote]', '[vela-player-remote]']);
    const [clock, arrival, router] = lines.map(line => JSON.parse(String(line[1])));
    expect(clock.src).toBe('js-clock');
    expect(clock.native).toBe(5000);
    expect(clock.jsBefore).toBeLessThanOrEqual(clock.jsAfter);
    expect(arrival).toMatchObject({ src: 'js-arrival', type: 'right' });
    expect(typeof arrival.at).toBe('number');
    expect(router).toEqual({ src: 'js-router', at: 12, type: 'right' });

    // A full buffer schedules its flush instead of printing inside the handler that filled it.
    lines.length = 0;
    for (let index = 0; index < 200; index += 1) trace.traceRemoteEntry({ src: 'js-arrival', index });
    expect(lines).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(lines.length).toBe(201);
  } finally {
    console.warn = warn;
    if (previous === undefined) delete process.env.EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE;
    else process.env.EXPO_PUBLIC_VELA_PLAYER_REMOTE_TRACE = previous;
  }
});

test('the remote trace keeps nothing when the flag is off', async () => {
  const warn = console.warn;
  const lines: unknown[][] = [];
  console.warn = (...args: unknown[]) => { lines.push(args); };
  try {
    const trace = await import('../src/widgets/player/remote-trace');
    expect(trace.REMOTE_TRACE).toBe(false);
    trace.traceRemoteEntry({ src: 'js-arrival', type: 'left' });
    trace.flushRemoteTrace();
    expect(lines).toEqual([]);
  } finally {
    console.warn = warn;
  }
});
