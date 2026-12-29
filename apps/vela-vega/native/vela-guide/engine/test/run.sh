#!/usr/bin/env bash
set -euo pipefail
engine=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
"${CXX:-clang++}" -std=c++17 -O2 -Wall -Wextra -Werror ${VEGA_GUIDE_CXXFLAGS:-} \
  "$engine/GuideEngine.cpp" "$engine/test/GuideEngineTest.cpp" -o "$scratch/guide-test"
"$scratch/guide-test" "$engine/test/payload.jsonl" "$@"
