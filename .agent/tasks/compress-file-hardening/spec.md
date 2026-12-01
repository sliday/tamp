# Task Spec: compress-file-hardening

## Metadata
- Task ID: `compress-file-hardening`
- Status: **FROZEN**
- Created: 2026-12-01T09:33:59+00:00
- Frozen: 2026-12-01T09:35:00+00:00
- Repo root: `/Users/stas/Playground/tamp`
- Working directory at init: `/Users/stas/Playground/tamp`

## Guidance sources
- `AGENTS.md`
- `LEARNED.md`

## Original task statement
Fix T-17 (RICE #1, score 4.8): Harden `lib/compress-file.js` with secret-egress protection, `Object.hasOwn` strategy lookup, and empty/non-string input guards:
1. Guard `STRATEGIES[strategy]` in `compressContent` with `typeof strategy === 'string' && Object.hasOwn(STRATEGIES, strategy)` so prototype-chain keys (`toString`, `constructor`, `valueOf`, `__proto__`) safely fall back to `STRATEGIES.text` instead of reading inherited `Object.prototype` properties.
2. Enforce the `AGENTS.md` zero-secret-egress invariant in `compressContent`: before invoking `compressBlock`, when effective stages include outbound call-out stages (`textpress` or `llmlingua`) and redaction is not explicitly disabled (`options.redact !== false && options.compressionConfig?.redact !== false`), scan `content` via `redactText(content)` from `./redact.js`; if secrets are detected (`count > 0`), strip outbound stages (`textpress`, `llmlingua`) from effective stages so secrets never leave the machine and local files are never corrupted with redaction markers (running remaining local deterministic stages safely, or returning `skipped: 'secrets-detected'` if no stages remain).
3. Guard empty/non-string `content` and zero-length division in `savings` calculation so `compressContent` never produces `'NaN%'` or throws on empty/non-string input.
4. Preserve all pre-existing tests in `test/compress-file.test.js` untouched and add deterministic unit & local-HTTP-server tests verifying prototype-key strategy fallback, zero outbound HTTP requests to `textpress`/`llmlingua` when secrets are present, local deterministic compression still succeeding on secret-bearing files with excess whitespace without corrupting secrets or mutating caller stage arrays, and empty/non-string content handling.

## Acceptance criteria

- **AC1 — Scoped, minimal plain-JS diff**:
  - Code edits outside `.agent/tasks/compress-file-hardening/` are strictly limited to `lib/compress-file.js` and `test/compress-file.test.js`.
  - Code is plain Node.js ESM JavaScript (no TypeScript), introduces zero new external dependencies, and avoids unrelated reformatting or comment churn.
  - All pre-existing tests in `test/compress-file.test.js` remain untouched and continue to pass.

- **AC2 — Safe own-property strategy lookup (`Object.hasOwn`)**:
  - In `lib/compress-file.js` (`compressContent`), strategy lookup resolves via:
    `typeof strategy === 'string' && Object.hasOwn(STRATEGIES, strategy) ? STRATEGIES[strategy] : STRATEGIES.text`.
  - Prototype-chain keys (`'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`) and non-string values (`null`, `undefined`, numbers, objects) never read inherited properties and cleanly fall back to `STRATEGIES.text`.

- **AC3 — Empty and non-string content guard & zero-length `savings` guard**:
  - At entry to `compressContent`, when `typeof content !== 'string' || content.length === 0`, immediately return `{ success: false, skipped: 'not-compressible', originalLen: typeof content === 'string' ? content.length : 0 }` without throwing and without invoking `compressBlock` or `redactText`.
  - The `savings` percentage computation is guarded with `content.length > 0 ? ((content.length - result.text.length) / content.length * 100).toFixed(1) + '%' : '0.0%'` so `'NaN%'` can never be emitted.

- **AC4 — Zero-secret-egress protection without corrupting local files or mutating inputs**:
  - `lib/compress-file.js` imports `redactText` from `./redact.js` and defines `const OUTBOUND_STAGES = new Set(['textpress', 'llmlingua'])`.
  - After building `compressConfig` (merging `strategyConfig` and `options.compressionConfig`), if `Array.isArray(compressConfig.stages)` contains at least one stage in `OUTBOUND_STAGES` AND redaction is not explicitly disabled (`options.redact !== false && options.compressionConfig?.redact !== false`), `compressContent` scans `content` with `redactText(content)`.
  - When `count > 0`:
    - All stages in `OUTBOUND_STAGES` are stripped into a **new** array assigned to `compressConfig.stages` (never mutating `options.compressionConfig.stages` or any `STRATEGIES[...].stages` array).
    - If `compressConfig.stages.length === 0`, `compressContent` returns `{ success: false, skipped: 'secrets-detected', originalLen: content.length }` immediately without calling `compressBlock`.
    - If local stages remain (`compressConfig.stages.length > 0`), `compressContent` invokes `compressBlock(content, compressConfig)` with the original unredacted `content` so local files retain intact secret values (never rewritten with `‹redacted:...›` markers) while making zero outbound HTTP requests.
  - When `count === 0` (no secrets detected) or when redaction is explicitly disabled (`options.redact === false` or `options.compressionConfig?.redact === false`), outbound stages (`textpress`, `llmlingua`) continue operating identically (preserving existing mock Ollama behavior).

- **AC5 — Deterministic unit & local-HTTP-server test coverage**:
  - New tests in `test/compress-file.test.js` deterministically verify all of the following (with no external network access and clean HTTP server teardown):
    1. Prototype-chain strategy keys (`'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`) fall back to `text` strategy and compress whitespace-heavy prose (`success === true`, `method === 'normalize'`, `compressedLen < originalLen`).
    2. Empty string `''` and non-string (`null`, `undefined`) inputs return `{ success: false, skipped: 'not-compressible', originalLen: 0 }` without throwing and never emit `'NaN%'`.
    3. Secret-bearing prose containing real-shape test tokens matching `lib/redact.js` patterns (`sk-ant-...`, `ghp_...`, `API_KEY=...`) against a live local mock Ollama server (`textpressOllamaUrl`) results in **0 HTTP requests** (`hit === false`):
       - When remaining local stages cannot compress tight prose → `success === false`, `skipped === 'not-compressible'`, `hit === false`.
       - When `compressionConfig.stages` is `['textpress']` only → `success === false`, `skipped === 'secrets-detected'`, `originalLen === content.length`, `hit === false`.
       - When `compressionConfig.stages` is `['llmlingua']` only against a live local mock `llmLinguaUrl` server → `success === false`, `skipped === 'secrets-detected'`, `originalLen === content.length`, `hit === false`.
    4. Secret-bearing prose with excess whitespace + mock Ollama server (`textpressOllamaUrl`) + caller-supplied `compressionConfig.stages` (e.g., `['textpress', 'whitespace']`):
       - Compresses locally via `whitespace` (`success === true`, `method === 'normalize'`, `compressedLen < originalLen`).
       - Makes 0 HTTP requests to the mock server (`hit === false`).
       - Preserves the secret verbatim in `result.compressed` and does NOT inject `‹redacted:`.
       - Does NOT mutate the caller-supplied `options.compressionConfig.stages` array.

- **AC6 — Full verification suite passes**:
  - `node --test test/compress-file.test.js` exits `0`.
  - `npm test` exits `0`.
  - `node smoke.js` exits `0`.

## Constraints
- Plain Node.js ESM JavaScript only (no TypeScript, no build step).
- Zero new external dependencies.
- Keep diffs minimal: touch only `lib/compress-file.js` and `test/compress-file.test.js` (plus task artifacts under `.agent/tasks/compress-file-hardening/`).
- Preserve all pre-existing tests in `test/compress-file.test.js` untouched.
- Never push to `main` (respect branch/PR policy in `AGENTS.md` and `LEARNED.md`).
- Never send real secrets or perform external network calls in tests; bind mock servers to `127.0.0.1` on ephemeral port `0` and always close them in `finally` blocks.

## Non-goals
- Modifying `compress.js`, `lib/redact.js`, `metadata.js`, `index.js`, `bin/tamp.js`, or the proxy request pipeline.
- Adding new secret detection regexes or changing `redactText` matching behavior.
- Redacting or rewriting secret values inside local files on disk (local files must remain intact; only outbound egress of secret-bearing content is blocked).
- Changing `detectFileStrategy`, `compressFile`, `compressFiles`, or `formatResult` behavior beyond what flows naturally from hardened `compressContent`.

## Ambiguity resolutions
1. **Redaction opt-out precedence**: Redaction is active by default and skipped only when `options.redact === false || options.compressionConfig?.redact === false`. Passing `options = {}` or omitting `redact` keeps protection active.
2. **Non-string `content` return value**: Return `{ success: false, skipped: 'not-compressible', originalLen: 0 }` (same shape as empty string `''`), never throwing a `TypeError` on `content.length`.
3. **Why strip outbound stages instead of passing redacted text to `textpress`/`llmlingua`**: `lib/compress-file.js` rewrites local files (e.g., `CLAUDE.md`, `.md`, config files). Sending redacted text to an LLM compressor would bake `‹redacted:...›` placeholders into the user's file on disk. Stripping `OUTBOUND_STAGES` prevents any secret egress while allowing local deterministic stages (`whitespace`, `strip-comments`, etc.) to safely compress the file without corrupting its contents.
4. **Immutability of `stages`**: Because `compressConfig` shallow-copies `options.compressionConfig` and `strategyConfig`, `compressConfig.stages` initially shares a reference with `options.compressionConfig.stages` or `STRATEGIES[key].stages`. Stripping MUST use `.filter(...)` to assign a fresh array rather than mutating in place.
5. **Non-secret outbound compatibility**: When `redactText(content).count === 0`, `compressConfig.stages` is untouched, so existing `textpress` / `llmlingua` flows behave identically.
6. **Test secret literals**: Test fixtures must match `lib/redact.js` rules (`sk-ant-` + ≥20 chars, `ghp_` + ≥36 chars, `API_KEY=` + ≥6 non-space chars) using clearly synthetic/dummy strings so `redactText` detects them deterministically without triggering real-credential concerns.

## Verification plan
- **Build**: N/A (plain Node.js ESM; no compile step).
- **Targeted unit & integration tests**:
  - `node --test test/compress-file.test.js` — must exit `0` with all pre-existing and newly added tests passing.
- **Full unit/test suite**:
  - `npm test` (`node --test test/*.test.js`) — must exit `0`.
- **Smoke check**:
  - `node smoke.js` — must exit `0`.
- **Lint / scope check**:
  - `git diff --stat` and `git status --short` — verify only `lib/compress-file.js` and `test/compress-file.test.js` are modified outside `.agent/tasks/compress-file-hardening/`, and no pre-existing tests were altered or removed.
