# Task Spec: rules-generator-hardening

## Metadata
- Task ID: rules-generator-hardening
- Status: FROZEN
- Created: 2026-12-01T09:04:21+00:00
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- AGENTS.md
- CLAUDE.md
- LEARNED.md

## Original task statement
Fix T-19 (RICE #1, score 8.0): Fix injectOutputRules data loss and generateOutputRules prototype-chain bugs in lib/rules-generator.js. 1) In generateOutputRules(mode, taskType, agent), guard all plain-object lookups (OUTPUT_MODES, PER_AGENT_OVERRIDES, per-agent nested taskType/conservative lookup, shouldCompress, and rules) with Object.hasOwn so prototype-chain keys like toString, constructor, or __proto__ never return a Function or truthy prototype property — invalid mode safely falls back to balanced, invalid taskType returns empty string (except conservative mode which generates conservative rules), and invalid agent safely falls through to shared rules. 2) In injectOutputRules(existingContent, mode, taskType), fix the replacement bug where existingContent.slice(existingStart).match(/\n\n(?:##|$)/) captured only afterMatch[0] (deleting the entire remainder of the markdown file after the next ## heading) and mis-matched ### subheadings inside the rules block itself. Match the next level-1 or level-2 heading (\n#{1,2} ) after the Token-Efficient Output heading, preserve all content before and after the replaced section cleanly (including idempotent repeat replacements for conservative, balanced, and aggressive blocks with ### subheadings, and clean handling when the rules section is at the start, middle, or end of the file or when existingContent is empty). 3) Add deterministic unit tests in test/rules-generator.test.js covering prototype-key inputs on mode/taskType/agent, injectOutputRules appending, replacing at start/middle/end without losing trailing sections, replacing multi-subsection balanced/aggressive blocks with ### headings, idempotency on repeat calls, and empty existingContent.

## Acceptance criteria
- **AC1 (Prototype-safe `mode` lookup & rule dispatch in `generateOutputRules`)**:
  In `lib/rules-generator.js`, `generateOutputRules(mode = 'balanced', taskType = 'complex', agent)` resolves `mode` via `Object.hasOwn(OUTPUT_MODES, mode) ? mode : 'balanced'` (`resolvedMode`), reads `OUTPUT_MODES[resolvedMode]`, and guards final `rules` dispatch by `Object.hasOwn(rules, resolvedMode)` (falling back to `generateBalancedRules(taskType)`). Passing prototype-chain keys (`'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`) or any unknown value as `mode` resolves to `'balanced'` behavior and always returns a `string`.
- **AC2 (Prototype-safe `taskType` lookup in `generateOutputRules`)**:
  `generateOutputRules` checks `shouldCompress` via `Object.hasOwn` against the own keys `{ safe, dangerous, complex }` (using `resolvedMode === 'aggressive'` for `complex`). In `'balanced'`, `'aggressive'`, or invalid/prototype modes (which resolve to `'balanced'`), passing prototype-chain keys (`'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`) or unknown values as `taskType` returns `''` (empty string) — never a `Function` or truthy inherited property. In `'conservative'` mode, `generateOutputRules('conservative', taskType, agent)` continues to return conservative rules (a non-empty `string`) regardless of `taskType`.
- **AC3 (Prototype-safe `agent` and nested override lookup in `generateOutputRules`)**:
  `generateOutputRules` guards both `PER_AGENT_OVERRIDES` lookup on `agent` (`typeof agent === 'string' && Object.hasOwn(PER_AGENT_OVERRIDES, agent)`) and nested key lookups (`'conservative'` in conservative mode; `taskType` in balanced/aggressive modes) with `Object.hasOwn` and `typeof override === 'string'`. Passing prototype-chain keys (`'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`) as `agent` safely falls through to shared rules; passing prototype-chain keys as `taskType` with a known agent (e.g., `agent = 'codex'`, `taskType = 'toString'`) returns `''` (never `Object.prototype.toString`). Existing valid overrides (e.g., `codex` for `safe` in `balanced` and `complex` in `aggressive`) continue to work unchanged.
- **AC4 (`injectOutputRules` no-op, empty-input, and append semantics)**:
  In `lib/rules-generator.js`, `injectOutputRules(existingContent, mode, taskType)`:
  - Returns `existingContent` untouched when `generateOutputRules(mode, taskType)` returns `''`.
  - When `rules` is non-empty and `existingContent` is empty or whitespace-only (`!existingContent || !existingContent.trim()`), returns `rules.trim() + '\n'` with no leading `\n\n`.
  - When `rules` is non-empty and `existingContent` contains no heading line starting with `## Token-Efficient Output` (including documents that mention `## Token-Efficient Output` only inline in prose), appends cleanly as `existingContent.trimEnd() + '\n\n' + rules.trim() + '\n'`.
- **AC5 (`injectOutputRules` lossless heading-scoped replacement)**:
  When `existingContent` contains a heading line starting with `## Token-Efficient Output` (matched only at start of string or immediately after `\n`, e.g., `/^## Token-Efficient Output[^\r\n]*/m`, never inline in prose):
  - Finds the section boundary by searching after that heading line for the next level-1 or level-2 heading line: `/\r?\n(?=#{1,2}(?:[ \t]|\r?$))/`.
  - Does NOT terminate at `###` or `####` subheadings inside the rules block, so replacing `balanced` or `aggressive` rules blocks (which contain `### Core Rules`, `### Safe Task ...`, `### Dangerous Task ...`) removes the entire previous section with zero orphaned subsections.
  - Preserves 100% of content before the matched heading and 100% of every subsequent `#` and `##` section and its full body (whether the rules section sits at the start, middle, or end of the file).
  - Joins cleanly: `before + rules.trim() + '\n\n' + nextHeading` when a subsequent heading exists, or `before + rules.trim() + '\n'` when the rules section runs to EOF.
- **AC6 (`injectOutputRules` idempotency)**:
  Calling `injectOutputRules(injectOutputRules(doc, mode, taskType), mode, taskType)` produces byte-for-byte identical output to calling `injectOutputRules(doc, mode, taskType)` once across all modes (`conservative`, `balanced`, `aggressive`), across empty/append/start/middle/end layouts, and across mode transitions (e.g., aggressive -> conservative -> balanced -> aggressive).
- **AC7 (Deterministic unit tests and zero regressions)**:
  All existing tests in `test/rules-generator.test.js` remain untouched and pass. New deterministic unit tests in `test/rules-generator.test.js` cover:
  - `generateOutputRules`: prototype-chain keys (`'toString'`, `'constructor'`, `'valueOf'`, `'__proto__'`) as `mode`, `taskType`, and `agent` (including `agent = 'codex'` with prototype `taskType` keys, asserting `typeof result === 'string'` and exact expected output).
  - `injectOutputRules`: no-op when `generateOutputRules` returns `''`; empty and whitespace-only `existingContent`; append to existing markdown (including inline prose mention of `## Token-Efficient Output`); replacement at start, middle, and end preserving all preceding content and multiple trailing `##` and `#` sections; replacing multi-subsection `balanced`/`aggressive` blocks with `###` headings without leaving orphaned subsections (including switching to `conservative`); and byte-identical idempotency on repeat calls.
- **AC8 (Strict scope and verification gate)**:
  Production and test code changes are strictly scoped to `lib/rules-generator.js` and `test/rules-generator.test.js` (plain Node.js ESM JavaScript, zero new external dependencies, minimal diff). `node --test test/rules-generator.test.js`, `npm test`, and `node smoke.js` all exit 0.

## Ambiguity resolutions
1. **Inline mention vs heading match**: `injectOutputRules` must match `## Token-Efficient Output` only at start-of-string or immediately after `\n` (`/^## Token-Efficient Output[^\r\n]*/m`), never via `indexOf` on inline prose.
2. **Next-section boundary**: Search for the next level-1 or level-2 heading line ONLY in the slice strictly after the matched `## Token-Efficient Output...` heading line (`afterHeadingOffset = sectionStart + headingMatch[0].length`), using `/\r?\n(?=#{1,2}(?:[ \t]|\r?$))/`. This handles zero-body sections immediately followed by `\n## Next`, supports LF and CRLF, matches `# ` and `## ` (and bare `#`/`##` lines), and never matches `###` or deeper headings.
3. **Boundary whitespace & idempotency**: When trailing content starts at `nextHeadingStart = afterHeadingOffset + endMatch.index + endMatch[0].length`, join as `before + rules.trim() + '\n\n' + existingContent.slice(nextHeadingStart)`. When no trailing heading exists, join as `before + rules.trim() + '\n'`. Because `before` ends with whatever preceded the heading (e.g., `''` at start of file or `...\n\n` after prior section) and `nextHeading` starts at `#`/`##`, repeating `injectOutputRules` is strictly byte-for-byte idempotent.
4. **Conservative mode with invalid/prototype `taskType`**: Because conservative mode intentionally ignores `taskType` and always emits conservative rules, `generateOutputRules('conservative', 'toString')` returns conservative rules (a string), while `generateOutputRules('balanced', 'toString')`, `generateOutputRules('aggressive', 'toString')`, and `generateOutputRules('toString', 'toString')` all return `''`.
5. **Function signatures**: Keep `generateOutputRules(mode = 'balanced', taskType = 'complex', agent)` and `injectOutputRules(existingContent, mode, taskType)` signatures and all existing exports (`CLASSIFIER_PATTERNS`, `PER_AGENT_OVERRIDES`, `detectTaskType`, `isDangerousTask`, `OUTPUT_MODES`, `generateOutputRules`, `injectOutputRules`) unchanged.

## Constraints
- Plain Node.js ESM JavaScript (`lib/rules-generator.js`, `test/rules-generator.test.js`) — no TypeScript, no transpilation.
- Strictly scope code edits to `lib/rules-generator.js` and `test/rules-generator.test.js`.
- Zero new external dependencies.
- Keep diffs minimal — no unrelated reformatting, renaming, or comment churn.
- Preserve all existing unit tests in `test/rules-generator.test.js` untouched.
- Never push to `main` (per `AGENTS.md`).

## Non-goals
- Changing `detectTaskType`, `isDangerousTask`, `SAFE_TASK_PATTERNS`, `DANGEROUS_TASK_PATTERNS`, `CLASSIFIER_PATTERNS`, or the wording of existing rule templates.
- Changing `OUTPUT_MODES` or `PER_AGENT_OVERRIDES` entries/schema.
- Adding a markdown AST parser or fenced-code-block parser to `injectOutputRules`.
- Modifying callers outside `lib/rules-generator.js` or adding CLI flags/options.

## Verification plan
- Build: N/A (plain Node.js ESM JavaScript, no build step).
- Unit tests:
  - `node --test test/rules-generator.test.js` (targeted suite — all existing + new tests pass, exit 0)
  - `npm test` (full test suite — exit 0)
- Integration tests:
  - `node smoke.js` (smoke check — exit 0)
- Lint: N/A (check diff manually for ESM style consistency and minimal diff via `git diff --stat` and `git diff`).
- Manual checks:
  - Inspect `git status` and `git diff` to confirm only `lib/rules-generator.js` and `test/rules-generator.test.js` (plus `.agent/tasks/rules-generator-hardening/` artifacts) were modified, no new dependencies added, and every AC (`AC1`–`AC8`) is directly verified by code and test evidence.
