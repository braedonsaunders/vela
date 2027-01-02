import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const compiler = Bun.which('swiftc');

(compiler ? test : test.skip)('Apple TV scrub follows display time and stays in the seekable window', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-apple-scrub-'));
  try {
    const source = join(import.meta.dir, '../ios/ScrubTravel.swift');
    const probe = join(scratch, 'main.swift');
    await Bun.write(probe, `
let first = scrubTravel(position: 50, start: 0, end: 100, step: -10, held: 0.2, elapsed: 1.0 / 60)
let second = scrubTravel(position: first, start: 0, end: 100, step: -10, held: 0.2, elapsed: 1.0 / 60)
precondition(abs(first - 49.7) < 0.000001 && abs(second - 49.4) < 0.000001)
precondition(scrubTravel(position: 0.1, start: 0, end: 100, step: -10, held: 1, elapsed: 1) == 0)
precondition(scrubTravel(position: 99.9, start: 0, end: 100, step: 10, held: 1, elapsed: 1) == 100)
precondition(abs(scrubTravel(position: 50, start: 0, end: 100, step: 10, held: 1, elapsed: 1) - 50.72) < 0.000001)
precondition(scrubTravel(position: 50, start: 0, end: 100, step: 10, held: 0.2, elapsed: -1) == 50)
// A slow click is still one step; a hold runs.
precondition(!remoteHoldRuns(0) && !remoteHoldRuns(0.16) && !remoteHoldRuns(0.4))
precondition(remoteHoldRuns(0.5) && remoteHoldRuns(2))
// A channel: a run to the oldest moment never takes the picture there by itself.
var lost = ScrubChoice()
lost.step()
precondition(lost.release() == .commit && lost.reason == "timeline")
precondition(!lost.run(to: 50, start: 0, live: true) && lost.release() == .commit && lost.reason == "timeline-hold")
precondition(lost.leave(holding: true) == .cancel && lost.leave(holding: false) == .commit)
precondition(lost.run(to: 0, start: 0, live: true) && lost.fleeting)
precondition(lost.release() == .wait && lost.leave(holding: false) == .cancel && lost.leave(holding: true) == .cancel)
precondition(lost.select() == .commit && lost.reason == "timeline-select")
var film = ScrubChoice()
precondition(!film.run(to: 0, start: 0, live: false) && film.release() == .commit)
// Select twice on a thumb that was not moved leaves the picture where it is.
var grabbed = ScrubChoice()
grabbed.grab()
precondition(grabbed.select() == .cancel)
grabbed.step()
precondition(grabbed.select() == .commit && !grabbed.fleeting)
precondition(grabbed.run(to: 0, start: 0, live: true) && !grabbed.fleeting)
`);
    const executable = join(scratch, 'scrub');
    const compile = Bun.spawn([compiler!, source, probe, '-o', executable], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const run = Bun.spawn([executable], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
