# Running the mock WebKit gate on macOS

On macOS 26.6.2 with Playwright 1.65.1 (WebKit revision 2388), a sleeping
display can cause headless WebKit to deliver mouse events outside the page
viewport. A sign-in failure with `<html lang="en">…</html> intercepts pointer
events` can occur before the browser sends the sign-in request. The same
coordinate error can affect other mouse-driven tests.

Wake the display and keep it awake for the run. From the repository root,
set `VELA_E2E_STATIC_ROOT` to the local `/vela` web export and
`VELA_E2E_BUN` to the pinned Bun executable, as in
[`tools/e2e-gate.sh`](../../tools/e2e-gate.sh).

```sh
caffeinate -u -t 5
caffeinate -d npx --no-install e2e run --strict-cache \
  --config e2e.mock.config.ts --target mock-webkit --workers 1 --retries 0
```

Use `--headed` to run the same gate with a visible browser. To check the
shared sign-in helper in a shorter run, select `tests/e2e/mock/film.e2e.ts`.
Each Film case signs in with a fresh mock grant.

## Original-file presentation gap

The presentation gap regression needs an Expo export built with a real
`EXPO_PUBLIC_VELA_PLAYER_ASSETS` digest and the matching `player/` directory
staged at the export root. It also needs a dedicated, muted Chrome session
with WebGPU and a loopback CDP endpoint. Use the silent film fixtures generated
with `VELA_MOCK_SILENT_MEDIA=1`.

```sh
VELA_E2E_STATIC_ROOT="$export_dir" VELA_MOCK_MEDIA_ROOT="$silent_media_dir" \
  VELA_E2E_WEBGPU_CDP=http://127.0.0.1:9222 VELA_E2E_BUN="$(command -v bun)" \
  npx --no-install e2e run --strict-cache --config e2e.mock.config.ts \
  --target mock-chromium tests/e2e/mock/presentation-gap.e2e.ts
```

The default mock CI export uses browser-native playback and skips this case.

## Official plugin cartridge smoke

The mock gates cover the client-launch bridge with the Interactive Counter.
The cartridge smoke uses Ether directly, so the official plugin supplies the
player, runtime assets and scoped storage. Use a fresh isolated Ether with the
web export under test, the official Games 1.1.0 package verified against its
published release SHA-256, and a disposable viewer. Grant the plugin a folder
containing the licensed 2048gb fixture and scan it before starting the test.
Use that viewer in the existing test credentials. The smoke writes slot 1 and
the viewer's automatic checkpoint.

```sh
VELA_E2E_OFFICIAL_GAMES_URL="$ether_url/vela/screen/games?tab=systems" \
  npx --no-install e2e run --strict-cache --config e2e.config.ts \
  --target chromium --workers 1 tests/e2e/specs/official-games.e2e.ts
```

Run the same command with `--target webkit` after Chromium completes.
