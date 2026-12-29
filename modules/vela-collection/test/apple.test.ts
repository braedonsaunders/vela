import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const compiler = process.platform === 'darwin' ? Bun.which('swiftc') : null;

async function runTravelProbe(code: string) {
  const scratch = await mkdtemp(join(tmpdir(), 'vela-apple-collection-'));
  try {
    const source = join(import.meta.dir, '../ios/CollectionTravel.swift');
    const probe = join(scratch, 'main.swift');
    await Bun.write(probe, code);
    const executable = join(scratch, 'range');
    const transfer = join(import.meta.dir, '../ios/CollectionPosterTransfer.swift');
    const compile = Bun.spawn([compiler!, source, transfer, probe, '-o', executable], { stderr: 'pipe' });
    expect(await compile.exited, await new Response(compile.stderr).text()).toBe(0);
    const run = Bun.spawn([executable], { stderr: 'pipe' });
    expect(await run.exited, await new Response(run.stderr).text()).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

(compiler ? test : test.skip)('Apple Movies warms complete poster rows in the fling direction and caps the horizon', async () => {
  await runTravelProbe(`
precondition(collectionPosterRange(first: 24, end: 38, columns: 6, total: 20163, lead: 42) == 42..<84)
precondition(collectionPosterRange(first: 100, end: 114, columns: 6, total: 20163, lead: -72) == 48..<96)
precondition(collectionPosterRange(first: 24, end: 38, columns: 6, total: 45, lead: 42) == 42..<45)
precondition(collectionPosterRange(first: 0, end: 12, columns: 6, total: 45, lead: -18).isEmpty)
precondition(collectionPosterRange(first: 0, end: 12, columns: 6, total: 45, lead: 0) == 12..<30)
`);
}, 120_000);

(compiler ? test : test.skip)('Apple catalogue looks ahead and slows before the painted edge', async () => {
  await runTravelProbe(`
precondition(collectionRangeLead(distance: 20, pitch: 100, cardsPerStep: 6, elapsed: 0.02) == 19)
precondition(collectionRangeLead(distance: -20, pitch: 100, cardsPerStep: 6, elapsed: 0.02) == -19)
precondition(collectionRangeLead(distance: 10, pitch: 100, cardsPerStep: 6, elapsed: 0.01) == 19)
precondition(collectionRangeLead(distance: 1000, pitch: 100, cardsPerStep: 6, elapsed: 0.01) == 72)
precondition(collectionRangeLead(distance: 0, pitch: 100, cardsPerStep: 6, elapsed: 0) == 0)
precondition(collectionGlideOffset(from: 100, through: 600, at: 1000, elapsed: 0.02) == 120)
precondition(collectionGlideOffset(from: 100, through: 275, at: 1000, elapsed: 0.02) == 110)
precondition(collectionGlideOffset(from: 100, through: 100, at: 1000, elapsed: 0.02) == 100)
precondition(collectionGlideOffset(from: 100, through: 100.5, at: 1000, elapsed: 0.02) == 100.5)

var hold = BrowseHoldClock(start: 1)
precondition(hold.tick(at: 0.99) == nil)
precondition(abs(hold.tick(at: 1.02)!.elapsed - 0.02) < 0.0001)
precondition(hold.tick(at: 1.10)!.elapsed == 0.04)
hold.end(at: 1.10)
precondition(abs(hold.tick(at: 1.16)!.elapsed - 0.02) < 0.0001)
hold.end(at: 1.17)
let stopped = hold.tick(at: 1.23)!
precondition(stopped.ended && stopped.elapsed == 0)
`);
}, 120_000);

(compiler ? test : test.skip)('Apple Home restores the outlined card at a stalled shelf and handles a clipped viewport', async () => {
  await runTravelProbe(`
import CoreGraphics

let viewport = CGRect(x: 0, y: 100, width: 500, height: 260)
let outlined = CGRect(x: 25, y: 105, width: 100, height: 125)
let center = CGRect(x: 25, y: 175, width: 100, height: 125)
let clipped = CGRect(x: 25, y: 75, width: 100, height: 310)

var parked = BrowseFocusChoice<String>()
parked.consider("outlined", frame: outlined, in: viewport, distance: 65)
parked.consider("center", frame: center, in: viewport, distance: 10)
parked.consider("clipped", frame: clipped, in: viewport, distance: 0)
precondition(parked.target == "center")
// Arrow release, Menu and Select all use the handoff for the outline currently on screen.
precondition(parked.handoff(outlined: "outlined", frame: outlined, in: viewport) == "outlined")
precondition(parked.handoff(outlined: "outlined", frame: nil, in: viewport) == "center")

var short = BrowseFocusChoice<String>()
short.consider("tall", frame: clipped, in: viewport, distance: 0)
precondition(short.handoff(outlined: nil, frame: nil, in: viewport) == "tall")
precondition(short.handoff(outlined: "tall", frame: clipped, in: viewport) == "tall")
precondition(BrowseFocusChoice<String>().handoff(outlined: "old",
    frame: CGRect(x: 25, y: -50, width: 100, height: 100), in: viewport) == nil)

let underHeader = homeGlideVisibleBounds(viewport, coveredFromTop: 74)
let hidden = CGRect(x: 25, y: 105, width: 100, height: 65)
precondition(HomeGlideVisibility(frame: outlined, in: underHeader) == .partial)
precondition(parked.handoff(outlined: "obscured", frame: hidden, in: underHeader) == "center")
precondition(homeGlideVisibleBounds(viewport, coveredFromTop: 300).isNull)
`);
}, 120_000);

(compiler ? test : test.skip)('Apple poster preview is small and can never erase better art on upgrade or failure', async () => {
  await runTravelProbe(`
let portrait = collectionPreviewSize(width: 400, height: 600)!
precondition(portrait.width == 64 && portrait.height == 96)
let landscape = collectionPreviewSize(width: 400, height: 200)!
precondition(landscape.width == 96 && landscape.height == 48)
precondition(collectionPreviewSize(width: 64, height: 96) == nil)
precondition(collectionPreviewSize(width: 0, height: 900) == nil)

var art = CollectionArtworkProgress(pending: [1, 2, 3], cached: [1: "cached small", 4: "cached full"])
precondition(!art.settled && art.images[1] == "cached small" && art.images[4] == "cached full")
precondition(art.preview("small", for: 2))
art.finish("full", for: 2)
precondition(!art.preview("late small", for: 2) && art.images[2] == "full")
art.finish(nil, for: 1)
precondition(art.images[1] == "cached small" && !art.settled)
art.finish(nil, for: 3)
precondition(art.settled && !art.preview("late small", for: 3))
`);
}, 120_000);

(compiler ? test : test.skip)('Apple poster preview shrinks the proxy request and preserves opaque query values', async () => {
  await runTravelProbe(`
let proxy = "https://mock/vela/v0/images/key?w=720&key=a%2Fb#poster"
precondition(collectionPreviewURI(proxy, width: 64) == "https://mock/vela/v0/images/key?w=64&key=a%2Fb#poster")
let lab = "http://mock/vela/v0/artwork/item?kind=poster&width=480"
precondition(collectionPreviewURI(lab, width: 64) == "http://mock/vela/v0/artwork/item?kind=poster&width=64")
precondition(collectionPreviewURI(proxy, width: 900) == proxy)
let ambiguous = "https://mock/vela/v0/images/key?w=480&w=720"
precondition(collectionPreviewURI(ambiguous, width: 64) == ambiguous)
let external = "https://example.com/artwork.jpg?width=480"
precondition(collectionPreviewURI(external, width: 64) == external)
`);
}, 120_000);


(compiler ? test : test.skip)('Apple keeps one poster transfer through a moving preview and settled full decode', async () => {
  await runTravelProbe(`
let shared = CollectionPosterTransfers<String, String>(dispose: { $0() })
var transferCount = 0
var shown: [String] = []
var canceled = 0
var complete: ((String?) -> Void)?
func start(_ deliver: @escaping (String?) -> Void) -> (() -> Void)? {
    transferCount += 1
    complete = deliver
    return { canceled += 1 }
}
let url = "https://art.example/one"
var warm: CollectionPosterTransfers<String, String>.Lease? =
    shared.acquire(url, receive: { _ in }, start: start)
var visible: CollectionPosterTransfers<String, String>.Lease? =
    shared.acquire(url, receive: { if let file = $0 { shown.append(file + ":96") } }, start: start)
warm = nil
precondition(transferCount == 1 && shown.isEmpty && canceled == 0)
complete?("body")
precondition(shown == ["body:96"])
let full = shared.acquire(url, receive: { if let file = $0 { shown.append(file + ":600") } }, start: start)
precondition(transferCount == 1 && shown == ["body:96", "body:600"])
visible = nil
withExtendedLifetime(full) {}
precondition(canceled == 0)

var abandoned: CollectionPosterTransfers<String, String>.Lease? =
    shared.acquire("other", receive: { _ in }, start: start)
withExtendedLifetime(abandoned) {}
abandoned = nil
precondition(canceled == 1)
`);
}, 120_000);
