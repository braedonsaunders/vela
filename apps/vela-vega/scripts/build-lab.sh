#!/usr/bin/env bash
set -euo pipefail

# Convenience wrapper for lab builds against the Ether lab server without dirtying lab-build.json.
# Usage:
#   bash scripts/build-lab.sh [--server http://10.77.0.1:32550] [--skin index] [--return-to /live] [--probe-media]

APP_DIR=$(cd "$(dirname "$0")/.." && pwd)
SERVER="http://10.77.0.1:32550"
SKIN="index"
RETURN_TO=""
PROBE_MEDIA=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --server) SERVER="$2"; shift 2 ;;
    --skin) SKIN="$2"; shift 2 ;;
    --return-to) RETURN_TO="$2"; shift 2 ;;
    --probe-media) PROBE_MEDIA=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

cd "$APP_DIR"
ORIG=$(cat lab-build.json)
restore() { printf '%s\n' "$ORIG" > "$APP_DIR/lab-build.json"; }
trap restore EXIT

node -e '
  const fs = require("node:fs");
  const out = {};
  if (process.argv[1]) out.server = process.argv[1];
  if (process.argv[2]) out.skin = process.argv[2];
  if (process.argv[3]) out.returnTo = process.argv[3];
  if (process.argv[4] === "1") out.probeMedia = true;
  if (process.env.VELA_VEGA_GUIDE_DIAGNOSTICS === "1") out.guideDiagnostics = true;
  fs.writeFileSync("lab-build.json", JSON.stringify(out, null, 2) + "\n");
' "$SERVER" "$SKIN" "$RETURN_TO" "$PROBE_MEDIA"

npm run build:app
sha256sum build/armv7-release/vela-vega_armv7.vpkg
