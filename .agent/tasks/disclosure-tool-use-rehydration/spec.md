# Task Spec: disclosure-tool-use-rehydration

## Metadata
- Task ID: disclosure-tool-use-rehydration
- Created: 2026-12-01T07:05:04+00:00
- Frozen: 2026-12-01T07:07:00+00:00
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- AGENTS.md
- CLAUDE.md
- LEARNED.md

## Original task statement
Fix T-16 (RICE #1, score 13.3): Fix broken disclosure rehydration for Anthropic tool_use.input objects and accurate rehydration accounting. 1) In providers.js (findAnthropicReferences and applyAnthropicRehydration), stop stringifying tool_use.input and injecting raw multi-line expansions into JSON strings (which unconditionally fails JSON.parse because expansion headers/footers contain unescaped newlines and bodies contain quotes/backslashes). Instead, recursively walk own enumerable string values of tool_use.input objects/arrays (with cycle/depth protection, preserving non-string primitives, arrays, object keys, and existing path format ["messages", mi, "content", bi, "input"]), applying idempotent marker replacement cleanly to every string leaf while still supporting string tool_use.input and text blocks. 2) Return the actual count of rehydrated marker occurrences from applyAnthropicRehydration, and update lib/disclosure.js rehydrateReferences to use that returned count when numeric (preserving backwards compatibility for providers returning undefined) so skipped/already-expanded/unapplied markers are never falsely reported as rehydrated. 3) Keep untrusted tool_result bodies strictly unscanned (no forged marker cache-pull). 4) Add deterministic unit and compressRequest integration tests in test/disclosure.test.js covering tool_use.input objects (flat, nested objects, arrays, quotes/newlines/backslashes/JSON bodies), repeated markers, idempotency on repeat passes, accurate rehydrated counts, and non-mutation of object keys.

## Acceptance criteria
- **AC1 (Recursive `tool_use.input` scanning in `findAnthropicReferences`)**:
  - In `providers.js` (`findAnthropicReferences`), when `block.type === 'tool_use'` and `block.input` is a non-null object or array:
    - Recursively walk own enumerable properties (`Object.keys`) of objects and elements (`0..length - 1`) of arrays, scanning only string leaf values with `scanStringForRefs`.
    - Do NOT use `JSON.stringify(block.input)`.
    - Emit `{ hash, bytes, match, path }` entries preserving the exact `path` format `['messages', mi, 'content', bi, 'input']`.
    - Object property keys are never scanned as marker targets (a marker inside an object key produces zero refs).
    - Non-string primitives (`number`, `boolean`, `null`, `undefined`) are skipped without error.
    - Protect against cyclic graphs (visited-object `Set`) and excessive nesting (bounded max recursion depth, e.g., `64`) so circular or overly deep inputs terminate cleanly without throwing.
  - Preserve existing scanning behavior for `typeof block.input === 'string'` (`['messages', mi, 'content', bi, 'input']`), `block.type === 'text'` (`['messages', mi, 'content', bi, 'text']`), and string `msg.content` (`['messages', mi, 'content']`).

- **AC2 (Untrusted `tool_result` security boundary preserved)**:
  - `findAnthropicReferences` strictly ignores `tool_result` blocks (whether `content` is a string or an array of sub-blocks), and `applyAnthropicRehydration` never mutates `tool_result` blocks.
  - Forged `<tamp-ref:v1:HASH:BYTES>` markers inside `tool_result` bodies yield zero references and never trigger a cache lookup or expansion.

- **AC3 (Recursive string-leaf replacement in `applyAnthropicRehydration`)**:
  - In `providers.js` (`applyAnthropicRehydration`), when a target path points to a `tool_use.input` object or array:
    - Never use `JSON.stringify` + raw string replacement + `JSON.parse`.
    - Recursively walk own enumerable properties (`Object.keys`) and array indices (`0..length - 1`) with cycle protection (`Set` of visited objects) and bounded recursion depth matching AC1, replacing markers in place on string leaves only.
    - Use literal string replacement (e.g., `split(ref.match)` / `join(ref.expansion)` — never `String.prototype.replace` with a raw replacement string) so cached bodies containing multiline text (`\n`, `\r\n`), double/single quotes, backslashes, embedded JSON strings, and JS replacement-pattern sequences (`$&`, `$$`, `` $` ``, `$'`, `$1`) are inserted verbatim into string leaves without escaping corruption or parse failure.
    - Leave `tool_use.input` as an intact JS object/array, preserve all object keys untouched (even if a key contains a marker), and preserve all non-string primitives (`number`, `boolean`, `null`, `undefined`) and array lengths untouched.
  - Continue supporting string `tool_use.input`, `block.type === 'text'`, and string `msg.content` targets using the same literal replacement helper.

- **AC4 (Repeated markers and per-string idempotency)**:
  - For every visited string leaf (whether in `tool_use.input`, `block.text`, or `msg.content`):
    - Check idempotency against the **incoming** string leaf before replacements in that leaf: if the incoming string already contains `<tamp-ref:v1:${ref.hash} expanded -`, skip expanding `ref.hash` in that leaf (0 replacements applied for that hash in that leaf).
    - If the incoming string leaf does not contain `<tamp-ref:v1:${ref.hash} expanded -`, replace every occurrence of `ref.match` in that leaf in the same pass, and allow sibling markers sharing the same `ref.hash` (both additional markers in the same incoming leaf and markers in sibling leaves of the same `tool_use.input` object/array) to expand in the same pass.
    - Running `rehydrateReferences` a second time on an already-rehydrated body (including when a leaf already contains `<tamp-ref:v1:${ref.hash} expanded -` alongside a raw marker) performs zero replacements and leaves the body unchanged.

- **AC5 (Accurate rehydration accounting in `applyAnthropicRehydration` and `rehydrateReferences`)**:
  - `applyAnthropicRehydration(body, refs)` returns a non-negative integer equal to the exact number of marker occurrences actually replaced across all visited string targets/leaves (returning `0` when nothing is replaced, including empty `refs`, already-expanded leaves, or unapplied/missing paths).
  - In `lib/disclosure.js`, `rehydrateReferences(body, provider, brCache)` captures `const applied = provider.applyRehydration(body, refs)`.
    - When `typeof applied === 'number'`, return `{ rehydrated: applied, missed }`.
    - When `provider.applyRehydration` returns `undefined` (or any non-number) or is not a function, fall back to the cache-hit count (`{ rehydrated, missed }`) for backwards compatibility with custom providers.
  - Already-expanded or unapplied markers therefore yield `rehydrated: 0` (and `compressRequest` does not emit false `disclosure.rehydrated > 0`).

- **AC6 (Deterministic unit and `compressRequest` integration tests in `test/disclosure.test.js`)**:
  - All existing tests in `test/disclosure.test.js` remain unmodified and passing.
  - Add deterministic tests in `test/disclosure.test.js` covering:
    1. Flat and nested `tool_use.input` objects and arrays (preserving numbers, booleans, `null`, and structure).
    2. Cached bodies containing multiline text, double quotes, backslashes, embedded JSON strings, and `$&`/`$$` characters expanding verbatim in `tool_use.input` string leaves.
    3. String `tool_use.input` scanning and rehydration.
    4. Repeated markers in the same string leaf and across sibling leaves of `tool_use.input`, asserting exact `rehydrated` counts and zero leftover raw markers.
    5. Per-string idempotency: a leaf already containing `<tamp-ref:v1:${hash} expanded -` is skipped (`rehydrated: 0` on repeat pass even when a raw marker is also present), while a sibling leaf with the same hash still expands in the same pass with exact applied count.
    6. Object keys containing a `<tamp-ref:v1:...>` marker are not scanned by `findReferenceQuotes` and not mutated by `rehydrateReferences`.
    7. Cyclic `tool_use.input` object handling without throwing in `findReferenceQuotes` and `rehydrateReferences`.
    8. Custom provider compatibility in `rehydrateReferences`: returns fallback cache-hit count when `applyRehydration` returns `undefined`, and uses exact numeric count when `applyRehydration` returns a number (including `0`).
    9. Two-turn `compressRequest` integration test: turn 1 discloses a >= 32 KB body containing newlines, quotes, backslashes, and JSON; turn 2 quotes the emitted marker inside an assistant `tool_use.input` object; verify `disclosure.rehydrated === 1`, `tool_use.input` remains a JS object with the full body verbatim, and a repeat `compressRequest` pass on the already-rehydrated body reports no additional rehydration (`disclosure === null` or `disclosure.rehydrated === 0`).

- **AC7 (Scope, code quality, and regression verification)**:
  - Production and test code edits are strictly limited to `providers.js`, `lib/disclosure.js`, and `test/disclosure.test.js` (task workflow artifacts live only under `.agent/tasks/disclosure-tool-use-rehydration/`).
  - Plain Node.js ESM JavaScript matching repo conventions, zero new dependencies, minimal diff with no unrelated formatting or comment churn.
  - `node --test test/disclosure.test.js`, `npm test`, and `node smoke.js` all pass with exit code `0`.

## Constraints
- Stack: plain Node.js ESM JavaScript (no TypeScript, no new external dependencies).
- Strictly edit only `providers.js`, `lib/disclosure.js`, and `test/disclosure.test.js` for implementation/tests.
- Keep all existing tests in `test/disclosure.test.js` unmodified and passing (including `refs[0].path` staying `['messages', mi, 'content', bi, 'input']` and forged `tool_result` markers remaining ignored).
- Do not push to `main` (per `AGENTS.md` / `LEARNED.md`).
- Keep diffs minimal — no unrelated reformatting or edits outside the disclosure rehydration scope.

## Non-goals
- Do not add disclosure `findReferences` / `applyRehydration` support to non-Anthropic providers (`openai`, `openai-responses`, `gemini`, `kimi`, `moonshot`).
- Do not modify `compress.js`, `index.js`, `metadata.js`, `config.js`, or `lib/br-cache.js`.
- Do not change the `<tamp-ref:v1:HASH:BYTES>` marker format, `<tamp-ref:v1:HASH expanded - N bytes follow>` header format, or `</tamp-ref expanded>` footer format.
- Do not scan `tool_result`, `thinking`, or non-text/non-`tool_use` blocks for disclosure markers.
- Do not parse or rewrite strings inside `tool_use.input` that happen to contain serialized JSON (treat string leaves as opaque strings and replace markers directly within them).

## Ambiguity resolutions & assumptions
1. **Path shape for nested `tool_use.input` leaves**: Existing tests assert `refs[0].path` is `['messages', mi, 'content', bi, 'input']`. All refs found within a `tool_use.input` object/array continue to emit that block-level `input` path; `applyAnthropicRehydration` groups refs by `path` and walks the entire `tool_use.input` object/array once per group to replace all matched markers across string leaves.
2. **Cycle & shared-reference handling**: Both `findAnthropicReferences` and `applyAnthropicRehydration` track visited object/array references in a per-traversal `Set` (plus a bounded max depth such as `64`). Visiting each reachable object instance once guarantees termination on cyclic structures, prevents exponential traversal on shared DAGs, and keeps scan/apply traversal consistent.
3. **Own enumerable properties only**: Walking plain objects uses `Object.keys(node)` (skipping inherited prototype properties and symbols); arrays are walked by numeric index `0..node.length - 1`.
4. **Same-hash multiple occurrences**: Checking the expanded sentinel `<tamp-ref:v1:${ref.hash} expanded -` against the original incoming leaf string (not the in-progress `updated` string) guarantees that (a) repeating the same marker or two markers with the same hash in one incoming leaf expands all of them in a single pass, (b) sibling leaves in the same `tool_use.input` expand independently, and (c) any leaf that already arrives with `<tamp-ref:v1:${ref.hash} expanded -` is not re-expanded.
5. **Rehydration count when `applyRehydration` returns non-number**: `rehydrateReferences` checks `typeof applied === 'number'`; numeric `0` is honored as `0` (not falsy-coerced to the cache-hit count), while `undefined` preserves backwards compatibility with custom providers.

## Verification plan
- **Build**: N/A (plain Node.js ESM JavaScript; syntax verified on import/execution).
- **Unit tests**: `node --test test/disclosure.test.js`
- **Integration & full regression suite**: `npm test` (`node --test test/*.test.js && node bench/retrieval-eval.js`)
- **Smoke check**: `node smoke.js`
- **Lint**: N/A (no lint script configured in `package.json`).
- **Manual / diff checks**:
  - `git diff --stat` confirms only `providers.js`, `lib/disclosure.js`, and `test/disclosure.test.js` are modified outside `.agent/tasks/disclosure-tool-use-rehydration/`.
  - Confirm `JSON.stringify` / `JSON.parse` round-tripping is removed from `findAnthropicReferences` and `applyAnthropicRehydration` in `providers.js`.
  - Confirm pre-existing test cases in `test/disclosure.test.js` are untouched.
