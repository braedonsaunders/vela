import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VelaError } from '../../../packages/core/src/adapter/errors';
import { startRetry } from '../../../packages/core/src/store/start-retry';

const app = fileURLToPath(new URL('../', import.meta.url));

// Execute the channel's BrightScript directly. The interpreter is a test tool only.
function evaluate(expression: string) {
  const directory = mkdtempSync(join(tmpdir(), 'vela-roku-test-'));
  try {
    const program = join(directory, 'test.brs');
    writeFileSync(program, `sub Main()\n${expression}\nend sub\n`);
    const result = Bun.spawnSync(['brs', '--root', directory, join(app, 'source/wire.brs'), join(app, 'source/start-retry.brs'), join(app, 'source/captions.brs'), join(app, 'components/Player.brs'), join(app, 'components/Browse.brs'), program]);
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
    return result.stdout.toString().trim();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('rejects grants outside the signed-in origin', () => {
  expect(evaluate(`
    origin = "https://ether.example"
    print resourceUrl(origin, "/vela/v0/media/signed")
    print resourceUrl(origin, "https://ether.example/vela/v0/media/signed")
    print resourceUrl(origin, "//other.example/stream") = ""
    print resourceUrl(origin, "https://ether.example.invalid/stream") = ""
  `)).toBe('https://ether.example/vela/v0/media/signed\nhttps://ether.example/vela/v0/media/signed\ntrue\ntrue');
});

test('resumes unwatched titles at their server position', () => {
  expect(evaluate(`
    print resumePosition({ watch: { played: false, positionSeconds: 425 } }) = 425
    print resumePosition({ watch: { played: true, positionSeconds: 425 } }) = 0
    print resumePosition({}) = 0
  `)).toBe('true\ntrue\ntrue');
});

test('uses only the selected playable HLS plan', () => {
  expect(evaluate(`
    paths = [{id:"file", transport:"file", url:"/file"}, {id:"hls", transport:"hls", url:"/hls"}]
    selected = selectedHls({ selectedPathId:"hls", paths: paths })
    print selected.url
    print selectedHls({ selectedPathId:"file", paths: paths }) = invalid
    print selectedHls({ selectedPathId:"hls", paths:[{id:"hls", transport:"hls", readiness:"unavailable"}] }) = invalid
  `)).toBe('/hls\ntrue\ntrue');
});

test('skip markers activate at their start and clear at their end', () => {
  expect(evaluate(`
    markers = [{kind:"intro", startSeconds:10, endSeconds:25}, {kind:"credits", startSeconds:40, endSeconds:60}]
    print markerAt(markers, 9) = invalid
    intro = markerAt(markers, 10)
    print intro.kind
    print intro.endSeconds = 25
    print markerAt(markers, 25) = invalid
    credits = markerAt(markers, 41)
    print credits.kind
  `)).toBe('true\nintro\ntrue\ntrue\ncredits');
});

test('renders WebVTT against title time and refreshes signed windows', () => {
  expect(evaluate(`
    nl = Chr(10)
    vtt = "WEBVTT" + nl + nl + "cue-1" + nl + "01:05.250 --> 01:07.500 line:80%" + nl + "<i>Hello</i> &amp; goodbye" + nl + "Second line"
    cues = readCues(vtt)
    print cueText(cues, 65) = ""
    print cueText(cues, 65.25)
    print cueText(cues, 67.5) = ""
    print cueWindow("/captions.vtt?sig=abc&from_ms=0", 65.25)
  `)).toBe('true\nHello & goodbye\nSecond line\ntrue\n/captions.vtt?sig=abc&from_ms=65250');
});

test('subtitle delay shifts cues on the title clock and is offered only for a Vela text document', () => {
  expect(evaluate(`
    print subtitleCueTime(70.0, 5.0) = 65
    print subtitleCueTime(60.0, -5.0) = 65
    m.playing = { completed: false, failed: false, menu: "subtitles", subtitleDelay: 5.0, plan: { subtitleTracks: [] } }
    m.captionTrack = invalid
    print playerActions().Count()
    m.captionTrack = { url: "/captions.vtt" }
    entries = playerActions()
    print entries[1].data = 4.5
    print entries[2].data = 5.5
    print entries[3].data = 0
  `)).toBe('true\ntrue\n2\ntrue\ntrue\ntrue');
});

test('only flagged credits with a next episode end playback', () => {
  expect(evaluate(`
    m.video = { state: "playing" }
    marker = { kind: "credits", startSeconds: 40, endSeconds: 60 }
    m.playing = { completed: false, failed: false, menu: "", position: 45, plan: { markers: [marker] }, nextTitle: { id: "next" } }
    entries = playerActions()
    print entries[0].kind
    print entries[0].data = 60
    marker.final = false
    entries = playerActions()
    print entries[0].kind
    marker.final = true
    entries = playerActions()
    print entries[0].kind
    m.playing.nextTitle = invalid
    entries = playerActions()
    print entries[0].kind
  `)).toBe('seek\ntrue\nseek\nfinish-next\nseek');
});


test('Roku and core make the same playback start retry decisions', () => {
  const cases = [
    [503, 'preparing', { allowed: true, afterSeconds: 2, maxAttempts: 120 }, '5', 118, 5],
    [503, 'preparing', { allowed: true, maxAttempts: 400 }, '95', 118, 60],
    [503, 'preparing', { allowed: true, maxAttempts: 400 }, '95', 119, 0],
    [503, 'preparation_pending', { allowed: true, afterSeconds: 1.25 }, null, 1, 1.25],
    [503, 'preparation_pending', { allowed: true }, '0.75', 0, 0.75],
    [503, 'preparation_pending', { allowed: true, afterSeconds: 0 }, '0', 0, 0.1],
    [503, 'preparation_pending', { allowed: true }, null, 1, 0.1],
    [503, 'preparation_pending', { allowed: true }, '2', 2, 0],
    [503, 'preparation_pending', { allowed: true, maxAttempts: 2.9 }, null, 1, 0],
    [503, 'preparing', { allowed: true, afterSeconds: -2 }, '-5', 0, 1],
    [503, 'preparing', { allowed: false }, '5', 0, 0],
    [503, 'playback_capacity', { allowed: true, maxAttempts: 100 }, '3', 0, 3],
    [503, 'playback_capacity', { allowed: true, maxAttempts: 100 }, '3', 3, 8],
    [503, 'playback_capacity', { allowed: true, maxAttempts: 100 }, '3', 4, 0],
    [502, 'track_source_unavailable', { allowed: true, afterSeconds: 2 }, '2', 0, 2],
    [503, 'playback_capacity', { allowed: true }, '60', 0, 60],
    [503, 'playback_capacity', { allowed: true }, '60.1', 0, 0],
    [503, 'playback_capacity', { allowed: true }, '61 seconds', 1, 2],
    [503, 'catchup_unavailable', { allowed: true }, '4', 0, 30],
    [409, 'title_unreleased', { allowed: true }, '2', 0, 0],
    [409, 'not_available', null, '2', 0, 0],
    [0, '', null, null, 0, 0],
    [503, 'preparing', { allowed: 'true', afterSeconds: 4 }, '5', 0, 0],
    [503, 'preparing', { allowed: true, afterSeconds: '55', maxAttempts: '1' }, '2', 0, 2],
  ] as const;
  const inputs = cases.map(([status, code, retry, header, retries]) => ({
    detail: status ? { class: 'source', code, message: code, ...(retry ? { retry } : {}) } : null,
    status, header, retries,
  }));
  const expected = cases.map(entry => entry[5]);
  const core = inputs.map(({ detail, status, header, retries }) =>
    startRetry(detail ? new VelaError(detail as ConstructorParameters<typeof VelaError>[0], status, header) : new Error('timeout'), retries));
  expect(core).toEqual(expected);

  const json = JSON.stringify(inputs).replaceAll('"', '""');
  expect(evaluate(`
    for each refusal in ParseJson("${json}")
      print playbackRetryDelay(refusal.detail, refusal.header, refusal.retries).ToStr()
    end for
  `).split('\n').map(Number)).toEqual(core);
});
