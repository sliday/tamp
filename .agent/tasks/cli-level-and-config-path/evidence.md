# Evidence Bundle: cli-level-and-config-path

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T12:09:30+00:00
- Branch: `fix/cli-level-and-config-path`

## Acceptance criteria evidence

### AC1
- Status: PASS
- Requirement: `parseLevelFlag` separates `!found` from `raw === undefined || raw === ''` and preserves parity for valid/invalid/conflict `--level` inputs.
- Proof:
  - `bin/tamp.js:248-278` (`parseLevelFlag`): separates `if (!found) return { level: null, error: null }` (`L265`) from `if (raw === undefined || raw === '')` (`L266-268`), returning `[tamp] --level requires a value (1..9 or one of: ${validAliases})`.
  - `bin/tamp.js:280-299` (`parseCliFlags`): preserves `--level`/`--preset` mutual-exclusion conflict check and delegates to `parseLevelFlag` and `parsePresetArgv`.
  - `test/cli-hardening.test.js:416-458`: deterministic unit tests verifying `1..9`, all `LEVEL_ALIASES` keys, bare `['--level']`, `['-y', '--level']`, `['--level=']`, out-of-range (`0`, `10`), unknown (`bogus`, `-y`), and prototype keys (`toString`, `constructor`, `__proto__`).
  - `node --test test/cli-hardening.test.js` exited `0` (25/25 pass); see `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt`.
- Gaps:
  - None.

### AC2
- Status: PASS
- Requirement: CLI subprocesses for `node bin/tamp.js --level`, `-y --level`, and `--level=` exit `2` with `/--level/` on `stderr` without starting the proxy or TUI.
- Proof:
  - `bin/tamp.js:304-308` (`main`): parses CLI flags before subcommand/proxy startup, logs `parsedFlags.error` to `stderr`, and calls `process.exit(2)`.
  - `test/cli-hardening.test.js:460-467`: subprocess assertions for `['--level']`, `['-y', '--level']`, and `['--level=']` confirming exit code `2` and `stderr` matching `/--level/` and `/requires a value/`.
  - `node --test test/cli-hardening.test.js` exited `0`; see `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt` and `.agent/tasks/cli-level-and-config-path/raw/test-integration.txt`.
- Gaps:
  - None.

### AC3
- Status: PASS
- Requirement: Export `resolveConfigPath(env = process.env)` returning trimmed non-empty `env.TAMP_CONFIG` or falling back to `CONFIG_PATH`.
- Proof:
  - `bin/tamp.js:104-108` (`resolveConfigPath`): exported with `(typeof env?.TAMP_CONFIG === 'string' && env.TAMP_CONFIG.trim()) ? env.TAMP_CONFIG.trim() : CONFIG_PATH`.
  - `test/cli-hardening.test.js:469-477`: unit tests covering non-empty path, whitespace-padded path, empty string, whitespace-only string, non-string (`123`), omitted key (`{}`), and `null` `env`.
  - `node --test test/cli-hardening.test.js` exited `0`; see `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt`.
- Gaps:
  - None.

### AC4
- Status: PASS
- Requirement: Export `writeConfigField(field, value, configPath = resolveConfigPath())` with regex-escaped field matching, `0o700`/`0o600` creation modes, `CONFIG_TEMPLATE` seeding, and lossless update/uncomment/append semantics.
- Proof:
  - `bin/tamp.js:113-149` (`writeConfigField`): exported with default `configPath = resolveConfigPath()`, `mkdirSync(dir, { recursive: true, mode: 0o700 })` (`L115`), `escapedField = String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')` (`L124-126`), `CONFIG_TEMPLATE` fallback (`L120-122`), active/commented/append update order (`L128-147`), and `writeFileSync(configPath, lines.join('\n'), { mode: 0o600 })` (`L148`).
  - `test/cli-hardening.test.js:479-525`: verifies creation from `CONFIG_TEMPLATE` with `0o700`/`0o600` modes (skipped on `win32`), uncommenting `# level=5`, in-place active update without duplication, appending new keys, verbatim preservation of unrelated lines, and regex-special field name `foo.bar+baz` not matching `fooXbarbaz`.
  - `node --test test/cli-hardening.test.js` exited `0`; see `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt`.
- Gaps:
  - None.

### AC5
- Status: PASS
- Requirement: Wire `resolveConfigPath()` through `tamp init` (with `0o700`/`0o600`), `tamp settings` (`--help`, non-TTY error, `writeConfigField`, saved messages), and `tamp help`, leaving `install-service` untouched.
- Proof:
  - `bin/tamp.js:312-326` (`init`): resolves `configPath = resolveConfigPath()`, creates missing dir/file with `0o700`/`0o600`, prints `Created config file: ${configPath}` or `Config file exists: ${configPath}` without overwriting.
  - `bin/tamp.js:328-377` (`settings`/`config`): resolves `configPath = resolveConfigPath()` and uses it in `--help` (`L333`), non-TTY error (`L341`), `writeConfigField('level', payload.level, configPath)` (`L354`), `writeConfigField('TAMP_STAGES', payload.stages.join(','), configPath)` (`L359`), and saved confirmations (`L356`, `L361`).
  - `bin/tamp.js:620` (`help`): prints `\nConfig: ${resolveConfigPath()}`.
  - `bin/tamp.js:379-488` (`install-service`/`uninstall-service`): verified untouched in `git diff`.
  - `test/cli-hardening.test.js:527-568`: isolated-tmpdir subprocess tests for `init` (create with `0o700`/`0o600` + default path untouched + non-destructive rerun), `settings --help`, non-TTY `settings`, and `help`.
  - See `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt` and `.agent/tasks/cli-level-and-config-path/raw/test-integration.txt`.
- Gaps:
  - None.

### AC6
- Status: PASS
- Requirement: Preserve all pre-existing tests in `test/cli-hardening.test.js` untouched and add deterministic unit & isolated-tmpdir subprocess tests covering all specified scenarios.
- Proof:
  - `test/cli-hardening.test.js:1-398`: pre-existing suites and assertions preserved untouched (only imports extended at `L4-18` and new suite appended at `L400-569`).
  - `test/cli-hardening.test.js:400-569`: 6 new tests using `mkdtempSync` + `afterEach` cleanup covering all 5 required areas in `AC6`.
  - `node --test test/cli-hardening.test.js` exited `0` (25/25 pass, 7 suites); see `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt`.
- Gaps:
  - None.

### AC7
- Status: PASS
- Requirement: Strict scope (`bin/tamp.js`, `test/cli-hardening.test.js`), plain Node.js ESM JavaScript, zero new dependencies, minimal diff, no `process.env.TAMP_STAGES` mutation, no push/commit to `main`.
- Proof:
  - `git diff --name-only` reports only `bin/tamp.js` and `test/cli-hardening.test.js`; see `.agent/tasks/cli-level-and-config-path/raw/lint.txt`.
  - `node --check bin/tamp.js test/cli-hardening.test.js` exited `0`; see `.agent/tasks/cli-level-and-config-path/raw/build.txt`.
  - Branch is `fix/cli-level-and-config-path`.
- Gaps:
  - None.

### AC8
- Status: PASS
- Requirement: Full verification gate (`node --test test/cli-hardening.test.js`, `npm test`, `node smoke.js`) exits `0` with zero failures.
- Proof:
  - `node --test test/cli-hardening.test.js`: exit `0` (25/25 pass).
  - `npm test`: exit `0` (1083/1083 pass across 244 suites + `bench/retrieval-eval.js` `PASS`).
  - `node smoke.js`: exit `0` (all 6 smoke checks passed).
  - See `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt` and `.agent/tasks/cli-level-and-config-path/raw/test-integration.txt`.
- Gaps:
  - None.

## Commands run
- `node --check bin/tamp.js test/cli-hardening.test.js` -> exit `0`
- `node --test test/cli-hardening.test.js` -> exit `0` (25 pass, 0 fail)
- `git diff --name-only` -> `bin/tamp.js`, `test/cli-hardening.test.js`
- `git diff --stat` -> 2 files changed, 209 insertions(+), 26 deletions(-)
- `npm test` -> exit `0` (1083 pass, 0 fail + retrieval eval PASS)
- `node smoke.js` -> exit `0` (6/6 smoke checks PASS)

## Raw artifacts
- `.agent/tasks/cli-level-and-config-path/raw/build.txt`
- `.agent/tasks/cli-level-and-config-path/raw/lint.txt`
- `.agent/tasks/cli-level-and-config-path/raw/test-unit.txt`
- `.agent/tasks/cli-level-and-config-path/raw/test-integration.txt`
- `.agent/tasks/cli-level-and-config-path/raw/screenshot-1.png` (CLI-only task; placeholder retained for schema completeness)

## Known gaps
- None.
