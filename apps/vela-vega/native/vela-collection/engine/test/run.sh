#!/usr/bin/env bash
set -euo pipefail
engine=$(cd "$(dirname "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
"${CXX:-clang++}" -std=c++17 -O2 -Wall -Wextra -Werror ${VEGA_COLLECTION_CXXFLAGS:-} \
  "$engine/CollectionEngine.cpp" "$engine/test/CollectionEngineTest.cpp" -o "$scratch/collection-test"
"$scratch/collection-test"
