import { expect, test } from 'bun:test';
import { gameTitle, mockGameLaunch, mockGameResource, resetMockGames } from '../games';

test('the Games runtime can be read after its first preparation fails', async () => {
  const origin = 'http://localhost:42573';
  const previous = process.env.VELA_MOCK_GAMES_RUNTIME;
  const fetchRuntime = globalThis.fetch;
  let downloads = 0;
  try {
    delete process.env.VELA_MOCK_GAMES_RUNTIME;
    globalThis.fetch = Object.assign(async () => {
      downloads++;
      return new Response(null, { status: 503 });
    }, fetchRuntime);
    const { playerUrl } = await mockGameLaunch(origin, 'viewer', origin, gameTitle.id).json();
    const request = () => new Request(new URL('../data/loader.js', playerUrl));
    await expect(mockGameResource(request(), origin)).rejects.toThrow('Could not fetch pinned EmulatorJS');

    await expect(mockGameResource(request(), origin)).rejects.toThrow('Could not fetch pinned EmulatorJS');
    expect(downloads).toBe(2);
  } finally {
    globalThis.fetch = fetchRuntime;
    if (previous === undefined) delete process.env.VELA_MOCK_GAMES_RUNTIME;
    else process.env.VELA_MOCK_GAMES_RUNTIME = previous;
    resetMockGames();
  }
});
