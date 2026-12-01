# Evidence Bundle: lifecycle-health-pid-hardening

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T08:41:00+00:00
- Branch: `fix/lifecycle-health-pid-hardening`
- Changed code files: `bin/lifecycle.js`, `test/lifecycle.test.js`

## Acceptance criteria evidence

### AC1: Strict numeric port validation (`normalizePort(port)`) across PID and probe APIs
- Status: PASS
- Proof:
  - `bin/lifecycle.js:9-18` (`normalizePort`): accepts `typeof port === 'number'` iff `Number.isInteger(port) && port >= 1 && port <= 65535`; accepts `typeof port === 'string'` iff `/^[1-9]\d{0,4}$/.test(port)` and `Number(port) >= 1 && Number(port) <= 65535`; returns `null` for all other inputs.
  - `bin/lifecycle.js:20-26` (`pidFilePath`): calls `normalizePort(port)`, throws `RangeError` on `null`, otherwise returns `join(TAMP_DIR, \`tamp-${validPort}.pid\`)`.
  - `bin/lifecycle.js:40-49` (`writePidFile`): calls `normalizePort(port)` and throws `RangeError` before `mkdirSync` or `writeFileSync`.
  - `bin/lifecycle.js:51-60` (`readPidFile`): returns `null` immediately on `validPort === null` before calling `resolvePidPath` / `readFileSync`.
  - `bin/lifecycle.js:62-66` (`clearPidFile`): returns `undefined` immediately on `validPort === null` before calling `resolvePidPath` / `unlinkSync`.
  - `bin/lifecycle.js:98-100` (`checkPort`): returns `Promise.resolve(false)` immediately on `validPort === null` before calling `http.get`.
  - `bin/lifecycle.js:121-123` (`fetchHealth`): returns `Promise.resolve(null)` immediately on `validPort === null` before calling `http.get`.
  - Verified by `test/lifecycle.test.js:326-409` (`describe('strict numeric port validation', ...)` — 7 tests covering 29 invalid/traversal inputs across all 6 functions plus numeric string normalization). See `.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC2: Bounded `fetchHealth` response accumulation with `settled` once-guard
- Status: PASS
- Proof:
  - `bin/lifecycle.js:121-165` (`fetchHealth`): signature `fetchHealth(port, timeoutMs = 1500, { maxBytes = 65536 } = {})`.
  - `bin/lifecycle.js:124`: validates `maxBytes` via `Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 65536`.
  - `bin/lifecycle.js:126-131`: `settled` once-flag and `done(val)` guard ensure `resolve` is called at most once; `res.on('error', () => done(null))` prevents unhandled stream errors.
  - `bin/lifecycle.js:141-152`: tracks byte count (`totalBytes += buf.length`) across chunks; when `totalBytes > resolvedMaxBytes`, calls `done(null)`, `res.destroy()`, and `req.destroy()` immediately without buffering the overflowing chunk.
  - `bin/lifecycle.js:153-157`: parses JSON when `totalBytes <= resolvedMaxBytes` (inclusive cap) and settles `null` on invalid JSON; preserves non-200 (`res.resume(); done(null)`), request error, and timeout (`done(null); req.destroy()`) handling.
  - Verified by `test/lifecycle.test.js:411-527` (`describe('fetchHealth bounded response accumulation', ...)` — 6 tests covering >64 KiB single-chunk, >64 KiB multi-chunk streaming without hanging, exact 64 KiB boundary, custom `maxBytes` inclusive/overflow, valid string port probing, and invalid `maxBytes` fallback). See `.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC3: `checkPort` `settled` once-guard
- Status: PASS
- Proof:
  - `bin/lifecycle.js:98-119` (`checkPort`): adds `settled` once-flag and `done(val)` helper across `res` response (`res.resume(); done(res.statusCode === 200)`), `res.on('error', () => done(false))`, `req.on('error', () => done(false))`, and `req.setTimeout(timeoutMs, () => { done(false); req.destroy() })`.
  - Verified by `test/lifecycle.test.js:200-206`, `test/lifecycle.test.js:383-387`, and `test/lifecycle.test.js:497-504`. See `.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC4: Owner-only permissions in `writePidFile` with Phase 4 symlink preservation
- Status: PASS
- Proof:
  - `bin/lifecycle.js:45`: `mkdirSync(TAMP_DIR, { recursive: true, mode: 0o700 })`.
  - `bin/lifecycle.js:47`: `writeFileSync(file, \`${process.pid}\n${Date.now()}\n\`, { mode: 0o600 })`.
  - `bin/lifecycle.js:32-38` (`resolvePidPath`): unchanged Phase 4 symlink resolution (`existsSync(p)` -> `realpathSync(p)`), called via `resolvePidPath(validPort)` in `writePidFile`, `readPidFile`, and `clearPidFile`.
  - Verified by `test/lifecycle.test.js:266-324` (`Phase 4: symlink-safe PID path resolution` — passing) and `test/lifecycle.test.js:529-544` (`PID file owner-only permissions` — asserts `(statSync(file).mode & 0o077) === 0`, skipped on `win32`). See `.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC5: Deterministic unit and local HTTP server tests in `test/lifecycle.test.js`
- Status: PASS
- Proof:
  - All 28 pre-existing tests (`test/lifecycle.test.js:32-324`) remain unmodified and passing.
  - Added 3 deterministic suites (14 new tests, 42 total passing in `75.9ms`):
    - `test/lifecycle.test.js:326-409`: port validation across `pidFilePath`, `writePidFile`, `readPidFile`, `clearPidFile`, `checkPort`, `fetchHealth` + valid string port normalization and round-trip.
    - `test/lifecycle.test.js:411-527`: local ephemeral `http.createServer` with `srv.closeAllConnections?.()` + `srv.close` teardown testing default 64 KiB overflow (single-chunk and streamed multi-chunk), exact boundary, custom `maxBytes`, numeric string port, and invalid `maxBytes` fallback.
    - `test/lifecycle.test.js:529-544`: owner-only `0o600` PID file permission check (`{ skip: process.platform === 'win32' }`) with pre-unlink and `afterEach` cleanup.
  - See `.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC6: Code quality, style, and diff discipline
- Status: PASS
- Proof:
  - Plain Node.js ESM JavaScript matching repository conventions; no TypeScript, no build step.
  - `git diff -- package.json` is empty (zero new external dependencies).
  - `git diff --stat -- bin/lifecycle.js test/lifecycle.test.js`: 2 files changed (`bin/lifecycle.js` +84/-18, `test/lifecycle.test.js` +220/-1 for adding `statSync` import and appending new tests).
  - See `.agent/tasks/lifecycle-health-pid-hardening/raw/lint.txt` and `.agent/tasks/lifecycle-health-pid-hardening/raw/build.txt`.
- Gaps:
  - None.

### AC7: Verification gates pass
- Status: PASS
- Proof:
  - `node --check bin/lifecycle.js test/lifecycle.test.js`: exit `0` (`.agent/tasks/lifecycle-health-pid-hardening/raw/build.txt`).
  - `node --test test/lifecycle.test.js`: exit `0` — 42/42 tests pass, 13 suites, 0 fail (`.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`).
  - `npm test`: exit `0` — 1046/1046 tests pass, 241 suites, 0 fail + `bench/retrieval-eval.js` PASS (`.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`).
  - `node smoke.js`: exit `0` — All 6 checks passed (`.agent/tasks/lifecycle-health-pid-hardening/raw/test-integration.txt`).
- Gaps:
  - None.

## Commands run
- `node -v` -> `v22.17.0` (exit 0)
- `node --check bin/lifecycle.js test/lifecycle.test.js` -> exit 0
- `git status --short` -> `bin/lifecycle.js`, `test/lifecycle.test.js`, `.agent/tasks/lifecycle-health-pid-hardening/` (plus pre-existing `.agent/todo-design-list.md`)
- `git diff --stat -- bin/lifecycle.js test/lifecycle.test.js` -> `2 files changed, 304 insertions(+), 19 deletions(-)`
- `git diff -- package.json` -> empty (exit 0)
- `node --test test/lifecycle.test.js` -> exit 0 (42/42 pass)
- `npm test` -> exit 0 (1046/1046 pass + `bench/retrieval-eval.js` PASS)
- `node smoke.js` -> exit 0 (All checks passed!)

## Raw artifacts
- `.agent/tasks/lifecycle-health-pid-hardening/raw/build.txt`
- `.agent/tasks/lifecycle-health-pid-hardening/raw/test-unit.txt`
- `.agent/tasks/lifecycle-health-pid-hardening/raw/test-integration.txt`
- `.agent/tasks/lifecycle-health-pid-hardening/raw/lint.txt`

## Known gaps
- None. (Note: the POSIX permission-bit assertion is skipped on `win32` by spec design per AC5; `.agent/todo-design-list.md` had a pre-existing 1-line working tree modification outside this task's scope.)
