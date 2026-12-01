# Task Spec: lifecycle-health-pid-hardening

## Metadata
- Task ID: lifecycle-health-pid-hardening
- Status: FROZEN
- Created: 2026-12-01T08:03:57+00:00
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- AGENTS.md
- LEARNED.md

## Original task statement
Fix T-13 (RICE #1, score 5.4): Harden bin/lifecycle.js health probing and PID file operations. 1) Add strict numeric port validation (normalizePort accepting integer 1..65535 or strictly base-10 numeric string in 1..65535): pidFilePath(port) and writePidFile(port) throw RangeError on invalid/path-traversal ports; readPidFile(port) returns null, clearPidFile(port) is a safe no-op, checkPort(port) returns false, and fetchHealth(port) returns null without making any filesystem or network call on invalid ports. 2) Bound fetchHealth(port, timeoutMs = 1500, { maxBytes = 65536 } = {}) response accumulation to maxBytes (default 64 KiB, with settled-once guard and immediate req.destroy() when exceeded, returning null) so a misbehaving or streaming listener on port cannot OOM tamp status or diagnoseBindConflict; also add settled-once guard to checkPort. 3) Set owner-only permissions (mode 0o700 on mkdirSync and mode 0o600 on writeFileSync) in writePidFile while preserving 100% of existing Phase 4 symlink round-trip behavior and all pre-existing tests in test/lifecycle.test.js. 4) Add deterministic unit and local HTTP server tests in test/lifecycle.test.js covering oversized /health response rejection, normal /health under cap, invalid/traversal ports across all exported functions, and owner-only 0o600 PID file permissions (skipped on win32).

## Scope
Production and test code changes are strictly scoped to:
- `bin/lifecycle.js`
- `test/lifecycle.test.js`

No other source, configuration, or test files may be modified.

## Acceptance criteria

- **AC1: Strict numeric port validation (`normalizePort(port)`) across PID and probe APIs**
  - Add a `normalizePort(port)` helper in `bin/lifecycle.js` that returns the normalized integer port (`1..65535`) for valid inputs and `null` for all invalid inputs:
    - Accepts `typeof port === 'number'` iff `Number.isInteger(port) && port >= 1 && port <= 65535`.
    - Accepts `typeof port === 'string'` iff `/^[1-9]\d{0,4}$/.test(port)` and `Number(port) >= 1 && Number(port) <= 65535`.
    - Rejects `0`, negative numbers, numbers `> 65535`, non-integer floats (e.g. `7778.5`), `NaN`, `Infinity`, `-Infinity`, empty string `''`, `'0'`, leading zeros (e.g. `'07778'`), strings with whitespace (e.g. `' 7778'`, `'7778 '`, `'7778\n'`), non-base-10 strings (e.g. `'0x10'`, `'1e3'`), path-traversal / injection strings (e.g. `'../../etc/passwd'`, `'7778/../../evil'`, `'7778@evil.com'`), booleans, `null`, `undefined`, objects, arrays, symbols, and bigints.
  - Exported function contracts on invalid port:
    - `pidFilePath(port)`: throws `RangeError`. On valid port (including valid numeric string like `'7778'`), returns `join(TAMP_DIR, \`tamp-${validPort}.pid\`)`.
    - `writePidFile(port)`: validates port before any filesystem call (`mkdirSync` or `writeFileSync`) and throws `RangeError` with no filesystem side effects.
    - `readPidFile(port)`: returns `null` immediately without any filesystem access (`existsSync`, `realpathSync`, `readFileSync`).
    - `clearPidFile(port)`: returns `undefined` immediately as a safe no-op without any filesystem access (`existsSync`, `realpathSync`, `unlinkSync`).
    - `checkPort(port, timeoutMs = 1000)`: returns `Promise<false>` immediately without initiating any HTTP request.
    - `fetchHealth(port, timeoutMs = 1500, options)`: returns `Promise<null>` immediately without initiating any HTTP request.

- **AC2: Bounded `fetchHealth` response accumulation with `settled` once-guard**
  - Update signature to `fetchHealth(port, timeoutMs = 1500, { maxBytes = 65536 } = {})`.
  - Validate `maxBytes`: use `maxBytes` iff `Number.isSafeInteger(maxBytes) && maxBytes > 0`; otherwise fall back to `65536` (64 KiB).
  - Track accumulated response byte count across incoming chunks (`totalBytes += chunk.length`, treating chunks as `Buffer` byte length).
  - Guard resolution with a `settled` once-flag (`done(value)`) so the returned `Promise` resolves at most once and all subsequent `data`, `end`, `error`, and `timeout` callbacks are ignored.
  - If `totalBytes > resolvedMaxBytes` on any chunk:
    - Immediately settle with `null`, call `res.destroy()` and `req.destroy()`, and do not buffer the overflowing chunk.
  - Responses with `statusCode === 200`, valid JSON, and `totalBytes <= resolvedMaxBytes` resolve to the parsed JSON value.
  - Preserve existing behavior for non-200 status (`res.resume()` and resolve `null`), invalid JSON (resolve `null`), request/response stream errors (resolve `null`), and timeouts (settle `null` and `req.destroy()`).

- **AC3: `checkPort` `settled` once-guard**
  - `checkPort(port, timeoutMs = 1000)` guards resolution with a `settled` once-flag so `resolve` is called at most once across response, `error`, and `timeout` handlers.
  - Preserves existing behavior: resolves `true` on HTTP 200 (after `res.resume()`), `false` on non-200, request error, or timeout (with `req.destroy()`).

- **AC4: Owner-only permissions in `writePidFile` with Phase 4 symlink preservation**
  - `writePidFile(port)` passes `{ recursive: true, mode: 0o700 }` to `mkdirSync(TAMP_DIR, ...)`.
  - `writePidFile(port)` passes `{ mode: 0o600 }` to `writeFileSync(file, \`${process.pid}\n${Date.now()}\n\`, { mode: 0o600 })`.
  - On POSIX platforms, a newly created PID file has zero group/other permission bits (`(statSync(file).mode & 0o077) === 0`).
  - Existing `resolvePidPath(port)` Phase 4 symlink resolution behavior is 100% preserved: if `pidFilePath(port)` exists and is a symlink, `writePidFile` / `readPidFile` / `clearPidFile` operate on `realpathSync(p)` without replacing the symlink entry.

- **AC5: Deterministic unit and local HTTP server tests in `test/lifecycle.test.js`**
  - All pre-existing tests in `test/lifecycle.test.js` remain unmodified and passing.
  - New tests in `test/lifecycle.test.js` deterministically verify:
    1. **Port validation**: invalid, out-of-range, float, `NaN`, `Infinity`, empty, leading-zero (`'07778'`), whitespace, path-traversal (`'../../etc/passwd'`, `'7778/../../evil'`), boolean, object, `null`, and `undefined` inputs across `pidFilePath` (throws `RangeError`), `writePidFile` (throws `RangeError`), `readPidFile` (returns `null`), `clearPidFile` (does not throw), `checkPort` (resolves `false`), and `fetchHealth` (resolves `null`); plus acceptance of valid numeric string `'7778'` (e.g. `pidFilePath('7778')` matches `/tamp-7778\.pid$/` and round-trip works).
    2. **Bounded `fetchHealth`**: using a local ephemeral `http.createServer` (closed cleanly in `after` so no sockets keep the event loop alive):
       - Oversized response exceeding default 64 KiB cap (e.g. > 65536 bytes, including streamed/multi-chunk payload) resolves `null` promptly without hanging.
       - Oversized response exceeding a custom `maxBytes` cap resolves `null` promptly without hanging.
       - Valid JSON response right under the cap (both default and custom `maxBytes`) resolves to the parsed JSON object.
       - Invalid `maxBytes` values (e.g. `0`, `-1`, `1.5`, `NaN`, `Infinity`, `'100'`) fall back to the 64 KiB default (accepting valid JSON under 64 KiB and rejecting payload over 64 KiB).
    3. **Owner-only PID file permissions**: ensuring the PID file is absent first, calling `writePidFile`, asserting `(statSync(file).mode & 0o077) === 0`, guarded with `{ skip: process.platform === 'win32' }`, and cleaning up afterward.

- **AC6: Code quality, style, and diff discipline**
  - Plain Node.js ESM JavaScript matching `bin/lifecycle.js` and `test/lifecycle.test.js` conventions (no TypeScript, no new external dependencies).
  - Minimal, focused diff with no unrelated formatting or comment churn.

- **AC7: Verification gates pass**
  - `node --test test/lifecycle.test.js` passes with exit code `0`.
  - `npm test` passes with exit code `0`.
  - `node smoke.js` passes with exit code `0`.

## Ambiguity resolutions & edge-case contracts
- **Boundary condition on `maxBytes`**: The cap is inclusive (`totalBytes <= resolvedMaxBytes` is allowed; `totalBytes > resolvedMaxBytes` triggers destruction and `null` resolution).
- **Order of destroy vs settle**: Call `done(null)` before or alongside `res.destroy()` / `req.destroy()` so any synchronous `'error'` event emitted during destruction is ignored by the `settled` guard. Also attach `res.on('error', () => done(null))` so response-stream errors cannot become unhandled exceptions.
- **String port normalization**: Valid numeric strings such as `'7778'` are normalized to integer `7778` before formatting URLs or PID filenames.
- **Pre-existing PID file mode on POSIX**: `writeFileSync` applies `{ mode: 0o600 }` upon file creation; tests verifying permissions must remove any pre-existing PID file for the test port before calling `writePidFile`.
- **Server teardown in tests**: Local HTTP test servers that stream oversized responses must tolerate client aborts (`res.destroyed` / `close` event) and close cleanly in `after` (e.g., `srv.closeAllConnections?.()` + `srv.close`) so tests finish deterministically without timeouts.
- **Export surface**: `normalizePort` may remain an internal helper in `bin/lifecycle.js`; no changes are required to callers (`bin/tamp.js`, `diagnoseBindConflict`, `reconcileStalePidFile`).

## Constraints
- Plain Node.js ESM JavaScript only (no TypeScript, no build step).
- Zero new external dependencies.
- Edit only `bin/lifecycle.js` and `test/lifecycle.test.js`.
- Keep diffs minimal — no unrelated reformatting or comment churn.
- Never commit or push to `main` (per `AGENTS.md` and `LEARNED.md`).
- Preserve 100% of existing `resolvePidPath` Phase 4 symlink behavior and all pre-existing tests in `test/lifecycle.test.js`.

## Non-goals
- Changing `diagnoseBindConflict`, `reconcileStalePidFile`, `installShutdown`, `isProcessAlive`, `isTampProcess`, `formatAge`, or `bin/tamp.js`.
- Changing PID file format (`<pid>\n<timestamp>\n`) or `TAMP_DIR` resolution (`dirname(CONFIG_PATH)`).
- Changing `chmod` of pre-existing `TAMP_DIR` or pre-existing PID files outside `mkdirSync`/`writeFileSync` `mode` options.
- Adding external validation or HTTP client libraries.
- Refactoring other test files or compression stages.

## Verification plan
- **Build**: None (plain Node.js ESM).
- **Unit & local HTTP server tests**:
  - `node --test test/lifecycle.test.js` (must exit 0; all pre-existing + new tests pass).
- **Full test suite**:
  - `npm test` (`node --test test/*.test.js`, must exit 0).
- **Smoke test**:
  - `node smoke.js` (must exit 0).
- **Lint / diff hygiene**:
  - `git status --short` and `git diff --stat` confirm only `bin/lifecycle.js`, `test/lifecycle.test.js`, and task artifacts under `.agent/tasks/lifecycle-health-pid-hardening/` are touched; no new dependencies in `package.json`.
- **Manual / inspection checks**:
  - Confirm `normalizePort` strictness, `RangeError` throws on `pidFilePath`/`writePidFile`, zero FS/HTTP calls on invalid ports for `readPidFile`/`clearPidFile`/`checkPort`/`fetchHealth`, `maxBytes` validation + `settled` once-guard + `res.destroy()`/`req.destroy()` in `fetchHealth`, `settled` once-guard in `checkPort`, and `mode: 0o700` / `mode: 0o600` in `writePidFile`.
