import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const swift = process.platform === 'darwin' ? Bun.which('swiftc') : null;

(swift ? test : test.skip)('Apple guide menus wait for layout, show All channels at zero and reveal a distant selected group', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-list-reveal-'));
  try {
    const probe = join(scratch, 'main.swift');
    const executable = join(scratch, 'reveal');
    await Bun.write(probe, `
import CoreGraphics

let first = CGRect(x: 0, y: 0, width: 300, height: 66)
let distant = first.offsetBy(dx: 0, dy: 66 * 37)
let last = first.offsetBy(dx: 0, dy: 66 * 99)
let content: CGFloat = 6600
precondition(listRevealOffset(row: first, viewportHeight: 0, contentHeight: content) == nil)
for height: CGFloat in [396, 660] {
    precondition(listRevealOffset(row: first, viewportHeight: height, contentHeight: content) == 0)
    precondition(listRevealOffset(row: first, viewportHeight: height, contentHeight: 66) == 0)
    let y = listRevealOffset(row: distant, viewportHeight: height, contentHeight: content)!
    precondition(y <= distant.minY && distant.maxY <= y + height)
    precondition(listRevealOffset(row: last, viewportHeight: height, contentHeight: content) == content - height)
}
`);
    const compile = Bun.spawn([swift!, join(import.meta.dir, '../ios/ListReveal.swift'), probe, '-o', executable], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    expect(await Bun.spawn([executable]).exited).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}, 120_000);
