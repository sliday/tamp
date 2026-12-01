# Evidence Bundle: rules-generator-hardening

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T09:11:30+00:00

## Acceptance criteria evidence

### AC1 — Prototype-safe `mode` lookup & rule dispatch in `generateOutputRules`
- Status: PASS
- Proof:
  - Code: `lib/rules-generator.js` (`generateOutputRules`, lines 137–141, 176–182) resolves `mode` via `const resolvedMode = typeof mode === 'string' && Object.hasOwn(OUTPUT_MODES, mode) ? mode : 'balanced'`, reads `OUTPUT_MODES[resolvedMode]`, and guards final `rules` dispatch via `Object.hasOwn(rules, resolvedMode) ? rules[resolvedMode] : generateBalancedRules(taskType)`.
  - Tests: `test/rules-generator.test.js` (`generateOutputRules > guards prototype-chain keys passed as mode`, lines 196–213) verifies `'toString'`, `'constructor'`, `'valueOf'`, and `'__proto__'` resolve to `'balanced'` behavior and always return a `string`.
  - Command: `node --test test/rules-generator.test.js` (exit 0; 41/41 pass). Raw log: `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC2 — Prototype-safe `taskType` lookup in `generateOutputRules`
- Status: PASS
- Proof:
  - Code: `lib/rules-generator.js` (`generateOutputRules`, lines 147–167) computes `shouldCompressMap` with own keys `{ safe, dangerous, complex }` (using `resolvedMode === 'aggressive'` for `complex`) and guards lookup via `typeof taskType === 'string' && Object.hasOwn(shouldCompressMap, taskType) ? shouldCompressMap[taskType] : false`. Conservative mode (lines 147–152) returns conservative rules regardless of `taskType`.
  - Tests: `test/rules-generator.test.js` (`generateOutputRules > guards prototype-chain and unknown keys passed as taskType`, lines 215–230) verifies `'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`, and `'unknown'` return `''` in `'balanced'`, `'aggressive'`, `'invalid'`, and `'toString'` modes, and return conservative rules in `'conservative'` mode.
  - Command: `node --test test/rules-generator.test.js` (exit 0; 41/41 pass). Raw log: `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC3 — Prototype-safe `agent` and nested override lookup in `generateOutputRules`
- Status: PASS
- Proof:
  - Code: `lib/rules-generator.js` (`generateOutputRules`, lines 142–152, 169–173) guards `PER_AGENT_OVERRIDES` via `typeof agent === 'string' && Object.hasOwn(PER_AGENT_OVERRIDES, agent)` and guards both `'conservative'` and `taskType` nested lookups with `Object.hasOwn` plus `typeof override === 'string' && override`.
  - Tests: `test/rules-generator.test.js` (`generateOutputRules > guards prototype-chain keys passed as agent and preserves valid overrides`, lines 232–260) verifies prototype keys as `agent` fall through to shared rules, prototype `taskType` keys with `agent = 'codex'` never leak `Object.prototype` functions (returning `''` in balanced/aggressive and shared conservative rules in conservative), and valid `codex` overrides (`safe` in balanced, `complex` in aggressive) remain unchanged.
  - Command: `node --test test/rules-generator.test.js` (exit 0; 41/41 pass). Raw log: `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC4 — `injectOutputRules` no-op, empty-input, and append semantics
- Status: PASS
- Proof:
  - Code: `lib/rules-generator.js` (`injectOutputRules`, lines 264–275, 291–293) returns `existingContent` untouched when `!rules`, returns `trimmedRules + '\n'` when `!existingContent || !existingContent.trim()`, and appends `existingContent.trimEnd() + '\n\n' + trimmedRules + '\n'` when no heading line matches `/^## Token-Efficient Output[^\r\n]*/m`.
  - Tests: `test/rules-generator.test.js` (`injectOutputRules`, lines 264–286) verifies no-op for empty rules, empty/whitespace-only inputs without leading blank lines, clean append, and ignoring inline prose mentions of `## Token-Efficient Output`.
  - Command: `node --test test/rules-generator.test.js` (exit 0; 41/41 pass). Raw log: `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC5 — `injectOutputRules` lossless heading-scoped replacement
- Status: PASS
- Proof:
  - Code: `lib/rules-generator.js` (`injectOutputRules`, lines 274–289) matches `## Token-Efficient Output` strictly at heading line start (`/^## Token-Efficient Output[^\r\n]*/m`), searches strictly after the matched heading line for the next level-1 or level-2 heading (`/\r?\n(?=#{1,2}(?:[ \t]|\r?$))/m`) so `###`/`####` subheadings are never treated as boundaries, preserves 100% of `before` and `existingContent.slice(nextHeadingStart)`, and joins with `'\n\n'` (or trailing `'\n'` at EOF).
  - Tests: `test/rules-generator.test.js` (`injectOutputRules`, lines 288–397) verifies replacement at start, middle, and end preserving all preceding content and multiple trailing `##` and `#` sections, replacing multi-subsection blocks with `###` and `####` headings without orphans, zero-body section followed immediately by `\n## Next`, and CRLF handling.
  - Command: `node --test test/rules-generator.test.js` (exit 0; 41/41 pass). Raw log: `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC6 — `injectOutputRules` idempotency
- Status: PASS
- Proof:
  - Code: `lib/rules-generator.js` (`injectOutputRules`, lines 264–293) produces canonical spacing around `trimmedRules` for empty, append, mid-file, and EOF replacements so repeating `injectOutputRules` yields byte-for-byte identical output.
  - Tests: `test/rules-generator.test.js` (`injectOutputRules > is byte-for-byte idempotent on repeat calls across modes, layouts, and transitions`, lines 399–434) verifies `injectOutputRules(injectOutputRules(doc, mode, taskType), mode, taskType) === injectOutputRules(doc, mode, taskType)` across all modes (`conservative`, `balanced`, `aggressive`), 7 layouts (empty, whitespace, append, inline mention, start, middle, end), and mode transitions (`aggressive` -> `conservative` -> `balanced` -> `aggressive`).
  - Command: `node --test test/rules-generator.test.js` (exit 0; 41/41 pass). Raw log: `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC7 — Deterministic unit tests and zero regressions
- Status: PASS
- Proof:
  - Code/Tests: `test/rules-generator.test.js` preserves all 29 pre-existing tests untouched (lines 10–194) and adds 12 deterministic unit tests (lines 196–435) covering all AC1–AC6 scenarios.
  - Commands:
    - `node --test test/rules-generator.test.js`: exit 0 — 41/41 passed (4 suites, 0 failed).
    - `npm test`: exit 0 — 1058/1058 passed (242 suites, 0 failed) + `bench/retrieval-eval.js` PASS.
  - Raw log: `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`.
- Gaps:
  - None.

### AC8 — Strict scope and verification gate
- Status: PASS
- Proof:
  - Scope & Dependencies: `git status --short`, `git diff --name-only`, and `git diff --stat lib/rules-generator.js test/rules-generator.test.js` confirm production/test changes are strictly scoped to `lib/rules-generator.js` and `test/rules-generator.test.js` (2 files, +291/-21), plain Node.js ESM JavaScript, zero new external dependencies (`package.json` untouched). Note: `.agent/todo-design-list.md` was already modified before this task and untouched.
  - Verification Gate:
    - `node --check lib/rules-generator.js test/rules-generator.test.js`: exit 0
    - `node --test test/rules-generator.test.js`: exit 0 (41/41 pass)
    - `npm test`: exit 0 (1058/1058 pass + `bench/retrieval-eval.js` PASS)
    - `node smoke.js`: exit 0 (Tests 1–6 all PASS)
  - Raw logs: `.agent/tasks/rules-generator-hardening/raw/build.txt`, `.agent/tasks/rules-generator-hardening/raw/lint.txt`, `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`, `.agent/tasks/rules-generator-hardening/raw/test-integration.txt`.
- Gaps:
  - None.

## Commands run
- `node --version` -> exit 0 (`v22.17.0`)
- `node --check lib/rules-generator.js test/rules-generator.test.js` -> exit 0
- `node --test test/rules-generator.test.js` -> exit 0 (41/41 passed, 4 suites)
- `git diff --name-only` -> exit 0 (`lib/rules-generator.js`, `test/rules-generator.test.js`, plus pre-existing `.agent/todo-design-list.md`)
- `git status --short` -> exit 0
- `git diff --stat` -> exit 0
- `git diff --stat lib/rules-generator.js test/rules-generator.test.js` -> exit 0 (2 files, +291/-21)
- `npm test` -> exit 0 (1058/1058 passed, 242 suites, `bench/retrieval-eval.js` PASS)
- `node smoke.js` -> exit 0 (Tests 1–6 all PASS)

## Raw artifacts
- `.agent/tasks/rules-generator-hardening/raw/build.txt`
- `.agent/tasks/rules-generator-hardening/raw/lint.txt`
- `.agent/tasks/rules-generator-hardening/raw/test-unit.txt`
- `.agent/tasks/rules-generator-hardening/raw/test-integration.txt`
- `.agent/tasks/rules-generator-hardening/raw/screenshot-1.png` (placeholder seeded by init; N/A for non-UI library change)

## Known gaps
- None.
