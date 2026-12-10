import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const app = join(import.meta.dir, '..');

// Stub the SceneGraph task and HTTP boundaries while executing the channel's callbacks.
function run(script: string, { task = false, stubRender = false, stubPlayerRender = false }: { task?: boolean; stubRender?: boolean; stubPlayerRender?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'vela-roku-lifecycle-'));
  try {
    const program = join(directory, 'test.brs');
    const scene = task ? 'EtherTask' : 'VelaScene';
    const source = readFileSync(join(app, 'components', scene + '.brs'), 'utf8')
      .replace(task ? /^function transfer\(/m : /^sub request\(/m, task ? 'function realTransfer(' : 'sub realRequest(');
    const wire = readFileSync(join(app, 'source/wire.brs'), 'utf8').replace(/^function encode\(/m, 'function realEncode(');
    writeFileSync(program, `${source}\n${wire}\nfunction encode(value as string) as string\nreturn value\nend function\n${script}`);
    const files = task ? [] : ['components/Player.brs', 'components/Browse.brs', 'components/CaptionView.brs', 'source/start-retry.brs'].map(file => join(app, file));
    if (stubPlayerRender) {
      const player = join(directory, 'Player.brs');
      writeFileSync(player, readFileSync(files[0], 'utf8').replace(/^sub drawPlayer\(/m, 'sub realDrawPlayer('));
      files[0] = player;
    }
    if (stubRender) {
      const browse = join(directory, 'Browse.brs');
      writeFileSync(browse, readFileSync(files[1], 'utf8').replace(/^sub renderPage\(/m, 'sub realRenderPage('));
      files[1] = browse;
    }
    const result = Bun.spawnSync(['brs', '--root', directory, ...files, program]);
    expect(result.stderr.toString()).toBe('');
    expect(result.exitCode).toBe(0);
    return result.stdout.toString().trim();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a queued username close cannot pull focus off the password keyboard', () => {
  expect(run(`
    sub Main()
      m.top = { dialog: { wasClosed: false }, focused: false, setFocus: markFocused }
      keyboardClosed()
      print m.top.focused
      m.top.dialog = invalid
      keyboardClosed()
      print m.top.focused
    end sub
    sub markFocused(value as boolean)
      m.focused = value
    end sub
  `)).toBe('false\ntrue');
});

test('failed refresh returns its own error rather than the original endpoint error', () => {
  expect(run(`
    sub Main()
      m.top = { request: { origin: "https://mock.example", device: {}, path: "/titles/episode", token: "expired", refresh: "revoked" } }
      execute()
      print m.top.response.code = 403
      print m.top.response.data.error.code
    end sub
    function transfer(origin as string, device as object, path as string, body as dynamic, token as dynamic, raw = false as boolean) as object
      if path = "/auth/refresh" then return { code: 403, data: { error: { code: "invalid_refresh" } } }
      return { code: 401, data: { error: { code: "unauthorized" } } }
    end function
  `, { task: true })).toBe('true\ninvalid_refresh');
});

test('revocation tears down playback and shows sign-in before the old callback can run', () => {
  expect(run(`
    sub Main()
      m.task = {}
      m.callback = "observation"
      m.tokens = { accessToken: "expired" }
      m.registry = { flags: { session: true, refreshKey: true }, delete: deleteEntry, flush: flushRegistry }
      m.playing = { closing: true }
      m.video = { control: "play", visible: true, content: {} }
      m.caption = { visible: true, text: "caption" }
      m.overlay = { visible: true }
      m.browse = { visible: false }
      m.origin = "https://mock.example"
      received({ GetData: refreshError })
      print m.playing = invalid and m.tokens = invalid and m.task = invalid
      print m.video.control
      print m.browse.visible and not m.overlay.visible and not m.caption.visible
      print m.registry.flags.Count() = 0
      print m.page.title
    end sub
    function refreshError() as object
      return { code: 401, data: { error: { code: "invalid_refresh" } } }
    end function
    sub deleteEntry(key as string)
      m.flags.Delete(key)
    end sub
    sub flushRegistry()
    end sub
    sub renderPage()
    end sub
    sub request(path as string, body as dynamic, callback as string, authenticated = true as boolean)
      print "unexpected " + callback
    end sub
  `, { stubRender: true })).toBe('true\nstop\ntrue\ntrue\nConnect to Ether');
});

for (const [callback, completed, playNext] of [['observation', false, false], ['observation', true, false], ['nextSeason', true, true]] as const) {
  test(`Roku exit drains ${callback} and records ${completed ? 'ended' : 'paused'} before stopping`, () => {
    expect(run(`
      sub Main()
        m.playing = { started: true, sequence: 7, position: 43, plan: { sessionId: "fixture", sourceGeneration: 2, seekGeneration: 3 } }
        m.video = { control: "play" }
        m.task = {}
        finishPlayer(${completed}, ${playNext})
        print m.video.control
        m.task = invalid
        playerResult("${callback}", { code: 500 })
        print m.playing.completed
        print m.playing.playNext
        playerResult("observation", { code: 200 })
      end sub
      sub request(path as string, body as dynamic, callback as string, authenticated = true as boolean)
        if path = "/sessions/fixture/observations"
          print body.state
          print body.positionSeconds = 43 and body.sequence = 8 and body.sourceGeneration = 2 and body.seekGeneration = 3
        else if path = "/sessions/fixture/commands"
          print body.kind
        end if
      end sub
    `)).toBe(`stop\n${completed ? 'ended' : 'paused'}\ntrue\n${completed}\n${playNext}\nstop`);
  });
}

test('closing while the ended observation is in flight does not send it twice', () => {
  expect(run(`
    sub Main()
      m.playing = { closing: false, completed: true, started: true, sequence: 7, position: 43, plan: { sessionId: "fixture" } }
      m.video = { control: "play" }
      observation("ended")
      finishPlayer(true, true)
      m.task = invalid
      playerResult("observation", { code: 200 })
    end sub
    sub request(path as string, body as dynamic, callback as string, authenticated = true as boolean)
      print callback
      m.task = {}
    end sub
  `)).toBe('observation\nstop');
});

test('Back from Up Next drains the pending request and reports the episode ended', () => {
  expect(run(`
    sub Main()
      m.playing = { closing: false, completed: true, menu: "", started: true, sequence: 7, position: 120, plan: { sessionId: "fixture" } }
      m.video = { state: "finished", control: "play" }
      m.task = {}
      print playerKey("back")
      m.task = invalid
      playerResult("observation", { code: 200 })
      playerResult("observation", { code: 200 })
    end sub
    sub request(path as string, body as dynamic, callback as string, authenticated = true as boolean)
      if callback = "observation"
        print body.state
        print body.positionSeconds = 120
      else
        print body.kind
      end if
    end sub
  `)).toBe('true\nended\ntrue\nstop');
});


test('a refused start keeps its message and request key, and Back stops the next retry', () => {
  expect(run(`
    sub Main()
      m.playing = { closing: false, completed: false, started: false, menu: "", operation: "start playback", retries: 0, startRequest: { idempotencyKey: "original" } }
      m.startRetryTimer = {}
      m.video = {}
      m.overlay = {}
      m.browse = {}
      m.caption = {}
      m.page = { title: "Title" }
      m.playing.detail = { title: { id: "movie" } }
      result = { code: 503, retryAfter: "5", data: { error: { code: "preparing", message: "Waiting for the download service…", retry: { allowed: true } } } }
      playerResult("plan", result)
      print m.startRetryTimer.duration = 5 and m.startRetryTimer.control = "start"
      retryPlayerStart()
      print m.playing.retries = 1
      result.data.error.Delete("message")
      playerResult("plan", result)
      print playerKey("back")
      print m.startRetryTimer.control = "stop" and m.playing = invalid
      retryPlayerStart()
    end sub
    sub drawPlayer()
      print m.playing.message
    end sub
    sub request(path as string, body as dynamic, callback as string, authenticated = true as boolean)
      print callback
      if callback = "plan" then print body.idempotencyKey
    end sub
  `, { stubPlayerRender: true })).toBe('Waiting for the download service…\ntrue\nplan\noriginal\ntrue\nPreparing playback…\ndetail\ntrue\ntrue');
});
