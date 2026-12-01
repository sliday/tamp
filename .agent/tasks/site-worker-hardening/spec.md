# Task Spec: site-worker-hardening

## Metadata
- Task ID: site-worker-hardening
- Created: 2026-12-01T10:04:32+00:00
- Frozen: 2026-12-01T10:05:00+00:00
- Status: FROZEN
- Repo root: /Users/stas/Playground/tamp
- Working directory at init: /Users/stas/Playground/tamp

## Guidance sources
- `AGENTS.md`
- `LEARNED.md`
- `site/_worker.js`
- `test/docs.test.js`

## Original task statement
Fix T-12 (RICE #1, score 3.8): Harden Cloudflare Pages site/_worker.js and add deterministic unit tests. 1) In site/_worker.js: guard CONTENT_TYPE_OVERRIDES lookup with Object.hasOwn(CONTENT_TYPE_OVERRIDES, path) (and freeze CONTENT_TYPE_OVERRIDES), add "/setup.sh": "text/x-shellscript; charset=utf-8" (only applied when res.ok so 404/error responses keep their own Content-Type rather than mislabeling a 404 body as application/json or shellscript), make BLOCKED path matching case-insensitive on normalized path (blocking /_worker.js, /_WORKER.JS, /_headers, /_redirects, /_routes.json with status 404 and applyCommonHeaders), and preserve 100% of existing Markdown-for-Agents negotiation (Accept: text/markdown on / and /index.html), Link/Vary/X-Markdown-Tokens headers, and static asset passthrough. 2) Add deterministic unit tests in test/docs.test.js importing site/_worker.js directly with mocked env.ASSETS.fetch covering blocked internal files (exact and mixed-case), Markdown-for-Agents negotiation (ok and fallback when /index.md 404s), HTML homepage Link+Vary headers, /.well-known/* and /setup.sh content-type overrides on 200 vs non-override on 404, prototype-key path safety, and common security headers.

## Acceptance criteria

- **AC1 — Case-insensitive `BLOCKED` path rejection with common headers:**
  In `site/_worker.js`, `BLOCKED` contains `'/_worker.js'`, `'/_headers'`, `'/_redirects'`, and `'/_routes.json'`, and the block check evaluates `BLOCKED.has(path.toLowerCase())`. Any matching request (including exact lowercase and mixed/uppercase variants such as `/_worker.js`, `/_WORKER.JS`, `/_headers`, `/_Headers`, `/_redirects`, `/_routes.json`) MUST short-circuit without calling `env.ASSETS.fetch` and return:
  - Status `404`
  - Body `'Not Found'`
  - Header `content-type: text/plain; charset=utf-8`
  - All `applyCommonHeaders` headers:
    - `access-control-allow-origin: *`
    - `referrer-policy: strict-origin-when-cross-origin`
    - `x-content-type-options: nosniff`

- **AC2 — Frozen, own-property-guarded, `res.ok`-gated `CONTENT_TYPE_OVERRIDES` with `/setup.sh`:**
  In `site/_worker.js`:
  - `CONTENT_TYPE_OVERRIDES` is wrapped in `Object.freeze({ ... })`.
  - All 9 existing entries (`/robots.txt`, `/sitemap.xml`, `/index.md`, `/.well-known/api-catalog`, `/.well-known/agent-skills/index.json`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`, `/.well-known/oauth-protected-resource`, `/.well-known/mcp/server-card.json`) are preserved verbatim.
  - `'/setup.sh': 'text/x-shellscript; charset=utf-8'` is added.
  - Override lookup is guarded with `res.ok && Object.hasOwn(CONTENT_TYPE_OVERRIDES, path)`.
  - When `res.ok` is `false` (e.g., `404` or `500` from `env.ASSETS.fetch`), `content-type` MUST NOT be overridden (the upstream response's `content-type` is preserved).
  - Requests for prototype-key paths (`/toString`, `/constructor`, `/__proto__`) MUST NOT throw or inject inherited properties, and MUST preserve the upstream asset `content-type`.

- **AC3 — Markdown-for-Agents negotiation and fallback preserved:**
  In `site/_worker.js`, requests for `path === '/' || path === '/index.html'` whose `Accept` header contains `'text/markdown'` (case-insensitive) fetch `/index.md` via `env.ASSETS.fetch(new Request(mdUrl, request))`:
  - When `mdRes.ok` is `true`, the worker returns status `200`, the text body of `mdRes`, and headers:
    - `content-type: text/markdown; charset=utf-8`
    - `x-markdown-tokens`: `String(Math.ceil(body.length / 4))`
    - `vary: Accept`
    - `cache-control: public, max-age=3600`
    - `link`: exact `LINK_HEADER`
    - all `applyCommonHeaders` headers
  - When `mdRes.ok` is `false` (e.g., `404`), the worker falls back cleanly to `env.ASSETS.fetch(request)` and returns the upstream HTML response with `link: LINK_HEADER`, `vary: Accept`, and all `applyCommonHeaders` headers.

- **AC4 — Homepage HTML headers, `LINK_HEADER`, and static passthrough preserved:**
  In `site/_worker.js`:
  - `LINK_HEADER` is preserved verbatim.
  - Non-markdown requests to `/` or `/index.html` receive `link: LINK_HEADER`, `vary: Accept`, and all `applyCommonHeaders` headers while preserving upstream `content-type`, `status`, `statusText`, and body.
  - All other non-blocked static asset requests pass through `env.ASSETS.fetch(request)`, preserving upstream `status`, `statusText`, `body`, and headers, with `applyCommonHeaders` always applied.

- **AC5 — Deterministic unit tests in `test/docs.test.js`:**
  - All 6 pre-existing tests in `test/docs.test.js` remain completely untouched.
  - New deterministic unit tests in `test/docs.test.js` import `../site/_worker.js` directly and pass a mocked `env = { ASSETS: { fetch: ... } }` (no network, no Cloudflare runtime required) covering:
    1. Blocked internal files — exact paths (`/_worker.js`, `/_headers`, `/_redirects`, `/_routes.json`) and mixed-case variants (`/_WORKER.JS`, `/_Headers`) returning `404`, body `'Not Found'`, `content-type: text/plain; charset=utf-8`, all 3 common security headers, and `0` calls to `env.ASSETS.fetch`.
    2. Markdown-for-Agents negotiation on `/` and `/index.html` — `200`, markdown body, `content-type: text/markdown; charset=utf-8`, accurate `x-markdown-tokens`, `vary: Accept`, `cache-control: public, max-age=3600`, `link`, and common headers; AND fallback to HTML when `/index.md` returns `404` (HTML body, `link`, `vary: Accept`, common headers).
    3. HTML homepage `/` and `/index.html` receiving `link`, `vary: Accept`, common headers, and preserved HTML `content-type`.
    4. Content-type overrides on `200` for `/.well-known/api-catalog` (`application/linkset+json; charset=utf-8`), `/.well-known/mcp/server-card.json` (`application/json; charset=utf-8`), and `/setup.sh` (`text/x-shellscript; charset=utf-8`), AND verifying `content-type` is NOT overridden when `env.ASSETS.fetch` returns `404` for an override path.
    5. Prototype-key path safety (`/toString`, `/constructor`, `/__proto__`) preserving upstream `content-type` and applying common headers without throwing or injecting inherited properties.

- **AC6 — Strict file scope, runtime portability, and minimal diff:**
  - Production and test edits are strictly limited to `site/_worker.js` and `test/docs.test.js` (workflow artifacts stay under `.agent/tasks/site-worker-hardening/`).
  - Plain ESM JavaScript compatible with both Cloudflare Workers runtime and Node.js 22+ standard Fetch globals (`Request`, `Response`, `Headers`, `URL`).
  - Zero new external dependencies; no changes to `package.json`.
  - Minimal diff with no unrelated reformatting or comment churn.

- **AC7 — Full verification gate passes:**
  - `node --test test/docs.test.js` exits `0`.
  - `npm test` exits `0`.
  - `node smoke.js` exits `0`.

## Constraints
- Follow `AGENTS.md` and `LEARNED.md` (never commit or push directly to `main`; keep diffs minimal; plain ESM JavaScript, no TypeScript).
- Do not touch any proxy/CLI/compression modules (`index.js`, `bin/tamp.js`, `compress.js`, `metadata.js`, etc.) or any static files under `site/` other than `site/_worker.js`.
- Do not modify any of the 6 pre-existing tests in `test/docs.test.js`.
- `site/_worker.js` must not import Node-only built-ins (it runs on Cloudflare Pages Functions / Workers runtime as well as being imported directly in Node.js tests).

## Non-goals
- Deploying to Cloudflare Pages or running Wrangler / Miniflare.
- Changing `site/setup.sh`, `setup.sh`, `site/index.html`, `site/index.md`, or `LINK_HEADER` entries.
- Adding path traversal / percent-decoding normalization beyond `url.pathname.toLowerCase()` (standard `URL` parsing already normalizes dot-segments).
- Changing `x-markdown-tokens` heuristic (`Math.ceil(body.length / 4)` is intentional for plain Markdown text in the edge worker, not image token estimation).
- Adding new HTTP method restrictions (e.g., `HEAD`/`POST` handling beyond existing passthrough behavior).

## Ambiguity resolutions & assumptions
1. **Blocked response `content-type`:** Set `h.set('content-type', 'text/plain; charset=utf-8')` alongside `applyCommonHeaders(h)` on a `new Headers()` passed to `new Response('Not Found', { status: 404, headers: h })`. This guarantees deterministic, identical `text/plain; charset=utf-8` across both Node.js undici and Cloudflare Workers (avoiding runtime-specific default casing like `text/plain;charset=UTF-8`).
2. **Case sensitivity of `CONTENT_TYPE_OVERRIDES`:** Keep lookup exact on `path` (`Object.hasOwn(CONTENT_TYPE_OVERRIDES, path)`), matching Cloudflare Pages static asset case-sensitive routing and the task statement. Only `BLOCKED` matching uses `path.toLowerCase()`.
3. **Markdown negotiation on `404` fallback:** If `env.ASSETS.fetch` for `/index.md` returns a non-ok response (e.g., `404`), execution falls through to `const res = await env.ASSETS.fetch(request)` and applies the normal homepage `Link` + `Vary: Accept` + `applyCommonHeaders(h)` headers, matching existing control flow.
4. **Prototype-key path safety:** Although `url.pathname` always starts with `'/'`, freezing `CONTENT_TYPE_OVERRIDES` and guarding with `Object.hasOwn(CONTENT_TYPE_OVERRIDES, path)` provides defense-in-depth own-property-only lookup; unit tests explicitly exercise `/toString`, `/constructor`, and `/__proto__` to confirm upstream `content-type` is preserved with no exceptions or inherited property leakage.

## Verification plan
- **Build:** N/A (plain ESM JavaScript, no build step).
- **Unit tests:**
  - `node --test test/docs.test.js` (targeted verification of all 6 pre-existing tests + all new `site/_worker.js` unit tests).
  - `npm test` (`node --test test/*.test.js` full suite).
- **Integration / smoke tests:**
  - `node smoke.js`
- **Lint:** N/A (no lint script configured; confirm clean ESM syntax and minimal `git diff`).
- **Manual / diff checks:**
  - Inspect `git diff --stat` to confirm only `site/_worker.js` and `test/docs.test.js` are modified outside `.agent/tasks/site-worker-hardening/`.
  - Confirm zero Node-only imports in `site/_worker.js` and all 6 original tests in `test/docs.test.js` are untouched.
