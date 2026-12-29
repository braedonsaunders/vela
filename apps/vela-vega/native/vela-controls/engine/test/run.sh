#!/usr/bin/env bash
set -euo pipefail
engine=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
compiler=$(printenv CXX || command -v clang++)
flags=$(printenv VEGA_CONTROLS_CXXFLAGS || true)
"$compiler" -std=c++17 -O2 -Wall -Wextra -Werror $flags \
  "$engine/ControlsEngine.cpp" "$engine/test/ControlsEngineTest.cpp" -o "$scratch/controls-test"
"$scratch/controls-test"
