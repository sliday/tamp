# Evidence Bundle: compress-file-hardening

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T09:40:00+00:00

## Acceptance criteria evidence

### AC1 — Scoped, minimal plain-JS diff
- Status: PASS
- Proof:
  - `git diff --name-only` lists strictly `lib/compress-file.js` and `test/compress-file.test.js` outside `.agent/tasks/compress-file-hardening/` (see `.agent/tasks/compress-file-hardening/raw/lint.txt`).
  - `git diff --stat`: `2 files changed, 232 insertions(+), 2 deletions(-)` — minimal diff with no unrelated formatting or comment churn.
  - `git diff package.json package-lock.json` is empty (zero new external dependencies); all code is plain Node.js ESM JavaScript validated by `node --check lib/compress-file.js test/compress-file.test.js` (exit `0`, see `.agent/tasks/compress-file-hardening/raw/build.txt`).
  - All 20 pre-existing tests in `test/compress-file.test.js` (lines 22–146 and 344–533) remain untouched and pass.
- Gaps:
  - None.

### AC2 — Safe own-property strategy lookup (`Object.hasOwn`)
- Status: PASS
- Proof:
  - `lib/compress-file.js` (`compressContent`, lines 80–82) resolves `strategyConfig` via `typeof strategy === 'string' && Object.hasOwn(STRATEGIES, strategy) ? STRATEGIES[strategy] : STRATEGIES.text`.
  - Verified by unit test `'falls back to text strategy for prototype-chain keys and non-string strategy values'` in `test/compress-file.test.js` (lines 148–158), testing `'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`, `null`, `undefined`, `42`, and `{}` against whitespace-heavy prose (`success === true`, `method === 'normalize'`, `compressedLen < originalLen`).
- Gaps:
  - None.

### AC3 — Empty and non-string content guard & zero-length `savings` guard
- Status: PASS
- Proof:
  - `lib/compress-file.js` (`compressContent`, lines 72–78) immediately returns `{ success: false, skipped: 'not-compressible', originalLen: typeof content === 'string' ? content.length : 0 }` when `typeof content !== 'string' || content.length === 0`, before invoking `redactText` or `compressBlock`.
  - `lib/compress-file.js` (`compressContent`, lines 129–131) guards `savings` with `content.length > 0 ? ((content.length - result.text.length) / content.length * 100).toFixed(1) + '%' : '0.0%'`.
  - Verified by unit test `'guards empty and non-string content without throwing or emitting NaN%'` in `test/compress-file.test.js` (lines 160–171) covering `''`, `null`, and `undefined`.
- Gaps:
  - None.

### AC4 — Zero-secret-egress protection without corrupting local files or mutating inputs
- Status: PASS
- Proof:
  - `lib/compress-file.js` imports `redactText` from `./redact.js` (line 10) and defines `const OUTBOUND_STAGES = new Set(['textpress', 'llmlingua'])` (line 12).
  - In `compressContent` (lines 95–110), after building `compressConfig`, when `options.redact !== false && options.compressionConfig?.redact !== false && Array.isArray(compressConfig.stages) && compressConfig.stages.some(stage => OUTBOUND_STAGES.has(stage)) && redactText(content).count > 0`, strips `OUTBOUND_STAGES` via `.filter(...)` into a fresh `compressConfig.stages` array (never mutating `options.compressionConfig.stages` or `STRATEGIES[...].stages`).
  - Returns `{ success: false, skipped: 'secrets-detected', originalLen: content.length }` immediately if no stages remain (lines 103–109); otherwise calls `compressBlock(content, compressConfig)` with intact unredacted `content` so local files retain original secrets without `‹redacted:...›` markers.
  - Preserves existing outbound `textpress` / `llmlingua` behavior when no secrets are detected (`'awaits async textpress stage via compressBlock when Ollama backend is available'`, lines 91–115) or when `redact` is explicitly disabled (`'allows outbound textpress on secret-bearing content only when redact is explicitly disabled'`, lines 312–341).
- Gaps:
  - None.

### AC5 — Deterministic unit & local-HTTP-server test coverage
- Status: PASS
- Proof:
  - Added 7 deterministic tests in `test/compress-file.test.js` (lines 148–341), all binding mock HTTP servers to `127.0.0.1` on port `0` with `finally` teardown and zero external network calls:
    1. Prototype-chain keys & non-string strategy fallback (`test/compress-file.test.js`, lines 148–158).
    2. Empty string `''` and non-string (`null`, `undefined`) guard & no `'NaN%'` (`test/compress-file.test.js`, lines 160–171).
    3. Secret-bearing tight prose (`sk-ant-...`, `ghp_...`, `API_KEY=...`) against mock Ollama `textpressOllamaUrl` → `success === false`, `skipped === 'not-compressible'`, `hit === false` (`test/compress-file.test.js`, lines 173–206).
    4. `stages: ['textpress']` only against mock Ollama `textpressOllamaUrl` → `success === false`, `skipped === 'secrets-detected'`, `originalLen === content.length`, `hit === false` (`test/compress-file.test.js`, lines 208–240).
    5. `stages: ['llmlingua']` only against mock `llmLinguaUrl` → `success === false`, `skipped === 'secrets-detected'`, `originalLen === content.length`, `hit === false` (`test/compress-file.test.js`, lines 242–271).
    6. Secret-bearing whitespace-heavy prose with caller-supplied `stages: ['textpress', 'whitespace']` + mock Ollama `textpressOllamaUrl` → `success === true`, `method === 'normalize'`, `compressedLen < originalLen`, `hit === false`, secrets preserved verbatim, no `‹redacted:` markers, caller `stages` array unmutated (`test/compress-file.test.js`, lines 273–310).
    7. Explicit `redact: false` opt-out preserves outbound `textpress` behavior (`test/compress-file.test.js`, lines 312–341).
- Gaps:
  - None.

### AC6 — Full verification suite passes
- Status: PASS
- Proof:
  - `node --check lib/compress-file.js test/compress-file.test.js` exited `0` (`.agent/tasks/compress-file-hardening/raw/build.txt`).
  - `node --test test/compress-file.test.js` exited `0` (`27` tests, `5` suites, `27` pass, `0` fail — `.agent/tasks/compress-file-hardening/raw/test-unit.txt`).
  - `npm test` exited `0` (`1065` tests, `242` suites, `1065` pass, `0` fail + `bench/retrieval-eval.js` PASS — `.agent/tasks/compress-file-hardening/raw/test-unit.txt`).
  - `node smoke.js` exited `0` (all 6 proxy smoke checks passed — `.agent/tasks/compress-file-hardening/raw/test-integration.txt`).
- Gaps:
  - None.

## Commands run
- `node -v` → `v22.17.0` (exit `0`)
- `node --check lib/compress-file.js test/compress-file.test.js` → exit `0`
- `git status --short` / `git diff --name-only` / `git diff --stat` / `git diff package.json package-lock.json` → exit `0`
- `node --test test/compress-file.test.js` → exit `0` (`27/27` pass)
- `npm test` → exit `0` (`1065/1065` pass + `bench/retrieval-eval.js` PASS)
- `node smoke.js` → exit `0` (`All checks passed!`)

## Raw artifacts
- `.agent/tasks/compress-file-hardening/raw/build.txt`
- `.agent/tasks/compress-file-hardening/raw/lint.txt`
- `.agent/tasks/compress-file-hardening/raw/test-unit.txt`
- `.agent/tasks/compress-file-hardening/raw/test-integration.txt`

## Known gaps
- None.
