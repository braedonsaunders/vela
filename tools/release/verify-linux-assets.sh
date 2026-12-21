#!/bin/sh
# Run on the Linux release host before uploading the installers.
set -eu

if [ "$#" -eq 0 ]; then
  echo "Usage: sh tools/release/verify-linux-assets.sh <asset.deb|asset.AppImage> ..." >&2
  exit 1
fi

for asset do
  case "$asset" in
    /*) ;;
    *) asset="$PWD/$asset" ;;
  esac
  (
    scratch=$(mktemp -d)
    trap 'rm -rf "$scratch"' EXIT
    case "$asset" in
      *.deb)
        dpkg-deb --extract "$asset" "$scratch"
        helper="$scratch/opt/Vela/resources/native-linux/vela-mpv"
        ;;
      *.AppImage)
        cd "$scratch"
        "$asset" --appimage-extract resources/native-linux/vela-mpv >/dev/null
        helper="$scratch/squashfs-root/resources/native-linux/vela-mpv"
        ;;
      *)
        echo "Unsupported Linux installer: $asset" >&2
        exit 1
        ;;
    esac
    if [ ! -f "$helper" ] || [ ! -x "$helper" ]; then
      echo "$asset is missing executable resources/native-linux/vela-mpv" >&2
      exit 1
    fi
    echo "Verified native mpv helper in $asset"
  )
done
