#!/usr/bin/env bash
# Launches a packaged Vela the way desktops do and checks the window that opens.
# Needs Xvfb, xcompmgr, cc, libx11-dev, gdbus, gnome-keyring, a session bus (dbus-run-session) and Node 22+. Usage: launch-smoke.sh <label> <Vela command> <evidence folder>
set -euo pipefail
here=$(dirname "$(realpath "$0")")
label=$1 app=$(realpath "$2") evidence=$(realpath "$3")
scratch=$(mktemp -d)
server= owner= vela=
stop() { [[ -z $1 ]] || { kill -- "$1" 2>/dev/null || true; wait "${1#-}" 2>/dev/null || true; }; }
cleanup() {
  if [[ -n $vela ]]; then stop_vela; fi
  stop "$owner"; stop "$server"
  rm -rf "${scratch:?}"
}
trap cleanup EXIT
# Vela asks for a keyring before it lets anyone sign in, so give this session an unlocked one of its own.
export XDG_DATA_HOME="$scratch/data" XDG_RUNTIME_DIR="$scratch/run"
mkdir -p "$XDG_DATA_HOME"; mkdir -m 700 "$XDG_RUNTIME_DIR"
printf smoke | gnome-keyring-daemon --unlock --components=secrets >/dev/null
cc -o "$scratch/owner" "$here/compositor-owner.c" -lX11
Xvfb :98 -screen 0 1280x800x24 +extension GLX >/dev/null 2>&1 & server=$!
export DISPLAY=:98
sleep 2

port=9333
browser_pid() {
  ss -Hltnp "sport = :$port" | sed -nE 's/.*pid=([0-9]+).*/\1/p' | head -n 1
}
# Vela can start itself again under X11 (linux/ozone.js); that copy leaves the process group.
stop_vela() {
  local relaunched
  relaunched=$(browser_pid)
  stop "-$vela"
  if [[ -n $relaunched ]]; then kill "$relaunched" 2>/dev/null || true; fi
  vela=
}

# run <case> <native yes|no> <x11 flag yes|no> [VAR=value ...] -- <compositor command>
run() {
  local name=$1 native=$2 flag=$3; shift 3
  local overrides=()
  while [[ $1 != -- ]]; do overrides+=("$1"); shift; done
  shift
  local log="$evidence/$label-$name.log"
  port=$((port + 1))
  "$@" & owner=$!
  sleep 1
  setsid env VELA_DEBUG_PORT=$port VELA_DATA_DIR="$scratch/$name" "${overrides[@]}" "$app" >"$log" 2>&1 & vela=$!
  node "$here/launch-page.mjs" $port "$native" "$evidence/$label-$name.png" || { tail -40 "$log"; exit 1; }
  # The browser process owns this launch’s DevTools port.
  local browser found=no
  browser=$(ps -p "$(browser_pid)" -o args=)
  if [[ $browser == *--ozone-platform=x11* ]]; then found=yes; fi
  [[ $found = "$flag" ]] || { echo "$label $name: X11 flag $found, want $flag: $browser" >&2; exit 1; }
  # The package carries its D-Bus library, and the desktop can read Vela's media player.
  gdbus call --session -d org.mpris.MediaPlayer2.vela -o /org/mpris/MediaPlayer2 \
    -m org.freedesktop.DBus.Properties.Get org.mpris.MediaPlayer2 Identity | grep -q "'Vela'" ||
    { echo "$label $name: no media player on the session bus" >&2; tail -40 "$log"; exit 1; }
  if grep -q 'restarting under X11' "$log"; then echo "relaunched itself" >"$evidence/$label-$name.relaunched"; fi
  echo "$label $name: ok (native $native, X11 flag $found)"
  stop_vela
  stop "$owner"; owner=
  sleep 1
}

run x11 yes no -- xcompmgr
# These desktops draw the native video above the controls (ozone.js coversControls).
run gnome no no XDG_CURRENT_DESKTOP=GNOME -- xcompmgr
# By its session variable: KDE's name would also ask Chromium for KWallet, which is not here.
run kde no no KDE_FULL_SESSION=true -- xcompmgr
run wayland no yes WAYLAND_DISPLAY=wayland-smoke -- xcompmgr
run wayland-force yes yes WAYLAND_DISPLAY=wayland-smoke VELA_LINUX_NATIVE=force -- xcompmgr
# Without a Wayland variable the probe itself has to recognise these two.
run satellite no no -- "$scratch/owner" xwayland-satellite
run hyprland no no -- "$scratch/owner" 'Hyprland :D' utf8
run hyprland-off no yes WAYLAND_DISPLAY=wayland-smoke VELA_LINUX_NATIVE=off -- "$scratch/owner" 'Hyprland :D' utf8
run hyprland-force yes yes WAYLAND_DISPLAY=wayland-smoke VELA_LINUX_NATIVE=force -- "$scratch/owner" 'Hyprland :D' utf8
