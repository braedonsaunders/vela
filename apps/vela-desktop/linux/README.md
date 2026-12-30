# Linux native playback

`host.js` implements `NATIVE_PLAYER.md`. The helper uses libmpv's LGPL render
API in a host-owned EGL/X11 window beneath Electron. It does **not** use mpv's
built-in X11 VO: mpv 0.41 gates that backend on GPL. A compositing window manager is required for transparent
Electron content. The browser player is the default wherever the desktop
draws the native video surface above Vela's controls, whatever the X stacking order says: in
every Wayland session, and on X11 under KWin (KDE), Mutter and its forks (GNOME, Cinnamon,
Budgie, Pantheon) and Metacity (`coversControls` in `ozone.js`). Xfce, MATE and Openbox keep the
order. The probe also recognises Hyprland and xwayland-satellite by the compositor
selection owner's name, as either X11 STRING or UTF8_STRING. Set
`VELA_LINUX_NATIVE=force` to override the stacking verdict, or `VELA_LINUX_NATIVE=off`
to always use the browser player.

On Wayland with XWayland available, Vela launches through X11 even with native
playback off. With no X server or an explicit `--ozone-platform=wayland` launch,
Vela uses the browser player and drops Chromium's Vulkan feature. If WebGPU is
unavailable, original-file playback falls back to the available browser/server
routes (such as MSE or a server transcode). The music visualizer uses hardware
WebGL2 independently. If its GPU checks fail, Now Playing keeps its normal artwork.


Rendering uses mpv's **gpu-next** renderer (libplacebo) through the render API. That renderer
reached the render API after mpv 0.42.0, so the payload pins mpv master at commit
3e8aa53ec1. mpv 0.41/0.42's render API only had the old `gpu` renderer, which drops the
Dolby Vision mapping: Profile 5 showed green and purple. libplacebo applies every Dolby
Vision profile's RPU (5, 8.1, 8.4; 7 from its base layer and RPU) and uses HDR10+ dynamic
metadata. X11 has no HDR signalling, so HDR10, HDR10+, HLG and reshaped Dolby Vision are
tone-mapped to SDR BT.709. HDR is not advertised to the server; `dolbyVisionReshape` is.
The helper prints the renderer it got (`ready gpu-next`). It falls back to `gpu` only for a
GL driver libplacebo cannot use. Native Wayland surfaces, HDR output and display-mode
(refresh-rate) switching are not implemented; the info card reports them as `unsupported`.

VA-API/VDPAU/NVDEC availability depends on the audited FFmpeg build, driver and codec.
dav1d provides software AV1, because FFmpeg's own AV1 decoder is hardware-only.
`deinterlace=auto` deinterlaces interlaced frames only. libmpv/libass render ASS/SSA with
styling, and mpv draws PGS, VobSub and DVB bitmaps. The player menu's subtitle size,
colour, background and position reach mpv as `sub-*` properties.

Audio follows `playback.json` in Electron's user-data folder, with the same fields as
Windows (`passthrough`, `exclusive`, `audioDevice`):

- With `passthrough` absent or set to `"auto"`, PulseAudio/PipeWire gets decoded
  PCM. The default sink's channel count is what the server is told. Set an explicit
  list such as `"passthrough": ["eac3"]` to opt in on an unprobed output, or use
  `"passthrough": "off"` to disable bitstreams entirely.
- For bit-perfect output and HDMI high-bit-rate passthrough (TrueHD Atmos, DTS-HD MA/DTS:X),
  name a direct ALSA device, e.g. `"audioDevice": "alsa/hdmi:CARD=NVidia,DEV=0"`. The
  receiver's HDMI ELD (`/proc/asound/<card>/eld#*`) limits which bitstreams are
  attempted and claimed. Auto decodes to PCM if the sink cannot be identified.
  A direct device has no mixer, resampler or volume stage.
- FFmpeg decodes anything not passed through, losslessly for TrueHD and DTS-HD MA, without
  Atmos/DTS:X objects.

Set `VELA_MPV_LOG=/path/to/mpv.log` to append helper stderr and verbose libmpv
messages to a file for troubleshooting.

Media uses an ephemeral loopback proxy. Only exact-origin, path-boundary URLs
receive immutable grant headers. Redirects are checked before each request;
HLS playlist references are rewritten through opaque registered routes. Grant
replacement closes existing connections immediately. Credentials never enter
mpv options or events. Live playback stays at rate 1; no catch-up is issued on its
own. The viewer's pause, rewind and Back to live work inside mpv's bounded cache
(`../NATIVE_PLAYER.md`, live timeshift).

## Desktop media controls

Electron publishes one session-bus player, `org.mpris.MediaPlayer2.vela`. Its
source is the focused video watch (native or browser), otherwise the music
queue. The shell disables Chromium's separate `HardwareMediaKeyHandling`
publisher on Linux. The desktop bridge sends transport state and downscaled
PNG bytes. Only the shell's temporary local file URL appears in MPRIS artwork
metadata. Live playback omits length and advertises seeking only with a rewind
window. A missing session bus or occupied name is logged once in `launch.log`.

With a packaged build, start music, switch to an episode, and repeat with
`VELA_LINUX_NATIVE=off`. Use `playerctl -l` and `playerctl -p vela metadata`
to confirm that Vela has one entry with the expected title, length (on-demand)
and local artwork when available. Exercise `play`, `pause`, `play-pause`,
`position 30`, `position 10+`, `next`, `previous` and `stop` through
`playerctl -p vela`, and try the desktop media keys with Vela unfocused. In Live
TV, check that metadata omits `mpris:length` and that only a rewindable stream
accepts seeks, inside its window.

To verify graceful degradation, close Vela and launch it with
`DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent`. Try playback and check for
one MPRIS diagnostic. To check the name collision, run this from
`apps/vela-desktop` with its dependencies installed, then launch Vela in the same
session and repeat the playback and log check. Stop the name holder with Ctrl-C.

```sh
node -e 'const d = require("@jellybrick/dbus-next"); const bus = d.sessionBus(); bus.requestName("org.mpris.MediaPlayer2.vela", d.NameFlag.DO_NOT_QUEUE).then(console.log)'
```

## Packaging

`surface.c` implements the incompatible stacking verdict (`--probe` exit code 12)
and forwards verbose libmpv messages to stderr when `VELA_MPV_LOG` is set.
Both changes require a rebuilt `vela-mpv` payload. Reuse an audited payload
from an earlier release only when `surface.c` is unchanged.

Build audited LGPL FFmpeg with shared libraries, GPL/nonfree disabled, and
libmpv with `-Dgpl=false -Dlibmpv=true -Dcplayer=false`, plus dav1d (BSD-2-Clause) for software AV1. Enable the OpenGL render
API, EGL, audio outputs and desired FFmpeg hardware accelerators. Do not enable
mpv's built-in X11 VO. The required compiler baseline is Ubuntu 22.04 (glibc 2.35), provided by
`linux/Dockerfile.jammy`. Compile **both** the libraries and helper inside that
baseline; running the helper compiler on a newer host can reintroduce new symbols.
`build-libraries.sh` builds pinned libplacebo with its OpenGL backend, avoiding a
newer system libplacebo/Vulkan dependency. It also installs pinned NVDEC headers.
The image provides compiler/runtime dependencies; supply a Node 18+ build-tool
binary that itself runs on Ubuntu 22.04 (official Node 24 was used for verification).
Use a dedicated named container and remove only that container afterward.

The native payload builder runs `objdump -T` over every native ELF and rejects GLIBC requirements
above 2.35, private GLIBC symbols and additional loader ABIs. Recheck the whole
unpacked application and launch the AppImage inside the baseline before delivery:

```sh
node linux/audit-glibc.mjs dist/linux-unpacked
node linux/audit-glibc.mjs --json native-linux > native-abi.json
# In the named Ubuntu 22.04 container, under Xvfb + a compositing WM:
./Vela-<version>-linux-x86_64.AppImage --appimage-extract-and-run --no-sandbox
```

From `apps/vela-desktop` inside the container, set `VELA_NATIVE_BUILD_DIR` to a
scratch directory and `VELA_LGPL_PREFIX` to an empty installation prefix.
Run `sh linux/build-libraries.sh` to populate the prefix, then
`node linux/build.mjs` with the same environment to build `native-linux/`.
The prefix must contain `include/`, `lib/`, `notices/` and `provenance.json`:

```json
{
  "mpv": { "version": "git-3e8aa53ec1", "gpl": false },
  "ffmpeg": { "version": "8.0.1", "gpl": false, "nonfree": false },
  "sources": [{ "url": "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz", "sha256": "05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41" }],
  "libraries": ["libmpv.so.2", "libavcodec.so.62"]
}
```

List the complete non-platform dependency closure, not just those example
libraries. Include license texts, copyright notices, source archives or a valid
source offer, and exact build instructions for all bundled dependencies.
Distro mpv/FFmpeg builds commonly enable GPL; never put them in the payload.
Run `node linux/audit-glibc.mjs native-linux` before packaging. Reuse the
audited payload from the last release only if `linux/surface.c`,
`linux/build.mjs`, and `linux/build-libraries.sh` are unchanged since that
release. Otherwise rebuild and audit the payload.

Package Linux releases with
`node build.mjs --ui=<release-folder> --linux --native-linux=<payload-dir>`.
The Linux packager requires an executable `vela-mpv`, a `lib/libmpv.so*`
file, and `notices/mpv-build-options.json`. Use `--browser-only` for
intentional browser-only development packages. Check both installers before
upload as described in the [distribution guide](../../../docs/distribution.md#desktop-apps).

## Verification

Pure logic: `bun test apps/vela-desktop/linux/test`.
Runtime must verify actual frames beneath Electron, seek, tracks, fullscreen,
resize and live stalls. Playback position alone is insufficient: a failed video
output can leave audio playing. The host falls back if a video track exists but
no video output becomes configured within ten seconds.
