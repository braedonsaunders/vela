#!/bin/sh
# Shared tvOS project checks for Expo development, device builds and TestFlight.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)

source_pods_resolved() {
  manifest=$1/Pods/Manifest.lock
  [ -f "$manifest" ] &&
    cmp -s "$1/Podfile.lock" "$manifest" &&
    grep -Eq '^  - React-Core \(' "$manifest" &&
    ! grep -Eq '^[[:space:]]+- React-Core-prebuilt([[:space:](/:]|$)' "$manifest"
}

require_source_pods() {
  if ! source_pods_resolved "$1"; then
    echo "apple-tv: $1 must have synchronized source React Core Pods (React-Core without React-Core-prebuilt). Run a clean tvOS prebuild with Pods installed." >&2
    return 1
  fi
}

project_current() {
  project=$1/Vela.xcodeproj/project.pbxproj
  properties=$1/Podfile.properties.json
  grep -Fq 'SDKROOT = appletvos' "$project" 2>/dev/null &&
    grep -Fq 'VelaTopShelfExtension.appex' "$project" 2>/dev/null &&
    grep -Fq '"EXPO_USE_PRECOMPILED_MODULES": "false"' "$properties" 2>/dev/null &&
    grep -Fq '"ios.buildReactNativeFromSource": "true"' "$properties" 2>/dev/null &&
    grep -Fq "ENV['RCT_USE_PREBUILT_RNCORE'] = '0' # @vela/apple-player: patched tvOS remote events" "$1/Podfile" 2>/dev/null &&
    source_pods_resolved "$1"
}

case "${1:-}" in
  current) project_current "${2:-$root/apps/vela/ios}" ;;
  require-source-pods) require_source_pods "${2:-$root/apps/vela/ios}" ;;
  run)
    shift
    cd "$root/apps/vela"
    export EXPO_TV=1
    if ! project_current ios; then
      bun x expo prebuild --platform ios --clean
    fi
    require_source_pods ios
    exec bun x expo run:ios ${1+"$@"}
    ;;
  *) echo "usage: $0 current [ios-dir] | require-source-pods [ios-dir] | run [expo-options]" >&2; exit 2 ;;
esac
