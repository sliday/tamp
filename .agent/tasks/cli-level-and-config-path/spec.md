# Task Spec: cli-level-and-config-path

## Metadata
- Task ID: cli-level-and-config-path
- Status: FROZEN
- Created: 2026-12-01T12:04:09+00:00
- Frozen: 2026-12-01T12:05:00+00:00
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- `AGENTS.md`
- `LEARNED.md`
- `bin/tamp.js`
- `config.js`
- `test/cli-hardening.test.js`

## Original task statement
Fix T-21 (RICE #1, score 6.3): Fix bare `--level` missing-value validation and honor `TAMP_CONFIG` across CLI config operations in `bin/tamp.js`.
1. In `bin/tamp.js` `parseLevelFlag(argv)`, separate `!found` from `raw === undefined || raw === ''` so bare `--level` (e.g. `tamp --level` or `tamp -y --level`) returns a validation error (matching `parsePresetArgv` and exiting `2` in CLI subprocesses) instead of silently ignoring `--level`.
2. Add and export `resolveConfigPath(env = process.env)` returning `(typeof env?.TAMP_CONFIG === 'string' && env.TAMP_CONFIG.trim()) ? env.TAMP_CONFIG.trim() : CONFIG_PATH` (matching `config.js` precedence), and wire it consistently through `writeConfigField(field, value, configPath = resolveConfigPath())`, `tamp init`, `tamp settings` (`--help`, non-TTY error, `writeConfigField` call, and saved output), and `tamp help`.
3. Export `writeConfigField` (with regex-escaped field matching and owner-only `0o700`/`0o600` creation modes) and ensure `tamp init` also creates directories/config with owner-only `0o700`/`0o600` modes.
4. Preserve all pre-existing tests in `test/cli-hardening.test.js` untouched and add deterministic unit & subprocess CLI tests covering bare `--level` (unit + subprocess exit `2`), `resolveConfigPath`, `writeConfigField` updating commented/active/new fields without clobbering unrelated lines, and subprocess `tamp init` + `tamp settings --help` + `tamp help` honoring `TAMP_CONFIG` in an isolated tmpdir.

## Acceptance criteria

- **AC1 (`parseLevelFlag` missing-value validation & existing flag parity)**:
  - In `bin/tamp.js`, `parseLevelFlag(argv = [])` separates `if (!found) return { level: null, error: null }` from `if (raw === undefined || raw === '') return { level: null, error: \`[tamp] --level requires a value (1..9 or one of: ${validAliases})\` }`.
  - `parseCliFlags(['--level'])`, `parseCliFlags(['-y', '--level'])`, and `parseCliFlags(['--level='])` each return `{ level: null, preset: null, error }` where `error` is a non-empty string matching `/--level/`.
  - All valid `--level` inputs (`1..9` via `--level N` or `--level=N`, and every key of `LEVEL_ALIASES`: `conservative`, `balanced`, `aggressive`, `max`), invalid values (`0`, `10`, `bogus`, prototype keys `toString`, `constructor`, `__proto__`), and `--level` + `--preset` mutual-exclusion conflict checks continue to behave identically.

- **AC2 (CLI subprocess exit code and stderr for bare `--level`)**:
  - Running `node bin/tamp.js --level` and `node bin/tamp.js -y --level` (as well as `node bin/tamp.js --level=`) exits with code `2` and prints an error matching `/--level/` to `stderr` without starting the proxy or entering interactive mode.

- **AC3 (`resolveConfigPath` helper and export)**:
  - `bin/tamp.js` exports `resolveConfigPath(env = process.env)`.
  - Implementation returns `(typeof env?.TAMP_CONFIG === 'string' && env.TAMP_CONFIG.trim()) ? env.TAMP_CONFIG.trim() : CONFIG_PATH`.
  - Behavior:
    - Non-empty `env.TAMP_CONFIG` returns that path.
    - Whitespace-padded `env.TAMP_CONFIG` returns the trimmed path.
    - Empty (`""`), whitespace-only (`"   "`), non-string, or omitted `env.TAMP_CONFIG` (including omitted/nullish `env`) falls back to `CONFIG_PATH`.

- **AC4 (`writeConfigField` export, regex escaping, owner-only creation modes, and lossless update semantics)**:
  - `bin/tamp.js` exports `writeConfigField(field, value, configPath = resolveConfigPath())`.
  - Escapes regex metacharacters in `field` (e.g. `String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')`) when constructing `activeRe` and `commentedRe`.
  - Creates the parent directory with `mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 })` and writes the config file with `writeFileSync(configPath, ..., { mode: 0o600 })`.
  - If `configPath` does not exist, seeds content from `CONFIG_TEMPLATE` before applying the update.
  - Updates the first active `field=...` line in place; otherwise uncomments and replaces the first `# field=...` line; otherwise appends `field=...` (preceded by a newline boundary when the existing body lacks a trailing blank line). Preserves all unrelated comments, blank lines, and settings verbatim.

- **AC5 (`TAMP_CONFIG` wiring across `tamp init`, `tamp settings`, `tamp help`, and owner-only modes in `tamp init`)**:
  - `tamp init`: resolves `const configPath = resolveConfigPath()`. When missing, creates `dirname(configPath)` with `{ recursive: true, mode: 0o700 }`, writes `CONFIG_TEMPLATE` with `{ mode: 0o600 }`, and prints `Created config file: ${configPath}`. When already present, prints `Config file exists: ${configPath}` and file contents without modifying the file. Never reads or writes `~/.config/tamp/config` when `TAMP_CONFIG` is set.
  - `tamp settings` / `tamp config`: resolves `const configPath = resolveConfigPath()` and uses it consistently in:
    - `--help` / `-h` output (`Writes to: ${configPath}`),
    - non-TTY error message (`[tamp] settings requires an interactive terminal (TTY). Edit ${configPath} directly.`),
    - `writeConfigField('level', payload.level, configPath)` and `writeConfigField('TAMP_STAGES', payload.stages.join(','), configPath)`,
    - saved confirmation messages (`Saved level=${payload.level} to ${configPath}` and `Saved TAMP_STAGES=${payload.stages.join(',')} to ${configPath}`).
  - `tamp help` / `--help` / `-h`: prints `\nConfig: ${resolveConfigPath()}`.

- **AC6 (Deterministic unit & subprocess tests in `test/cli-hardening.test.js` with existing tests preserved)**:
  - All pre-existing tests and assertions in `test/cli-hardening.test.js` remain completely untouched.
  - New deterministic unit and subprocess tests in `test/cli-hardening.test.js` cover:
    1. `parseCliFlags`: rejects bare `['--level']`, `['-y', '--level']`, `['--level=']`, out-of-range (`'0'`, `'10'`), and prototype keys (`'toString'`, `'constructor'`, `'__proto__'`), while accepting `1..9` and all `LEVEL_ALIASES` keys.
    2. Subprocess `node bin/tamp.js --level` and `node bin/tamp.js -y --level` exiting `2` with `stderr` matching `/--level/`.
    3. `resolveConfigPath`: custom `TAMP_CONFIG`, whitespace-padded `TAMP_CONFIG`, empty/whitespace-only `TAMP_CONFIG`, and omitted `TAMP_CONFIG`.
    4. `writeConfigField`: creates a new config from `CONFIG_TEMPLATE` with `0o600` mode (skipping POSIX mode assertion on `process.platform === 'win32'`), uncomments & updates `# level=5`, updates an active `level=...` line in place, appends a new key, preserves unrelated lines verbatim, and safely handles regex-special field names (e.g., `foo.bar+baz` does not match `fooXbarbaz`).
    5. Subprocess `TAMP_CONFIG=<tmp>/custom.cfg` tests (using an isolated `mkdtempSync` directory cleaned up after tests):
       - `TAMP_CONFIG=<tmp>/custom.cfg node bin/tamp.js init` exits `0`, creates `<tmp>/custom.cfg` (mode `0o600` on non-`win32`), prints `<tmp>/custom.cfg`, and never touches `~/.config/tamp/config`;
       - Re-running `TAMP_CONFIG=<tmp>/custom.cfg node bin/tamp.js init` exits `0` and reports the existing file without overwriting custom edits;
       - `TAMP_CONFIG=<tmp>/custom.cfg node bin/tamp.js settings --help` exits `0` and prints `<tmp>/custom.cfg`;
       - `TAMP_CONFIG=<tmp>/custom.cfg node bin/tamp.js help` exits `0` and prints `<tmp>/custom.cfg`.

- **AC7 (Strict scope, minimal diff, and runtime constraints)**:
  - Production and test edits are strictly limited to `bin/tamp.js` and `test/cli-hardening.test.js`.
  - Plain Node.js ESM JavaScript only (no TypeScript), zero new external dependencies, minimal diff with no unrelated formatting or comment churn.
  - Does not mutate `process.env.TAMP_STAGES` or push/commit to `main`.

- **AC8 (Full verification gate passes)**:
  - `node --test test/cli-hardening.test.js`, `npm test`, and `node smoke.js` all exit `0` with zero failures.

## Constraints
- Stack: Node.js ESM, plain JavaScript — no TypeScript.
- Zero new external dependencies.
- Minimal diff: edit only `bin/tamp.js` and `test/cli-hardening.test.js` (plus `.agent/tasks/cli-level-and-config-path/` proof-loop artifacts).
- Keep all pre-existing tests in `test/cli-hardening.test.js` untouched.
- Never mutate `process.env.TAMP_STAGES` in CLI startup paths (per `LEARNED.md`).
- Never write to the user's real `~/.config/tamp/config` during tests — always isolate with `TAMP_CONFIG` pointing into a temporary directory created via `mkdtempSync` and removed in `afterEach`/`finally`.
- Never push to `main`.

## Non-goals
- Do **not** modify `install-service` (systemd `EnvironmentFile=-${CONFIG_PATH}` or launchd plist generation).
- Do **not** modify `config.js`, `metadata.js`, `compress.js`, `index.js`, `bin/ui/*`, or any file other than `bin/tamp.js` and `test/cli-hardening.test.js`.
- Do **not** refactor `readStagesSetting()` or other unrelated CLI subcommands (`status`, `stop`, `compress-config`, `version`).
- Do **not** change compression stage behavior, level-to-stage mapping, or `parsePresetArgv` semantics.

## Ambiguity resolutions
1. **Bare `--level` followed by another flag (e.g. `['--level', '-y']`)**: `raw` is `'-y'`, which fails both `/^-?\d+$/` and `Object.hasOwn(LEVEL_ALIASES, raw)` and returns `[tamp] invalid --level=-y — expected 1..9 or one of: ...` (matching `parsePresetArgv(['--preset', '-y'])`). Bare trailing `['--level']` and `['-y', '--level']` have `found === true` and `raw === undefined`, returning `[tamp] --level requires a value (1..9 or one of: ${validAliases})`.
2. **Error format for missing `--level` value**: Reuse the exact existing empty-string error message in `parseLevelFlag` (`[tamp] --level requires a value (1..9 or one of: ${validAliases})`), mirroring `parsePresetArgv`'s `if (raw === undefined || raw === '')` check.
3. **`tamp help` command list line vs footer `Config:` line**: Keep the command description line `  init                Create config file (~/.config/tamp/config)` as documentation of the default, while dynamically printing `\nConfig: ${resolveConfigPath()}` on the `Config:` line.
4. **POSIX permissions on newly created files vs existing files & Windows**: `mkdirSync(..., { recursive: true, mode: 0o700 })` and `writeFileSync(..., { mode: 0o600 })` apply owner-only modes on newly created directories/files on POSIX (unaffected by typical `0o022` umask since owner bits are preserved). Permission assertions in tests check `(statSync(path).mode & 0o777) === 0o600` (and `0o700` for newly created parent dir if checked) and skip mode checks when `process.platform === 'win32'`.
5. **Regex escaping in `writeConfigField`**: Escape `field` via `String(field).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')` before interpolating into `activeRe` and `commentedRe` so dots, pluses, brackets, or other regex metacharacters match literally rather than acting as wildcards/quantifiers.
6. **Subprocess test isolation for `~/.config/tamp/config`**: Subprocess `tamp init` / `settings --help` / `help` tests pass `env: { ...process.env, TAMP_CONFIG: customCfgPath }` pointing into a fresh `mkdtempSync` directory; verify `<tmp>/custom.cfg` is created/printed and check that the default config path was not modified (or test in an isolated `HOME` / verify `customCfgPath` existence and output).

## Verification plan
- **Build**: N/A (plain Node.js ESM JavaScript, no build step).
- **Targeted unit & subprocess tests**:
  - `node --test test/cli-hardening.test.js` (must exit `0` with all pre-existing and new tests passing).
- **Full test suite**:
  - `npm test` (`node --test test/*.test.js`, must exit `0`).
- **Smoke check**:
  - `node smoke.js` (must exit `0`).
- **Diff & scope check**:
  - `git status --short` and `git diff --stat` confirm only `bin/tamp.js` and `test/cli-hardening.test.js` (plus `.agent/tasks/cli-level-and-config-path/` artifacts) changed, with all pre-existing tests in `test/cli-hardening.test.js` preserved untouched.
- **Manual / spot checks**:
  - Verify `TAMP_CONFIG` subprocess output for `init`, `settings --help`, and `help` prints the overridden path.
  - Verify `node bin/tamp.js --level` and `node bin/tamp.js -y --level` exit `2` with `/--level/` on `stderr`.
