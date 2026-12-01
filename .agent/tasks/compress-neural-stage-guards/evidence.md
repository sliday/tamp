# Evidence Bundle: compress-neural-stage-guards

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T12:41:00+00:00

## Acceptance criteria evidence

### AC1 — `compressWithLLMLingua(text, config)` output guard (`compress.js`)
- Status: PASS
- Proof:
  - `compress.js:681-712` (`compressWithLLMLingua`): lines `703-707` parse `const data = await res.json()` and reject responses unless `typeof data?.text === 'string' && data.text.trim().length > 0 && data.text.length < text.length`, returning `null` (fail-open passthrough) otherwise while preserving the exact return object shape (`text`, `method: 'llmlingua'`, `originalLen`, `compressedLen`, `originalTokens`, `compressedTokens`), loopback SSRF validation (`686-688`), and 5000 ms abort timeout (`693-708`).
  - `test/compress-hardening.test.js:226-275`: local `127.0.0.1` ephemeral-port HTTP server test verifies empty `""`, whitespace-only `"   \n"`, numeric `12345`, `null`, expanded, and equal-length payloads all return `null`, while strictly shorter valid prose returns the expected `llmlingua` result object.
  - Executed `node --test test/compress-hardening.test.js` (exit `0`, 13/13 pass); see `.agent/tasks/compress-neural-stage-guards/raw/test-unit.txt`.
- Gaps:
  - None.

### AC2 — `compressWithFoundationModels(text, config)` stderr deadlock guard & stdout byte cap (`compress.js`)
- Status: PASS
- Proof:
  - `compress.js:714-807`: defines `const MAX_FM_STDOUT = 256 * 1024` (`714`), spawns subprocess with `stdio: ['ignore', 'pipe', 'ignore']` (`754-756`), tracks cumulative raw `Buffer` bytes (`stdoutBytes += chunk.length`, `760-781`), sets `overflowed = true`, clears `timer`, sends `SIGKILL`, and rejects immediately when `stdoutBytes > MAX_FM_STDOUT` (`773-779`), ignores trailing `data`/`close`/`error` events when `overflowed` (`771`, `785`, `804`), and decodes clean output with `Buffer.concat(chunks).toString('utf8')` (`795`). Preserves >64 KiB argv guard (`718`), command-injection path validation (`720-740`), exit-code handling (`786-793`), and `foundationModelsTimeout` (`758-768`).
  - `test/compress-hardening.test.js:280-334`: POSIX mock subprocess tests verify >128 KiB (140 KiB) `stderr` output succeeds without deadlocking (`280-308`) and >256 KiB (384 KiB) `stdout` output aborts well under the 5000 ms timeout and returns `null` (`310-334`, completed in ~339 ms).
  - Executed `node --test test/compress-hardening.test.js` (exit `0`); see `.agent/tasks/compress-neural-stage-guards/raw/test-unit.txt`.
- Gaps:
  - None.

### AC3 — `compressWithFoundationModels(text, config)` safe response field validation (`compress.js`)
- Status: PASS
- Proof:
  - `compress.js:809-821`: safely extracts `compressedText` with `typeof response?.content === 'string' ? response.content : (typeof response?.compressedText === 'string' ? response.compressedText : '')` (`809-811`) and returns `null` if `!compressedText.trim() || compressedText.length >= text.length * 0.9` (`812`), preserving the exact `foundation-models` return object shape (`814-821`).
  - `test/compress-hardening.test.js:336-373`: verifies non-string `content: 123` and whitespace-only `content: "   "` both return `null`.
  - Executed `node --test test/compress-hardening.test.js` (exit `0`); see `.agent/tasks/compress-neural-stage-guards/raw/test-unit.txt`.
- Gaps:
  - None.

### AC4 — `compressBlock(text, config)` LRU recency refresh & `configFingerprint(config)` system prompt isolation (`compress.js`)
- Status: PASS
- Proof:
  - `compress.js:827-838` (`configFingerprint`): includes `foundationModelsSystemPrompt` when `foundationModelsPath` is configured (`834-836`: `` `${config.foundationModelsPath}|${config.foundationModelsSystemPrompt || ''}` ``).
  - `compress.js:840-872` (`compressBlock`): on cache hit (`842-847`), deletes and re-inserts `key` (`cache.delete(key); cache.set(key, hit)`) to refresh `Map` LRU recency while retaining `MAX_CACHE = 500` capacity eviction (`864-870`).
  - `test/compress-hardening.test.js:376-461`: verifies changing `foundationModelsSystemPrompt` (`alpha` vs `beta`) for identical input text bypasses stale cache entries (`377-412`), and verifies re-accessing entry `#0` after filling entries `#1`–`#499` keeps entry `#0` cached when entry `#500` triggers eviction (`414-460`, HTTP server hits stay at `1`).
  - Executed `node --test test/compress-hardening.test.js` (exit `0`); see `.agent/tasks/compress-neural-stage-guards/raw/test-unit.txt`.
- Gaps:
  - None.

### AC5 — Deterministic test coverage (`test/compress-hardening.test.js`)
- Status: PASS
- Proof:
  - `test/compress-hardening.test.js:1-224`: all 7 pre-existing tests remain untouched and passing.
  - `test/compress-hardening.test.js:226-461`: adds 6 new deterministic subtests covering `llmlingua` validation (`226-275`), `foundation-models` >128 KiB stderr (`280-308`), >256 KiB stdout cap (`310-334`), non-string & whitespace JSON fields (`336-373`), `foundationModelsSystemPrompt` cache isolation (`377-412`), and `Map` LRU recency refresh (`414-460`). All local HTTP servers bind `127.0.0.1` port `0` and close in `finally`; all temp dirs use `mkdtempSync(join(tmpdir(), ...))` and are removed in `finally`; all POSIX script tests specify `{ skip: process.platform === 'win32' }`.
  - Executed `node --test test/compress-hardening.test.js` (exit `0`, 13/13 passed, 10 suites, 0 failed, 0 skipped).
- Gaps:
  - None.

### AC6 — Scope, hygiene, and repo constraints
- Status: PASS
- Proof:
  - `git diff --stat compress.js test/compress-hardening.test.js`: `2 files changed, 277 insertions(+), 11 deletions(-)`.
  - Plain Node.js ESM JavaScript; zero new external dependencies (`package.json` and `package-lock.json` untouched).
  - `metadata.js`, 1–9 stage ladder, and redaction ordering untouched; no commits or pushes to `main`.
  - Uses existing `safeCountTokens as countTokens` from `./lib/tokens.js`.
  - See `.agent/tasks/compress-neural-stage-guards/raw/lint.txt` and `.agent/tasks/compress-neural-stage-guards/raw/build.txt`.
- Gaps:
  - Workspace contained a pre-existing unrelated modification to `.agent/todo-design-list.md` prior to this task; left untouched by this task.

### AC7 — Verification gate passes cleanly
- Status: PASS
- Proof:
  - `node --check compress.js test/compress-hardening.test.js` → exit `0`.
  - `node --test test/compress-hardening.test.js` → exit `0` (13/13 pass, 0 fail, 0 skip).
  - `npm test` → exit `0` (1089/1089 pass, 0 fail, 0 skip + `bench/retrieval-eval.js` PASS).
  - `node smoke.js` → exit `0` (6/6 smoke checks passed).
- Gaps:
  - None.

## Commands run
- `node -v` → `v22.17.0` (exit `0`)
- `node --check compress.js test/compress-hardening.test.js` → exit `0`
- `git status --short` / `git diff --name-only` / `git diff --stat compress.js test/compress-hardening.test.js` → exit `0`
- `node --test test/compress-hardening.test.js` → exit `0` (13/13 pass)
- `npm test` → exit `0` (1089/1089 pass + retrieval-eval PASS)
- `node smoke.js` → exit `0` (6/6 smoke checks pass)

## Raw artifacts
- `.agent/tasks/compress-neural-stage-guards/raw/build.txt`
- `.agent/tasks/compress-neural-stage-guards/raw/lint.txt`
- `.agent/tasks/compress-neural-stage-guards/raw/test-unit.txt`
- `.agent/tasks/compress-neural-stage-guards/raw/test-integration.txt`

## Known gaps
- None for `AC1`–`AC7`. (Note: POSIX shell-script tests in `test/compress-hardening.test.js` are skipped on `win32` per spec constraint, and `.agent/todo-design-list.md` had a pre-existing unrelated diff in the workspace that was not touched.)
