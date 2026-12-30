# Working in Vela

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [architecture](docs/architecture.md).
Work in `apps/vela`, `packages/*` and `modules/vela-player`. Never edit
`vendor/exact`. Preserve unrelated working changes and commit only your files.

Prioritize implementation and clean module boundaries. The routine check is
`bun run typecheck` (or `bun x tsc --noEmit -p apps/vela` for a quick app-only
pass) and `bun run test`; run `bun run check:skins` after changing skin
documents or the resolver. CI runs all three, plus a Windows host build, on
every push and pull request to `main`. Respect explicit no-check assignments,
and do not run Exact's maintainer checks.

Page controls share one row total on every platform and in every skin. Search,
filters, sort, server choice, and any tabs alongside them all count toward that
row. Put controls that do not fit behind the single Filters button. Never add a
second row.

Tests use Bun's built-in runner and live beside the code in `test/` folders
(`packages/*/test`, `modules/*/test`, `mock-server/test`). Add tests for pure
logic you change: behaviour, not snapshots. Do not add new test frameworks,
lint or coverage tooling without coordinating with maintainers.

Inspect UI/playback changes in the app before claiming verification. Code-only
workers must identify the exact flow still requiring a runtime look. Coordinate
shared wiring, protocol, exports and dependency changes with maintainers.

Release gates live in `tests/e2e`, not in a by-hand lab checklist. Use exact
`expect` assertions and committed `.e2e/cache` recordings; `agent.assert` is
exploratory only. CI must run release suites with `--strict-cache` and make no
model calls. Put deterministic faults and markers in `mock-server/` and restore
watch state after every suite. The coordinator sets
`VELA_E2E_ENV` to the mode-600 dotenv file for the dedicated lab viewer and runs
`tools/e2e-gate.sh`.

Native e2e means simulators/emulators only, one at a time and muted. Check
memory first, shut the target down afterward, and use
`VELA_NATIVE_LOCK=$HOME/.bb/thread-storage/vela-orch/native.lock` for native
builds. Never drive the Basement Apple TV or an owner's device. Plex test
secrets stay inside the harness; never print, copy, revoke, or request them.
