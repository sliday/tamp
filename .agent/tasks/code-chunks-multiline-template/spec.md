# Task Spec: code-chunks-multiline-template

## Metadata
- Task ID: `code-chunks-multiline-template`
- Status: **FROZEN**
- Created: 2026-12-01T13:04:16+00:00
- Frozen: 2026-12-01T13:05:00+00:00
- Repo root: `/Users/stas/Playground/tamp`
- Working directory at init: `/Users/stas/Playground/tamp`

## Guidance sources
- `AGENTS.md`
- `CLAUDE.md`
- `LEARNED.md`

## Original task statement
Fix T-23 (RICE #1, score 18.0): Fix broken multiline backtick template-literal carry-over in `lib/code-chunks.js` `detectBraceBlocks`.
1. In `lib/code-chunks.js` `detectBraceBlocks(lines)`, hoist `let quote = null` outside the per-line `for` loop so backtick (`` ` ``) string state genuinely carries across lines (making the existing line-135 `if (quote === '"' || quote === "'") quote = null` guard actually work), reset `escaped = false` at each line start (so a trailing backslash on a line does not swallow the opening quote/escape on the next line while backtick continues cleanly), and reject an unclosed backtick at EOF (`if (open.length > 0 || inBlockComment || quote !== null) return null`) just like unclosed block comments.
2. Preserve 100% of existing behavior for single/double quotes (reset at EOL), block/line comments, same-line/empty braces, indent detector, `buildStructure`, and `bench/retrieval-eval.js` quality gates.
3. Preserve all pre-existing tests in `test/code-chunks.test.js` untouched and add deterministic unit tests covering multiline backtick template literals containing unmatched braces (`{` and `}`), comment openers (`/*` and `//`), escaped backticks (`` \` ``), quotes inside multiline templates, unclosed multiline template returning `null` at EOF, and multi-block JS/Go files with multiline templates balancing cleanly.

## Root cause & exact implementation specification
In `lib/code-chunks.js` (`detectBraceBlocks(lines)`, lines 89–139):
- `let quote = null` is currently declared *inside* `for (let i = 0; i < lines.length; i++)`, which unconditionally resets `quote` to `null` at the start of every line and renders the end-of-line guard `if (quote === '"' || quote === "'") quote = null` inert.
- Required code changes in `detectBraceBlocks(lines)`:
  1. Hoist `let quote = null` outside the `for (let i = 0; i < lines.length; i++)` loop (alongside `let inBlockComment = false`).
  2. Keep `let escaped = false` declared inside the outer per-line `for` loop so escape state resets on every line boundary.
  3. Keep `if (quote === '"' || quote === "'") quote = null` at the end of each line so single-quoted and double-quoted strings still reset at EOL while backtick (`` ` ``) string state carries over across lines.
  4. Update the EOF check from:
     ```js
     if (open.length > 0 || inBlockComment) return null
     ```
     to:
     ```js
     if (open.length > 0 || inBlockComment || quote !== null) return null
     ```
     so an unclosed backtick literal at EOF causes `detectBraceBlocks` to return `null`.

## Ambiguity resolutions
- **Escaped backticks vs. Go raw strings**: Inside `` `...` ``, retain the existing `if (escaped) { escaped = false; continue }` and `if (ch === '\\') { escaped = true; continue }` string-scanner logic without adding language-specific branching. This properly handles JS escaped backticks (`` \` ``) while keeping the detector minimal and consistent with its existing pure-JS design.
- **Template interpolation `${...}`**: Not specially parsed; everything between unescaped `` ` `` delimiters is treated as string noise, matching the existing scanner's single-pass string-skipping design.
- **Line-ending trailing backslash inside backtick literal**: Because `let escaped = false` is reset at each line start, a line ending with `\` inside a multiline backtick literal will not suppress a closing `` ` `` (or other character) at column 0 of the next line.
- **Deterministic tests vs. live repo files**: New unit tests in `test/code-chunks.test.js` must use self-contained deterministic fixtures (including multi-block JS and Go inputs with multiline templates) so tests do not break if unrelated source files change. Optionally checking Tamp's own files may be recorded in evidence, not as a brittle assertion on exact line numbers of mutable repo files.

## Acceptance criteria
- **AC1 — Exact `detectBraceBlocks` state fix**:
  In `lib/code-chunks.js` `detectBraceBlocks(lines)`:
  - `let quote = null` is declared outside `for (let i = 0; i < lines.length; i++)`.
  - `let escaped = false` remains initialized inside the per-line `for` loop.
  - `if (quote === '"' || quote === "'") quote = null` remains at the end of each line iteration.
  - The EOF check is `if (open.length > 0 || inBlockComment || quote !== null) return null`.
- **AC2 — Multiline backtick template with unmatched braces balances cleanly**:
  When a function block contains a multiline backtick template literal spanning multiple lines with unmatched `{` and `}` characters, `detectBlocks(lines, { path: 'x.js' })` ignores those braces inside the template and returns the exact enclosing function block (`headerLine`, `startLine`, `endLine`, `closeLine`) with no spurious blocks and without returning `null`.
- **AC3 — Multiline backtick template with `/*`, `//`, and quotes does not corrupt scanner state**:
  When a multiline backtick template literal contains an unclosed `/*` comment opener, `//`, and single/double quotes (`'` / `"`) across multiple lines inside a multi-block JS or Go file, `detectBlocks` does not enter `inBlockComment` state, closes the backtick literal cleanly, and accurately detects both the enclosing block and subsequent blocks.
- **AC4 — Escaped backtick inside multiline template does not prematurely close string state**:
  When a multiline backtick template literal contains an escaped backtick (`` \` ``) followed by unmatched braces (or `/*`) on the same or subsequent lines before the real closing `` ` ``, `detectBlocks` remains in backtick string state through the escaped backtick and balances the enclosing function block cleanly.
- **AC5 — Unclosed backtick template literal at EOF returns `null`**:
  When input opens a backtick literal `` ` `` that is never closed before EOF (even if all braces outside the literal appear balanced), `detectBlocks(lines, { path: 'x.js' })` returns `null`.
- **AC6 — Single/double quote EOL reset and existing behavior preserved**:
  - A stray unclosed `'` or `"` on one line resets at EOL and does not swallow braces on subsequent lines.
  - All existing behavior of `languageForPath`, `sniffLanguage`, `indentWidth`, `detectBraceBlocks` (single/double quotes, block/line comments, `/*` inside strings, same-line/empty braces), `detectIndentBlocks`, `buildStructure`, and `bench/retrieval-eval.js` is 100% preserved.
- **AC7 — Strict scope, minimal diff, and test preservation**:
  - Production and test edits are strictly scoped to `lib/code-chunks.js` and `test/code-chunks.test.js` (plain Node.js ESM JavaScript, zero new external dependencies, minimal diff, no unrelated reformatting or comment churn).
  - All pre-existing tests in `test/code-chunks.test.js` remain untouched.
  - Deterministic new unit tests in `test/code-chunks.test.js` explicitly exercise AC2, AC3, AC4, AC5, and AC6 (including multi-block JS and Go cases).
- **AC8 — Full verification gate passes**:
  - `node --test test/code-chunks.test.js` exits `0` with all pre-existing and new tests passing.
  - `npm test` (including `bench/retrieval-eval.js` quality checks) exits `0`.
  - `node smoke.js` exits `0`.

## Constraints
- Stack: plain Node.js ESM JavaScript (no TypeScript, no build step).
- Zero new external dependencies.
- Scope edits strictly to `lib/code-chunks.js` and `test/code-chunks.test.js` (plus `.agent/tasks/code-chunks-multiline-template/*` task artifacts).
- Keep diffs minimal: no unrelated reformatting, refactoring, or comment churn.
- Never commit or push directly to `main` (per `AGENTS.md` / `LEARNED.md`).

## Non-goals
- Modeling JavaScript `${...}` template expression interpolation with nested braces/strings inside template literals.
- Language-specific Go raw-string no-backslash-escape divergence from JS template literals.
- Modeling JavaScript regex literals, JSX syntax, or Python triple-quoted strings.
- Changing `languageForPath`, `sniffLanguage`, `indentWidth`, `detectIndentBlocks`, `buildStructure`, compression stages, or `bench/retrieval-eval.js`.
- Refactoring or editing any pre-existing test cases in `test/code-chunks.test.js`.

## Verification plan
- **Unit tests**:
  - Run `node --test test/code-chunks.test.js` and verify exit code `0` and all pre-existing + new multiline backtick tests pass.
- **Full test suite & retrieval eval**:
  - Run `npm test` and verify exit code `0`.
  - Confirm `bench/retrieval-eval.js` quality gates pass (via `npm test` and/or direct execution if not part of `npm test`).
- **Smoke / integration check**:
  - Run `node smoke.js` and verify exit code `0`.
- **Diff & scope audit**:
  - Inspect `git diff --stat` and `git diff` to verify only `lib/code-chunks.js` and `test/code-chunks.test.js` are modified (outside `.agent/tasks/code-chunks-multiline-template/`), all pre-existing tests are untouched, and the `detectBraceBlocks` diff matches AC1 exactly.
