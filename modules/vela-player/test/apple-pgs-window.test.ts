import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

(process.platform === 'darwin' ? test : test.skip)('Apple preserves DVD decoding and packages broker PGS on the media clock', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-apple-pgs-'));
  try {
    const probe = join(scratch, 'probe');
    const compile = Bun.spawn(['xcrun', 'swiftc', '-module-cache-path', join(scratch, 'modules'),
      join(import.meta.dir, '../ios/PgsPlaybackWindow.swift'),
      join(import.meta.dir, 'fixtures/pgs-playback-window.swift'), '-o', probe], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const picture = Buffer.from([0x16, 0, 11, 7, 128, 4, 56, 0, 0, 1, 0x80, 0, 0, 0, 0x80, 0, 0]);
    const input = JSON.stringify({
      sessionId: 'one', sourceGeneration: 2, trackId: '7', startMs: 60_000, endMs: 120_000,
      displays: [{ titleMs: 93_000, segments: picture.toString('base64') }, { titleMs: 97_000, segments: '' }],
    });
    const run = Bun.spawn([probe], { stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe' });
    const summary = await new Response(run.stdout).json() as {
      subtitleFormats: string[]; imageSubtitleWindowFormats: string[]; sup: string;
    };
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
    expect(summary.subtitleFormats).toEqual(expect.arrayContaining(['pgs', 'dvdsub', 'dvbsub']));
    expect(summary.imageSubtitleWindowFormats).toEqual(['pgs']);
    const sup = Buffer.from(summary.sup, 'base64');
    const packets: Array<[number, number]> = [];
    for (let at = 0; at < sup.length; at += 13 + sup.readUInt16BE(at + 11)) {
      expect(sup.toString('ascii', at, at + 2)).toBe('PG');
      packets.push([sup.readUInt32BE(at + 2) / 90, sup[at + 10]!]);
    }
    expect(packets.slice(0, 4)).toEqual([[41_000, 0x16], [41_000, 0x80], [45_000, 0x16], [45_000, 0x80]]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
