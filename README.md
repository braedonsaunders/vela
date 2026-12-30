<p align="center">
  <img src=".github/assets/vela-logo.svg" alt="Vela" width="360" />
</p>

<h2 align="center">The 4K remux your browser was never supposed to play.<br />Playing. Original file, no transcode, in a tab.</h2>

<p align="center">
  Vela is the home-media client for <b>Ether</b>, <b>Jellyfin</b>, <b>Emby</b>, <b>Plex</b> and <b>Silo</b>. It demuxes MKV, decodes HEVC, TrueHD and DTS, tone-maps HDR on the GPU and renders ASS and PGS subtitles <b>inside the browser</b>. It plays DVD and Blu-ray discs with their <b>original menus</b>, runs a Live TV guide that stays smooth at <b>12,000 channels</b>, and it lets you <b>reskin the entire app</b>, from a printed catalogue to an old CRT in a dark room.
</p>

<p align="center">
  <img alt="Runs on" src="https://img.shields.io/badge/runs%20on-Web%20%7C%20Apple%20TV%20%7C%20iOS%20%7C%20Android%20%7C%20Fire%20TV%20%7C%20Roku%20%7C%20LG%20webOS%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555" />
  <img alt="Servers" src="https://img.shields.io/badge/servers-Ether%20%7C%20Jellyfin%20%7C%20Emby%20%7C%20Plex%20%7C%20Silo-1f6feb" />
  <img alt="Player" src="https://img.shields.io/badge/web%20player-WebCodecs%20%2B%20WebGPU%20%2B%20WASM-7c3aed" />
  <img alt="Skins" src="https://img.shields.io/badge/skins-9%20built%20in-dcb998" />
  <a href="LICENSE"><img alt="GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-555" /></a>
</p>

<p align="center">
  <b><a href="https://testflight.apple.com/join/3stC2TNe">iPhone, iPad and Apple TV (TestFlight)</a> · <a href="https://groups.google.com/g/vela-play-test">Android and Android TV (Google Play beta)</a> · <a href="https://github.com/braedonsaunders/vela/releases/latest">Windows, macOS, Linux, Android, Fire TV (Vega), Roku and LG webOS</a></b>
</p>

<p align="center">
  <a href="#getting-started">Get Vela</a> ·
  <a href="#why-vela-exists">Why Vela</a> ·
  <a href="#a-player-that-shouldnt-work-in-a-browser">The player</a> ·
  <a href="#disc-menus-the-way-the-disc-made-them">Disc menus</a> ·
  <a href="#live-tv-at-12000-channels">Live TV</a> ·
  <a href="#nine-apps-in-one-skins">Skins</a> ·
  <a href="#the-ether-protocol">Ether protocol</a> ·
  <a href="#bring-your-own-server">Other servers</a> ·
  <a href="#under-the-hood">Under the hood</a> ·
  <a href="#where-it-stands">Status</a> ·
  <a href="#questions-youre-about-to-ask">FAQ</a>
</p>

<p align="center">
  <img src=".github/assets/home.jpg" alt="Vela home" width="100%" />
</p>

## Why Vela exists

Every media client makes the same trade. The browser can't play your files, so the server burns a CPU transcoding a 60 Mbps remux into something a `<video>` tag accepts. The guide is a list that hangs when the provider hands you ten thousand channels. And every client looks like every other client, because the layout is code and the code belongs to someone else.

Vela refuses all three.

| What you get | What you stop putting up with |
| :--- | :--- |
| **The original file plays.** MKV, HEVC, 4K, lossless audio, styled subtitles: decoded by your device, in the tab, straight from the server's bytes. | A server pegged at 100% transcoding one stream, image subtitles forcing a burn-in, TrueHD quietly becoming stereo AAC. |
| **A guide that holds a cable company.** 12,000 channels, a week of listings, scrolling at 60 fps. | Guides that page in twenty channels at a time, or freeze while they load the lot. |
| **An app that looks like yours.** Nine complete skins, each a different app, switchable in a click. | One layout for everyone, forever. |
| **One app for every server.** Ether, Jellyfin, Emby, Plex and Silo, with a server switcher. | A different client, account and remote for each server. |
| **Playback that recovers.** A failed decoder, path or audio track degrades one step at a time instead of ending the movie. | "Playback error. Try again." |

---

## A player that shouldn't work in a browser

<p align="center">
  <img src=".github/assets/player-direct.jpg" alt="A 4K HEVC MKV playing direct from the original file in the browser" width="100%" />
</p>
<p align="center"><sub><b>Not a transcode.</b> A 3840×2160 HEVC Matroska file playing <b>Original · direct</b> in a browser tab, read from the server in byte ranges.</sub></p>

When the browser can do it, Vela doesn't ask the server for a transcode. It asks for the **file**.

* **Matroska and MP4, demuxed in the tab.** Vela reads the original over HTTP `Range` requests in 256 KiB pages, validated against the file's ETag, and pulls frames out with its own streaming Matroska cluster parser alongside Mediabunny. A seek fetches only the bytes it needs. Nothing is remuxed and nothing waits for a download.
* **Video decoded on your hardware.** H.264 and HEVC go to the browser's hardware decoder through WebCodecs. If the browser refuses a stream, a WebAssembly decoder takes over and feeds the same GPU frame pool. Frames are presented by a **WebGPU** renderer, not a `<video>` element.
* **HDR handled.** HDR10/PQ and HLG are tone-mapped to SDR in a WebGPU shader, with the browser's own colour conversion switched off so the image is never mapped twice.
* **Audio a browser has never heard of.** **TrueHD, DTS, E-AC-3 and AC-3** decode in WebAssembly, in hash-pinned decoder packages, and play through an `AudioWorklet` as stereo, 5.1 or 7.1 with a proper downmix and a peak limiter. A custom LGPL FFmpeg build brings **46 decoders** to the tab: FLAC, ALAC, Opus, Vorbis, the WMA family, APE, WavPack, ATRAC and more.
* **Subtitles as authored.** ASS/SSA render with full styling through libass (JASSUB) with a pinned font. PGS Blu-ray bitmaps go through Vela's own streaming decoder. SRT, WebVTT, MP4 text tracks and external files are all handled, and viewers set size, background, colour, position and a timing offset of up to ±10 minutes.
* **Graceful degradation.** If something won't play, Vela steps down instead of giving up: a local decoder retry, then the browser's own HLS, then the next path the server offers on the same timeline, edition and audio track (**direct → remux → transcode**), then an on-demand path. If only the **audio** is the problem, Ether transcodes the audio alone to AAC while the original video keeps playing.
* **Everything a player should have:** a live info card (connection, buffer, resolution, codec, delivery path, dropped frames), chapters, trickplay thumbnails on the scrubber, 0.5–2× speed, trailer previews behind the hero that never count as a play, picture-in-picture where the browser allows it, and full keyboard control (`Space`/`K`, `J`/`L`, arrows, `M`, `I`, `F`).

<table>
  <tr>
    <td width="50%" valign="top">
      <a href=".github/assets/player-subtitles.jpg"><img src=".github/assets/player-subtitles.jpg" alt="Embedded subtitle tracks" width="100%" /></a>
      <p align="center"><sub><b>Every embedded track:</b> dozens of subtitle streams read straight out of the MKV</sub></p>
    </td>
    <td width="50%" valign="top">
      <a href=".github/assets/windows.jpg"><img src=".github/assets/windows.jpg" alt="Vela for Windows playing through native mpv" width="100%" /></a>
      <p align="center"><sub><b>Vela for Windows:</b> native libmpv underneath, the same Vela player on top</sub></p>
    </td>
  </tr>
</table>

### Native where it counts

On TVs, phones and every desktop, Vela plays through each platform's own engine behind the same player view contract, so every skin's player works unchanged. Each native app has exactly one engine; anything it cannot play falls back to the next path the server offers.

* **Apple TV and iPhone/iPad:** **AetherEngine** (FFmpeg demux, VideoToolbox decode, Apple's own video layer), so colour, HDR10/Dolby Vision, Atmos and frame-rate matching come from tvOS and iOS exactly as in the TV app. Now Playing, remote commands and tvOS **Match Content** included.
* **Android and Android TV:** **Media3 ExoPlayer** with hardware MediaCodec decode, HDR passthrough and Dolby audio passthrough on Android TV, and the LGPL FFmpeg extension for TrueHD, DTS and other audio the device lacks.
* **Windows:** libmpv renders into the window *behind* a transparent WebView2, so the skin's player chrome lies over the native picture. F11 for fullscreen anywhere, the player's own fullscreen button, a dark title bar, and a window that remembers where you left it.
* **macOS (Apple silicon):** **AetherEngine**, the same engine as Apple TV, drawn natively under the Vela player with real EDR HDR on HDR-capable displays.
* **Linux:** **libmpv** (LGPL build) through mpv's render API, with VA-API, VDPAU and NVDEC hardware decode. On Wayland, KDE and GNOME the browser player is used, because those desktops draw the native video over the controls. Runs on glibc 2.35 or newer (Ubuntu 22.04 and later).

---

## Disc menus, the way the disc made them

Open a DVD or Blu-ray backup in Vela and choose **Disc menu**: you get the disc's own menus, not a list of files. The intro plays, the menu video loops, the authored button highlights and animations move under your remote, and **Scene Selection**, **Special Features** and **Setup** do exactly what they did on the disc. **Play** still starts the film straight away, in your best version.

* **The disc decides.** Ether runs the disc's own navigation program on the server: the DVD virtual machine, Blu-ray's HDMV menu commands and, for Java-based (BD-J) Blu-ray menus, a sandboxed Java runtime that Ether supervises. Vela never guesses where a button goes.
* **Native on every screen.** DVD and HDMV menus reach Vela as scenes: pixel-exact button art, highlight states, animations, button sounds and the looping background. Vela draws them on each platform's own surface, so focus moves the moment you press a direction, with no round trip. Java menus are rendered on the server and streamed at low latency.
* **Popup menus mid-film.** A Blu-ray's popup menu draws over the playing feature, which keeps playing underneath. Top Menu takes you back to the disc's main menu at any time.
* **Touch and mouse too.** On phones, tablets, desktops and the web, tap or click a button on the menu itself.
* **Your library, not a file browser.** Disc images and folders (`ISO`, `VIDEO_TS`, `BDMV`) are ordinary titles with artwork, ratings and versions. When a title has both a remux and a disc, Play uses the remux and Disc menu opens the disc.

<table>
  <tr>
    <td width="50%" valign="top"><a href=".github/assets/disc-menu-dvd.jpg"><img src=".github/assets/disc-menu-dvd.jpg" alt="A DVD main menu on Android TV" width="100%" /></a><p align="center"><sub><b>A DVD main menu</b> on Android TV</sub></p></td>
    <td width="50%" valign="top"><a href=".github/assets/disc-menu-popup.jpg"><img src=".github/assets/disc-menu-popup.jpg" alt="A Blu-ray popup menu over the playing film" width="100%" /></a><p align="center"><sub><b>A Blu-ray popup menu</b> over the playing film</sub></p></td>
  </tr>
</table>

Disc menus need Ether. The screenshots show Vela's own test discs; see the [disc menus contract](docs/disc-menus.md) for how it works.

---

## Live TV at 12,000 channels

<p align="center">
  <img src=".github/assets/guide.jpg" alt="The Vela Live TV guide" width="100%" />
</p>

IPTV lineups are huge, and most guides were built for fifty channels. Vela's grid never loads what you can't see:

* **Windowed loading.** Listings are fetched only for the visible time range, snapped to half-hours, in batches of 100 channels, and refetched 100 ms after you stop moving. The channels you're using stay warm: the one playing, the one you remembered, and its neighbours for zapping.
* **Virtualized in both directions.** Each row draws only the programmes near the visible time. In a **12,000-channel** test lineup, wheel-scrolling held a steady **60 fps** (no frame over 17 ms), jumping to channel 13,829 showed its listings at once, and the page held at about 1,600 elements whether it showed channel 101 or channel 13,829.
* **Built for watching, not just reading.** A muted live preview tile that skips channels that won't play, a mini guide and channel up/down while you watch (it tunes once you pause, not on every press), "Go live" with adaptive latency that tightens only on sustained evidence and backs off on stalls, and a phone-friendly On Now list.
* **Find your way around.** Seven days ahead, three zoom levels (4½ h, 3 h, 2 h on screen), favourites, provider groups, owner-curated guide tabs, programmes colour-coded by genre, and search that returns channels and programmes on now and coming up.

<table>
  <tr>
    <td width="50%" valign="top">
      <a href=".github/assets/guide-12k.jpg"><img src=".github/assets/guide-12k.jpg" alt="The guide at channel 13,829" width="100%" /></a>
      <p align="center"><sub><b>Channel 13,829 of 12,000:</b> the bottom of the lineup, listings already there</sub></p>
    </td>
    <td width="50%" valign="top">
      <a href=".github/assets/broadcast-live.jpg"><img src=".github/assets/broadcast-live.jpg" alt="Broadcast skin with 12,000 channels" width="100%" /></a>
      <p align="center"><sub><b>Broadcast skin:</b> Live TV first, the channel on air, your favourites beside it</sub></p>
    </td>
  </tr>
</table>

---

## Nine apps in one: skins

<p align="center">
  <img src=".github/assets/skins.jpg" alt="Choosing a skin" width="100%" />
</p>

A Vela skin isn't a colour theme. It's the **whole app**: the layout of home, title pages, search, the guide, the sign-in page and the player, all redrawn. Pick one in **Profile › Appearance** and everything changes in place.

<table>
  <tr>
    <td width="50%" valign="top"><img src=".github/assets/skin-cinematic.jpg" alt="Cinematic" width="100%" /><p align="center"><sub><b>Cinematic.</b> The house style: full-bleed art, serif titles, a ranked Top 10</sub></p></td>
    <td width="50%" valign="top"><img src=".github/assets/skin-mochi.jpg" alt="Mochi" width="100%" /><p align="center"><sub><b>Mochi.</b> Pastel pink, pixel sparkles and a bouncy friend for anime nights</sub></p></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src=".github/assets/skin-latenight.jpg" alt="Late Night" width="100%" /><p align="center"><sub><b>Late Night.</b> Your library on an old TV set: channel flips, tape labels, a glowing on-screen display</sub></p></td>
    <td width="50%" valign="top"><img src=".github/assets/skin-index.jpg" alt="Index" width="100%" /><p align="center"><sub><b>Index.</b> A quiet printed catalogue: light paper, serif type, plain lists</sub></p></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src=".github/assets/skin-marquee.jpg" alt="Marquee" width="100%" /><p align="center"><sub><b>Marquee.</b> A media server at home: charcoal hubs, a sidebar, amber accents</sub></p></td>
    <td width="50%" valign="top"><img src=".github/assets/skin-jellytwin.jpg" alt="Jelly Twin" width="100%" /><p align="center"><sub><b>Jelly Twin.</b> A familiar home-media client: near-black, cyan accents, card rows</sub></p></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src=".github/assets/skin-lounge.jpg" alt="Lounge" width="100%" /><p align="center"><sub><b>Lounge.</b> Made for the couch: big type, a remote, the backdrop behind it all</sub></p></td>
    <td width="50%" valign="top"><img src=".github/assets/skin-kids.jpg" alt="Kids" width="100%" /><p align="center"><sub><b>Kids.</b> Big bright tiles, three simple ways in, and a grown-ups corner</sub></p></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src=".github/assets/skin-broadcast.jpg" alt="Broadcast" width="100%" /><p align="center"><sub><b>Broadcast.</b> Live TV first: on now, your channels and the guide, films below</sub></p></td>
    <td width="50%" valign="top" align="center"><br /><br /><b>Make your own.</b><br /><sub>A skin is a JSON document plus assets. Start from <a href="packages/protocol/fixtures/skins">the nine built-ins</a> and read <a href="docs/skin-authoring.md">authoring skins</a>.</sub></td>
  </tr>
</table>

* **Documents, not plugins.** A skin binds a fixed vocabulary of app data to layout and style, and asks the app to act through a fixed set of actions. It **can't run code, make requests or see credentials**, so a skin from anywhere is safe to try.
* **Native everywhere.** One React renderer draws every skin on the web, Apple TV, phones and Android TV. A portability checker flags any style that would draw differently on native before it ships.
* **Versioned and immutable.** Published skin URLs never change, and every release inventory covers the skins it ships, so an update can't break the look you chose.

---

## Search, discovery and the rest of the app

* **A home that knows you.** Ether's personalised rows, up to six hero titles each with a reason (resume, next episode, picked for you), a ranked Top 10, and Continue Watching that follows you across apps.
* **Search by feeling.** Names match on every keystroke. Describe a mood (*"cute cozy rainy day"*) and Ether's descriptive search answers once you pause, shown once it's final instead of reshuffling under you, in the same multi-row grid as your library.
* **Title pages worth opening.** Extras and trailers, cast and crew with portraits, ratings from Rotten Tomatoes, IMDb, Metacritic, TMDB and Letterboxd, and the technical chips that matter: resolution, HDR transfer or Dolby Vision profile, audio codec and channels.
* **Installs like an app.** A digest-verified service worker, an offline page, and update handling that never strands an open tab.

<table>
  <tr>
    <td width="33%" valign="top"><a href=".github/assets/search.jpg"><img src=".github/assets/search.jpg" alt="Search by feeling" width="100%" /></a><p align="center"><sub><b>Search by feeling</b></sub></p></td>
    <td width="33%" valign="top"><a href=".github/assets/detail.jpg"><img src=".github/assets/detail.jpg" alt="Title detail" width="100%" /></a><p align="center"><sub><b>Title pages</b> with the technical facts</sub></p></td>
    <td width="33%" valign="top"><a href=".github/assets/library.jpg"><img src=".github/assets/library.jpg" alt="Library" width="100%" /></a><p align="center"><sub><b>Libraries</b> with filters and sort</sub></p></td>
  </tr>
</table>

---

## The Ether protocol

Vela speaks Jellyfin, Emby, Plex and Silo, but it was designed around **Vela protocol v0**, the API [Ether](https://github.com/braedonsaunders/ether) serves at `/vela/v0`. Most media APIs were built for a server that transcodes everything. This one was built for a client that might not need to. ([Reference](packages/protocol/README.md) · [wire types](packages/protocol/types.ts))

* **Playback plans, not stream URLs.** The server answers Play with a plan: ranked `direct`, `remux` and `transcode` paths over `file` or `hls`, each with its own readiness (`ready`, `preparing`, `on-demand`). Switching between paths requires proof that they share a timeline, so a fallback lands on the same frame with the same audio.
* **Original-file negotiation.** The client declares exactly which demuxers and decoders it has, whether it supports byte ranges and whether it has WebGPU. The server returns the probed facts of the original. Capabilities are never mistaken for proof that something decodes.
* **Generations against races.** Source and seek generations make a stale seek or track switch fail with `409 stale_generation` instead of silently winning. Observations carry increasing sequence numbers.
* **Safe to retry, cheap to refresh.** Every `POST` carries an idempotency key kept for 24 hours, cacheable reads use ETags and `304`, and continuation cursors are bound to the viewer, policy and snapshot.
* **Honest by design.** Readiness is reported separately from publication, and a missing field means *unknown*, never *false*. Prefetching doesn't count as an impression, and interaction receipts (`visible`, `selected`, `played`) feed personalisation only with what a viewer actually did.
* **Everything else a modern client needs:** device grants, quick connect and single-use origin-bound web codes, live session events over SSE with replay, trickplay sprites, trailer-preview grants, theme music, the audio-only fallback, and a live latency policy.

---

## Bring your own server

| Server | Browse & search | Playback | Progress | Live TV | Sign-in |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Ether** | Everything, including personalised home and search by feeling | Original direct, remux, transcode and audio-only fallback | Yes | Full guide | Password, quick connect, device codes |
| **Jellyfin / Emby** | Libraries, collections, detail, search | Direct or HLS via PlaybackInfo | Reported to the server | Yes, without live seeking | Password or Quick Connect |
| **Plex** | Libraries, detail, search | Direct or universal transcode | Timeline reports | DVR channels | plex.tv PIN at `plex.tv/link`, preferring HTTPS, non-relay connections |
| **Silo** | Home, libraries, collections, detail, search | Original direct, remux or transcode | Reported to the server | No | Password or device code, with viewer profiles |

Add servers from **Profile › Add a server** and switch between them in one tap. Vela detects what's on the other end, and credentials stay in platform storage. Skins never see them.

---

## Under the hood

```
       Web / PWA          Apple TV · iPhone · iPad          Android · Android TV          Windows
           │                         │                               │                          │
  ┌────────┴─────────────────────────┴─────────── VELA ──────────────┴──────────────────────────┴────────┐
  │  Skins               9 built-in documents · one React renderer · portability checker                 │
  │  App                 Expo Router screens · home · title · library · search · Live TV · player chrome │
  │  Core                Sessions · Ether/Jellyfin/Emby/Plex/Silo adapters · search lanes · live guide   │
  │  Player contract     One view API for every platform                                                │
  │  Web engine          Range source · MKV/MP4 demux · WebCodecs + WASM video · WebGPU render + HDR    │
  │                      WASM TrueHD/DTS/E-AC-3 + 46-codec FFmpeg audio · libass · PGS · MSE HLS + ABR  │
  │  Native engines      AetherEngine (Apple) · Media3 ExoPlayer (Android) · libmpv (Windows, Linux)    │
  └──────────────────────────────────────────────┬──────────────────────────────────────────────────────┘
                                                 │  Vela protocol v0 · Jellyfin · Emby · Plex · Silo
                                                 ▼
                               Ether  ·  Jellyfin  ·  Emby  ·  Plex  ·  Silo
```

| Path | What lives there |
| :--- | :--- |
| `apps/vela` | Expo routes, screens, platform storage and app assets |
| `apps/vela-windows` | The Windows host: WebView2, libmpv and the media proxy |
| `apps/vela-desktop` | The macOS and Linux desktop host |
| `apps/vela-vega` | The Fire TV Vega OS host |
| `apps/vela-roku` | The Roku SceneGraph channel |
| `apps/vela-webos` | The LG webOS TV host |
| `packages/core` | Server adapters, sessions, discovery, search and the live guide |
| `packages/skin` | Skin resolution, the renderer and widgets |
| `packages/protocol` | Wire types, the skin schema and the built-in skins |
| `modules/vela-player` | The web engine and the native players (AetherEngine, Media3, libmpv) |
| `tools/release` | Web export, signed inventories and distribution tooling |

Releases are signed inventories. Ether installs them atomically, can roll back, and keeps every content-addressed file an open tab might still ask for. See [architecture](docs/architecture.md) and [distribution](docs/distribution.md).

---

## Getting started

**On iPhone, iPad and Apple TV.** Join the public beta on TestFlight: **[testflight.apple.com/join/3stC2TNe](https://testflight.apple.com/join/3stC2TNe)**. Open the link on your iPhone or iPad (or install TestFlight on the Apple TV and accept the same invite with your Apple ID), install Vela, and type your server's address. TestFlight delivers each new build automatically.

**On Android phones, tablets and Android TV.** Join the Google Play beta: first join **[groups.google.com/g/vela-play-test](https://groups.google.com/g/vela-play-test)** with your Google account, then open **[play.google.com/apps/testing/app.ether.vela](https://play.google.com/apps/testing/app.ether.vela)**, tap **Become a tester**, and install Vela from Google Play. Play delivers each new build automatically, and it updates a sideloaded Vela in place.

**On the desktop, or Android without Google Play.** Download Vela from [the latest release](https://github.com/braedonsaunders/vela/releases/latest), open it, and type your server's address. Vela works on its own with **Ether, Jellyfin, Emby or Plex**; no Ether required. The desktop apps update themselves from Vela's releases.

**On Fire TV (Vega OS), Roku and LG webOS TVs.** Each TV app is attached to [the latest release](https://github.com/braedonsaunders/vela/releases/latest) for developer-mode sideloading; none is in its store yet. The install steps are in each app's README: [Fire TV (Vega OS)](apps/vela-vega/README.md), [Roku](apps/vela-roku/README.md#build-and-sideload) and [LG webOS](apps/vela-webos/README.md#developer-mode-install). Fire TV models that run Fire OS are Android TV devices: use the Android TV app above.

| Platform | Get it | Playback |
| :--- | :--- | :--- |
| **iPhone, iPad** (iOS 18+) | [TestFlight public beta](https://testflight.apple.com/join/3stC2TNe) | Native **AetherEngine** with HDR and Dolby Vision |
| **Apple TV** (tvOS 18+) | [TestFlight public beta](https://testflight.apple.com/join/3stC2TNe), via the TestFlight app on the Apple TV | Native **AetherEngine** with HDR, Dolby Vision and Atmos |
| **Windows 10/11** (x64, Arm64) | `Vela-Setup-<version>-x64.exe` or `-arm64.exe` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest), a signed per-user installer | Native **libmpv** under the Vela player |
| **macOS** (Apple silicon) | `Vela-<version>-mac-arm64.zip` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest), signed and notarized | Native **AetherEngine** with EDR HDR |
| **Linux** (x64) | `.AppImage` or `.deb` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest) (glibc 2.35+, Ubuntu 22.04 and later) | Browser playback; native **libmpv** with VA-API, VDPAU and NVDEC on X11 desktops such as Xfce and MATE |
| **Android, Android TV** | [Google Play beta](https://groups.google.com/g/vela-play-test) (join the group, then [become a tester](https://play.google.com/apps/testing/app.ether.vela)), or `Vela-<version>-android.apk` / `-androidtv.apk` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest) to sideload | **Media3 ExoPlayer** |
| **Fire TV** (Fire OS) | The Android TV app: `Vela-<version>-androidtv.apk` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest) to sideload | **Media3 ExoPlayer** |
| **Fire TV** (Vega OS) | `Vela-<version>-vega-armv7.vpkg` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest), installed in Developer Mode ([guide](apps/vela-vega/README.md)) | **Shaka Player** on the system media pipeline, H.264/AAC up to 1080p |
| **Roku** | `Vela-<version>-roku.zip` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest), sideloaded in Developer Mode ([guide](apps/vela-roku/README.md#build-and-sideload)); Ether servers only | Roku's **Video** node on Ether's HLS, H.264/AAC up to 1080p |
| **LG webOS TV** (webOS 25+) | `Vela-<version>-webos.ipk` from [the latest release](https://github.com/braedonsaunders/vela/releases/latest), installed with LG's Developer Mode or Homebrew Channel ([guide](apps/vela-webos/README.md#developer-mode-install)) | The TV's native media pipeline |

**In the browser, with Ether.**

1. Run [Ether](https://github.com/braedonsaunders/ether) and create a viewer account.
2. Open `/vela` on your Ether server in a current Chrome or Edge.
3. Sign in, then add Jellyfin, Emby, Plex or Silo servers from **Profile › Add a server** if you have them.

Vela includes no media and no provider accounts. Your servers supply the catalogue and the streams.

## Where it stands

| Platform | Status |
| :--- | :--- |
| **Web / PWA** | Ships with Ether. Signed releases pass Ether's installer qualification (install, upgrade, rollback, reinstall). |
| **Windows** | Standalone app with native mpv playback, an Authenticode-signed installer and self-updates. A new certificate builds SmartScreen reputation over its first downloads. |
| **macOS, Linux** | Standalone apps with native playback (AetherEngine on Mac, libmpv on some Linux desktops) and self-updates. macOS builds are Developer ID signed and notarized. |
| **Apple TV, iPhone, iPad** | Feature-complete on AetherEngine and in daily use on a real Apple TV and iPhone. Public beta on [TestFlight](https://testflight.apple.com/join/3stC2TNe); the App Store is next. |
| **Fire TV (Vega OS)** | The shared app on Vega's React Native runtime, verified on a Fire TV Stick 4K Select. Developer-mode sideload; not yet in the Amazon Appstore. |
| **Roku** | A native SceneGraph channel for Ether: Home, libraries, title pages, Search and playback with subtitles and skip markers. Live TV and music are not in this build. Developer-mode sideload. |
| **LG webOS** | The shared web app in an installed webOS package with LG remote and Magic Remote support. Early: it awaits validation on more LG TVs. |
| **Android, Android TV** | Feature-complete on Media3 ExoPlayer and tested on real Android TV, Fire TV and phone hardware. Beta on [Google Play](https://groups.google.com/g/vela-play-test) and signed APKs to sideload; the public Play listing is next. |

## Questions you're about to ask

**Does it really never transcode?** It never transcodes when it doesn't have to. Original-file playback needs a secure page and a browser with WebGPU, WebCodecs and AudioWorklet. Today that's qualified for H.264 and HEVC video with 16 audio codecs, including TrueHD and DTS. Anything else takes the server's remux or transcode path automatically, and an audio-only problem costs only an audio transcode.

**Which browsers?** Current Chromium browsers (Chrome, Edge) get original playback. Browsers without WebGPU still play everything, through the server's other paths.

**Is 12,000 channels a real number?** Yes. It's a 12,000-channel test lineup, scrolled and jumped end to end at 60 fps. The listings load in windows, so the size of the lineup doesn't change how much the guide fetches at once.

**Which discs have working menus?** DVDs and Blu-rays with HDMV menus (most early and many catalogue Blu-rays) run natively today, as disc images or folders. Java-based (BD-J) Blu-ray menus, used by most newer releases, run on the server and stream to Vela; this is the newest part, so expect rough edges on unusual discs. Any disc whose menu won't start still plays its main film with **Play**.

**Can a skin do something nasty?** No. Skins are data. They can't run code, make network requests or read credentials.

**Can I write my own skin?** Yes. Copy a built-in from [`packages/protocol/fixtures/skins`](packages/protocol/fixtures/skins), read [authoring skins](docs/skin-authoring.md), and check it with the portability checker.

## License

Vela is licensed under [GPL-3.0](LICENSE). Third-party components, including FFmpeg, libmpv, AetherEngine, Media3, libass and the pinned decoder packages, keep their own licenses; see [third-party notices](THIRD_PARTY_NOTICES).
