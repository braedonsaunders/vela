# Disc menus (contract v1)

Vela plays DVD and Blu-ray disc images (ISO, `VIDEO_TS`, `BDMV`) with their original menus: the menu video loops, animated buttons, button sounds, popup menus during playback, and the disc's own logic deciding what plays next. Only decrypted backups are supported.

The **server runs the disc**. Ether parses the disc and executes its navigation program: the DVD VM, HDMV navigation commands, or BD-J Xlets in a supervised JVM sidecar. Clients never run disc logic. They draw what the session says and send input. Every platform behaves the same.

A session is always in one of four modes:

| mode | what the client does |
|---|---|
| `scene` | Renders a **menu scene** natively (DVD and HDMV menus): a background video or still, sprite layers, buttons with normal, selected and activated sprites, and a neighbour graph. Focus moves locally and instantly. Activating a button goes to the server. |
| `stream` | Plays a low-latency stream the server renders (BD-J menus and anything a scene can't express), and forwards keys and pointer to the server. |
| `play` | Plays the title with the normal player through the `PlaybackPlan` the server returns: the existing direct play or transcode path, chapters and resume. While playing, the disc's popup or top menu comes back as a scene with `overlay: true`, or as a stream. |
| `ended` | The disc program stopped. The client closes the disc session. |

## Feature

`features.discMenus?: Feature & { version: 1; formats: ('dvd' | 'hdmv' | 'bdj')[] }`. A Vela build uses disc sessions only when the feature is available and its version is 1. Otherwise discs play their main feature as today.

`Title.disc` and `TitleVersions.versions[].disc` use `TitleDisc`. It describes the medium (`format: 'dvd' | 'bluray'`), menu delivery (`menus: 'scene' | 'stream' | 'none'`), and, when known, the required menu engine (`menuFormat?: 'dvd' | 'hdmv' | 'bdj'`). Vela checks `menuFormat` against the server's advertised formats. When the engine is unknown, DVD requires `dvd` and Blu-ray requires either `hdmv` or `bdj`.

A title can offer **Disc menu** even when **Play** defaults to a different version, such as a remux. An unverified title offer can omit `Title.disc.versionId`. The title's Disc menu request leaves out `versionId` so Ether can choose a disc backup and try another if needed. An explicit choice in **Versions** sends the selected version's ID.

## Endpoints

All requests use the Vela bearer credential and device header. Mutations carry `idempotencyKey`.

- `POST /vela/v0/disc-sessions` takes `DiscSessionRequest` and returns `DiscSession`.
- `GET /vela/v0/disc-sessions/{id}/state?after={revision}` is a long-poll. It answers as soon as `revision > after`, otherwise after 15 s with the same state. Use it for server-driven changes: menu timeouts, auto-action buttons, a BD-J stream switching to `play`, or a VM jump at the end of a title.
- `POST /vela/v0/disc-sessions/{id}/input` takes `DiscInput` and returns `DiscSession`. It answers with the resulting state immediately, so activation never waits on the poll.
- `DELETE /vela/v0/disc-sessions/{id}` (optional `{ idempotencyKey }` body) ends the session and releases server resources. It is idempotent: deleting an ended or unknown session succeeds. Sessions also end on idle expiry, after 10 minutes without a poll or input.

Responses use `Cache-Control: no-store`. Stale input (`revision` older than the current state's) returns `409 stale_revision` with the current `DiscSession` in `detail.session`. The client adopts that session, and if the input still applies (the button exists in the new scene), retries it against the new revision with a **fresh** `idempotencyKey`.

## Scenes

The coordinate space is the disc's (720×480/576 for DVD, 1920×1080 for Blu-ray). The client letterboxes it to `aspect` inside the safe area and scales every rect uniformly.

- **Background:** a looping video segment, played by the normal player in a muted or audio-on preview surface, or a still image. Menu audio, when separate from the video, is `audio`.
- **Sprites:** PNG atlases with frame rects. The DVD subpicture highlight colours and HDMV IG objects are pre-rendered by the server, pixel exact, with alpha. Animated button states (HDMV effects) are frame lists with durations. `loop` repeats them.
- **Focus:** the client moves focus along `neighbours` with no server round trip, plays the `select` sound and sends `{ action: 'select' }` (fire and forget) so the VM's selected-button register stays right. `ok` or a tap sends `{ action: 'activate', button }`. On touch and pointer devices, buttons are hit-tested from their rects.
- **Timing:** `autoActivate` buttons activate as soon as they're selected. Menu timeouts (still timers, DVD/HDMV timeouts) are server-owned and never sent to the client: the poll delivers what happens next.

## Stream input

A stream supplies the rendered picture and a pointer capability. Pointer-enabled streams accept coordinates normalized to the fitted picture, including when it is letterboxed. The disc decides which input it responds to. Touch hosts also show a directional pad and OK, which send the same disc keys as a physical remote. When the pad overlays the picture, it fades after the player chrome’s idle delay. The first touch brings it back and is consumed locally. Back stays visible and exits the disc session.

## Types

The types are in `packages/protocol/disc.ts` and are the source of truth.
