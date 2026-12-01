# Task Spec: compress-neural-stage-guards

## Metadata
- Task ID: `compress-neural-stage-guards`
- Status: **FROZEN**
- Created: 2026-12-01T12:34:38+00:00
- Repo root: `/Users/stas/Playground/tamp`
- Working directory at init: `/Users/stas/Playground/tamp`

## Guidance sources
- `AGENTS.md`
- `LEARNED.md`
- `compress.js` (lines 1–45, 630–980)
- `test/compress-hardening.test.js`

## Original task statement
Fix T-22 (RICE #1, score 11.4): Harden neural compression stages and block cache in `compress.js`:
1. In `compressWithLLMLingua(text, config)`: validate response JSON so non-string, empty/whitespace-only, or non-shrinking (`compressed.length >= text.length`) sidecar responses return `null` (fail-open passthrough) instead of wiping out or expanding `tool_result` bodies.
2. In `compressWithFoundationModels(text, config)`: switch `spawn` `stdio` to `['ignore', 'pipe', 'ignore']` (preventing >64 KB stderr pipe-buffer deadlocks), cap accumulated stdout to `MAX_FM_STDOUT = 256 * 1024` bytes (killing the child and returning `null` immediately on overflow instead of unbounded string growth), and check `typeof compressedText === 'string'` before reading `.length`.
3. In `compressBlock(text, config)`: refresh `Map` LRU recency order on cache hit (`delete` + `set`) and include `foundationModelsSystemPrompt` in `configFingerprint` so system-prompt changes cannot hit stale cached entries.
4. Preserve all pre-existing tests untouched and add deterministic unit, local-HTTP-server, and subprocess tests in `test/compress-hardening.test.js` covering `llmlingua` empty/whitespace/non-string/expanded rejection vs valid shrinking acceptance, `foundation-models` >64 KB stderr non-deadlock, >256 KB stdout cap rejection, non-string JSON field rejection, and `compressBlock` system-prompt cache isolation (plus LRU recency refresh).

## Acceptance criteria

- **AC1 — `compressWithLLMLingua(text, config)` output guard (`compress.js`)**:
  - After parsing `const data = await res.json()`, validate all three conditions before accepting the sidecar output:
    1. `typeof data?.text === 'string'`
    2. `data.text.trim().length > 0`
    3. `data.text.length < text.length`
  - If any condition fails — including missing `text`, `null`, number/boolean/object/array `data.text`, empty string `""`, whitespace-only string (e.g. `"   \n"`), equal-length string (`data.text.length === text.length`), or expanded string (`data.text.length > text.length`) — return `null` (fail-open passthrough) without throwing or altering the input.
  - When all three conditions pass, preserve the exact existing return object shape:
    `{ text: data.text, method: 'llmlingua', originalLen: text.length, compressedLen: data.text.length, originalTokens: countTokens(text), compressedTokens: countTokens(data.text) }`.
  - Existing loopback SSRF checks (`isLoopbackUrl`) and 5000 ms abort timeout remain intact.

- **AC2 — `compressWithFoundationModels(text, config)` stderr deadlock guard & stdout byte cap (`compress.js`)**:
  - Spawn the subprocess with `stdio: ['ignore', 'pipe', 'ignore']` so arbitrary stderr output (>64 KiB) from `apfel` cannot block on an unread stderr pipe buffer.
  - Define `MAX_FM_STDOUT = 256 * 1024` (256 KiB / 262,144 bytes).
  - Accumulate stdout as raw `Buffer` chunks while tracking cumulative byte length (`stdoutBytes += chunk.length`).
  - As soon as `stdoutBytes > MAX_FM_STDOUT`:
    - Mark an overflow flag so no further chunks are buffered and subsequent `close`/`error` events do not overwrite the rejection,
    - Clear the timeout timer (`clearTimeout(timer)`),
    - Terminate the child immediately (`try { proc.kill('SIGKILL') } catch { /* already gone */ }`),
    - Reject the promise immediately so `compressWithFoundationModels` catches and returns `null` without waiting for the timeout.
  - On normal exit (`code === 0`, not overflowed), decode the accumulated chunks with `Buffer.concat(chunks).toString('utf8')` and parse JSON.
  - Existing >64 KiB input argv guard (`Buffer.byteLength(text, 'utf8') > 65536`), command-injection path validation, exit-code handling (`code === 5`, `code !== 0`), and `foundationModelsTimeout` handling remain intact.

- **AC3 — `compressWithFoundationModels(text, config)` safe response field validation (`compress.js`)**:
  - Extract `compressedText` safely without assuming string types:
    ```js
    const compressedText = typeof response?.content === 'string'
      ? response.content
      : (typeof response?.compressedText === 'string' ? response.compressedText : '')
    ```
  - Reject and return `null` if `!compressedText.trim() || compressedText.length >= text.length * 0.9` (preserving the existing 10% savings threshold while safely rejecting non-string `content`/`compressedText`, empty strings, and whitespace-only strings).
  - When valid, preserve the exact existing return object shape:
    `{ text: compressedText, method: 'foundation-models', originalLen: text.length, compressedLen: compressedText.length, originalTokens: countTokens(text), compressedTokens: countTokens(compressedText) }`.

- **AC4 — `compressBlock(text, config)` LRU recency refresh & `configFingerprint(config)` system prompt isolation (`compress.js`)**:
  - On cache hit in `compressBlock(text, config)` (`if (cache.has(key))`), refresh `Map` LRU recency order before returning:
    ```js
    if (cache.has(key)) {
      const hit = cache.get(key)
      cache.delete(key)
      cache.set(key, hit)
      return hit
    }
    ```
  - Retain `MAX_CACHE = 500` capacity eviction of `cache.keys().next().value` on new insertions.
  - In `configFingerprint(config)`, include `foundationModelsSystemPrompt` when `foundationModelsPath` is configured:
    ```js
    const fm = config?.foundationModelsPath
      ? `${config.foundationModelsPath}|${config.foundationModelsSystemPrompt || ''}`
      : ''
    ```
    so changing `foundationModelsSystemPrompt` cannot collide on a stale cached entry for the same input text.

- **AC5 — Deterministic test coverage (`test/compress-hardening.test.js`)**:
  - All pre-existing tests in `test/compress-hardening.test.js` remain completely untouched and passing.
  - Add deterministic tests covering:
    1. **`llmlingua` sidecar output validation** (local `127.0.0.1` ephemeral-port HTTP server):
       - Empty string `""` → returns `null`.
       - Whitespace-only `"   \n"` → returns `null`.
       - Non-string values (`12345` and `null`) → return `null`.
       - Expanded string (`length > input.length`) → returns `null`.
       - Equal-length string (`length === input.length`) → returns `null`.
       - Strictly shorter valid string (`length < input.length`) → returns `{ method: 'llmlingua', text, originalLen, compressedLen, originalTokens, compressedTokens }`.
    2. **`foundation-models` subprocess & JSON guards** (executable POSIX mock scripts in temp dirs cleaned up in `finally`; skip on `process.platform === 'win32'`):
       - Writes >128 KiB to `stderr` plus valid compressed JSON to `stdout` → succeeds cleanly without deadlocking and returns `{ method: 'foundation-models', ... }`.
       - Writes >256 KiB to `stdout` → aborts quickly (well under a multi-second `foundationModelsTimeout`) and returns `null`.
       - Returns non-string `content: 123` → returns `null`.
       - Returns whitespace-only `content: "   "` → returns `null`.
    3. **`compressBlock` cache isolation & LRU recency**:
       - Changing `foundationModelsSystemPrompt` for the same input text bypasses the prior cache entry and returns the distinct output for the updated prompt.
       - Re-accessing an existing cached entry refreshes its `Map` recency order so filling past `MAX_CACHE` (500) evicts the least-recently-used entry rather than the refreshed entry.

- **AC6 — Scope, hygiene, and repo constraints**:
  - Code edits are strictly scoped to `compress.js` and `test/compress-hardening.test.js` (plus `.agent/tasks/compress-neural-stage-guards/*` workflow artifacts).
  - Plain Node.js ESM JavaScript; zero new external dependencies (`package.json` and `package-lock.json` untouched).
  - Minimal diff with no unrelated reformatting or comment churn.
  - No changes to `metadata.js`, the 1–9 stage ladder, or redaction ordering.
  - Do not commit or push to `main`.

- **AC7 — Verification gate passes cleanly**:
  - `node --test test/compress-hardening.test.js` exits `0`.
  - `npm test` exits `0`.
  - `node smoke.js` exits `0`.

## Constraints
- Stack: Node.js ESM, plain JavaScript (no TypeScript).
- Zero new external dependencies.
- Keep diffs minimal in `compress.js` and `test/compress-hardening.test.js`.
- Use `safeCountTokens as countTokens` from `./lib/tokens.js` (already imported in `compress.js`); never import raw `@anthropic-ai/tokenizer`.
- Local mock servers must bind strictly to `127.0.0.1` on port `0` (ephemeral) and close reliably in `finally` blocks so tests never hang or leak handles.
- Temporary mock scripts must be created under `os.tmpdir()` via `mkdtempSync` and removed in `finally` blocks; POSIX shell-script tests must specify `{ skip: process.platform === 'win32' }`.

## Non-goals
- Changing `llmlingua` request payload format, HTTP timeout (`5000` ms), or SSRF loopback validation rules.
- Changing `foundation-models` CLI flags (`-o json -s ... --max-tokens ... --quiet`), >64 KiB argv input limit, or 10% minimum savings threshold (`text.length * 0.9`).
- Changing `textpress` stage behavior, `metadata.js`, `providers.js`, `bin/tamp.js`, or any file outside `compress.js` and `test/compress-hardening.test.js`.
- Exporting private internals (`cache`, `compressWithLLMLingua`, `compressWithFoundationModels`) solely for tests; all new tests exercise the public `compressBlock` entry point.

## Ambiguity resolutions
1. **Length guard differences between stages**:
   - `compressWithLLMLingua` rejects `data.text.length >= text.length` (strictly shorter required, so equal-length returns `null`).
   - `compressWithFoundationModels` preserves its existing `compressedText.length >= text.length * 0.9` threshold (at least 10% savings required).
2. **`Buffer` chunk accumulation vs string concatenation for `MAX_FM_STDOUT`**:
   - Track raw byte count with `Buffer` chunks (`stdoutBytes += chunk.length`) and decode once via `Buffer.concat(chunks).toString('utf8')` on clean exit. This enforces exact byte limits (`256 * 1024` bytes) and avoids corrupting multi-byte UTF-8 sequences across chunk boundaries.
3. **Overflow settlement race**:
   - Guard the `data`, `close`, and `error` handlers with an `overflowed` boolean so once `stdoutBytes > MAX_FM_STDOUT` triggers `clearTimeout(timer)`, `proc.kill('SIGKILL')`, and `reject(...)`, trailing events are ignored cleanly.
4. **Prose inputs for neural-stage tests**:
   - `compressText` skips JSON, high-savings whitespace blocks, and verbatim-critical text (file paths, URLs, secrets, stack traces). New `llmlingua` / `foundation-models` tests must use clean plain-English prose without paths/URLs or excess trailing whitespace so `compressText` reliably dispatches to the async neural stage.
5. **LRU recency test without exporting `cache`**:
   - Prime entry #0 via a local `llmlingua` mock server (counting HTTP requests = 1), fill entries #1–#499 via fast sync `minify` JSON payloads to reach `MAX_CACHE = 500`, re-read entry #0 via `compressBlock` (cache hit refreshes its recency to the tail), insert entry #500 via `minify` (evicting entry #1 rather than #0), and re-read entry #0 again — asserting total HTTP requests remains `1`.

## Verification plan
- **Build**: N/A (plain Node.js ESM JavaScript, no compile step).
- **Targeted unit & integration tests**: `node --test test/compress-hardening.test.js` (must exit `0` and execute all pre-existing and newly added subtests).
- **Full test suite**: `npm test` (`node --test test/*.test.js`, must exit `0`).
- **Smoke check**: `node smoke.js` (must exit `0`).
- **Diff / hygiene check**: `git status --short` and `git diff --stat` confirm only `compress.js`, `test/compress-hardening.test.js`, and `.agent/tasks/compress-neural-stage-guards/*` changed, with zero dependency additions.
