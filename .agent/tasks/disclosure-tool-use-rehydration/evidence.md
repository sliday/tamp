# Evidence Bundle: disclosure-tool-use-rehydration

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T07:14:00+00:00

## Acceptance criteria evidence

### AC1
- Status: PASS
- Proof:
  - `providers.js` (`DISCLOSURE_MAX_DEPTH = 64`, `scanToolUseInputForRefs` at lines 133-156, `findAnthropicReferences` at lines 158-193): recursively walks own enumerable object properties (`Object.keys`) and array indices (`0..length - 1`) with per-traversal `visited` `Set` cycle protection and max depth `64`, scanning only string leaves via `scanStringForRefs` and emitting `['messages', mi, 'content', bi, 'input']` without `JSON.stringify`.
  - Preserves string `tool_use.input`, `block.type === 'text'`, and string `msg.content` scanning.
  - Verified by `node --test test/disclosure.test.js` (exit code 0, 25/25 passing): flat/nested objects & arrays, string `tool_use.input`, non-scanning of object keys, and cyclic + 80-deep graph handling. See `.agent/tasks/disclosure-tool-use-rehydration/raw/test-unit.txt`.
- Gaps:
  - None.

### AC2
- Status: PASS
- Proof:
  - `providers.js` (`findAnthropicReferences` at lines 158-193): strictly skips `tool_result` blocks (string or array content); `applyAnthropicRehydration` only operates on emitted paths and never mutates `tool_result` blocks.
  - Verified by `node --test test/disclosure.test.js` (exit code 0): pre-existing string `tool_result` forged-marker test and new array `tool_result` sub-block forged-marker test (`ignores forged markers inside array tool_result sub-blocks`) both return `[]` / `{ rehydrated: 0, missed: 0 }` and leave `tool_result` untouched. See `.agent/tasks/disclosure-tool-use-rehydration/raw/test-unit.txt`.
- Gaps:
  - None.

### AC3
- Status: PASS
- Proof:
  - `providers.js` (`rehydrateString` at lines 207-234, `rehydrateToolUseInput` at lines 236-269, `applyAnthropicRehydration` at lines 276-302): removed `JSON.stringify` / `JSON.parse` round-tripping; walks object/array `tool_use.input` string leaves in place with matching `visited` `Set` and `DISCLOSURE_MAX_DEPTH = 64`; replaces markers literally via `updated.split(ref.match)` / `parts.join(ref.expansion)` (never `String.prototype.replace` with a raw replacement string).
  - Preserves `tool_use.input` as an intact JS object/array, keeps object keys untouched, and leaves non-string primitives (`number`, `boolean`, `null`, `undefined`) and array lengths unchanged; continues supporting string `tool_use.input`, `block.type === 'text'`, and string `msg.content`.
  - Verified by `node --test test/disclosure.test.js` (exit code 0) and `npm test` (exit code 0, including existing `anthropic rehydration — tool_use.input stays an object`). See `.agent/tasks/disclosure-tool-use-rehydration/raw/test-unit.txt`.
- Gaps:
  - None.

### AC4
- Status: PASS
- Proof:
  - `providers.js` (`rehydrateString` at lines 207-234): checks `<tamp-ref:v1:${ref.hash} expanded -` against the original incoming leaf string `current` (not `updated`), so repeated markers in the same leaf and sibling leaves sharing `ref.hash` all expand in one pass while any leaf arriving with the expanded sentinel is skipped (`0` replacements).
  - Verified by `node --test test/disclosure.test.js` (exit code 0): `expands repeated markers in the same leaf and sibling leaves with exact counts` and `enforces per-string idempotency while expanding unexpanded sibling leaves` (plus repeat pass returning `{ rehydrated: 0, missed: 0 }` with unchanged body). See `.agent/tasks/disclosure-tool-use-rehydration/raw/test-unit.txt`.
- Gaps:
  - None.

### AC5
- Status: PASS
- Proof:
  - `providers.js` (`applyAnthropicRehydration` at lines 276-302): accumulates and returns exact `totalReplaced` integer across all visited targets/leaves (`0` when empty, unapplied, missing path, or already expanded).
  - `lib/disclosure.js` (`rehydrateReferences` at lines 118-122): captures `const applied = provider.applyRehydration(body, refs)` and returns `{ rehydrated: applied, missed }` whenever `typeof applied === 'number'` (honoring `0`), falling back to `{ rehydrated, missed }` cache-hit count when `applyRehydration` returns `undefined`/non-number or is absent.
  - Verified by `node --test test/disclosure.test.js` (exit code 0): `preserves custom provider compatibility for undefined and numeric applyRehydration returns`, `enforces per-string idempotency while expanding unexpanded sibling leaves`, and two-turn `compressRequest` integration repeat pass. See `.agent/tasks/disclosure-tool-use-rehydration/raw/test-unit.txt`.
- Gaps:
  - None.

### AC6
- Status: PASS
- Proof:
  - `test/disclosure.test.js`: all pre-existing tests (lines 1-334) left completely unmodified and passing; appended 10 deterministic tests (lines 336-703) covering all 9 required scenarios plus forged markers in array `tool_result` sub-blocks.
  - Verified by `node --test test/disclosure.test.js` (exit code 0, 25/25 passing, 10 suites) and `npm test` (exit code 0, 1025/1025 passing). See `.agent/tasks/disclosure-tool-use-rehydration/raw/test-unit.txt` and `.agent/tasks/disclosure-tool-use-rehydration/raw/test-integration.txt`.
- Gaps:
  - None.

### AC7
- Status: PASS
- Proof:
  - Only `providers.js`, `lib/disclosure.js`, and `test/disclosure.test.js` were modified outside `.agent/tasks/disclosure-tool-use-rehydration/` (note `.agent/todo-design-list.md` had a pre-existing unrelated working-tree edit).
  - Plain Node.js ESM JavaScript, zero new external dependencies (`package.json` untouched), minimal diff (`+479/-43` across the 3 files, `+111/-45` in `providers.js`, `+2/-1` in `lib/disclosure.js`, `+369/-0` in `test/disclosure.test.js`).
  - Verified by `node --check providers.js lib/disclosure.js test/disclosure.test.js` (exit 0), `node --test test/disclosure.test.js` (exit 0), `npm test` (exit 0, 1025/1025 + `retrieval-eval.js` PASS), and `node smoke.js` (exit 0, all 6 smoke checks passed). See `raw/build.txt`, `raw/lint.txt`, `raw/test-unit.txt`, and `raw/test-integration.txt`.
- Gaps:
  - None.

## Commands run
- `node --version` (exit 0: `v22.17.0`)
- `node --check providers.js lib/disclosure.js test/disclosure.test.js` (exit 0)
- `node --test test/disclosure.test.js` (exit 0: 25/25 passed, 10 suites)
- `git status --short` / `git diff --name-only` / `git diff --stat providers.js lib/disclosure.js test/disclosure.test.js` (exit 0)
- `npm test` (exit 0: 1025/1025 tests across 235 suites + `bench/retrieval-eval.js` PASS)
- `node smoke.js` (exit 0: all 6 proxy smoke checks passed)

## Raw artifacts
- .agent/tasks/disclosure-tool-use-rehydration/raw/build.txt
- .agent/tasks/disclosure-tool-use-rehydration/raw/test-unit.txt
- .agent/tasks/disclosure-tool-use-rehydration/raw/test-integration.txt
- .agent/tasks/disclosure-tool-use-rehydration/raw/lint.txt
- .agent/tasks/disclosure-tool-use-rehydration/raw/screenshot-1.png (N/A — backend CLI/proxy task with no UI)

## Known gaps
- None.
