# Evidence Bundle: site-worker-hardening

## Summary
- Overall status: PASS
- Last updated: 2026-12-01T10:09:00+00:00

## Acceptance criteria evidence

### AC1 — Case-insensitive `BLOCKED` path rejection with common headers
- Status: PASS
- Proof:
  - `site/_worker.js:30` defines `BLOCKED = new Set(['/_worker.js', '/_headers', '/_redirects', '/_routes.json'])`.
  - `site/_worker.js:44-49` evaluates `if (BLOCKED.has(path.toLowerCase()))` before any `env.ASSETS.fetch` call, sets `content-type: text/plain; charset=utf-8`, calls `applyCommonHeaders(h)` (`site/_worker.js:32-36`), and returns `new Response('Not Found', { status: 404, headers: h })`.
  - `test/docs.test.js:96-116` tests `/_worker.js`, `/_headers`, `/_redirects`, `/_routes.json`, `/_WORKER.JS`, and `/_Headers`, asserting status `404`, body `'Not Found'`, `content-type: text/plain; charset=utf-8`, all three common headers (`access-control-allow-origin: *`, `referrer-policy: strict-origin-when-cross-origin`, `x-content-type-options: nosniff`), and `0` `ASSETS.fetch` calls.
  - Verified passing in `raw/test-unit.txt`.
- Gaps:
  - None.

### AC2 — Frozen, own-property-guarded, `res.ok`-gated `CONTENT_TYPE_OVERRIDES` with `/setup.sh`
- Status: PASS
- Proof:
  - `site/_worker.js:17-28` wraps `CONTENT_TYPE_OVERRIDES` in `Object.freeze({ ... })`, preserves all 9 existing entries verbatim, and adds `'/setup.sh': 'text/x-shellscript; charset=utf-8'` (`site/_worker.js:21`).
  - `site/_worker.js:71-73` guards override application with `if (res.ok && Object.hasOwn(CONTENT_TYPE_OVERRIDES, path)) { h.set('content-type', CONTENT_TYPE_OVERRIDES[path]) }`.
  - `test/docs.test.js:213-243` verifies `200` overrides for `/.well-known/api-catalog`, `/.well-known/mcp/server-card.json`, and `/setup.sh` AND confirms upstream `content-type` (`text/html; charset=utf-8`) is preserved on `404`.
  - `test/docs.test.js:245-258` verifies prototype-key paths (`/toString`, `/constructor`, `/__proto__`) do not throw, preserve upstream `content-type`, and receive common headers.
  - Verified passing in `raw/test-unit.txt`.
- Gaps:
  - None.

### AC3 — Markdown-for-Agents negotiation and fallback preserved
- Status: PASS
- Proof:
  - `site/_worker.js:52-66` preserves Markdown negotiation on `path === '/' || path === '/index.html'` when `accept.includes('text/markdown')`, fetching `/index.md` via `env.ASSETS.fetch(new Request(mdUrl, request))`, returning `200` with `content-type: text/markdown; charset=utf-8`, `x-markdown-tokens: String(Math.ceil(body.length / 4))`, `vary: Accept`, `cache-control: public, max-age=3600`, `link: LINK_HEADER`, and `applyCommonHeaders(h)`.
  - When `mdRes.ok` is `false`, control falls through to `site/_worker.js:68-82`, returning the upstream HTML response with `link: LINK_HEADER`, `vary: Accept`, and `applyCommonHeaders(h)`.
  - `test/docs.test.js:118-153` verifies successful negotiation on `/` and `/index.html`; `test/docs.test.js:155-187` verifies `404` fallback to HTML on `/` and `/index.html` with case-insensitive `Accept: TEXT/MARKDOWN`.
  - Verified passing in `raw/test-unit.txt`.
- Gaps:
  - None.

### AC4 — Homepage HTML headers, `LINK_HEADER`, and static passthrough preserved
- Status: PASS
- Proof:
  - `site/_worker.js:5-15` preserves `LINK_HEADER` verbatim.
  - `site/_worker.js:68-82` preserves non-markdown homepage `link: LINK_HEADER` + `vary: Accept` on `/` and `/index.html` (`site/_worker.js:75-78`) and static asset passthrough with `applyCommonHeaders(h)` (`site/_worker.js:80-82`).
  - `test/docs.test.js:189-211` verifies HTML homepage headers on `/` and `/index.html`; `test/docs.test.js:260-275` verifies static passthrough (`/styles.css`) preserving status, body, `content-type`, and `etag` while applying common headers without adding `link` or `vary`.
  - Verified passing in `raw/test-unit.txt`.
- Gaps:
  - None.

### AC5 — Deterministic unit tests in `test/docs.test.js`
- Status: PASS
- Proof:
  - All 6 pre-existing tests inside `describe('docs and helper scripts', ...)` (`test/docs.test.js:10-72`) are untouched.
  - `test/docs.test.js:4` imports `worker` directly from `../site/_worker.js`; `test/docs.test.js:74-276` adds `assertCommonHeaders`, `makeEnv`, and 7 deterministic unit tests covering blocked paths (exact and mixed-case), Markdown negotiation and 404 fallback, HTML homepage headers, 200 vs 404 content-type overrides (`/.well-known/*` and `/setup.sh`), prototype-key paths, and static asset passthrough with zero network or Cloudflare runtime dependency.
  - Verified passing (`13` pass, `0` fail across `2` suites) in `raw/test-unit.txt`.
- Gaps:
  - None.

### AC6 — Strict file scope, runtime portability, and minimal diff
- Status: PASS
- Proof:
  - Production and test edits are limited to `site/_worker.js` (+12/-5) and `test/docs.test.js` (+205/-0) (`raw/lint.txt`).
  - Plain ESM JavaScript with zero Node-only imports in `site/_worker.js`, verified on Node `v22.17.0` with standard Fetch globals (`raw/build.txt`).
  - Zero new external dependencies; `package.json` untouched.
- Gaps:
  - Pre-existing modified file `.agent/todo-design-list.md` was already dirty in the working tree before this task and was left untouched.

### AC7 — Full verification gate passes
- Status: PASS
- Proof:
  - `node --check site/_worker.js test/docs.test.js` exited `0` (`raw/build.txt`).
  - `node --test test/docs.test.js` exited `0` — 13/13 tests pass (`raw/test-unit.txt`).
  - `npm test` exited `0` — 1072/1072 tests pass across 243 suites plus `bench/retrieval-eval.js` PASS (`raw/test-unit.txt`).
  - `node smoke.js` exited `0` — Tests 1–6 all PASS (`raw/test-integration.txt`).
- Gaps:
  - None.

## Commands run
- `node -v` → `v22.17.0` (exit `0`)
- `node --check site/_worker.js test/docs.test.js` → exit `0`
- `node --test test/docs.test.js` → exit `0` (`13` pass, `0` fail)
- `npm test` → exit `0` (`1072` pass, `0` fail; `bench/retrieval-eval.js` PASS)
- `node smoke.js` → exit `0` (6/6 smoke tests PASS)
- `git status --short`, `git diff --name-only`, `git diff --stat` → exit `0`

## Raw artifacts
- `.agent/tasks/site-worker-hardening/raw/build.txt`
- `.agent/tasks/site-worker-hardening/raw/test-unit.txt`
- `.agent/tasks/site-worker-hardening/raw/test-integration.txt`
- `.agent/tasks/site-worker-hardening/raw/lint.txt`
- `.agent/tasks/site-worker-hardening/raw/screenshot-1.png` (unused placeholder; non-UI edge worker task)

## Known gaps
- Live Cloudflare Pages deployment / Wrangler / Miniflare execution is intentionally out of scope per spec non-goals; worker behavior is verified deterministically against Node.js 22 standard Fetch globals (`Request`, `Response`, `Headers`, `URL`).
- `.agent/todo-design-list.md` was already modified in the git working tree prior to this task and was left untouched.
